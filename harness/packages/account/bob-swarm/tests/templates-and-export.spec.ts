import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TemplateStore, TemplateStoreError, validateRoles } from '../src/templates.ts'
import { exportTemplateToSkillDirectory, toSkillId } from '../src/template-export.ts'
import type { SwarmTemplate } from '../src/types.ts'

function makeTemplate(id: string, name = id): SwarmTemplate {
  return {
    id,
    name,
    description: `描述: ${name}\n第二行 "引号"`,
    category: 'custom',
    mode: 'coordinator',
    maxFixRounds: 1,
    maxConcurrency: 2,
    leadPrompt: '协调',
    roles: [
      { slug: 'alpha', displayName: '甲', color: '#2563eb', roleSummary: '职责', systemPrompt: '提示词', writeAccess: 'inherit' },
    ],
  }
}

describe('bob-swarm templates & export reliability', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'bob-swarm-tpl-adv-'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('rejects reserved role names lead, all, and everyone', () => {
    for (const slug of ['lead', 'all', 'everyone']) {
      expect(() => validateRoles([
        { slug, displayName: 'X', color: '#000', roleSummary: '', systemPrompt: '', writeAccess: 'inherit' },
      ])).toThrow()
    }
  })

  it('protects corrupt JSON and invalid schema files from being silently overwritten', async () => {
    const file = join(dir, 'templates.json')
    await writeFile(file, '{corrupt json', 'utf8')
    const store = new TemplateStore(file)

    await expect(store.list()).rejects.toMatchObject({ code: 'corrupt-json' } satisfies Partial<TemplateStoreError>)
    await expect(store.save(makeTemplate('new-one'))).rejects.toMatchObject({ code: 'corrupt-json' })
    expect(await readFile(file, 'utf8')).toBe('{corrupt json')

    await writeFile(file, JSON.stringify({ version: 99, templates: [] }), 'utf8')
    await expect(store.list()).rejects.toMatchObject({ code: 'invalid-schema' })
    await expect(store.save(makeTemplate('new-two'))).rejects.toMatchObject({ code: 'invalid-schema' })
  })

  it('serializes concurrent saves without losing any custom template', async () => {
    const file = join(dir, 'templates.json')
    const store = new TemplateStore(file)
    await Promise.all([
      store.save(makeTemplate('tpl-1')),
      store.save(makeTemplate('tpl-2')),
      store.save(makeTemplate('tpl-3')),
      store.save(makeTemplate('tpl-4')),
      store.save(makeTemplate('tpl-5')),
    ])
    const listed = await store.list()
    for (let i = 1; i <= 5; i++) {
      expect(listed.some(t => t.id === `tpl-${String(i)}`)).toBe(true)
    }
  })

  it('generates collision-free skill IDs for distinct template IDs', () => {
    const ids = ['foo-bar', 'foo_bar', 'FooBar', 'foobar', 'a'.repeat(55) + '1', 'a'.repeat(55) + '2']
    const skillIds = ids.map(toSkillId)
    expect(new Set(skillIds).size).toBe(ids.length)
  })

  it('publishes three files transactionally, enforces allowedRoots, and refuses overwriting foreign dirs', async () => {
    const allowedRoot = join(dir, 'exports')
    const outsideRoot = join(dir, 'outside')
    const tpl = makeTemplate('my_team', '我的小队')

    await expect(exportTemplateToSkillDirectory(tpl, outsideRoot, { allowedRoots: [allowedRoot] }))
      .rejects.toThrow('超出允许范围')

    const exported = await exportTemplateToSkillDirectory(tpl, allowedRoot, { allowedRoots: [allowedRoot] })
    expect(exported.files).toHaveLength(3)
    const skillMd = await readFile(join(exported.directory, 'SKILL.md'), 'utf8')
    expect(skillMd).toContain(`name: ${exported.skillId}`)
    expect(skillMd).toContain('\\"引号\\"')

    // Re-exporting same template succeeds cleanly.
    const reexported = await exportTemplateToSkillDirectory(makeTemplate('my_team', '我的小队v2'), allowedRoot, { allowedRoots: [allowedRoot] })
    expect(reexported.directory).toBe(exported.directory)

    // Foreign directory with unrelated content must be rejected.
    const foreignSkillId = toSkillId('foreign-skill')
    const foreignDir = join(allowedRoot, 'skills', foreignSkillId)
    await mkdir(foreignDir, { recursive: true })
    await writeFile(join(foreignDir, 'README.md'), 'user files', 'utf8')
    await expect(exportTemplateToSkillDirectory(makeTemplate('foreign-skill'), allowedRoot, { allowedRoots: [allowedRoot] }))
      .rejects.toThrow('拒绝覆盖')
  })
})
