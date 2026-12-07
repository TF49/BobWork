/**
 * Reading delivered files for a check: each file's text with numbered lines, cut to the per-file and total byte
 * limits, or why it is left out.
 * @module dsh-bob-acceptance/files
 */
import { open, stat } from 'node:fs/promises'
import type { DeliveredFile } from './prompt.ts'

/** Byte limits of the delivered content of one request. */
export interface FileLimits {
  /** Most bytes read of one file. */
  readonly maxFileBytes: number
  /** Most bytes read of all files together. */
  readonly maxTotalBytes: number
}

/** The first `maxBytes` bytes of a file and whether it is longer. */
async function head(path: string, maxBytes: number): Promise<{ bytes: Buffer; more: boolean }> {
  const handle = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(maxBytes + 1)
    const { bytesRead } = await handle.read(buffer, 0, maxBytes + 1, 0)
    return { bytes: buffer.subarray(0, Math.min(bytesRead, maxBytes)), more: bytesRead > maxBytes }
  } finally {
    await handle.close()
  }
}

/** Numbered lines of a text; a cut text loses its last, possibly partial, line. */
function numbered(text: string, truncated: boolean): { text: string; lines: number } {
  const all = text.split(/\r?\n/)
  if (all.at(-1) === '') all.pop()
  const kept = truncated && all.length > 1 ? all.slice(0, -1) : all
  return { text: kept.map((line, index) => `${String(index + 1)}| ${line}`).join('\n'), lines: kept.length }
}

async function readOne(path: string, maxBytes: number): Promise<{ file: DeliveredFile; read: number }> {
  const omitted = (reason: 'missing' | 'directory' | 'unreadable' | 'binary', read = 0) => ({ file: { path, omitted: reason }, read })
  let info
  try {
    info = await stat(path)
  } catch (_missing) {
    // A delivered file that no longer exists, such as one the turn deleted, is listed without content.
    return omitted('missing')
  }
  if (info.isDirectory()) return omitted('directory')
  let read
  try {
    read = await head(path, maxBytes)
  } catch (_unreadable) {
    // A file the Host cannot open is listed without content.
    return omitted('unreadable')
  }
  if (read.bytes.includes(0)) return omitted('binary', read.bytes.length)
  const lines = numbered(new TextDecoder().decode(read.bytes), read.more)
  return { file: { path, text: lines.text, lines: lines.lines, truncated: read.more }, read: read.bytes.length }
}

/**
 * Read the delivered files in order until the bytes read reach the total limit; later files are listed
 * without content.
 * @param paths - absolute paths.
 * @param limits - the byte limits.
 * @param signal - stops the reads.
 * @returns one entry per path, in order.
 */
export async function readDelivered(paths: readonly string[], limits: FileLimits, signal: AbortSignal): Promise<DeliveredFile[]> {
  const files: DeliveredFile[] = []
  let total = 0
  for (const path of paths) {
    signal.throwIfAborted()
    const left = limits.maxTotalBytes - total
    if (left <= 0) {
      files.push({ path, omitted: 'budget' })
      continue
    }
    const { file, read } = await readOne(path, Math.min(limits.maxFileBytes, left))
    total += read
    files.push(file)
  }
  return files
}
