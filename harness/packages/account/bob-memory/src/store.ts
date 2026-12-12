/**
 * Per-project memory storage. Each project directory, by its real path, owns one folder under the store root:
 * `project.json` names the directory, `memories/<id>.md` holds the active memories, and `archive/<id>.md` keeps
 * memories that were forgotten or replaced. The files are the only durable state; the full-text index is an
 * in-memory SQLite database rebuilt whenever the memory files change, including edits made by hand.
 */

import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readdir, readFile, realpath, rm, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { MEMORY_ID_PATTERN, parseMemoryFile, renderMemoryFile, type BobMemoryArchive } from './markdown.ts'
import { findSecret } from './secrets.ts'
import { ftsString, fuseRankings, indexText, queryTokens, substringWords } from '@deepseek-ai/dsh-util-fts-text'
import type {
  BobMemoryDraft, BobMemoryEdit, BobMemoryId, BobMemoryListing, BobMemoryOrigin, BobMemoryProject, BobMemoryRecord,
} from './types.ts'

/**
 * Why a memory operation changed nothing.
 *
 * - `MEMORY_INVALID`: a field is empty, too long, or there are too many keywords.
 * - `MEMORY_SECRET`: the text contains a credential.
 * - `MEMORY_FULL`: the project already holds the most memories allowed.
 * - `MEMORY_NOT_FOUND`: no active memory of the project has the id.
 */
export type BobMemoryErrorCode = 'MEMORY_INVALID' | 'MEMORY_SECRET' | 'MEMORY_FULL' | 'MEMORY_NOT_FOUND'

/** A memory operation that changed nothing; the message says what to change. */
export class BobMemoryError extends HarnessError {
  override readonly code: BobMemoryErrorCode

  /**
   * @param message - what was wrong, for the model or the user.
   * @param code - the failure class.
   */
  constructor(message: string, code: BobMemoryErrorCode) {
    super(message, code)
    this.name = 'BobMemoryError'
    this.code = code
  }
}

/** Size limits of one project's memories. */
export interface BobMemoryLimits {
  /** Most active memories one project holds. */
  readonly maxMemories: number
  /** Longest title, in characters. */
  readonly maxTitleChars: number
  /** Longest memory text, in characters. */
  readonly maxContentChars: number
  /** Most keywords of one memory. */
  readonly maxKeywords: number
  /** Longest keyword, in characters. */
  readonly maxKeywordChars: number
}

/** Who writes a memory and in which Session. */
export interface BobMemoryWriter {
  /** Who writes it. */
  readonly origin: BobMemoryOrigin
  /** Session the write belongs to, when one does. */
  readonly sessionId?: string
}

/** Result of {@link BobMemoryStore.save}. */
export interface BobMemorySaveResult {
  /** The saved memory, or the equal memory that already existed. */
  readonly record: BobMemoryRecord
  /** Whether an active memory with the same title and text already existed, so nothing was written. */
  readonly existed: boolean
  /** Memories the save replaced and archived. */
  readonly replaced: readonly BobMemoryRecord[]
}

interface ProjectIndex {
  readonly signature: string
  readonly records: ReadonlyMap<BobMemoryId, BobMemoryRecord>
  readonly unreadable: readonly string[]
  readonly db: DatabaseSync
}

const FILE_MODE = 0o600
const DIRECTORY_MODE = 0o700
const MEMORY_SUFFIX = '.md'

/** Most characters of a project's folder name taken from the directory name. */
const KEY_NAME_CHARS = 32

function newMemoryId(): BobMemoryId {
  return brandString<BobMemoryId>(`mem_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`)
}

function projectKey(path: string): string {
  const name = basename(path).toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, KEY_NAME_CHARS)
  const hash = createHash('sha256').update(path).digest('hex').slice(0, 16)
  return `${name.length > 0 ? name : 'project'}-${hash}`
}

function byNewest(a: BobMemoryRecord, b: BobMemoryRecord): number {
  return b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id)
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
}

/** Memory files of the active set and the archive, by project, with change notification. */
export class BobMemoryStore {
  private readonly indexes = new Map<string, ProjectIndex>()
  private readonly listeners = new Set<(project: BobMemoryProject) => void>()
  private sqlite: Promise<typeof import('node:sqlite')> | undefined
  private closed = false

