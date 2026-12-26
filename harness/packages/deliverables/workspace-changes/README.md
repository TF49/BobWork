---
description: "Summarize each top-level turn's changed files from git working-tree snapshots and whole-file captures around file-tool edits, announce them with a workspace/changes Session event, serve the summary and per-file comparisons, optionally persisted across restarts, and restore a turn's files; configuration, repository requirement, coverage, and restore rules."
kind: "package-reference"
---

# @deepseek-ai/dsh-workspace-changes

English | [中文](README.zh.md)

## Summary

This plugin summarizes which files each top-level turn changed, with line counts, serves each file's turn-start and turn-end comparison, and restores a turn's files. Git snapshots of the working tree at turn start and turn end are diffed; every file a file tool edits is copied before its first edit and at turn end, covering files git does not. Without git, only file-tool edits are listed. A `workspace/changes` event names the turn; records stay on the Host while the Session lives, or across restarts with `storeRoot`. The Web changed-files card renders them and offers the restore.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The shipped Web bundle mounts this plugin. Mount it in any composition with the `subprocess` capability and a git executable on the Host:

```yaml
- name: '@deepseek-ai/dsh-workspace-changes'
  config:
    maxFiles: 500
    storeRoot: !!js dshPath('data', 'workspace-changes')
```

| Field | Default | Meaning |
|---|---|---|
| `timeoutMs` | `3000` | Milliseconds one git command may run before the turn's record is abandoned |
| `outputMaxBytes` | `8388608` | Bytes of git output retained per command; a larger diff listing abandons the record |
| `maxFiles` | `500` | Maximum files carried by one summary; `total` still reports the complete count |
| `maxFileBytes` | `2097152` | Bytes a file may hold to be captured around a file-tool edit or read from a snapshot for its comparison; a larger file gets no comparison, and one captured around a file-tool edit is also listed without counts |
| `diffTimeoutMs` | `100` | Milliseconds a line comparison may run before it degrades to whole-file replacement |
| `storeRoot` | none | Directory that keeps each Session's records, copies, and snapshot objects across disposal and Host restarts; without it they live in a temporary directory that Session disposal removes |
| `retentionDays` | `7` | Days after its last record that a Session's directory under `storeRoot` is removed |
| `maxStoreBytes` | `1073741824` | Bytes all directories under `storeRoot` may hold together; the oldest are removed until they fit |
| `pruneIntervalMs` | `21600000` | Milliseconds between removal passes under `storeRoot`; one pass also runs at load |

This plugin requires the `subprocess` and `fs` services. Every Session with a working directory and no subagent origin is recorded; subagent Sessions are not. Snapshots are written through a private index into a temporary object directory owned by the Session, with the repository's own object store attached as a read-only alternate; the repository's index, objects, work tree, and refs stay untouched, and the user's earlier uncommitted changes never enter a summary. Session disposal removes the directory unless `storeRoot` is set. Nested repositories and submodules inside the working directory are recorded as gitlinks, so their internal changes do not appear. A working directory outside any git repository takes no snapshots. Without git — or, on macOS, with only the developer-tools stub at `/usr/bin/git` — no repository is located either, and the plugin logs that once. Either way the summary lists the file-tool edits alone, as described next, with the working directory as the workspace; shell edits are absent.

After a `write`, `edit`, or mutating `str_replace_editor` call resolves its target and obtains its mutation guard, the recorder copies that exact file before the mutation into the Session's temporary directory, once per path per turn, and copies it again at turn end; the copies are named by the SHA-1 of their bytes, so identical content is stored once. This needs no git. Repository discovery and display paths follow the working directory the turn started in; file captures follow the operation's resolved target even after the Session changes directories. Paths the snapshots cover keep their git counts; the copies serve the other paths — files matching an ignore pattern, files outside the repository, and every file-tool edit when there is no snapshot — with counts from a line comparison of the two copies, so repeated edits to one file count once and a shell edit after a file-tool edit is included. A path whose content is unchanged at turn end is not listed. A copy larger than `maxFileBytes` is not stored: the file is listed with `oversized` and no counts, and a path whose both sides are that large is listed too, since unread content is never known to be unchanged. A path whose only difference is a missing final newline compares as unchanged, while git still counts that line. Files under `/tmp` or the platform temporary directory are excluded unless they lie inside the repository. Changes made only through shell commands outside the snapshot coverage are not recorded.

