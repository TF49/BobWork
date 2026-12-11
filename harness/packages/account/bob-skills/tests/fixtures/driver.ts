#!/usr/bin/env node
/**
 * Test driver: store the Bob API session a sign-in would store, start again so the account resumes it against the
 * mock site, then list the catalog, preview a skill with a script, install a skill from the site, update a copy AI
 * Helper installed, read the skill loader's catalog, submit a skill of the user's, list the submissions, remove the
 * installed skill, and write what each step returned to `result.json`.
 */

import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { resolveConfigPath } from '@deepseek-ai/dsh-app-boot'
import type {} from '@deepseek-ai/dsh-bob-account'
import type {} from '@deepseek-ai/dsh-bob-skills'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import { bootProductionProfile } from '../../../../test-support/loader-smoke/tests/fixtures/production-profile.ts'

const configPath = process.argv[2]
const site = process.env.BOB_SKILLS_E2E_SITE
const home = process.env.DSH_HOME
const bundled = process.env.BOB_SKILLS_E2E_BUNDLED
if (configPath === undefined || site === undefined || home === undefined || bundled === undefined) {
  throw new Error('bob-skills driver requires a config path, BOB_SKILLS_E2E_SITE, BOB_SKILLS_E2E_BUNDLED and DSH_HOME')
}

/** How long the driver waits for a condition. */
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

const boot = () => bootProductionProfile({ binName: 'bob-skills-e2e', profile: 'headless', overlayPaths: [resolveConfigPath(configPath, undefined)] })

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

// The shipped weekly report as AI Helper installed it, with its marker; the user's own skill without one.
const skills = join(home, 'skills')
const weekly = await readFile(join(bundled, 'bob-weekly-report', 'SKILL.md'))
await mkdir(join(skills, 'bob-weekly-report'), { recursive: true })
await writeFile(join(skills, 'bob-weekly-report', 'SKILL.md'), weekly)
await writeFile(join(skills, 'bob-weekly-report', '.aihelper-skill.json'),
  JSON.stringify({ id: 'bob-weekly-report', version: 1, sha256: createHash('sha256').update(weekly).digest('hex') }))
await mkdir(join(skills, 'my-report'), { recursive: true })
await writeFile(join(skills, 'my-report', 'SKILL.md'), '---\nname: my-report\ndescription: 把销售数据整理成月报。\n---\n\n# 月报\n\n1. 汇总。\n')

const ctx = await boot()
try {
  await waitFor(() => ctx.bobAccount.getModelAccess().status === 'ready', 'model access')
  const signal = AbortSignal.timeout(WAIT_MS)
  const service = ctx.bobSkills
  const catalog = await service.catalog({ refresh: false }, signal)
  const preview = await service.preview('bob-data-cleaner', '1.1.0', signal)
  const installed = await service.installSkill('bob-ppt-outline', '1.0.0', signal)
  const updated = await service.installSkill('bob-weekly-report', '1.1.0', signal)
  await waitFor(async () => (await ctx.skills.get('bob-ppt-outline')) !== undefined, 'the installed skill in the skill catalog')
  const loaded = await ctx.skills.get('bob-ppt-outline')
  const weeklyText = await readFile(join(skills, 'bob-weekly-report', 'SKILL.md'), 'utf8')
  const saveSkill = await ctx.skills.get('save-skill')
  const user = await service.userSkills()
  const submitted = await service.submit({ id: 'my-report', title: '销售月报', summary: '把销售数据整理成月报', category: '办公', tags: ['月报'] }, signal)
  const submissions = await service.submissions(signal)
  const removed = await service.removeSkill('bob-ppt-outline')
  const after = await service.catalog({ refresh: false }, signal)
  const result = {
    catalog, preview, installed, updated, removed, user, submitted, submissions,
    loaded: loaded === undefined ? undefined : { name: loaded.name, description: loaded.description },
    weeklyUpdated: weeklyText.includes('四部分'),
    saveSkill: saveSkill === undefined ? undefined : { name: saveSkill.name, invocation: saveSkill.invocation },
    afterRemoval: after.skills.find(skill => skill.id === 'bob-ppt-outline')?.state,
  }
  await writeFile(join(process.cwd(), 'result.json'), JSON.stringify(result))
} finally {
  await ctx.fiber.dispose()
}