  /** Whether {@link close} ran; read after an await, since it can run while an index builds. */
  private isClosed(): boolean {
    return this.closed
  }

  /**
   * @param root - directory holding one folder per project.
   * @param limits - size limits of each project's memories.
   */
  constructor(readonly root: string, private readonly limits: BobMemoryLimits) {}

  /**
   * Find the project of a directory.
   * @param directory - absolute path of the project directory or a path that resolves to it.
   * @returns the project, keyed by the directory's real path.
   */
  async project(directory: string): Promise<BobMemoryProject> {
    let path = directory
    try {
      path = await realpath(directory)
    } catch (error) {
      // A directory that no longer exists keeps the path the Session recorded.
      if (!isMissing(error)) throw error
    }
    return { key: projectKey(path), path }
  }

  /**
   * Folder that holds a project's memory files.
   * @param project - the project.
   * @returns the absolute folder path.
   */
  folderOf(project: BobMemoryProject): string {
    return join(this.root, project.key)
  }

  /**
   * Subscribe to committed changes of any project's memories.
   * @param listener - called with the project after each change is written.
   * @returns the unsubscribe function.
   */
  onChange(listener: (project: BobMemoryProject) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /**
   * List a project's active memories.
   * @param project - the project.
   * @returns the memories, newest change first, and the memory files that could not be read.
   */
  async list(project: BobMemoryProject): Promise<BobMemoryListing> {
    const index = await this.index(project)
    return { project, memories: [...index.records.values()].sort(byNewest), unreadable: index.unreadable }
  }

  /**
   * Find memories by words or a question. Chinese text matches by two-character pieces, other words by token,
   * and words of three or more characters also inside longer words.
   * @param project - the project.
   * @param query - search words or a question; empty lists the newest memories.
   * @param limit - most memories to return.
   * @returns matching memories, best first.
   */
  async search(project: BobMemoryProject, query: string, limit: number): Promise<BobMemoryRecord[]> {
    const index = await this.index(project)
    const tokens = queryTokens(query)
    const words = substringWords(query)
    if (tokens.length === 0 && words.length === 0) return [...index.records.values()].sort(byNewest).slice(0, limit)
    const byToken = tokens.length === 0 ? [] : index.db
      .prepare('SELECT id FROM tokens WHERE tokens MATCH ? ORDER BY bm25(tokens, 0, 3, 1, 2) LIMIT 50')
      .all(tokens.map(ftsString).join(' OR '))
      .map(row => String(row.id))
    const hits = new Map<string, number>()
    const inside = index.db.prepare('SELECT id FROM pieces WHERE pieces MATCH ?')
    for (const word of words) {
      for (const row of inside.all(ftsString(word))) hits.set(String(row.id), (hits.get(String(row.id)) ?? 0) + 1)
    }
    const byPiece = [...hits].sort((a, b) => b[1] - a[1]).map(([id]) => id)
    return fuseRankings(byToken, byPiece)
      .map(id => index.records.get(brandString<BobMemoryId>(id)))
      .filter(record => record !== undefined)
      .slice(0, limit)
  }

  /**
   * Save a new memory, archiving the memories it replaces.
   * @param project - the project.
   * @param draft - the memory's fields.
   * @param writer - who writes it.
   * @param replaces - active memories the new one replaces.
   * @returns the saved memory and the replaced ones.
   * @throws {BobMemoryError} when a field is invalid, the text holds a credential, the project is full, or a
   *   replaced id is not an active memory.
   */
  async save(
    project: BobMemoryProject,
    draft: BobMemoryDraft,
    writer: BobMemoryWriter,
    replaces: readonly string[] = [],
  ): Promise<BobMemorySaveResult> {
    const fields = this.checkDraft(draft)
    return await this.write(project, async (index) => {
      const replaced = [...new Set(replaces)].map(id => this.activeRecord(index, id))
      const equal = [...index.records.values()].find(record => record.title === fields.title && record.content === fields.content)
      if (equal !== undefined && replaced.length === 0) return { record: equal, existed: true, replaced: [] }
      if (index.records.size - replaced.length + 1 > this.limits.maxMemories) {
        throw new BobMemoryError(
          `This project already holds ${index.records.size} memories, the most allowed. Forget memories that no longer apply, or save this one with replaces naming memories it covers.`,
          'MEMORY_FULL',
        )
      }
      const now = new Date().toISOString()
      const record: BobMemoryRecord = {
        id: newMemoryId(),
        ...fields,
        origin: writer.origin,
        createdAt: now,
        updatedAt: now,
        ...writer.sessionId === undefined ? {} : { sessionId: writer.sessionId },
      }
      await this.writeActive(project, record)
      for (const old of replaced) await this.archive(project, old, { at: now, reason: 'superseded', supersededBy: record.id })
      return { record, existed: false, replaced }
    })
  }

  /**
   * Change the title and text of an active memory.
   * @param project - the project.
   * @param id - the memory.
   * @param edit - the new title and text.
   * @param writer - who changes it.
   * @returns the changed memory.
   * @throws {BobMemoryError} when the id is not an active memory or a field is invalid.
   */
  async edit(project: BobMemoryProject, id: string, edit: BobMemoryEdit, writer: BobMemoryWriter): Promise<BobMemoryRecord> {
    return await this.write(project, async (index) => {
      const current = this.activeRecord(index, id)
      const fields = this.checkDraft({ title: edit.title, content: edit.content, kind: current.kind, keywords: current.keywords })
      const record: BobMemoryRecord = {
        ...current,
        title: fields.title,
        content: fields.content,
        origin: writer.origin,
        updatedAt: new Date().toISOString(),
        ...writer.sessionId === undefined ? {} : { sessionId: writer.sessionId },
      }
      await this.writeActive(project, record)
      return record
    })
  }

  /**
   * Archive an active memory so that no later request sees it. The file stays in the project's `archive` folder.
   * @param project - the project.
   * @param id - the memory.
   * @returns the archived memory.
   * @throws {BobMemoryError} when the id is not an active memory.
   */
  async forget(project: BobMemoryProject, id: string): Promise<BobMemoryRecord> {
    return await this.write(project, async (index) => {
      const record = this.activeRecord(index, id)
      await this.archive(project, record, { at: new Date().toISOString(), reason: 'forgotten' })
      return record
    })
  }

  /** Close every index database; later calls fail. */
  close(): void {
    this.closed = true
    for (const index of this.indexes.values()) index.db.close()
    this.indexes.clear()
    this.listeners.clear()
  }

  private checkDraft(draft: BobMemoryDraft): BobMemoryDraft {
    const title = draft.title.replace(/\s+/gu, ' ').trim()
    const content = draft.content.trim()
    const keywords = [...new Set(draft.keywords.map(keyword => keyword.replace(/\s+/gu, ' ').trim()).filter(keyword => keyword.length > 0))]
    const limits = this.limits
    const problems: string[] = []
    if (title.length === 0) problems.push('the title is empty')
    if (Array.from(title).length > limits.maxTitleChars) problems.push(`the title is longer than ${limits.maxTitleChars} characters`)
    if (content.length === 0) problems.push('the text is empty')
    if (Array.from(content).length > limits.maxContentChars) problems.push(`the text is longer than ${limits.maxContentChars} characters`)
    if (keywords.length > limits.maxKeywords) problems.push(`there are more than ${limits.maxKeywords} keywords`)
    if (keywords.some(keyword => Array.from(keyword).length > limits.maxKeywordChars)) {
      problems.push(`a keyword is longer than ${limits.maxKeywordChars} characters`)
    }
    if (problems.length > 0) throw new BobMemoryError(`The memory was not saved: ${problems.join('; ')}.`, 'MEMORY_INVALID')
    const secret = findSecret([title, content, ...keywords].join('\n'))
    if (secret !== undefined) {
      throw new BobMemoryError(
        `The memory was not saved: it contains what looks like a ${secret}. Memories must never hold keys, tokens, or passwords; save where the value is kept instead of the value.`,
        'MEMORY_SECRET',
      )
    }
    return { title, content, kind: draft.kind, keywords }
  }

  private activeRecord(index: ProjectIndex, id: string): BobMemoryRecord {
    const record = MEMORY_ID_PATTERN.test(id) ? index.records.get(brandString<BobMemoryId>(id)) : undefined
    if (record === undefined) throw new BobMemoryError(`This project has no memory with the id ${id}.`, 'MEMORY_NOT_FOUND')
    return record
  }

  private async writeActive(project: BobMemoryProject, record: BobMemoryRecord): Promise<void> {
    const file = join(this.folderOf(project), 'memories', `${record.id}${MEMORY_SUFFIX}`)
    await writeFileAtomic(file, renderMemoryFile(record), { mode: FILE_MODE, dirMode: DIRECTORY_MODE })
  }

  private async archive(
    project: BobMemoryProject,
    record: BobMemoryRecord,
    archive: BobMemoryArchive,
  ): Promise<void> {
    const folder = this.folderOf(project)
    await writeFileAtomic(join(folder, 'archive', `${record.id}${MEMORY_SUFFIX}`), renderMemoryFile(record, archive), {
      mode: FILE_MODE,
      dirMode: DIRECTORY_MODE,
    })
    await rm(join(folder, 'memories', `${record.id}${MEMORY_SUFFIX}`), { force: true })
  }

  /** Run one change under the project's writer lock, against a fresh index, then announce it. */
  private async write<T>(project: BobMemoryProject, change: (index: ProjectIndex) => Promise<T>): Promise<T> {
    const folder = this.folderOf(project)
    const marker = join(folder, 'project.json')
    await mkdir(folder, { recursive: true, mode: DIRECTORY_MODE })
    const result = await withFileLock(marker, async () => {
      await writeFileAtomic(marker, `${JSON.stringify({ path: project.path }, null, 2)}\n`, { mode: FILE_MODE })
      return await change(await this.index(project))
    })
    for (const listener of this.listeners) listener(project)
    return result
  }

  /** The project's index, rebuilt when the memory files changed since it was built. */
  private async index(project: BobMemoryProject): Promise<ProjectIndex> {
    if (this.closed) throw new Error('bob-memory: the memory store is closed')
    const folder = join(this.folderOf(project), 'memories')
    const names = await readdir(folder).catch((error: unknown) => {
      if (isMissing(error)) return []
      throw error
    })
    const files = names.filter(name => name.endsWith(MEMORY_SUFFIX)).sort()
    const stamps = await Promise.all(files.map(async (name) => {
      const info = await stat(join(folder, name)).catch((error: unknown) => {
        if (isMissing(error)) return undefined
        throw error
      })
      return info === undefined ? '' : `${name}:${info.mtimeMs}:${info.size}`
    }))
    const signature = stamps.join('\n')
    const current = this.indexes.get(project.key)
    if (current?.signature === signature) return current
    const index = await this.build(folder, files, signature)
    if (this.isClosed()) {
      index.db.close()
      throw new Error('bob-memory: the memory store is closed')
    }
    // A replaced database is left to garbage collection: a caller that received it may not have queried it yet.
    this.indexes.set(project.key, index)
    return index
  }

  private async build(folder: string, files: readonly string[], signature: string): Promise<ProjectIndex> {
    const records = new Map<BobMemoryId, BobMemoryRecord>()
    const unreadable: string[] = []
    for (const name of files) {
      const text = await readFile(join(folder, name), 'utf8').catch((error: unknown) => {
        if (isMissing(error)) return undefined
        throw error
      })
      if (text === undefined) continue
      const parsed = parseMemoryFile(text, name.slice(0, -MEMORY_SUFFIX.length))
      if ('error' in parsed || parsed.archive !== undefined) {
        unreadable.push(name)
        continue
      }
      records.set(parsed.record.id, parsed.record)
    }
    this.sqlite ??= import('node:sqlite')
    const { DatabaseSync } = await this.sqlite
    const db = new DatabaseSync(':memory:')
    db.exec(`
      CREATE VIRTUAL TABLE tokens USING fts5(id UNINDEXED, title, content, keywords, tokenize = 'unicode61');
      CREATE VIRTUAL TABLE pieces USING fts5(id UNINDEXED, text, tokenize = 'trigram');
    `)
    const addTokens = db.prepare('INSERT INTO tokens (id, title, content, keywords) VALUES (?, ?, ?, ?)')
    const addPieces = db.prepare('INSERT INTO pieces (id, text) VALUES (?, ?)')
    db.exec('BEGIN')
    for (const record of records.values()) {
      const keywords = record.keywords.join(' ')
      addTokens.run(record.id, indexText(record.title), indexText(record.content), indexText(keywords))
      addPieces.run(record.id, `${record.title}\n${record.content}\n${keywords}`)
    }
    db.exec('COMMIT')
    return { signature, records, unreadable, db }
  }
}