The recorder follows each Host move of the Session's directory: a turn that starts after a Session entered a worktree is snapshotted in that checkout and lists paths relative to it, and a turn already open keeps the directory it started in. Each file carries a durable `path` — relative to the working directory inside it, absolute elsewhere — and a `display` path used for ordering and labels: the relative path, a `../` path for repository files above the working directory, a `~` path under the home directory, otherwise the absolute path. Files sort by `display` in code-unit order, which lists parent and absolute paths before the working directory's own files. The `workspace/changes` event carries only the turn number; `ctx.workspaceChanges.summary(sessionId, seq)` resolves to the summary the event with that sequence announced, or undefined once the Session is disposed without `storeRoot`, once its directory was removed, or when this Host never recorded it. `ctx.workspaceChanges.diff(sessionId, seq, index, signal)` compares the listed file at that index: hunks with three context lines from the two snapshot trees or the two copies, `binary` for a side git reported as binary or that holds a NUL byte, `oversized` for a side larger than `maxFileBytes`. A line comparison that runs longer than `diffTimeoutMs` degrades to one hunk replacing every line, marked `coarse`. Without `storeRoot`, a conversation reopened after a Host restart therefore has no card, and no comparison, for its earlier turns. With it, each Session's directory under `storeRoot` is named by a digest of the Session id and holds `records.json`, every summary with its listed files' content sources, beside the copies and snapshot objects; after disposal or a restart, summaries, comparisons, and restores read them from there.

The intent listeners capture every add, update, delete, and move target of `apply_patch` after policy admission and before provider mutation; a move captures both ends. Review compares each path against its first baseline and lists net changes, including the completed effects of a stopped patch. Calls bound to a non-local tool environment are not captured, because they change that environment's files rather than the Session directory.

`ctx.workspaceChanges.restore(sessionId, seq, { force }, signal)` restores every file the announced turn and the Session's later turns listed to its content before that turn, from the latest record of each turn. It resolves to `busy` without writing while the Session runs a turn. Unless `force` is set, it first checks that each file still holds what the last of those turns left there, by the SHA-1 of a copy or `hash-object` against the snapshot blob, and resolves to `conflict` with the differing display paths without writing; a file whose last content was too large to store is `unverifiable`. Then a copy is written back, a snapshot side is checked out of its tree through a private index into the Session's directory and copied over, and a file that did not exist before is removed through the optional `fsTrash` service, which the Desktop Host provides as the system trash, or deleted without one. A rename restores the old path and removes the new one. The `restored` result lists the restored and removed display paths, the `unavailable` paths whose earlier content was too large to store, and the count of files omitted beyond `maxFiles`. A restore appends no Session event.

With `storeRoot`, a pass at load and every `pruneIntervalMs` removes each directory whose last record is older than `retentionDays`, then the oldest until all fit `maxStoreBytes`; directories of live Sessions stay.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

One `TurnRecorder` per Session serializes its git work. `turn/start` queues the baseline: `rev-parse` locates the repository once per Session and the Session's temporary object directory is created, then `add --all --ignore-errors` into a temporary index seeded from the repository's index and `write-tree` produce the tree id; an unreadable file is skipped and reported through git's exit code 1, which the snapshot accepts. Each turn holds its own state object, so a record still running for an interrupted turn keeps that turn's files when the next turn starts. Every command runs with `GIT_OBJECT_DIRECTORY` pointing at the temporary directory and `GIT_ALTERNATE_OBJECT_DIRECTORIES` at the repository's objects, so committed content is read from the repository and new objects never land there. Every `tools/pre-execute` waits for that queue before a tool runs, so no mutation can precede its baseline; the filesystem's `fs/write-intent`, `fs/edit-intent`, and `fs/delete-intent` waterfalls delegate the guard decision, then queue and await the capture of the resolved target before mutation, and `tool/result` events only mark that the turn has results to record. `agent/turn-stopping` records inside the turn: a second snapshot, `diff-tree -r -M --numstat` between the two trees, `check-ignore` for captured paths inside the work tree, a second copy and line comparison of each uncovered path, the appended event, and the summary kept under the event's sequence beside each listed file's two content sources, a path in a snapshot tree or a copy. A comparison is computed when asked for: `ls-tree -l` locates and sizes a snapshot side and `cat-file blob` reads it under `maxFileBytes`, copies are read from disk, and both sides go through the same line comparison with its timeout. `turn/end` records again only when tool results settled after the last record attempt, which covers aborted, failed, and steered turns without repeating a failed attempt; an empty list after an earlier record supersedes it. The repository's index is only read.

