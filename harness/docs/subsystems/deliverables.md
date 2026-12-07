# Deliverables

English | [中文](deliverables.zh.md)

What a turn hands to the user, owned by the [deliverables package group](../../packages/deliverables/README.md): the files the model declared through the `present` tool, recorded in a log-only Session event, and the files the turn changed, summarized from git working-tree snapshots taken at turn start and turn end plus whole-file captures around each file-tool edit for the paths git does not cover, announced by a log-only event and served by a Host service together with each listed file's turn-start and turn-end comparison while the Session lives or, with a store directory, across restarts until pruned; the same service restores a turn's files. Only clients read them; the Web [deliverables plugin](../../packages/client/ui-deliverables/README.md) renders both at the end of the turn. Tool behavior, snapshot mechanics, and configuration are on the package READMEs for [`tool-present`](../../packages/deliverables/tool-present/README.md) and [`workspace-changes`](../../packages/deliverables/workspace-changes/README.md).

Sources: [`packages/deliverables/tool-present/src/types.ts`](../../packages/deliverables/tool-present/src/types.ts), [`packages/deliverables/workspace-changes/src/types.ts`](../../packages/deliverables/workspace-changes/src/types.ts)

Patch calls use the same summary and comparison APIs. For paths outside Git coverage, a move contributes a deleted source and an added destination; a stopped commit contributes only actual net file changes. The [capture rules](../../packages/deliverables/workspace-changes/README.md#use-this-package) define path selection and observation behavior.

## `PresentedFile` — one declared delivery

```ts type-equiv
/** A declared filesystem file whose current contents remain at its source path. */
interface PresentedFile {
  /** Original absolute path or path relative to the Session working directory. */
  path: string
  /** Optional description supplied by the model. */
  description?: string
}
```

## `WorkspaceChangedFile` — one changed file

```ts type-equiv
/** One file changed during a turn, with line counts from git or from the whole-file captures around its file-tool edits. */
interface WorkspaceChangedFile {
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
```

## `WorkspaceChangesSummary` — one turn's change summary

```ts type-equiv
/** Files changed during one top-level turn, kept on the Host while its Session lives or, with a `storeRoot`, until pruned. */
interface WorkspaceChangesSummary {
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
```

## `WorkspaceDiffHunk` — one unified-diff hunk

```ts type-equiv
/** One unified-diff hunk with three context lines; every line keeps its `+`, `-`, or space prefix. */
interface WorkspaceDiffHunk {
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
```

## `WorkspaceFileDiff` — one file's comparison

```ts type-equiv
/** The comparison of one listed file's turn-start and turn-end contents, computed when asked for. */
type WorkspaceFileDiff =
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
```

## `WorkspaceRestoreConflict` — a file in the way of a restore

```ts type-equiv
/** Why one listed file stands in the way of a restoration that was not forced. */
interface WorkspaceRestoreConflict {
  /** The file's `display` path. */
  display: string
  /**
   * `changed` when the file no longer holds what the last restored turn left there, so restoring would discard a
   * later change; `unverifiable` when that turn's content was not stored, so the current content cannot be checked.
   */
  reason: 'changed' | 'unverifiable'
}
```

## `WorkspaceRestoreResult` — the outcome of a restore

```ts type-equiv
/** The outcome of restoring the files one turn and every later turn changed to their content before that turn. */
type WorkspaceRestoreResult =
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
```

## `WorkspaceChanges` — the Host service serving summaries and comparisons

```ts type-equiv
/**
 * Serves the summaries and file comparisons the recorder keeps, and restores the files they list. Without a
 * `storeRoot` they live while their Session does; with one they are read back from it after disposal and restarts.
 */
interface WorkspaceChanges {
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
```

## Durable events and the served summary

`tool-present` declaration-merges `deliverables/presented: { turn; callId; files: PresentedFile[] }` into `SessionEventMap`, appended once per successful final `present` result. `workspace-changes` merges `workspace/changes: { turn }`, appended when a top-level turn stops; the summary that event announced is not in the log but is returned by `workspaceChanges.summary(sessionId, seq)` for the event's sequence until the Session is disposed or, with a store directory, until pruned; without one, a conversation reopened after a Host restart has no changed-files card for its earlier turns. `workspaceChanges.diff(sessionId, seq, index, signal)` compares one listed file on the same terms, and `workspaceChanges.restore(sessionId, seq, { force }, signal)` restores the files that turn and later turns changed; a restore appends no event. A later event for the same turn replaces the earlier one, so a client keeps only the latest. The generated [persistence catalog](../persistence-catalog.md#deliverablespresented--log-only) records both declaration sites. Neither event reaches the model.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxworkspacechanges--workspacechanges"></a>

### `ctx.workspaceChanges` — `WorkspaceChanges`

Serves the summaries and file comparisons the recorder keeps, and restores the files they list. Without a `storeRoot` they live while their Session does; with one they are read back from it after disposal and restarts.

```ts cordis-catalog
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
```

Types: [SessionId](core.md)

Source: [`packages/deliverables/workspace-changes/src/types.ts`](../../packages/deliverables/workspace-changes/src/types.ts)
<!-- END GENERATED cordis-surface -->
