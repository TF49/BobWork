/** Per-Session turn recorder: snapshots, captures around file-tool edits, the turn-end diff, and the records kept until disposal. */
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import { captureFile, sameCapture, type Capture } from './capture.ts'
import { compareText } from './compare.ts'
import { diffTrees, gitlinkPaths, ignoredPaths, locateGitWorkspace, snapshotTree, type GitRunner, type GitWorkspace } from './git.ts'
import { canonicalPath, compareDisplay, displayPathOf, durablePathOf, isInside, isTemporaryPath, temporaryRoots, toPosix } from './paths.ts'
import {
  diffRecord, RecordSet, RECORDS_FILE, sessionStoreDir, type FileSources, type ReadEnvironment,
} from './records.ts'
import { restoreRecords, type RestoreEnvironment } from './restore.ts'
import type { WorkspaceChangedFile, WorkspaceChangesSummary, WorkspaceFileDiff, WorkspaceRestoreResult } from './types.ts'

/** Facts shared by every recorder of one plugin instance. */
export interface RecorderEnvironment extends ReadEnvironment, RestoreEnvironment {
  /** Resolves to the runner, or null when git is unavailable and no snapshot is taken. */
  git: Promise<GitRunner | null>
  /** Directory that receives each Session's temporary directory when nothing is persisted. */
  tempRoot: string
  /**
   * Directory holding each Session's store directory, which keeps its snapshot objects, captured copies, and
   * `records.json` after disposal; undefined keeps everything in a temporary directory that disposal removes.
   */
  storeRoot: string | undefined
  /** Maximum files carried by one summary. */
  maxFiles: number
  /** Failure reporter; a failed turn records nothing and the next turn retries. */
  warn: (message: string) => void
}

/** Canonical paths every comparison and display uses, resolved when a turn opens. */
interface Paths {
  /** Canonical Session directory for repository discovery and display paths. */
  cwd: string
  /** Canonical home directory abbreviated as `~` in display paths. */
  home: string
  /** Temporary roots whose files outside the workspace never enter a summary. */
  temporaryRoots: readonly string[]
}

/** The repository enclosing the working directory and the runner that snapshots it. */
interface Repository {
  git: GitRunner
  workspace: GitWorkspace
}

/** The turn-start snapshot of a located repository. */
interface Baseline extends Repository { tree: string }

/** Everything one turn accumulates; a new turn gets a new object so queued work for an older turn keeps its own. */
interface TurnState {
  readonly turn: number
  /** The Session directory the turn started in, as the directory service spells it. */
  readonly cwd: string
  /** Canonical paths of that directory, resolved by the turn's baseline; undefined until then. */
  paths: Paths | undefined
  /**
   * The turn-start snapshot once it exists. `null` means no usable snapshot, so the turn summarizes file-tool
   * captures only; `'failed'` means the repository exists but its snapshot failed, so the turn records nothing.
   */
  baseline: Baseline | null | 'failed'
  /** Content of each file-tool-mutated path before the turn's first mutation of it, by canonical absolute path. */
  readonly captures: Map<string, Capture>
  lastToolResultSeq: number
  /** Log length when the latest record attempt started; `end()` skips a turn already attempted after its last tool result. */
  attemptedAfterSeq: number
  /** Sequence of the latest appended event, or -1. */
  recordedAfterSeq: number
}

function freshState(turn: number, cwd: string): TurnState {
  return {
    turn, cwd, paths: undefined, baseline: null, captures: new Map(), lastToolResultSeq: -1, attemptedAfterSeq: -1, recordedAfterSeq: -1,
  }
}

/** A listed file with the sources of its two sides. */
interface Listed { file: WorkspaceChangedFile; sources: FileSources }

/**
 * Serializes one Session's recording work: the turn-start snapshot, the
 * whole-file capture before each file-tool mutation, the turn-end snapshot
 * with its diff, and the appended `workspace/changes` event whose summary and
 * comparisons this recorder keeps. Snapshot objects and captured copies live in
 * a temporary directory owned by the recorder, which disposal removes together
 * with the summaries; with a store root they live in the Session's store
 * directory beside `records.json`, which outlive the recorder and are read back
 * by the next one. Tool execution waits for pending work so a snapshot or
 * capture never races a mutation. A working directory outside any repository,
 * or a Host without git, gets no snapshot; its summary lists the files the file
 * tools changed. {@link moveTo} tells the recorder that the Session works in
 * another directory: turns that start afterwards are snapshotted there and
 * list paths relative to it, while the open turn keeps the directory it
 * started in.
 */
