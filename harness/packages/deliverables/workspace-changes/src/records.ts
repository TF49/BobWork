/**
 * The records one Session's `workspace/changes` events announced: each summary with the content sources of its
 * listed files, kept in memory and, with a store directory, in that directory's `records.json`, plus the comparison
 * of one listed file computed from those sources.
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Capture } from './capture.ts'
import { compareText } from './compare.ts'
import { blobText, treeBlob, type GitRunner, type GitWorkspace } from './git.ts'
import type { WorkspaceChangesSummary, WorkspaceFileDiff } from './types.ts'

/** Where one side of a listed file's content lives. */
export type ContentSource =
  /** A path in a snapshot tree of the repository; absence, size, and content are read from git when asked for. */
  | { kind: 'snapshot'; workspace: GitWorkspace; tree: string; path: string }
  | Exclude<Capture, { kind: 'oversized' }>

/** The two sides of a listed file, and why its comparison is refused when it is. */
export type FileSources =
  /** Both sides are stored and compared when asked for. */
  | { refusal?: undefined; before: ContentSource; after: ContentSource }
  /**
   * No comparison is served; the stored sides still serve restoration. A side is null when it was too large to
   * store, which always comes with the `oversized` refusal.
   */
  | { refusal: 'binary' | 'oversized'; before: ContentSource | null; after: ContentSource | null }

/** A summary with the content sources of its listed files, index-aligned with `summary.files`. */
export interface TurnRecord {
  summary: WorkspaceChangesSummary
  sources: FileSources[]
}

/** File name of a Session's persisted records inside its store directory. */
export const RECORDS_FILE = 'records.json'

/** Version of the persisted records file; a file of another version is read as empty. */
const RECORDS_FORMAT = 1

/** Facts a comparison or a restoration reads stored sides with. */
export interface ReadEnvironment {
  /** Resolves to the runner, or null when git is unavailable and snapshot sides cannot be read. */
  git: Promise<GitRunner | null>
  /** Inclusive byte cap on a snapshot blob read for a comparison. */
  maxFileBytes: number
  /** Milliseconds a line comparison may run before it degrades to whole-file replacement. */
  diffTimeoutMs: number
}

/**
 * The store directory of one Session: a fixed-length digest of its id, so any id spelling is a valid directory name.
 * @param storeRoot - directory holding every Session's store directory.
 * @param sessionId - the Session.
 * @returns the absolute store directory.
 */
