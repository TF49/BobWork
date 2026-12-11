/**
 * bob-skills booted through the Loader on the production headless profile against a local stand-in for the skill
 * library on GitHub, signed with a test key: the verified catalog merged with the shipped skills, a verified install
 * the skill loader then lists, an update of a copy AI Helper installed, a skill whose component is missing and one this
 * computer cannot install, the export of the user's own skill, and removal into the backups.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { LOADER_SMOKE_TEST_TIMEOUT_MS, runLoaderSmoke } from '@deepseek-ai/dsh-loader-smoke'
import type {
  BobSkillCatalog, BobSkillChecks, BobSkillExported, BobSkillFailure, BobSkillInstallProgress, BobSkillPreview, BobSkillRemoved,
  BobUserSkills,
} from '../src/types.ts'
import { libraryServer, publishLibrary, release, signingKey, skillText } from './fixtures/skill-fixtures.ts'

const driver = fileURLToPath(new URL('./fixtures/driver.ts', import.meta.url))
const configPath = fileURLToPath(new URL('./fixtures/bob-skills.patch.yml', import.meta.url))
const bundled = fileURLToPath(new URL('../skills', import.meta.url))
const repoTsconfig = fileURLToPath(new URL('../../../../tsconfig.json', import.meta.url))

const ABSENT = '@deepseek-ai/dsh-bob-e2e-absent'
const LIBRARY = [
  release('bob-ppt-outline', '1.0.0', [['SKILL.md', skillText('bob-ppt-outline')], ['references/structure.md', '# 结构']], { title: 'PPT 大纲', category: '办公' }),
  release('bob-weekly-report', '1.1.0', [['SKILL.md', skillText('bob-weekly-report', '# 周报\n\n按四部分整理。\n')]], { title: '周报 / 日报整理', category: '办公' }),
  release('bob-data-cleaner', '1.1.0', [['SKILL.md', skillText('bob-data-cleaner')], ['scripts/clean.py', 'print(1)\n']], { title: '表格清洗', category: '数据' }),
  release('bob-voice-memo', '1.0.0', [['SKILL.md', skillText('bob-voice-memo')]], { title: '语音备忘', components: [{ kind: 'enable-bundle', name: ABSENT }] }),
  release('bob-mac-only', '1.0.0', [['SKILL.md', skillText('bob-mac-only')]], { title: '只在其他系统', platforms: ['plan9-mips'] }),
]

interface Result {
  readonly catalog: BobSkillCatalog
  readonly preview: BobSkillPreview
  readonly installed: readonly BobSkillInstallProgress[]
  readonly updated: readonly BobSkillInstallProgress[]
  readonly missingComponent: readonly BobSkillInstallProgress[]
  readonly unsupported: readonly BobSkillInstallProgress[]
  readonly user: BobUserSkills
  readonly exported: BobSkillExported | BobSkillFailure
  readonly checked: BobSkillChecks | BobSkillFailure
  readonly removed: BobSkillRemoved
  readonly voiceMemoWritten: boolean
  readonly loaded?: { readonly name: string; readonly description: string }
  readonly weeklyUpdated: boolean
  readonly saveSkill?: { readonly name: string; readonly invocation: unknown }
  readonly afterRemoval?: string
}

describe('bob-skills through the production headless profile', () => {
  it('installs a verified skill from the library, updates AI Helper\'s copy, exports the user\'s skill and removes one', async () => {
    const key = signingKey()
    const library = await libraryServer()
    publishLibrary(library, key, LIBRARY)
    let result: Result | undefined
    let zip: Uint8Array | undefined
    const { stderr } = await runLoaderSmoke({
      label: 'bob-skills headless smoke',
      tempDirPrefix: 'bob-skills-e2e-',
      binScript: driver,
      libBinScript: driver,
      configPath,
      tsconfigPath: repoTsconfig,
      env: {
        BOB_SKILLS_E2E_CATALOG: `${library.origin}/catalog.json`,
        BOB_SKILLS_E2E_BUNDLED: bundled,
        BOB_SKILLS_E2E_KEY_ID: key.id,
        BOB_SKILLS_E2E_PUBLIC_KEY: key.publicKey,
      },
      inspect: async (cwd) => {
        result = JSON.parse(await readFile(join(cwd, 'result.json'), 'utf8')) as Result
        zip = await readFile(join(cwd, '.dsh', 'exports', 'my-report.zip'))
      },
    })
    expect(stderr).not.toContain('UNHANDLED')
    if (result === undefined || zip === undefined) throw new Error(`no result; library requests: ${library.requests.join(', ')}`)
    expect(result.catalog.online).toEqual({ status: 'listed', issuedAt: 1_765_000_000 })
    const byId = new Map(result.catalog.skills.map(skill => [skill.id, skill]))
    expect(byId.get('bob-ppt-outline')).toMatchObject({ source: 'online', state: 'not-installed', version: '1.0.0', components: [] })
    expect(byId.get('bob-weekly-report')).toMatchObject({ source: 'online', state: 'outdated', version: '1.1.0', installedVersion: '1.0.0' })
    expect(byId.get('bob-code-review')).toMatchObject({ source: 'bundled', state: 'not-installed' })
    expect(byId.get('bob-voice-memo')).toMatchObject({ components: [{ kind: 'enable-bundle', name: ABSENT }] })
    expect(byId.get('bob-mac-only')).toMatchObject({ unsupported: { platforms: ['plan9-mips'] } })
    expect(result.preview).toMatchObject({ status: 'previewed', scripts: true, files: [{ path: 'SKILL.md', script: false }, { path: 'scripts/clean.py', script: true }] })
    expect(result.installed.at(-1)).toMatchObject({
      steps: [{ kind: 'files', name: 'bob-ppt-outline', state: 'done' }], result: { status: 'installed', entry: { state: 'installed', installedVersion: '1.0.0' } },
    })
    expect(result.loaded).toMatchObject({ name: 'bob-ppt-outline' })
    expect(result.updated.at(-1)?.result).toMatchObject({ status: 'installed', entry: { state: 'installed', installedVersion: '1.1.0' } })
    expect(result.weeklyUpdated).toBe(true)
    expect(result.missingComponent.at(-1)).toEqual({
      steps: [
        { kind: 'enable-bundle', name: ABSENT, state: 'failed', message: `${ABSENT} is not installed in this Bob Work` },
        { kind: 'files', name: 'bob-voice-memo', state: 'pending' },
      ],
      result: { status: 'failed', message: `${ABSENT} is not installed in this Bob Work` },
    })
    expect(result.voiceMemoWritten).toBe(false)
    expect(result.unsupported).toEqual([{ steps: [], result: { status: 'unsupported' } }])
    expect(result.saveSkill).toEqual({ name: 'save-skill', invocation: { modelInvocable: false, userInvocable: true } })
    expect(result.user.skills.map(skill => skill.id)).toEqual(['my-report'])
    expect(result.exported).toEqual({
      status: 'exported', path: expect.stringMatching(/\/\.dsh\/exports\/my-report\.zip$/) as string, contributeUrl: 'https://example.test/skills-library#contribute',
    })
    expect(Object.keys(unzipSync(zip))).toEqual(['SKILL.md'])
    expect(result.checked).toEqual({ status: 'not-installed' })
    expect(result.removed).toMatchObject({ status: 'removed', backup: expect.stringContaining('bob-ppt-outline-') as string })
    expect(result.afterRemoval).toBe('not-installed')
    expect(library.requests).not.toContain('/packages/bob-mac-only-1.0.0.zip')
  }, LOADER_SMOKE_TEST_TIMEOUT_MS)
})