export class TurnRecorder {
  private chain: Promise<void> = Promise.resolve()
  /** The open turn; before the first `turn/start` it is an empty placeholder no event can match. */
  private state = freshState(0, '')
  /** Host facts shared by every turn, resolved by the first. */
  private host: Pick<Paths, 'home' | 'temporaryRoots'> | undefined
  /** Located repositories by canonical Session directory, reused across turns; an absent entry keeps retrying each turn. */
  private readonly repositories = new Map<string, Repository>()
  /** Directory holding this Session's snapshot objects, scratch indexes, and captured copies. */
  private scratch: Promise<string> | undefined
  /** Records by the sequence of the event that announced them, with the ones an earlier recorder persisted. */
  private readonly records: Promise<RecordSet>
  /** Whether a turn has started and not ended; a restoration waits for the Session to be idle. */
  private open = false
  private readonly lifetime = new AbortController()

  constructor(
    private readonly session: Session,
    private cwd: string,
    private readonly env: RecorderEnvironment,
  ) {
    const { storeRoot } = env
    this.records = storeRoot === undefined
      ? Promise.resolve(new RecordSet(undefined))
      : RecordSet.load(join(sessionStoreDir(storeRoot, session.id), RECORDS_FILE)).catch((error: unknown) => {
        env.warn(`workspace-changes: earlier records of ${session.id} are unreadable: ${String(error)}`)
        return new RecordSet(undefined)
      })
  }

  /**
   * Record that the Session works in another directory from now on. Turns that
   * start afterwards use it; the open turn keeps the directory it started in,
   * where its baseline snapshot was taken.
   * @param cwd - the Session's directory after the move.
   */
  moveTo(cwd: string): void {
    this.cwd = cwd
  }

  /**
   * Open a turn with fresh per-turn state and queue its baseline snapshot.
   * @param turn - the turn number from `turn/start`.
   */
  start(turn: number): void {
    const cwd = this.cwd
    const state = freshState(turn, cwd)
    this.state = state
    this.open = true
    void this.enqueue(async (signal) => {
      try {
        this.host ??= { home: await canonicalPath(homedir()), temporaryRoots: await temporaryRoots() }
        state.paths = { cwd: await realpath(cwd), ...this.host }
        const repository = await this.locate(state.paths.cwd, signal)
        if (repository === null) return
        const tree = await this.snapshot(repository, signal)
        if (tree !== null) state.baseline = { ...repository, tree }
      } catch (error: unknown) {
        // A repository whose snapshot failed must not be summarized as if it had none.
        state.baseline = 'failed'
        throw error
      }
    })
  }

  /**
   * Queue the capture of the path a file tool is about to mutate, before the
   * tool runs; only the turn's first mutation of a path captures it. Await
   * {@link settled} afterwards so the tool cannot overtake the capture.
   * @param path - absolute process path of the filesystem provider's resolved mutation target.
   */
  capture(path: string): void {
    const state = this.state
    void this.enqueue(async () => {
      if (state.paths === undefined) return
      const absolute = await canonicalPath(path)
      if (state.captures.has(absolute)) return
      const capture = await captureFile(absolute, join(await this.scratchDir(), 'captures'), this.env.maxFileBytes)
      if (capture !== undefined) state.captures.set(absolute, capture)
    })
  }

  /**
   * Remember a settled tool result, so a record after `turn/end` covers it.
   * @param event - the appended `tool/result` event.
   */
  observe(event: SessionEvent<'tool/result'>): void {
    const state = this.state
    if (event.data.turn === state.turn) state.lastToolResultSeq = event.seq
  }

  /**
   * Record the turn's changes inside the turn, before `turn/end` commits.
   * @param turn - the stopping turn.
   * @returns after the event is appended or the attempt failed.
   */
  stopping(turn: number): Promise<void> {
    const state = this.state
    if (turn !== state.turn) return Promise.resolve()
    return this.enqueue(signal => this.record(state, signal))
  }

  /**
   * Record after `turn/end` unless a record was already attempted after the turn's last tool result.
   * @param turn - the turn number from `turn/end`.
   */
  end(turn: number): void {
    const state = this.state
    if (turn !== state.turn) return
    this.open = false
    if (state.attemptedAfterSeq >= state.lastToolResultSeq) return
    void this.enqueue(signal => this.record(state, signal))
  }

  /** Resolves once every queued snapshot, capture, and record has settled. */
  settled(): Promise<void> {
    return this.chain
  }

  /**
   * The summary announced by one `workspace/changes` event of this Session.
   * @param seq - the event's sequence number.
   * @returns the summary, or undefined for a sequence neither this recorder nor an earlier one announced, or once disposed.
   */
  async summary(seq: number): Promise<WorkspaceChangesSummary | undefined> {
    const records = await this.records
    return this.lifetime.signal.aborted ? undefined : records.get(seq)?.summary
  }

