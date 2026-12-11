#!/usr/bin/env node
/** Test driver: one turn that writes a report, then the delivery check of that turn before shutdown. */

import { setTimeout as sleep } from 'node:timers/promises'
import { resolveConfigPath } from '@deepseek-ai/dsh-app-boot'
import { runFixtureTurn } from '@deepseek-ai/dsh-loader-smoke'
import type {} from '@deepseek-ai/dsh-bob-acceptance'
import { bootProductionProfile } from '../../../../test-support/loader-smoke/tests/fixtures/production-profile.ts'

const configPath = process.argv[2]
if (configPath === undefined) throw new Error('bob-acceptance driver requires a config path')

/** How long the driver waits for the check. */
const CHECK_WAIT_MS = 15_000

const ctx = await bootProductionProfile({
  binName: 'bob-acceptance-e2e',
  profile: 'headless',
  overlayPaths: [resolveConfigPath(configPath, undefined)],
})
let checked = false
const stopWatching = ctx.on('session/event', (_session, event) => {
  if (event.type === 'bob-acceptance/result') checked = true
})
try {
  await runFixtureTurn(ctx, { task: 'Write a weekly report in report.md with a table of the tasks and a closing summary.' })
  const until = Date.now() + CHECK_WAIT_MS
  while (!checked) {
    if (Date.now() > until) throw new Error('timed out waiting for the delivery check')
    await sleep(50)
  }
} finally {
  stopWatching()
  await ctx.fiber.dispose()
}
