/**
 * bob-skills booted through the Loader on the production headless profile with the production Bob account against the
 * mock Bob API site: the signed online catalog merged with the shipped skills, a verified install the skill loader then
 * lists, an update of a copy AI Helper installed, a submission of the user's own skill, and removal into the backups.
 */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { LOADER_SMOKE_TEST_TIMEOUT_MS, runLoaderSmoke } from '@deepseek-ai/dsh-loader-smoke'
import type { BobSkillCatalog, BobSkillPreview, BobSkillRemoved, BobSkillSubmissions, BobSkillSubmitted, BobUserSkills } from '../src/types.ts'

const driver = fileURLToPath(new URL('./fixtures/driver.ts', import.meta.url))
const configPath = fileURLToPath(new URL('./fixtures/bob-skills.patch.yml', import.meta.url))
const bundled = fileURLToPath(new URL('../skills', import.meta.url))
const mockSite = fileURLToPath(new URL('../../bob-account/tests/fixtures/mock-bob-site.mjs', import.meta.url))
const mockKey = new URL('../../bob-account/tests/fixtures/mock-skill-key.json', import.meta.url)
const repoTsconfig = fileURLToPath(new URL('../../../../tsconfig.json', import.meta.url))

/** A loopback port no listener holds at the moment it is returned. */
async function freePort(): Promise<number> {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  return port
}

interface Result {
  readonly catalog: BobSkillCatalog
  readonly preview: BobSkillPreview
  readonly installed: { readonly status: string; readonly entry?: { readonly state: string; readonly installedVersion?: string } }
  readonly updated: { readonly status: string; readonly entry?: { readonly state: string; readonly installedVersion?: string } }
  readonly removed: BobSkillRemoved
  readonly user: BobUserSkills
  readonly submitted: BobSkillSubmitted
  readonly submissions: BobSkillSubmissions
  readonly loaded?: { readonly name: string; readonly description: string }
  readonly weeklyUpdated: boolean
  readonly saveSkill?: { readonly name: string; readonly invocation: unknown }
  readonly afterRemoval?: string
}

describe('bob-skills through the production headless profile', () => {
  it('installs a verified skill from the site\'s catalog, updates AI Helper\'s copy, submits the user\'s skill and removes one', async () => {
    const key = JSON.parse(await readFile(mockKey, 'utf8')) as { readonly keyId: string; readonly publicKey: string }
    const port = await freePort()
    const origin = `http://127.0.0.1:${String(port)}`
    const site = spawn(process.execPath, [mockSite, String(port)], {
      env: { ...process.env, MOCK_SEED_SESSION: 'refresh-e2e:sid-e2e', MOCK_POW_BITS: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    site.stdout.on('data', (chunk: Buffer) => { output += chunk.toString() })
    site.stderr.on('data', (chunk: Buffer) => { output += chunk.toString() })
    try {
      while (!output.includes('listening on')) await once(site.stdout, 'data')
      let result: Result | undefined
      const { stderr } = await runLoaderSmoke({
        label: 'bob-skills headless smoke',
        tempDirPrefix: 'bob-skills-e2e-',
        binScript: driver,
        libBinScript: driver,
        configPath,
        tsconfigPath: repoTsconfig,
        env: {
          BOB_SKILLS_E2E_SITE: origin,
          BOB_SKILLS_E2E_BUNDLED: bundled,
          BOB_SKILLS_E2E_KEY_ID: key.keyId,
          BOB_SKILLS_E2E_PUBLIC_KEY: key.publicKey,
        },
        inspect: async (cwd) => { result = JSON.parse(await readFile(join(cwd, 'result.json'), 'utf8')) as Result },
      })
      expect(stderr).not.toContain('UNHANDLED')
      if (result === undefined) throw new Error(`no result; site log:\n${output}`)
      expect(result.catalog.online.status).toBe('listed')
      const byId = new Map(result.catalog.skills.map(skill => [skill.id, skill]))
      expect(byId.get('bob-ppt-outline')).toMatchObject({ source: 'online', state: 'not-installed', version: '1.0.0' })
      expect(byId.get('bob-weekly-report')).toMatchObject({ source: 'online', state: 'outdated', version: '1.1.0', installedVersion: '1.0.0' })
      expect(byId.get('bob-code-review')).toMatchObject({ source: 'bundled', state: 'not-installed' })
      expect(result.preview).toMatchObject({ status: 'previewed', scripts: true, files: [{ path: 'SKILL.md', script: false }, { path: 'scripts/clean.py', script: true }] })
      expect(result.installed).toMatchObject({ status: 'installed', entry: { state: 'installed', installedVersion: '1.0.0' } })
      expect(result.loaded).toMatchObject({ name: 'bob-ppt-outline' })
      expect(result.updated).toMatchObject({ status: 'installed', entry: { state: 'installed', installedVersion: '1.1.0' } })
      expect(result.weeklyUpdated).toBe(true)
      expect(result.saveSkill).toEqual({ name: 'save-skill', invocation: { modelInvocable: false, userInvocable: true } })
      expect(result.user.skills.map(skill => skill.id)).toEqual(['my-report'])
      expect(result.submitted).toMatchObject({ status: 'submitted', submission: { title: '销售月报', skillId: 'my-report', status: 'pending' } })
      expect(result.submissions).toMatchObject({ status: 'listed', submissions: [{ skillId: 'my-report', status: 'pending' }] })
      expect(output).toContain('skill submission')
      expect(result.removed).toMatchObject({ status: 'removed', backup: expect.stringContaining('bob-ppt-outline-') as string })
      expect(result.afterRemoval).toBe('not-installed')
    } finally {
      site.kill()
    }
  }, LOADER_SMOKE_TEST_TIMEOUT_MS)
})