  /**
   * Compare one listed file's contents at turn start and turn end.
   * @param seq - the announcing event's sequence number.
   * @param index - the file's index in the summary's `files`.
   * @param signal - cancels the reads.
   * @returns the comparison, or undefined for an unknown sequence or index, or once disposed.
   * @throws when a read fails while the recorder lives.
   */
  async diff(seq: number, index: number, signal: AbortSignal): Promise<WorkspaceFileDiff | undefined> {
    const record = (await this.records).get(seq)
    if (record === undefined) return undefined
    try {
      return await diffRecord(record, index, this.env, AbortSignal.any([signal, this.lifetime.signal]))
    } catch (error: unknown) {
      // Disposal removes the temporary directory under a running read; the Session is gone either way.
      if (this.lifetime.signal.aborted) return undefined
      throw error
    }
  }

  /**
   * Restore the files the announced turn and every later turn changed, after queued recording work settles.
   * @param seq - the announcing event's sequence number.
   * @param force - restore over files that changed after the last of those turns.
   * @param signal - cancels the checks before anything is written.
   * @returns the outcome, `busy` while a turn runs, or undefined for a sequence no recorder announced.
   * @throws when a check, a read, or a write fails.
   */
  async restore(seq: number, force: boolean, signal: AbortSignal): Promise<WorkspaceRestoreResult | undefined> {
    const records = await this.records
    const record = records.get(seq)
    if (record === undefined) return undefined
    if (this.open) return { status: 'busy' }
    const run = this.chain.then(() => restoreRecords(records.from(record.summary.turn), force, this.env, signal))
    this.chain = run.then(() => undefined, () => undefined)
    return run
  }

  /**
   * Abort queued work and forget every record. Without a store root the temporary directory is removed; a store
   * directory stays for the next recorder and the service's reads.
   * @returns once queued work settled and the temporary directory is gone.
   */
  async dispose(): Promise<void> {
    this.lifetime.abort()
    ;(await this.records).clear()
    await this.chain
    if (this.scratch !== undefined && this.env.storeRoot === undefined) await rm(await this.scratch, { recursive: true, force: true })
  }

  private enqueue(task: (signal: AbortSignal) => Promise<void>): Promise<void> {
    const run = this.chain.then(async () => {
      if (this.lifetime.signal.aborted) return
      try {
        await task(this.lifetime.signal)
      } catch (error: unknown) {
        this.warnUnlessDisposed(error)
      }
    })
    this.chain = run
    return run
  }

  /** A failure after disposal is expected cancellation and stays silent. */
  private warnUnlessDisposed(error: unknown): void {
    if (!this.lifetime.signal.aborted) this.env.warn(`workspace-changes: ${String(error)}`)
  }

  /** This Session's store directory, or its temporary directory without a store root, created on first use. */
  private scratchDir(): Promise<string> {
    const { storeRoot } = this.env
    this.scratch ??= storeRoot === undefined
      ? mkdtemp(join(this.env.tempRoot, 'dsh-workspace-changes-'))
      : mkdir(sessionStoreDir(storeRoot, this.session.id), { recursive: true }).then(() => sessionStoreDir(storeRoot, this.session.id))
    return this.scratch
  }

  /** The repository enclosing one Session directory, located once per directory; null keeps retrying each turn. */
  private async locate(cwd: string, signal: AbortSignal): Promise<Repository | null> {
    const located = this.repositories.get(cwd)
    if (located !== undefined) return located
    const git = await this.env.git
    if (git === null) return null
    const workspace = await locateGitWorkspace(git, cwd, () => this.scratchDir(), signal)
    if (workspace === null) return null
    const repository = { git, workspace }
    this.repositories.set(cwd, repository)
    return repository
  }

  private async snapshot(repository: Repository, signal: AbortSignal): Promise<string | null> {
    const tree = await snapshotTree(repository.git, repository.workspace, signal)
    if (tree === null) this.env.warn('workspace-changes: cannot apply snapshot policy for Git filters, summarizing file-tool edits only')
    return tree
  }

