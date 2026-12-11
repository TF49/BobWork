#!/usr/bin/env node
/** Test driver: one turn whose end is notified, then the answer to the robot's task-list command before shutdown. */

import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { resolveConfigPath } from '@deepseek-ai/dsh-app-boot'
import { runFixtureTurn } from '@deepseek-ai/dsh-loader-smoke'
import type {} from '@deepseek-ai/dsh-bob-notify'
import { bootProductionProfile } from '../../../../test-support/loader-smoke/tests/fixtures/production-profile.ts'
import { NOTIFICATIONS } from './notifier.ts'

const configPath = process.argv[2]
if (configPath === undefined) throw new Error('bob-notify driver requires a config path')

/** How long the driver waits for the notification. */
const NOTIFY_WAIT_MS = 15_000

const ctx = await bootProductionProfile({
  binName: 'bob-notify-e2e',
  profile: 'headless',
  overlayPaths: [resolveConfigPath(configPath, undefined)],
})
try {
  await runFixtureTurn(ctx, { task: 'Write the weekly report.' })
  const until = Date.now() + NOTIFY_WAIT_MS
  while (!existsSync(join(process.cwd(), NOTIFICATIONS))) {
    if (Date.now() > until) throw new Error('timed out waiting for the notification')
    await sleep(50)
  }
  writeFileSync(join(process.cwd(), 'answer.txt'), await ctx.bobNotify.answer('tasks'))
} finally {
  await ctx.fiber.dispose()
}
