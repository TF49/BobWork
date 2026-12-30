import { writeFile } from 'node:fs/promises'
import { resolveConfigPath } from '@deepseek-ai/dsh-app-boot'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { bootProductionProfile } from '../../../../test-support/loader-smoke/tests/fixtures/production-profile.ts'

const path = process.argv[2]
if (!path) throw new Error('Missing overlay')
const ctx = await bootProductionProfile({ binName: 'swarm-test', profile: 'headless', overlayPaths: [resolveConfigPath(path, undefined)] })
try {
  const sessionId = brandString<SessionId>('swarm-loader')
  const { agent } = await ctx.agents.create({ sessionId, meta: { cwd: process.cwd() } })
  const room = await ctx.bobSwarm.initRoom({
    sessionId, mode: 'coordinator', title: 'QA', leadPrompt: '',
    roles: [{ slug: 'dev', displayName: 'Dev', color: '#111', roleSummary: '', systemPrompt: '', writeAccess: 'inherit' }],
  })
  const services = ['agents', 'sessions', 'sessionProjections', 'subagents', 'bobNotify', 'bobUsage', 'bobSwarm']
  await writeFile('result.json', JSON.stringify({
    live: ctx.agents.get(sessionId) === agent, room: room.isRoom, missing: services.filter(name => !ctx.get(name)),
  }))
} finally {
  await ctx.fiber.dispose()
}