  private async record(state: TurnState, signal: AbortSignal): Promise<void> {
    const { paths, baseline: before } = state
    if (paths === undefined || before === 'failed' || state.lastToolResultSeq < 0) return
    const records = await this.records
    state.attemptedAfterSeq = state.lastToolResultSeq
    const after = before && await this.snapshot(before, signal)
    const baseline = after === null ? null : before
    // Without a snapshot the working directory itself bounds the workspace.
    const root = baseline?.workspace.root ?? paths.cwd
    const listed = new Map<string, Listed>()
    let snapshot: WorkspaceChangesSummary['snapshot']
    if (baseline !== null && after !== null) {
      snapshot = { before: baseline.tree, after }
      const { workspace } = baseline
      for (const entry of await diffTrees(baseline.git, workspace, baseline.tree, after, signal)) {
        const absolute = resolve(root, entry.path)
        listed.set(absolute, {
          file: changedFile(paths, root, absolute, entry),
          sources: {
            ...entry.binary ? { refusal: 'binary' as const } : {},
            before: { kind: 'snapshot', workspace, tree: baseline.tree, path: entry.oldPath ?? entry.path },
            after: { kind: 'snapshot', workspace, tree: after, path: entry.path },
          },
        })
      }
    }
    // Captured paths the snapshots do not cover are compared from their copies.
    const captured = [...state.captures.keys()].filter(absolute => !listed.has(absolute))
    const workTreePath = (absolute: string): string => toPosix(relative(root, absolute))
    let inWorkspace = captured.filter(absolute => isInside(root, absolute))
    if (baseline !== null && inWorkspace.length > 0) {
      // Nested repositories and submodules are gitlinks: their contents never enter the summary.
      const gitlinks = await gitlinkPaths(baseline.git, baseline.workspace, signal)
      inWorkspace = inWorkspace.filter(absolute => ![...gitlinks].some(link => isInside(resolve(root, link), absolute)))
    }
    // A snapshot covers every workspace file except the ignored ones; without one, every file-tool edit counts.
    const uncoveredInWorkspace = baseline === null
      ? new Set(inWorkspace.map(workTreePath))
      : await ignoredPaths(baseline.git, baseline.workspace, inWorkspace.map(workTreePath), signal)
    for (const absolute of captured) {
      // Outside the workspace, scratch files under a temporary root stay out.
      const uncovered = isInside(root, absolute)
        ? uncoveredInWorkspace.has(workTreePath(absolute))
        : !isTemporaryPath(absolute, paths.temporaryRoots)
      if (!uncovered) continue
      const before = state.captures.get(absolute) as Capture
      const after = await captureFile(absolute, join(await this.scratchDir(), 'captures'), this.env.maxFileBytes)
      if (after === undefined || sameCapture(before, after)) continue
      listed.set(absolute, await this.compared(paths, root, absolute, before, after))
    }
    const sorted = [...listed.values()].sort((a, b) => compareDisplay(a.file, b.file))
    // An empty list after an earlier in-turn record supersedes that record.
    if (sorted.length === 0 && state.recordedAfterSeq < 0) return
    const event = this.session.append('workspace/changes', { turn: state.turn })
    const kept = sorted.slice(0, this.env.maxFiles)
    state.recordedAfterSeq = event.seq
    await records.put(event.seq, {
      summary: {
        turn: state.turn,
        cwd: state.cwd,
        files: kept.map(entry => entry.file),
        total: sorted.length,
        added: sorted.reduce((sum, entry) => sum + entry.file.added, 0),
        deleted: sorted.reduce((sum, entry) => sum + entry.file.deleted, 0),
        ...snapshot === undefined ? {} : { snapshot },
      },
      sources: kept.map(entry => entry.sources),
    })
  }

  /**
   * The listing of a captured pair: an oversized side lists the file without
   * counts and refuses its comparison, a binary side likewise, and two text
   * sides carry the counts of their line comparison.
   */
  private async compared(paths: Paths, root: string, absolute: string, before: Capture, after: Capture): Promise<Listed> {
    const list = (counts: Counts, sources: FileSources): Listed => ({ file: changedFile(paths, root, absolute, counts), sources })
    if (before.kind === 'oversized' || after.kind === 'oversized') {
      return list({ added: 0, deleted: 0, binary: false, oversized: true }, { refusal: 'oversized', before: stored(before), after: stored(after) })
    }
    if (isBinary(before) || isBinary(after)) return list({ added: 0, deleted: 0, binary: true }, { refusal: 'binary', before, after })
    const text = async (side: Capture): Promise<string | null> => side.kind === 'file' ? readFile(side.file, 'utf8') : null
    const { added, deleted } = compareText(await text(before), await text(after), this.env.diffTimeoutMs)
    return list({ added, deleted, binary: false }, { before, after })
  }
}

/** A captured side as a content source, or null when it was too large to store. */
function stored(capture: Capture): FileSources['before'] | null {
  return capture.kind === 'oversized' ? null : capture
}

/** Whether a captured side holds binary content. */
function isBinary(capture: Capture): boolean {
  return capture.kind === 'file' && capture.binary
}

interface Counts { added: number; deleted: number; binary: boolean; oversized?: boolean }

function changedFile({ cwd, home }: Paths, root: string, absolute: string, counts: Counts): WorkspaceChangedFile {
  return {
    path: durablePathOf(absolute, cwd),
    display: displayPathOf(absolute, cwd, root, home),
    added: counts.added,
    deleted: counts.deleted,
    ...counts.binary ? { binary: true as const } : {},
    ...counts.oversized === true ? { oversized: true as const } : {},
  }
}
