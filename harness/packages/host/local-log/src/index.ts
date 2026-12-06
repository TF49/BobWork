/**
 * Write the Host's log records to a local file, so that what the application did on this machine (sign-in steps,
 * session renewal, model access, warnings and errors of every plugin) can be read after the fact. Plugins keep
 * using `ctx.logger`; this plugin is the only writer of the file.
 *
 * @module dsh-local-log
 */
import { join } from 'node:path'
import { inspect } from 'node:util'
import { Logger } from '@deepseek-ai/cordis'
import type { Context, Exporter } from '@deepseek-ai/cordis'
import { dshPath } from '@deepseek-ai/dsh-home-paths'
import z from '@deepseek-ai/schemastery'
import { LocalLogFile } from './file.ts'
import type { LocalLogLevel } from './file.ts'

export { LocalLogFile, localTimestamp } from './file.ts'
export type { LocalLogLevel } from './file.ts'

/** Cordis function-plugin name. */
export const name = 'local-log'

/** Name of the Host's log file inside the log directory. */
export const HOST_LOG_FILE = 'host.log'

/**
 * The directory local logs are written to when none is configured: `state/local-log` under the Harness home.
 * @returns the absolute directory path.
 */
export function defaultLocalLogDirectory(): string {
  return dshPath('state', 'local-log')
}

/** Where and how much the Host records. */
export interface Config {
  /** Directory of the log files. */
  readonly directory: string
  /** Size in bytes at which `host.log` becomes `host.log.1` and a new file starts. */
  readonly maxBytes: number
  /** Least severe level recorded. */
  readonly level: LocalLogLevel
}

export const Config: z<Config> = z.object({
  directory: z.string().default(defaultLocalLogDirectory()),
  maxBytes: z.number().step(1).min(4096).max(1024 * 1024 * 1024).default(5 * 1024 * 1024),
  level: z.union(['error', 'warn', 'info', 'debug'] as const).default('info'),
})

/** The logger's numeric severity of each level; a larger number is less severe. */
const THRESHOLD: Record<LocalLogLevel, number> = { error: 0, warn: 1, info: 2, debug: 3 }

/**
 * Record every log message at or above the configured level until the plugin is disposed.
 * @param ctx - Host context whose logger is exported.
 * @param config - directory, size limit and level.
 */
export function apply(ctx: Context, config: Config): void {
  const file = new LocalLogFile(join(config.directory, HOST_LOG_FILE), config.maxBytes)
  const exporter: Exporter = {
    colors: false,
    levels: { default: THRESHOLD[config.level] },
    formatters: { o: value => inspect(value, { depth: 4, compact: true, breakLength: Infinity }) },
    export(message) {
      file.write(new Date(message.ts), message.type, message.name, Logger.format(exporter, message))
    },
  }
  ctx.logger.exporter(exporter)
  ctx.logger('local-log').info('recording %s and more severe records to %s', config.level, file.path)
}
