/** Per-turn workspace change summaries, the Session event announcing them, and the Host service serving them with their comparisons. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** One file changed during a turn, with line counts from git or from the whole-file captures around its file-tool edits. */
export interface WorkspaceChangedFile {
  /** Path relative to the Session working directory, or an absolute Host path outside it. */
  path: string
  /**
   * Sort key and label: the relative path inside the working directory, a
   * `../` path for repository files above it, a `~` path under the home
   * directory, otherwise the absolute path. Always slash-separated.
   */
  display: string
  /** Lines added; zero for a binary or oversized file. */
  added: number
  /** Lines deleted; zero for a binary or oversized file. */
  deleted: number
  /** Present when git reported the file as binary, or when a captured side holds a NUL byte. */
  binary?: true
  /** Present when a captured side exceeded the plugin's `maxFileBytes`; the file is listed without counts or comparison. */
  oversized?: true
}

/** Files changed during one top-level turn, kept on the Host while its Session lives or, with a `storeRoot`, until pruned. */
export interface WorkspaceChangesSummary {
  /** The turn whose file changes this summary describes. */
  turn: number
  /** The Session working directory `path` values are relative to, as it stood when the turn started. */
  cwd: string
  /** Changed files in `display` order, capped at the plugin's `maxFiles`. */
  files: WorkspaceChangedFile[]
  /** Complete changed-file count, including files omitted by the cap. */
  total: number
  /** Lines added over every changed file, including files omitted by the cap. */
  added: number
  /** Lines deleted over every changed file, including files omitted by the cap. */
  deleted: number
  /** Git tree ids of the turn-start and turn-end snapshots; absent when no snapshot was taken. */
  snapshot?: { before: string; after: string }
}

/** One unified-diff hunk with three context lines; every line keeps its `+`, `-`, or space prefix. */
export interface WorkspaceDiffHunk {
  /** First line of the hunk in the turn-start content, 1-based; a side without lines starts at 1 with zero lines. */
  oldStart: number
  /** Lines of the hunk taken from the turn-start content. */
  oldLines: number
  /** First line of the hunk in the turn-end content, 1-based; a side without lines starts at 1 with zero lines. */
  newStart: number
  /** Lines of the hunk taken from the turn-end content. */
  newLines: number
  /** Hunk body in order, each line prefixed with `+`, `-`, or a space. */
  lines: string[]
}

/** The comparison of one listed file's turn-start and turn-end contents, computed when asked for. */
export type WorkspaceFileDiff =
  | {
    kind: 'text'
    /** The listed file's `path`. */
    path: string
    /** The listed file's `display`. */
    display: string
    /** Whether the file existed at turn start. */
    before: boolean
    /** Whether the file existed at turn end. */
    after: boolean
    /** Hunks in file order; empty when both sides hold the same lines. */
    hunks: WorkspaceDiffHunk[]
    /** True when the line comparison exceeded the plugin's `diffTimeoutMs` and every line is shown as replaced. */
    coarse: boolean
  }
  /** A side git reported as binary or that holds a NUL byte; no lines are served. */
  | { kind: 'binary'; path: string; display: string }
  /** A side larger than the plugin's `maxFileBytes`; no lines are served. */
  | { kind: 'oversized'; path: string; display: string }

/** Why one listed file stands in the way of a restoration that was not forced. */
export interface WorkspaceRestoreConflict {
  /** The file's `display` path. */
  display: string
  /**
   * `changed` when the file no longer holds what the last restored turn left there, so restoring would discard a
   * later change; `unverifiable` when that turn's content was not stored, so the current content cannot be checked.
   */
  reason: 'changed' | 'unverifiable'
}

/** The outcome of restoring the files one turn and every later turn changed to their content before that turn. */
export type WorkspaceRestoreResult =
  /** Every restorable file now holds its content from before the turn. */
  | {
    status: 'restored'
    /** Display paths written back with their earlier content. */
    restored: string[]
    /** Display paths that did not exist before the turn and were removed. */
    removed: string[]
    /** Display paths whose earlier content was too large to store, left as they are. */
    unavailable: string[]
    /** Changed files the summaries omitted beyond their file cap, which cannot be restored. */
    omitted: number
  }
  /** Nothing was written: these files changed after the turns or cannot be checked; repeat with `force` to restore anyway. */
  | { status: 'conflict'; conflicts: WorkspaceRestoreConflict[] }
  /** Nothing was written: the Session is running a turn. */
  | { status: 'busy' }

/**
 * Serves the summaries and file comparisons the recorder keeps, and restores the files they list. Without a
 * `storeRoot` they live while their Session does; with one they are read back from it after disposal and restarts.
 */
export interface WorkspaceChanges {
  /**
   * The summary announced by one `workspace/changes` event.
   * @param sessionId - the Session that appended the event.
   * @param seq - the event's sequence number.
   * @returns the summary, or undefined when it is no longer kept or this Host never recorded it.
   */
  summary(sessionId: SessionId, seq: number): Promise<WorkspaceChangesSummary | undefined>
  /**
   * Compare one listed file's contents at turn start and turn end.
   * @param sessionId - the Session that appended the event.
   * @param seq - the event's sequence number.
   * @param index - the file's index in the summary's `files`.
   * @param signal - cancels the reads.
   * @returns the comparison, or undefined when the summary is no longer kept, this Host never recorded it, or no file has that index.
   * @throws when a snapshot read fails.
   */
  diff(sessionId: SessionId, seq: number, index: number, signal: AbortSignal): Promise<WorkspaceFileDiff | undefined>
  /**
   * Restore every file the announced turn and the Session's later turns changed to its content from before that
   * turn. A file the turns created is removed, through the system trash when the Host provides one. Unless `force`
   * is set, nothing is written while any file differs from what the last of those turns left there.
   * @param sessionId - the Session that appended the event.
   * @param seq - the announcing event's sequence number.
   * @param options - `force` restores over files that changed afterwards.
   * @param signal - cancels the reads before anything is written.
   * @returns the outcome, or undefined when the summary is no longer kept or this Host never recorded it.
   * @throws when reading a stored side or writing a file fails; files written before the failure stay restored.
   */
  restore(sessionId: SessionId, seq: number, options: { force: boolean }, signal: AbortSignal): Promise<WorkspaceRestoreResult | undefined>
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * A completed top-level turn's changed files were summarized; the summary itself stays on the
     * Host and is served by `workspaceChanges.summary` for the event's sequence while the Session
     * lives or, with a `storeRoot`, until pruned. The latest event for one turn replaces earlier ones.
     */
    'workspace/changes': { turn: number }
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Per-turn changed-file summaries and comparisons of live Sessions. */
    workspaceChanges: WorkspaceChanges
  }
}
