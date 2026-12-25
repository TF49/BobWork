/**
 * Write the Host's log records to local files, so that what the application did on this machine (sign-in steps,
 * session renewal, model access, warnings and errors of every plugin) can be read after the fact. Plugins keep
 * using `ctx.logger`, and `keyEventLogger` for the records that also belong in the key-event file.
 *
 * @module dsh-local-log
 */
import { inspect } from 'node:util'
import { Logger } from '@deepseek-ai/cordis'
import type { Context, Exporter } from '@deepseek-ai/cordis'
import { dshPath } from '@deepseek-ai/dsh-home-paths'
import z from '@deepseek-ai/schemastery'
import { LOCAL_LOG_MAX_BYTES, LOCAL_LOG_RETENTION_DAYS, LocalLog } from './file.ts'
import type { LocalLogCategory, LocalLogLevel } from './file.ts'
import type {} from './key-event.ts'

export type { LocalLogLevel } from './file.ts'

/** Cordis function-plugin name. */
export const name = 'local-log'

/**
 * The directory local logs are written to when none is configured: `state/local-log` under the Harness home.
 * @returns the absolute directory path.
 */
function defaultLocalLogDirectory(): string {
  return dshPath('state', 'local-log')
}

/** Where and how much the Host records. */
export interface Config {
  /** Directory of the log files. */
  readonly directory: string
  /** Days of log files kept, today included; older files are deleted. */
  readonly retentionDays: number
  /** Size in bytes at which one day's file of one category stops growing until the next day. */
  readonly maxBytes: number
  /** Least severe level recorded in the detailed log; key events are recorded at every setting. */
  readonly level: LocalLogLevel
}

export const Config: z<Config> = z.object({
  directory: z.string().default(defaultLocalLogDirectory()),
  retentionDays: z.number().step(1).min(1).max(3650).default(LOCAL_LOG_RETENTION_DAYS),
  maxBytes: z.number().step(1).min(4096).max(1024 * 1024 * 1024).default(LOCAL_LOG_MAX_BYTES),
  level: z.union(['error', 'warn', 'info', 'debug'] as const).default('info'),
})

/** The logger's numeric severity of each level; a larger number is less severe. */
const THRESHOLD: Record<LocalLogLevel, number> = { error: 0, warn: 1, info: 2, debug: 3 }

/**
 * Record log messages until the plugin is disposed: those at or above the configured level in the detailed log, and
 * key events and errors in the key-event log as well.
 * @param ctx - Host context whose logger is exported.
 * @param config - directory, retention, size limit and level.
 */
export function apply(ctx: Context, config: Config): void {
  const log = new LocalLog(config)
  const threshold = THRESHOLD[config.level]
  const exporter: Exporter = {
    colors: false,
    // Key events are reported at `info` or above and must arrive when the detailed log records less than that.
    levels: { default: Math.max(threshold, THRESHOLD.info) },
    formatters: { o: value => inspect(value, { depth: 4, compact: true, breakLength: Infinity }) },
    export(message) {
      const categories: LocalLogCategory[] = []
      if (message.level <= threshold) categories.push('detail')
      if (message.keyEvent === true || message.type === 'error') categories.push('key')
      if (categories.length > 0) log.write(new Date(message.ts), message.type, message.name, Logger.format(exporter, message), categories)
    },
  }
  ctx.logger.exporter(exporter)
  ctx.logger('local-log').info('recording %s and more severe records to %s, kept for %d days', config.level, config.directory, config.retentionDays)
}