export function sessionStoreDir(storeRoot: string, sessionId: string): string {
  return join(storeRoot, createHash('sha256').update(sessionId).digest('hex').slice(0, 32))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Whether a decoded entry carries the fields every reader of a record relies on. */
function isStoredRecord(value: unknown): value is TurnRecord & { seq: number } {
  if (!isRecord(value) || !Number.isSafeInteger(value.seq) || !isRecord(value.summary) || !Array.isArray(value.sources)) return false
  const { files, turn } = value.summary
  return Array.isArray(files) && Number.isSafeInteger(turn) && files.length === value.sources.length
}

/** Records by the sequence of the event that announced them, mirrored to a file when the set has one. */
export class RecordSet {
  private readonly records = new Map<number, TurnRecord>()

  /** @param file - the `records.json` this set persists to, or undefined to keep records in memory only. */
  constructor(private readonly file: string | undefined) {}

  /**
   * Read a persisted set. A missing file is an empty set; a file of another format version or with damaged
   * entries keeps only the entries every reader can use.
   * @param file - the `records.json` to read and persist to.
   * @returns the set.
   * @throws when the file exists but cannot be read.
   */
  static async load(file: string): Promise<RecordSet> {
    const set = new RecordSet(file)
    let text: string
    try {
      text = await readFile(file, 'utf8')
    } catch (error: unknown) {
      if ((error as { code?: unknown }).code !== 'ENOENT') throw error
      return set
    }
    let decoded: unknown
    try {
      decoded = JSON.parse(text)
    } catch {
      // A file cut short by a crash during the first write holds no usable record.
      return set
    }
    if (!isRecord(decoded) || decoded.format !== RECORDS_FORMAT || !Array.isArray(decoded.records)) return set
    for (const entry of decoded.records) {
      if (isStoredRecord(entry)) set.records.set(entry.seq, { summary: entry.summary, sources: entry.sources })
    }
    return set
  }

  /**
   * One record.
   * @param seq - the announcing event's sequence number.
   * @returns the record, or undefined for a sequence this set does not hold.
   */
  get(seq: number): TurnRecord | undefined {
    return this.records.get(seq)
  }

  /**
   * Keep a record and, for a persisted set, rewrite the file through a temporary file and a rename.
   * @param seq - the announcing event's sequence number.
   * @param record - the record.
   * @returns once the file holds the record.
   */
  async put(seq: number, record: TurnRecord): Promise<void> {
    this.records.set(seq, record)
    if (this.file === undefined) return
    const records = [...this.records].map(([entrySeq, entry]) => ({ seq: entrySeq, ...entry }))
    const temporary = `${this.file}.${String(process.pid)}.tmp`
    await mkdir(dirname(this.file), { recursive: true })
    await writeFile(temporary, JSON.stringify({ format: RECORDS_FORMAT, records }))
    await rename(temporary, this.file)
  }

  /**
   * The latest record of every turn from one turn onwards, since a later event for a turn replaces earlier ones.
   * @param turn - the first turn.
   * @returns the records in turn order.
   */
  from(turn: number): TurnRecord[] {
    const latest = new Map<number, TurnRecord>()
    for (const seq of [...this.records.keys()].sort((a, b) => a - b)) {
      const record = this.records.get(seq) as TurnRecord
      if (record.summary.turn >= turn) latest.set(record.summary.turn, record)
    }
    return [...latest.values()].sort((a, b) => a.summary.turn - b.summary.turn)
  }

  /** Forget every record in memory; the file stays. */
  clear(): void {
    this.records.clear()
  }
}

/** A snapshot side larger than the byte cap. */
const OVERSIZED = Symbol('oversized')

/**
 * The runner a snapshot side is read with; a snapshot exists only where git did, so its absence is a fault.
 * @param env - the read environment's git runner, or `null` when git is unavailable.
 * @returns the git runner.
 */
export async function requireGit(env: Pick<ReadEnvironment, 'git'>): Promise<GitRunner> {
  const git = await env.git
  if (git === null) throw new Error('workspace-changes: git is unavailable to read a snapshot')
  return git
}

/** One side's text, null for an absent file, or {@link OVERSIZED} for a snapshot side beyond the byte cap. */
async function readSide(source: ContentSource, env: ReadEnvironment, signal: AbortSignal): Promise<string | null | typeof OVERSIZED> {
  switch (source.kind) {
    case 'absent': return null
    case 'file': return readFile(source.file, { encoding: 'utf8', signal })
    case 'snapshot': {
      const git = await requireGit(env)
      const blob = await treeBlob(git, source.workspace, source.tree, source.path, signal)
      if (blob === null) return null
      if (blob.size > env.maxFileBytes) return OVERSIZED
      return blobText(git, source.workspace, blob.oid, env.maxFileBytes, signal)
    }
  }
}

/**
 * Compare one listed file's two sides.
 * @param record - the record listing the file.
 * @param index - the file's index in the summary's `files`.
 * @param env - git, the byte cap, and the comparison timeout.
 * @param signal - cancels the reads.
 * @returns the comparison, or undefined when no file has that index.
 * @throws when a side cannot be read.
 */
export async function diffRecord(
  record: TurnRecord, index: number, env: ReadEnvironment, signal: AbortSignal,
): Promise<WorkspaceFileDiff | undefined> {
  const file = record.summary.files[index]
  const sources = record.sources[index]
  if (file === undefined || sources === undefined) return undefined
  const { path, display } = file
  if (sources.refusal !== undefined) return { kind: sources.refusal, path, display }
  const [before, after] = await Promise.all([readSide(sources.before, env, signal), readSide(sources.after, env, signal)])
  if (before === OVERSIZED || after === OVERSIZED) return { kind: 'oversized', path, display }
  const { hunks, coarse } = compareText(before, after, env.diffTimeoutMs)
  return { kind: 'text', path, display, before: before !== null, after: after !== null, hunks, coarse }
}
