import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BUILTIN_TEMPLATES, TemplateStore, validateRoles } from '../src/templates.ts'
import type { SwarmTemplate } from '../src/types.ts'

describe('bob-swarm templates', () => {
  let dir: string
  let store: TemplateStore

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'bob-swarm-templates-'))
    store = new TemplateStore(join(dir, 'templates.json'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('ships four valid builtin Chinese templates', () => {
    expect(BUILTIN_TEMPLATES.length).toBe(4)
    for (const tpl of BUILTIN_TEMPLATES) {
      expect(() => validateRoles(tpl.roles)).not.toThrow()
      expect(tpl.builtin).toBe(true)
    }
  })

  it('rejects duplicate or reserved role slugs', () => {
    expect(() => validateRoles([
      { slug: 'lead', displayName: '队长', color: '#000', roleSummary: '', systemPrompt: '', writeAccess: 'inherit' },
    ])).toThrow()
    expect(() => validateRoles([
      { slug: 'writer', displayName: '文案1', color: '#000', roleSummary: '', systemPrompt: '', writeAccess: 'inherit' },
      { slug: 'writer', displayName: '文案2', color: '#111', roleSummary: '', systemPrompt: '', writeAccess: 'inherit' },
    ])).toThrow()
  })

  it('persists custom templates atomically and protects builtins', async () => {
    const custom: SwarmTemplate = {
      id: 'my-squad',
      name: '我的小队',
      description: '测试自定义模板',
      category: 'custom',
      mode: 'coordinator',
      maxFixRounds: 1,
      maxConcurrency: 2,
      leadPrompt: '协调团队',
      roles: [
        { slug: 'alpha', displayName: '甲', color: '#2563eb', roleSummary: '负责调研', systemPrompt: '调研', writeAccess: 'read-only' },
      ],
    }

    await store.save(custom)
    const listed = await store.list()
    expect(listed.length).toBe(BUILTIN_TEMPLATES.length + 1)
    expect(listed.find(t => t.id === 'my-squad')?.builtin).toBe(false)

    await expect(store.delete('marketing-creative')).rejects.toThrow()
    await expect(store.save({ ...custom, id: 'marketing-creative' })).rejects.toThrow()

    await store.delete('my-squad')
    expect((await store.list()).length).toBe(BUILTIN_TEMPLATES.length)
  })
})
