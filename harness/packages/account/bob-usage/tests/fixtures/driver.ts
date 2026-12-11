#!/usr/bin/env node
/**
 * Test driver: store the Bob API session a sign-in would store, start again so the account resumes it against the
 * mock site, run one turn on the `bob` route, then write the task's requests, the request log, the daily usage and the
 * request CSV to `result.json`.
 */

import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { resolveConfigPath } from '@deepseek-ai/dsh-app-boot'
import type {} from '@deepseek-ai/dsh-bob-account'
import type {} from '@deepseek-ai/dsh-bob-usage'
import { brandString } from '@deepseek-ai/dsh-brand'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { bootProductionProfile } from '../../../../test-support/loader-smoke/tests/fixtures/production-profile.ts'

const configPath = process.argv[2]
const site = process.env.BOB_USAGE_E2E_SITE
if (configPath === undefined || site === undefined) throw new Error('bob-usage driver requires a config path and BOB_USAGE_E2E_SITE')

/** How long the driver waits for model access and for the recorded request. */
const WAIT_MS = 20_000

/**
 * Poll until a condition holds.
 * @param done - the condition.
 * @param what - what the driver waits for, for the timeout error.
 */
async function waitFor(done: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const until = Date.now() + WAIT_MS
  while (!await done()) {
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`)
    await sleep(50)
  }
}

const boot = () => bootProductionProfile({ binName: 'bob-usage-e2e', profile: 'headless', overlayPaths: [resolveConfigPath(configPath, undefined)] })

const first = await boot()
try {
  // The mock site accepts this refresh cookie and session id through MOCK_SEED_SESSION.
  await first.credentials.modifyRecord(credentialKey('bob-account', 'session'), () => Promise.resolve({
    kind: 'grant',
    payload: {
      version: 1, issuer: site, userId: 101, username: 'demo', displayName: 'Demo User', sid: 'sid-e2e',
      refresh: { value: 'refresh-e2e', path: '/api/user/auth' }, sessionExpiresAt: Date.now() + 86_400_000,
    },
  }))
} finally {
  await first.fiber.dispose()
}

const ctx = await boot()
try {
  await waitFor(() => ctx.bobAccount.getModelAccess().status === 'ready', 'model access')
  const sessionId = brandString<SessionId>('bob-usage-e2e')
  const { agent } = await ctx.agents.create({ sessionId, agentOptions: { provider: 'bob', model: 'deepseek-chat' }, meta: { cwd: process.cwd() } })
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } }))
  await agent.whenIdle()
  const usage = ctx.bobUsage
  await waitFor(async () => (await usage.ledger.records(sessionId)).length > 0, 'the recorded request')
  const open = await usage.match(sessionId)
  const now = Math.floor(Date.now() / 1000)
  const signal = AbortSignal.timeout(WAIT_MS)
  const period = { start: now - 3_600, end: now + 60, onlyBobWork: true }
  const result = {
    open,
    access: ctx.bobAccount.getModelAccess(),
    records: await usage.ledger.records(sessionId),
    logs: await usage.logs({ page: 1, ...period }, signal),
    daily: await usage.daily({ days: 7, utcOffsetMinutes: 0, onlyBobWork: true }, signal),
    csv: await usage.exportLogs({ ...period, utcOffsetMinutes: 0 }, ['Time', 'Model', 'Key', 'Input', 'Output', 'Cost', 'Seconds', 'Request'], signal),
    assistant: agent.session.snapshotEvents().filter(event => event.type === 'assistant/message').length,
  }
  await writeFile(join(process.cwd(), 'result.json'), JSON.stringify(result))
} finally {
  await ctx.fiber.dispose()
}