Git runs through the `subprocess` capability with a scrubbed environment, `GIT_CONFIG_COUNT=0` (ambient indexed configuration is excluded because the credential scrub removes its key entries), `GIT_TERMINAL_PROMPT=0`, `GIT_OPTIONAL_LOCKS=0`, the configured timeout, and bounded output. A failing step abandons that turn's record with a warning; the next turn starts afresh. Session disposal and plugin disposal abort queued work, forget the summaries, and, without `storeRoot`, remove the temporary directory. A restore waits for queued recording work, and `records.json` is replaced through a temporary file and a rename after each record.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Web deliverables](../../client/ui-deliverables/README.md) — the changed-files card that reads the served summary and opens its files.
- [Subprocess capability](../../subprocess/README.md) — the seam git runs through.
- [historical Turn changed-files card decision](../../../.agents/notes/archived/feature/2026-09-11-turn-changed-files-card.md) — snapshot design, coverage rules, the deferred shadow repository, and rejected alternatives.

<a id="model-experience"></a>
## Model Experience

None, as the recorder appends a log-only `workspace/changes` event that only clients read and registers nothing model-facing.

#### KV Cache effect

Nothing here enters a model request, so provider cache reuse is unaffected.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Without `storeRoot`, summaries, snapshot trees, and captured copies live only as long as their Session in this Host process; with it, they last `retentionDays` within `maxStoreBytes`. Earlier turns whose records are gone have no card and no comparison. This is the decided behavior: a card whose content the Host can no longer open is not shown.
- A restore is not announced to the model; the agent learns of it only when the user says so, and its later edits start from the restored files.
- A restore covers only listed files: files omitted beyond `maxFiles` and earlier content larger than `maxFileBytes` are reported and left as they are, and a file a shell command removed outside snapshot coverage is not listed. Shell `rm` never goes through `fsTrash`.
- Snapshot sides read committed content from the repository's object store; a history rewrite followed by garbage collection can make a persisted record unreadable.
- Git can still write `sharedindex.*` in the repository when `core.splitIndex` is enabled. Snapshot commands override `core.hooksPath` and set `core.fsmonitor=false`. Git 2.35.1 and earlier interpret this boolean as a hook path.
- Snapshots disable filter drivers configured in the repository or worktree, including through included files. Drivers configured only at system or user level still run. For a name configured at both levels, the repository restriction wins. Git can read a different configuration if it changes during a snapshot.
- After staging changes and deletions, the recorder reapplies `git add --renormalize` in the private index only to paths assigned a disabled driver. This prevents reuse of previously filtered blobs. A disabled Git LFS driver can increase temporary storage to the full file size. If filter discovery or refresh fails, the recorder warns and summarizes only file-tool edits.
- Git 2.13 or later is required for `rev-parse --absolute-git-dir`. Git versions before 2.26 lack `--show-scope` and use only file-tool edits for repositories with local filter settings or `extensions.worktreeConfig`. An unsupported repository format or another Git failure abandons the turn with a warning.
- The first snapshot of a Session writes every untracked, non-ignored file of the work tree into the Session's temporary directory; a repository without a `.gitignore` that carries large build outputs costs that much temporary space until the Session is disposed.
- Edits the user makes during a turn are attributed to that turn.
- A working directory outside any git repository lists file-tool edits only, so shell edits are missing from its card; a shadow repository under the Harness home is deferred until its exclude rules can replace a missing `.gitignore` reliably.
- Outside snapshot coverage only paths a file tool names are captured: a file only a shell command changes there is absent, and a file both changed before its first file-tool call is compared from that call onward.
- Every file-tool edit copies its whole file once per turn, up to `maxFileBytes`, even for paths the snapshots also cover; the copies go with the Session's directory.
- A comparison serves the listed file's complete text to the client, including ignored files, repository files above the working directory, and files outside the workspace; the summary route serves only paths, counts, and the directory the turn started in. A deployment that must keep such content on the Host composes this plugin out.
- A comparison that degrades to whole-file replacement carries every line of both sides, up to twice `maxFileBytes`.
- Windows paths keep native separators in `path`; `display` is always slash-separated.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
