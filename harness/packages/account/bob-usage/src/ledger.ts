/**
 * The model requests of each task, a conversation with its subagents, kept as one JSON file per task so a task's
 * cost survives a restart. A request is recorded when its answer ends and matched later with the site's log.
 * @module dsh-bob-usage/ledger
 */
import { createHash } from 'node:crypto'
import { readdir, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { z } from 'zod'

const FILE_MODE = 0o600
const DIRECTORY_MODE = 0o700

/** One model request of a task. */
export interface LedgerRecord {
  /** The site's request id. */
  readonly requestId: string
  /** End time, Unix milliseconds. */
  readonly at: number
  /** The conversation that sent it: the task's own or one of its subagents'. */
  readonly sessionId: SessionId
  readonly provider: string
  readonly model: string
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
  /** Quota units the site billed, once the request was matched with its log. */
  readonly quota?: number
}

const recordSchema = z.object({
  requestId: z.string(),
  at: z.number(),
  sessionId: z.string().transform(id => brandString<SessionId>(id)),
  provider: z.string(),
  model: z.string(),
  input: z.number(),
  output: z.number(),
  cacheRead: z.number(),
  cacheWrite: z.number(),
  quota: z.number().optional(),
})

const fileSchema = z.object({ version: z.literal(1), records: z.array(recordSchema) })

/** The file name of a task: its id when that is a plain name, otherwise a digest of it. */
function fileOf(task: string): string {
  return /^[\w.-]{1,128}$/u.test(task) && !task.startsWith('.') ? `${task}.json` : `${createHash('sha256').update(task).digest('hex').slice(0, 32)}.json`
}

/** The request files of every task under one directory. */
export class TaskLedger {
  private readonly cache = new Map<string, Promise<LedgerRecord[]>>()
  private readonly queues = new Map<string, Promise<unknown>>()
  private readonly listeners = new Set<(task: string) => void>()

  /**
   * @param directory - absolute directory of the task files.
   * @param warn - reports a task file that could not be read or written.
   */
  constructor(private readonly directory: string, private readonly warn: (message: string) => void) {}

  /**
   * The requests of a task, in the order they were recorded.
   * @param task - the task's conversation id.
   * @returns its requests; none for a task without a readable file.
   */
  records(task: string): Promise<LedgerRecord[]> {
    let loaded = this.cache.get(task)
    if (loaded === undefined) {
      loaded = this.read(task)
      this.cache.set(task, loaded)
    }
    return loaded
  }

  /**
   * Record a request. A request id already recorded is not added again.
   * @param task - the task's conversation id.
   * @param record - the request.
   * @returns when the file holds it.
   */
  append(task: string, record: LedgerRecord): Promise<void> {
    return this.change(task, records => records.some(item => item.requestId === record.requestId) ? undefined : [...records, record])
  }

  /**
   * Set the billed quota of matched requests.
   * @param task - the task's conversation id.
   * @param quotas - quota units by request id.
   * @returns when the file holds them.
   */
  match(task: string, quotas: ReadonlyMap<string, number>): Promise<void> {
    return this.change(task, (records) => {
      const next = records.map((record) => {
        const quota = quotas.get(record.requestId)
        return quota === undefined || record.quota === quota ? record : { ...record, quota }
      })
      return next.some((record, index) => record !== records[index]) ? next : undefined
    })
  }

  /**
   * Follow changes.
   * @param listener - called with the task whose requests changed.
   * @returns the unsubscribe.
   */
  onChange(listener: (task: string) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Remove task files not written for a while.
   * @param maxAgeMs - age past which a file is removed.
   * @param now - now, Unix milliseconds.
   * @returns how many files were removed.
   */
  async prune(maxAgeMs: number, now: number = Date.now()): Promise<number> {
    const names = await readdir(this.directory).catch(() => [])
    let removed = 0
    for (const name of names.filter(item => item.endsWith('.json'))) {
      const file = join(this.directory, name)
      const info = await stat(file).catch(() => undefined)
      if (info === undefined || now - info.mtimeMs <= maxAgeMs) continue
      await rm(file, { force: true })
      removed++
    }
    return removed
  }

  private change(task: string, update: (records: LedgerRecord[]) => LedgerRecord[] | undefined): Promise<void> {
    const previous = this.queues.get(task) ?? Promise.resolve()
    const run = previous.then(async () => {
      const next = update(await this.records(task))
      if (next === undefined) return
      this.cache.set(task, Promise.resolve(next))
      try {
        await writeFileAtomic(join(this.directory, fileOf(task)), `${JSON.stringify({ version: 1, records: next })}\n`,
          { mode: FILE_MODE, dirMode: DIRECTORY_MODE })
      } catch (error) {
        this.warn(`bob-usage: the requests of task ${task} were not saved: ${String(error)}`)
      }
      for (const listener of this.listeners) listener(task)
    })
    const settled = run.catch(() => {})
    this.queues.set(task, settled)
    void settled.then(() => { if (this.queues.get(task) === settled) this.queues.delete(task) })
    return run
  }

  private async read(task: string): Promise<LedgerRecord[]> {
    let text: string
    try {
      text = await readFile(join(this.directory, fileOf(task)), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.warn(`bob-usage: the requests of task ${task} could not be read`)
      return []
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch (_notJson) {
      parsed = undefined
    }
    const file = fileSchema.safeParse(parsed)
    if (!file.success) {
      this.warn(`bob-usage: the requests file of task ${task} is not valid and was ignored`)
      return []
    }
    return file.data.records.map(({ quota, ...rest }) => quota === undefined ? rest : { ...rest, quota })
  }
}
