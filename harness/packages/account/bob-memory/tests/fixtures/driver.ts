#!/usr/bin/env node
/**
 * Test driver: one turn that saves a memory, the background review of that turn, a second turn, and the review of the
 * second turn before shutdown.
 */

import { setTimeout as sleep } from 'node:timers/promises'
import { resolveConfigPath } from '@deepseek-ai/dsh-app-boot'
import { runFixtureTurn } from '@deepseek-ai/dsh-loader-smoke'
import type {} from '@deepseek-ai/dsh-bob-memory'
import { bootProductionProfile } from '../../../../test-support/loader-smoke/tests/fixtures/production-profile.ts'

const configPath = process.argv[2]
if (configPath === undefined) throw new Error('bob-memory driver requires a config path')

/** How long the driver waits for each background review. */
const REVIEW_WAIT_MS = 15_000

/**
 * Poll until a condition holds.
 * @param done - the condition.
 * @param what - what the driver waits for, for the timeout error.
 */
async function waitFor(done: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const until = Date.now() + REVIEW_WAIT_MS
  while (!await done()) {
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`)
    await sleep(50)
  }
}

const ctx = await bootProductionProfile({
  binName: 'bob-memory-e2e',
  profile: 'headless',
  overlayPaths: [resolveConfigPath(configPath, undefined)],
})
let reviews = 0
const stopCounting = ctx.on('session/event', (_session, event) => {
  if (event.type === 'bob-memory/review-request') reviews += 1
})
try {
  const memory = ctx.get('bobMemory')
  if (memory === undefined) throw new Error('bob-memory is not mounted')
  const project = await memory.store.project(process.cwd())
  await runFixtureTurn(ctx, { task: 'first' })
  await waitFor(async () => (await memory.store.list(project)).memories.length === 2, 'the memory of the first review')
  await runFixtureTurn(ctx, { task: 'second' })
  await waitFor(() => reviews === 2, 'the review of the second turn')
} finally {
  stopCounting()
  await ctx.fiber.dispose()
}
