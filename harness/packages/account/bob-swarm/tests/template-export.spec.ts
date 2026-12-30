import { z } from 'zod'
import { frontMatterOf, checkSkill } from '@deepseek-ai/dsh-bob-skills/src/package.ts'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BUILTIN_TEMPLATES } from '../src/templates.ts'
import {
  buildSkillBundle,
  exportTemplateToSkillDirectory,
  parseImportedTemplateJson,
  toSkillId,
} from '../src/template-export.ts'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('bob-swarm template export & import', () => {
  it('builds valid skills-library bundle metadata and SKILL.md', () => {
    const template = BUILTIN_TEMPLATES[0]
    expect(template).toBeDefined()
    if (template === undefined) return

    const bundle = buildSkillBundle(template)
    expect(bundle.skillId).toBe(toSkillId(template.id))
    const meta = z.object({
      id: z.string(), components: z.array(z.object({ kind: z.string(), name: z.string() })),
    }).parse(JSON.parse(bundle.skillJson))
    expect(meta.id).toBe(bundle.skillId)
    expect(meta.components[0]?.name).toBe('@deepseek-ai/dsh-bob-swarm')
    expect(bundle.skillMd).toContain(`name: ${bundle.skillId}`)
    expect(bundle.skillMd).toContain(template.name)
  })

  it('writes bundle files to disk and round-trips through JSON import without overwriting builtins', async () => {
    const template = BUILTIN_TEMPLATES[1]
    expect(template).toBeDefined()
    if (template === undefined) return

    const outDir = mkdtempSync(join(tmpdir(), 'bob-swarm-export-'))
    tempDirs.push(outDir)

    const result = await exportTemplateToSkillDirectory(template, outDir)
    expect(result.files).toHaveLength(3)
    const rawTemplate = readFileSync(join(result.directory, 'template.json'), 'utf8')
    const imported = parseImportedTemplateJson(rawTemplate)
    expect(imported.id).not.toBe(template.id)
    expect(imported.id.startsWith(`custom-${template.id}-`)).toBe(true)
    expect(imported.builtin).toBe(false)
    expect(imported.roles.length).toBe(template.roles.length)
  })

  it('rejects malformed template JSON payloads', () => {
    expect(() => parseImportedTemplateJson('{bad json')).toThrow('解析失败')
  })
})


it('keeps normalized ids distinct and passes the installed skill reader', () => {
  expect(toSkillId('swarm-dev')).not.toBe(toSkillId('dev-3373be02'))
  for (const description of ['   ', 'a: "b" #\\n---\\n文案']) {
    const bundle = buildSkillBundle({ ...BUILTIN_TEMPLATES[0]!, id: 'a--b', description })
    const meta = z.object({ id: z.string(), summary: z.string() }).parse(JSON.parse(bundle.skillJson))
    const files = new Map([['SKILL.md', Buffer.from(bundle.skillMd)], ['skill.json', Buffer.from(bundle.skillJson)],
      ['template.json', Buffer.from(bundle.templateJson)]])
    const front = frontMatterOf(bundle.skillMd)
    expect(front).toEqual({ name: meta.id, description: meta.summary })
    expect(checkSkill(files, { maxEntries: 3, maxUnpackedBytes: 100000 })).toEqual(front)
  }
})


it.each([
  ['v2.3', '2.3.1'], ['3.0.0-rc.2', '3.0.0'], ['4.5.999999999', '4.6.0'],
  ['999999999.999999999.999999999', null], ['nightly', null],
])('preserves version ordering when editing %s', async (version, expected) => {
  const dir = mkdtempSync(join(tmpdir(), 'swarm-version-'))
  tempDirs.push(dir)
  const template = { ...BUILTIN_TEMPLATES[0]!, id: 'test-version' }
  const result = await exportTemplateToSkillDirectory(template, dir)
  const path = join(result.directory, 'skill.json')
  const read = () => z.looseObject({ version: z.string() }).parse(JSON.parse(readFileSync(path, 'utf8')))
  writeFileSync(path, JSON.stringify({ ...read(), version }))
  const update = exportTemplateToSkillDirectory({ ...template, description: 'edited' }, dir)
  if (expected === null) {
    await expect(update).rejects.toThrow()
    expect(read().version).toBe(version)
  } else {
    await update
    expect(read().version).toBe(expected)
  }
})
