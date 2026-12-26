/**
 * Marks log records as key events: the few operations a person looks for first when asking what happened, such as
 * signing in, signing out and losing the session.
 *
 * @module dsh-local-log/key-event
 */
import type { Context, Logger } from '@deepseek-ai/cordis'

declare module '@deepseek-ai/cordis' {
  interface Message {
    /** Set on a record that the local log also writes to its key-event file. */
    keyEvent?: true
  }
}

/**
 * Create a named logger whose records are key events. Every exporter receives them as ordinary records.
 * @param ctx - the reporting plugin's context.
 * @param name - the reporting plugin's name, as given to `ctx.logger`.
 * @returns the logger.
 */
export function keyEventLogger(ctx: Context, name: string): Logger {
  const logger = ctx.logger(name)
  logger.meta = { ...logger.meta, keyEvent: true }
  return logger
}
