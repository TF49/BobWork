/** Retention of persisted Session store directories: an age limit first, then a total size limit, oldest first. */
import { lstat, readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { RECORDS_FILE } from './records.ts'

/** Limits one pruning pass applies. */
export interface RetentionLimits {
  /** Milliseconds since its last record after which a store directory is removed. */
  maxAgeMs: number
  /** Bytes all store directories may hold together; the oldest are removed until they fit. */
  maxBytes: number
  /** Store directory names of live Sessions, which are never removed. */
  keep: ReadonlySet<string>
  /** Current time in milliseconds since the epoch. */
  now: number
}

/** Bytes a directory tree holds, without following symbolic links. */
async function treeBytes(path: string): Promise<number> {
  const info = await lstat(path)
  if (!info.isDirectory()) return info.size
  let total = 0
  for (const entry of await readdir(path)) total += await treeBytes(join(path, entry))
  return total
}

/** Milliseconds since the epoch of a store directory's last record, or of the directory when it holds none. */
async function lastRecorded(directory: string): Promise<number> {
  // A directory without readable records is dated by its own modification time.
  const records = await stat(join(directory, RECORDS_FILE)).catch(() => undefined)
  return (records ?? await stat(directory)).mtimeMs
}

/**
 * Remove store directories older than the age limit, then the oldest remaining ones until the rest fit the size
 * limit. Directories of live Sessions stay, even when the rest still exceed the size limit.
 * @param storeRoot - directory holding every Session's store directory; a missing one has nothing to prune.
 * @param limits - age and size limits, live directories, and the current time.
 * @returns the names of the removed directories.
 * @throws when the root or a directory cannot be read or removed.
 */
export async function pruneStore(storeRoot: string, limits: RetentionLimits): Promise<string[]> {
  let names: string[]
  try {
    names = (await readdir(storeRoot, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name)
  } catch (error: unknown) {
    if ((error as { code?: unknown }).code !== 'ENOENT') throw error
    return []
  }
  const removed: string[] = []
  const remaining: Array<{ name: string; recorded: number; bytes: number }> = []
  for (const name of names) {
    const directory = join(storeRoot, name)
    const recorded = await lastRecorded(directory)
    if (!limits.keep.has(name) && limits.now - recorded > limits.maxAgeMs) {
      await rm(directory, { recursive: true, force: true })
      removed.push(name)
    } else {
      remaining.push({ name, recorded, bytes: await treeBytes(directory) })
    }
  }
  let total = remaining.reduce((sum, entry) => sum + entry.bytes, 0)
  for (const entry of remaining.sort((a, b) => a.recorded - b.recorded)) {
    if (total <= limits.maxBytes) break
    if (limits.keep.has(entry.name)) continue
    await rm(join(storeRoot, entry.name), { recursive: true, force: true })
    removed.push(entry.name)
    total -= entry.bytes
  }
  return removed
}
