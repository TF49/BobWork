/** Test-only `systemNotifier` that appends each notification to `notifications.jsonl` in the working directory. */
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { SystemNotifier } from '@deepseek-ai/dsh-bob-notify/types'

/** File the notifications are appended to, relative to the working directory. */
export const NOTIFICATIONS = 'notifications.jsonl'

export const name = 'bob-notify-test-notifier'

/** Provide the recording notifier. */
export function apply(ctx: Context): void {
  const notifier: SystemNotifier = {
    notify(notification) {
      appendFileSync(join(process.cwd(), NOTIFICATIONS), `${JSON.stringify(notification)}\n`)
      return Promise.resolve(true)
    },
  }
  ctx.provide('systemNotifier', notifier)
}
