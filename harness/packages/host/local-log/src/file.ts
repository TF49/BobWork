/**
 * One local log file: lines are appended as they are written, and a full file is kept as a single `.1`
 * predecessor. Writing never throws; after the first failure the file stops recording.
 *
 * @module dsh-local-log/file
 */
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { dirname } from 'node:path'

/** Severity of one line, most severe first. */
export type LocalLogLevel = 'error' | 'warn' | 'info' | 'debug'

/**
 * Format a time as local ISO 8601 with its UTC offset, as in `2026-12-05T11:31:07.412+07:00`.
 * @param time - the moment to format.
 * @returns the timestamp text.
 */
export function localTimestamp(time: Date): string {
  const pad = (value: number, width = 2): string => String(value).padStart(width, '0')
  const offset = -time.getTimezoneOffset()
  const sign = offset < 0 ? '-' : '+'
  return `${String(time.getFullYear())}-${pad(time.getMonth() + 1)}-${pad(time.getDate())}T${pad(time.getHours())}:`
    + `${pad(time.getMinutes())}:${pad(time.getSeconds())}.${pad(time.getMilliseconds(), 3)}`
    + `${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`
}

/** A size-limited local log file. */
export class LocalLogFile {
  /** Bytes in the current file; unknown until the first write. */
  private bytes: number | undefined
  private failed = false

  /**
   * @param path - absolute path of the log file; its directory is created on the first write.
   * @param maxBytes - size at which the file becomes `<path>.1` and a new file starts.
   */
  constructor(readonly path: string, private readonly maxBytes: number) {}

  /**
   * Append one record. The directory is created for the owner only and the file is readable by the owner only.
   * @param time - when the recorded operation happened.
   * @param level - severity.
   * @param source - the component that reports, such as a plugin name.
   * @param text - what happened; further lines are indented under the first.
   */
  write(time: Date, level: LocalLogLevel, source: string, text: string): void {
    if (this.failed) return
    const line = `${localTimestamp(time)} ${level.toUpperCase().padEnd(5)} [${source}] ${text.replace(/\r?\n/gu, '\n    ')}\n`
    const size = Buffer.byteLength(line)
    try {
      if (this.bytes === undefined) {
        mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 })
        this.bytes = statSync(this.path, { throwIfNoEntry: false })?.size ?? 0
      }
      if (this.bytes > 0 && this.bytes + size > this.maxBytes) {
        renameSync(this.path, `${this.path}.1`)
        this.bytes = 0
      }
      appendFileSync(this.path, line, { mode: 0o600 })
      this.bytes += size
    } catch (error) {
      // A log that cannot be written must not fail the operation it describes; the reason goes to stderr once.
      this.failed = true
      console.error(`[local-log] ${this.path} is not writable; recording stopped`, { error: error instanceof Error ? error.message : String(error) })
    }
  }
}
