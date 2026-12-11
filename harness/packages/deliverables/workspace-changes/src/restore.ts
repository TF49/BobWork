/**
 * Restore the files a turn and every later turn changed to their content from before that turn: first check that
 * each file still holds what the last of those turns left there, then write each earlier side back or remove the
 * files the turns created.
 */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, lstat, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { checkoutInto, hashWorkTreeFile, readTreeInto, treeBlob, type GitRunner, type GitWorkspace } from './git.ts'
import { requireGit, type ContentSource, type ReadEnvironment, type TurnRecord } from './records.ts'
import type { WorkspaceRestoreConflict, WorkspaceRestoreResult } from './types.ts'

/** Facts a restoration reads stored sides and removes created files with. */
export interface RestoreEnvironment extends Pick<ReadEnvironment, 'git'> {
  /**
   * Remove a file the turns created, into the system trash when the Host has one.
   * @param path - absolute path of an existing file.
   */
  remove: (path: string) => Promise<void>
}

/** One path the turns changed, with its content before the first of them and after the last. */
interface Location {
  display: string
  absolute: string
  before: ContentSource | null
  after: ContentSource | null
}

/**
 * Every path the records changed. A snapshot entry contributes its path at each side, so a rename restores the old
 * path and removes the new one; a captured file contributes its listed path.
 */
function locationsOf(records: readonly TurnRecord[]): { locations: Location[]; omitted: number } {
  const locations = new Map<string, Location>()
  let omitted = 0
  const visit = (absolute: string, display: string, before: ContentSource | null, after: ContentSource | null): void => {
    const known = locations.get(absolute)
    if (known === undefined) locations.set(absolute, { display, absolute, before, after })
    else known.after = after
  }
  for (const { summary, sources } of records) {
    omitted += summary.total - summary.files.length
    summary.files.forEach((file, index) => {
      const { before, after } = sources[index] as TurnRecord['sources'][number]
      if (before?.kind === 'snapshot' && after?.kind === 'snapshot') {
        for (const path of new Set([before.path, after.path])) {
          const display = path === after.path ? file.display : path
          visit(resolve(after.workspace.root, path), display, { ...before, path }, { ...after, path })
        }
        return
      }
      visit(isAbsolute(file.path) ? file.path : resolve(summary.cwd, file.path), file.display, before, after)
    })
  }
  return { locations: [...locations.values()], omitted }
}

/** What a path holds now, without following a final symbolic link. */
async function presence(absolute: string): Promise<'absent' | 'file' | 'other'> {
  try {
    return (await lstat(absolute)).isFile() ? 'file' : 'other'
  } catch (error: unknown) {
    if ((error as { code?: unknown }).code !== 'ENOENT') throw error
    return 'absent'
  }
}

/** SHA-1 of a file's bytes, the name a captured copy is stored under. */
async function digest(absolute: string): Promise<string> {
  const hash = createHash('sha1')
  for await (const chunk of createReadStream(absolute)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

/** Whether a path still holds what the last turn left there. */
async function check(location: Location, env: RestoreEnvironment, signal: AbortSignal): Promise<WorkspaceRestoreConflict['reason'] | 'match'> {
  const { after, absolute } = location
  if (after === null) return 'unverifiable'
  const now = await presence(absolute)
  switch (after.kind) {
    case 'absent': return now === 'absent' ? 'match' : 'changed'
    case 'file': return now === 'file' && await digest(absolute) === basename(after.file) ? 'match' : 'changed'
    case 'snapshot': {
      const git = await requireGit(env)
      const blob = await treeBlob(git, after.workspace, after.tree, after.path, signal)
      if (blob === null || now !== 'file') return blob === null && now === 'absent' ? 'match' : 'changed'
      return await hashWorkTreeFile(git, after.workspace, after.path, signal) === blob.oid ? 'match' : 'changed'
    }
  }
}

/** Private indexes of the snapshot trees one restoration checks files out of, removed when it ends. */
class Checkouts {
  private readonly directories = new Map<string, Promise<string>>()

  constructor(private readonly git: GitRunner) {}

  /** A checked-out copy of one snapshot side, or null when its tree holds no file at the path. */
  async copy(source: Extract<ContentSource, { kind: 'snapshot' }>, signal: AbortSignal): Promise<string | null> {
    const { workspace, tree, path } = source
    if (await treeBlob(this.git, workspace, tree, path, signal) === null) return null
    const directory = await this.directory(workspace, tree, signal)
    return checkoutInto(this.git, workspace, join(directory, 'index'), join(directory, 'files'), path, signal)
  }

  async dispose(): Promise<void> {
    // A directory that failed to be created or loaded has already failed the restoration.
    const settled = await Promise.allSettled(this.directories.values())
    const created = settled.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
    await Promise.all(created.map(directory => rm(directory, { recursive: true, force: true })))
  }

  private directory(workspace: GitWorkspace, tree: string, signal: AbortSignal): Promise<string> {
    const key = `${workspace.scratch}\0${tree}`
    let directory = this.directories.get(key)
    if (directory === undefined) {
      directory = mkdtemp(join(workspace.scratch, 'restore-')).then(async (path) => {
        await readTreeInto(this.git, workspace, tree, join(path, 'index'), signal)
        return path
      })
      this.directories.set(key, directory)
    }
    return directory
  }
}

/** Write one path's earlier side back, or remove it when it did not exist. */
async function write(
  location: Location, env: RestoreEnvironment, checkouts: () => Promise<Checkouts>, signal: AbortSignal,
): Promise<'restored' | 'removed' | 'unavailable' | 'unchanged'> {
  const { before, absolute } = location
  if (before === null) return 'unavailable'
  let source: string | null
  switch (before.kind) {
    case 'absent': source = null; break
    case 'file': source = before.file; break
    case 'snapshot': source = await (await checkouts()).copy(before, signal); break
  }
  if (source === null) {
    if (await presence(absolute) === 'absent') return 'unchanged'
    await env.remove(absolute)
    return 'removed'
  }
  await mkdir(dirname(absolute), { recursive: true })
  await copyFile(source, absolute)
  return 'restored'
}

/**
 * Restore the paths the records changed to their content before the first record's turn.
 * @param records - the latest record of the turn to restore and of every later turn, in turn order.
 * @param force - restore over paths that changed after the last record, or whose last content was not stored.
 * @param env - git and the removal of created files.
 * @param signal - cancels the checks; once writing starts, every path is written.
 * @returns the outcome.
 * @throws when a check, a read, or a write fails; paths written before the failure stay restored.
 */
export async function restoreRecords(
  records: readonly TurnRecord[], force: boolean, env: RestoreEnvironment, signal: AbortSignal,
): Promise<WorkspaceRestoreResult> {
  const { locations, omitted } = locationsOf(records)
  if (!force) {
    const conflicts: WorkspaceRestoreConflict[] = []
    for (const location of locations) {
      const reason = await check(location, env, signal)
      if (reason !== 'match') conflicts.push({ display: location.display, reason })
    }
    if (conflicts.length > 0) return { status: 'conflict', conflicts }
  }
  signal.throwIfAborted()
  const result = { status: 'restored' as const, restored: [] as string[], removed: [] as string[], unavailable: [] as string[], omitted }
  let checkouts: Promise<Checkouts> | undefined
  const writing = AbortSignal.any([])
  try {
    for (const location of locations) {
      const outcome = await write(location, env, () => (checkouts ??= requireGit(env).then(git => new Checkouts(git))), writing)
      if (outcome !== 'unchanged') result[outcome].push(location.display)
    }
  } finally {
    if (checkouts !== undefined) await (await checkouts).dispose()
  }
  return result
}
