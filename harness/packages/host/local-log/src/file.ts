/**
 * The local log of this machine: one directory holding two categories of daily files. `detail-<date>.log` has every
 * recorded line; `key-<date>.log` repeats only the key events, such as signing in, signing out and losing the
 * session. Files older than the retention are deleted. Writing never throws; after the first failure the log stops
 * recording.
 *
 * @module dsh-local-log/file
 */
import { appendFileSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'

/** Severity of one line, most severe first. */
export type LocalLogLevel = 'error' | 'warn' | 'info' | 'debug'

/** A category of log files: every recorded line, or the key events alone. */
export type LocalLogCategory = 'detail' | 'key'

/** Days of log files kept, today included. */
export const LOCAL_LOG_RETENTION_DAYS = 14

/** Size in bytes one day's file of one category may reach. */
export const LOCAL_LOG_MAX_BYTES = 20 * 1024 * 1024

/** Names of the daily files; the second group is the local date. */
const DAILY_FILE = /^(?:detail|key)-(\d{4}-\d{2}-\d{2})\.log$/u

/** Files earlier versions wrote without a date. They age out by the time of their last line. */
const UNDATED_FILE = /^(?:host|desktop)\.log(?:\.1)?$/u

const pad = (value: number, width = 2): string => String(value).padStart(width, '0')

/** The local calendar date of a time, as in `2026-12-05`. */
function localDate(time: Date): string {
  return `${String(time.getFullYear())}-${pad(time.getMonth() + 1)}-${pad(time.getDate())}`
}

/**
 * Format a time as local ISO 8601 with its UTC offset, as in `2026-12-05T11:31:07.412+07:00`.
 * @param time - the moment to format.
 * @returns the timestamp text.
 */
export function localTimestamp(time: Date): string {
  const offset = -time.getTimezoneOffset()
  const sign = offset < 0 ? '-' : '+'
  return `${localDate(time)}T${pad(time.getHours())}:`
    + `${pad(time.getMinutes())}:${pad(time.getSeconds())}.${pad(time.getMilliseconds(), 3)}`
    + `${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`
}

/** Where the log is written and how much of it is kept. */
export interface LocalLogOptions {
  /** Absolute path of the log directory; it is created on the first write. */
  readonly directory: string
  /** Days of files kept, today included. */
  readonly retentionDays: number
  /** Size in bytes at which one day's file of one category stops growing until the next day. */
  readonly maxBytes: number
}

/** The two categories of daily log files. Several processes may write the same directory. */
export class LocalLog {
  private failed = false
  /** The latest local date whose first line removed the expired files. */
  private prunedOn = ''
  /** Files that reached the size limit and say so in their last line. */
  private readonly full = new Set<string>()

  /** @param options - directory, retention and size limit. */
  constructor(private readonly options: LocalLogOptions) {}

  /**
   * The file holding one category's lines of a day.
   * @param category - every line, or the key events.
   * @param time - a moment of that day, in local time.
   * @returns the absolute file path.
   */
  path(category: LocalLogCategory, time: Date): string {
    return join(this.options.directory, `${category}-${localDate(time)}.log`)
  }

  /**
   * Append one record to each named category. The directory and the files are readable by the owner only.
   * @param time - when the recorded operation happened; it selects the day's file.
   * @param level - severity.
   * @param source - the component that reports, such as a plugin name.
   * @param text - what happened; further lines are indented under the first.
   * @param categories - the categories that receive the record.
   */
  write(time: Date, level: LocalLogLevel, source: string, text: string, categories: readonly LocalLogCategory[]): void {
    if (this.failed) return
    const line = `${localTimestamp(time)} ${level.toUpperCase().padEnd(5)} [${source}] ${text.replace(/\r?\n/gu, '\n    ')}\n`
    try {
      this.prune(time)
      for (const category of categories) this.append(this.path(category, time), time, line)
    } catch (error) {
      // A log that cannot be written must not fail the operation it describes; the reason goes to stderr once.
      this.failed = true
      console.error(`[local-log] ${this.options.directory} is not writable; recording stopped`, { error: error instanceof Error ? error.message : String(error) })
    }
  }

  private append(path: string, time: Date, line: string): void {
    if (this.full.has(path)) return
    // Another process may append to the same file, so its size is read for every line.
    const size = statSync(path, { throwIfNoEntry: false })?.size ?? 0
    if (size + Buffer.byteLength(line) > this.options.maxBytes) {
      this.full.add(path)
      line = `${localTimestamp(time)} WARN  [local-log] this file reached its size limit; later lines of the day are not recorded\n`
    }
    appendFileSync(path, line, { mode: 0o600 })
  }

  /** On the first line of a day, create the directory and delete the files whose day left the retention. */
  private prune(time: Date): void {
    const today = localDate(time)
    if (today <= this.prunedOn) return
    this.prunedOn = today
    this.full.clear()
    const { directory, retentionDays } = this.options
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const oldestKept = localDate(new Date(time.getFullYear(), time.getMonth(), time.getDate() - retentionDays + 1))
    for (const name of readdirSync(directory)) {
      const path = join(directory, name)
      try {
        const day = DAILY_FILE.exec(name)?.[1] ?? (UNDATED_FILE.test(name) ? localDate(statSync(path).mtime) : undefined)
        if (day !== undefined && day < oldestKept) rmSync(path, { force: true })
      } catch (error) {
        // A file another process holds open or already deleted must not stop recording; the next day tries again.
        console.error(`[local-log] ${path} was not deleted`, { error: error instanceof Error ? error.message : String(error) })
      }
    }
  }
}
