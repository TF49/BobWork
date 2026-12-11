#!/usr/bin/env node
/**
 * Test driver: place the weekly report as AI Helper installed it and a skill of the user's, then list the catalog,
 * preview a skill with a script, install a library skill, update AI Helper's copy, try a skill whose component is
 * missing and one this computer cannot install, read the skill loader's catalog, list and export the user's skill,
 * check and remove the installed skill, and write what each step returned to `result.json`.
 */

import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { resolveConfigPath } from '@deepseek-ai/dsh-app-boot'
import type {} from '@deepseek-ai/dsh-bob-skills'
import type { BobSkillInstallProgress } from '../../src/types.ts'
import { bootProductionProfile } from '../../../../test-support/loader-smoke/tests/fixtures/production-profile.ts'

const configPath = process.argv[2]
const home = process.env.DSH_HOME
const bundled = process.env.BOB_SKILLS_E2E_BUNDLED
if (configPath === undefined || home === undefined || bundled === undefined) {
  throw new Error('bob-skills driver requires a config path, BOB_SKILLS_E2E_BUNDLED and DSH_HOME')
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

// The shipped weekly report as AI Helper installed it, with its marker; the user's own skill without one.
const skills = join(home, 'skills')
const weekly = await readFile(join(bundled, 'bob-weekly-report', 'SKILL.md'))
await mkdir(join(skills, 'bob-weekly-report'), { recursive: true })
await writeFile(join(skills, 'bob-weekly-report', 'SKILL.md'), weekly)
await writeFile(join(skills, 'bob-weekly-report', '.aihelper-skill.json'),
  JSON.stringify({ id: 'bob-weekly-report', version: 1, sha256: createHash('sha256').update(weekly).digest('hex') }))
await mkdir(join(skills, 'my-report'), { recursive: true })
await writeFile(join(skills, 'my-report', 'SKILL.md'), '---\nname: my-report\ndescription: 把销售数据整理成月报。\n---\n\n# 月报\n\n1. 汇总。\n')

const ctx = await bootProductionProfile({ binName: 'bob-skills-e2e', profile: 'headless', overlayPaths: [resolveConfigPath(configPath, undefined)] })
try {
  const signal = AbortSignal.timeout(WAIT_MS)
  const service = ctx.bobSkills
  const install = async (id: string, version: string): Promise<BobSkillInstallProgress[]> => {
    const updates: BobSkillInstallProgress[] = []
    for await (const update of service.installSkill(id, version, signal)) updates.push(update)
    return updates
  }
  const catalog = await service.catalog({ refresh: false }, signal)
  const preview = await service.preview('bob-data-cleaner', '1.1.0', signal)
  const installed = await install('bob-ppt-outline', '1.0.0')
  const updated = await install('bob-weekly-report', '1.1.0')
  const missingComponent = await install('bob-voice-memo', '1.0.0')
  const unsupported = await install('bob-mac-only', '1.0.0')
  await waitFor(async () => (await ctx.skills.get('bob-ppt-outline')) !== undefined, 'the installed skill in the skill catalog')
  const loaded = await ctx.skills.get('bob-ppt-outline')
  const weeklyText = await readFile(join(skills, 'bob-weekly-report', 'SKILL.md'), 'utf8')
  const saveSkill = await ctx.skills.get('save-skill')
  const user = await service.userSkills()
  const exported = await service.exportSkill('my-report')
  const checked = await service.checkSkill('bob-ppt-outline', signal)
  const removed = await service.removeSkill('bob-ppt-outline')
  const after = await service.catalog({ refresh: false }, signal)
  const result = {
    catalog, preview, installed, updated, missingComponent, unsupported, user, exported, checked, removed,
    voiceMemoWritten: existsSync(join(skills, 'bob-voice-memo')),
    loaded: loaded === undefined ? undefined : { name: loaded.name, description: loaded.description },
    weeklyUpdated: weeklyText.includes('四部分'),
    saveSkill: saveSkill === undefined ? undefined : { name: saveSkill.name, invocation: saveSkill.invocation },
    afterRemoval: after.skills.find(skill => skill.id === 'bob-ppt-outline')?.state,
  }
  await writeFile(join(process.cwd(), 'result.json'), JSON.stringify(result))
} finally {
  await ctx.fiber.dispose()
}
