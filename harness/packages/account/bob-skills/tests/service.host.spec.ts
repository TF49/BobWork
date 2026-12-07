/**
 * The skills service with a stand-in Bob account: the merged catalog with the site's signed one, previews and package
 * verification, installs, updates and removal in a real skills directory, the user's skills and submissions.
 */
import { randomBytes } from 'node:crypto'
import { readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { BobSkillRead, BobSkillRequest } from '@deepseek-ai/dsh-bob-account/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SkillRegistration } from '@deepseek-ai/dsh-skill'
import type { PeerId, RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import BobSkills from '../src/index.ts'
import { SAVE_SKILL } from '../src/save-skill.ts'
import type { BobSkillEntry, Config } from '../src/index.ts'
import { digest, filesOf, signedCatalog, signingKey, skillText, storedZip, temporaryDir, writeTree } from './fixtures/skill-fixtures.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    /** Test-only non-owner caller of the skills Remote methods. */
    'bob-skills-test-guest': { readonly kind: 'bob-skills-test-guest' }
  }
}

const BUNDLED = fileURLToPath(new URL('../skills', import.meta.url))
const KEY = signingKey()

interface Release {
  readonly id: string
  readonly version: string
  readonly title?: string
  readonly category?: string
  readonly zip: Uint8Array
}

function release(id: string, version: string, files: readonly (readonly [string, string])[], extra: Partial<Release> = {}): Release {
  return { id, version, zip: storedZip(files), ...extra }
}

const PPT = release('ppt-outline', '1.0.0', [['SKILL.md', skillText('ppt-outline')], ['references/structure.md', '# s']], { title: 'PPT 大纲', category: '办公' })
const CLEANER = release('data-cleaner', '1.0.0', [['SKILL.md', skillText('data-cleaner')], ['scripts/clean.py', 'print(1)']], { title: '表格清洗', category: '数据' })
const WEEKLY = release('bob-weekly-report', '1.1.0', [['SKILL.md', skillText('bob-weekly-report', 'v1.1')]], { title: '周报 / 日报整理', category: '办公' })
const REVIEW_OLD = release('bob-code-review', '0.9.0', [['SKILL.md', skillText('bob-code-review')]])
const RELEASES = [PPT, CLEANER, WEEKLY, REVIEW_OLD]

function manifest(releases: readonly Release[], version = 1) {
  return {
    version, issued_at: 1_765_000_000,
    skills: releases.map(item => ({
      id: item.id, title: item.title ?? item.id, summary: `${item.id} summary`, category: item.category ?? '编程', tags: ['t'],
      version: item.version, sha256: digest(item.zip), size: item.zip.byteLength, url: `/api/skills/packages/${item.id}/${item.version}`,
    })),
  }
}

const answered = (body: unknown, httpStatus = 200): BobSkillRead => ({ status: 'answered', httpStatus, body })

type Handler = (request: BobSkillRequest) => BobSkillRead | Promise<BobSkillRead>

/** A site that serves a catalog of `releases` and their packages. */
function site(releases: readonly Release[] = RELEASES, version = 1): Handler {
  return (request) => {
    if (request.kind === 'catalog') return answered({ success: true, data: signedCatalog(KEY, manifest(releases, version)) })
    if (request.kind === 'package') {
      const found = releases.find(item => request.path === `/api/skills/packages/${item.id}/${item.version}`)
      return found === undefined ? answered({ success: false, message: 'not found' }, 404) : { status: 'answered', httpStatus: 200, body: undefined, bytes: found.zip }
    }
    return answered({ success: false, message: 'unexpected' }, 500)
  }
}

async function setup(handler: Handler = site(), config: Partial<Config> = {}) {
  const base = await temporaryDir('bob-skills-service-')
  const skillsRoot = join(base, 'skills')
  const root = join(base, 'data')
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const requests: BobSkillRequest[] = []
  let current = handler
  ctx.provide('bobAccount', {
    skillRequest: async (request: BobSkillRequest) => {
      requests.push(request)
      return await current(request)
    },
  } as never)
  const registered: SkillRegistration[] = []
  ctx.provide('skills', { register: (skill: SkillRegistration) => { registered.push(skill); return () => {} } } as never)
  await ctx.plugin(BobSkills, { skillsRoot, root, bundledDir: BUNDLED, catalogKeys: { [KEY.id]: KEY.publicKey }, ...config })
  const logger = ctx.bobSkills['ctx'].logger
  return {
    ctx, skillsRoot, root, requests, registered,
    info: vi.spyOn(logger, 'info'),
    serve: (next: Handler) => { current = next },
  }
}

function guest(ctx: Context): Context {
  const signal = new AbortController().signal
  const invocation = {
    request: { namespace: 'bobSkills', method: 'catalog', args: {} },
    service: 'bobSkills',
    peer: { id: brandString<PeerId>('guest'), ctx, principal: { kind: 'bob-skills-test-guest' }, interactions: 'answer', signal, dispose: async () => {} },
    signal,
    uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
  } satisfies RemoteInvocation
  return ctx.extend({ invocation })
}

const signal = (): AbortSignal => new AbortController().signal

function entry(skills: readonly BobSkillEntry[], id: string): BobSkillEntry {
  const found = skills.find(skill => skill.id === id)
  if (found === undefined) throw new Error(`no ${id} in the catalog`)
  return found
}

describe('loading', () => {
  it('refuses directories that are not absolute and keys that do not match their id', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    ctx.provide('bobAccount', {} as never)
    ctx.provide('skills', { register: () => () => {} } as never)
    const valid = { skillsRoot: '/s', root: '/r', bundledDir: '/b' }
    for (const field of ['skillsRoot', 'root', 'bundledDir'] as const) {
      await expect(ctx.plugin(BobSkills, { ...valid, [field]: 'relative' }))
        .rejects.toThrow(`bob-skills: ${field} must be an absolute directory, got "relative"`)
    }
    await expect(ctx.plugin(BobSkills, { ...valid, catalogKeys: { wrong: KEY.publicKey } })).rejects.toThrow(`bob-skills: catalog key wrong has id ${KEY.id}`)
  })

  it('registers save-skill for the user only, writing into the skills directory', async () => {
    const { registered, skillsRoot } = await setup()
    expect(registered).toHaveLength(1)
    const [skill] = registered
    expect(skill).toMatchObject({ name: SAVE_SKILL, source: 'runtime', invocation: { modelInvocable: false, userInvocable: true } })
    expect(skill?.content).toContain(join(skillsRoot, '<name>', 'SKILL.md'))
    expect(skill?.content.replaceAll(skillsRoot, '<skills>')).toMatchInlineSnapshot(`
      "# 保存为技能

      把这次对话里已经完成的任务整理成一个技能，以后遇到同类任务时可以照着做。技能是一个目录，里面的 SKILL.md 写明什么时候用、怎么做。

      ## 步骤

      1. 回顾这次对话：用户要做什么，你实际是怎么做的，哪些步骤、检查和工具起了作用，用户纠正过哪些地方。只保留下次同类任务还用得上的做法；这次特有的文件名、数据、结论和个人信息不要写进去。
      2. 起一个名字：小写英文字母、数字和连字符，能看出用途，例如 \`quarterly-sales-report\`。先确认 \`<skills>/<name>\` 不存在；已存在就换一个名字，不要覆盖或修改已有的技能。
      3. 用 write 工具写 \`<skills>/<name>/SKILL.md\`，开头是这样的 front matter：

         \`\`\`
         ---
         name: <name>
         description: <一句话说清做什么，再写用户说哪些话、给出什么材料时使用>
         ---
         \`\`\`

         正文依次写：目标；编号的步骤，每一步具体到别人可以照做；完成前的检查清单；容易出错的地方。正文控制在 300 行以内。
      4. 确实需要时，才在同一目录下加 \`scripts/\` 中的脚本或 \`references/\` 中的参考资料，并在 SKILL.md 里写明什么时候用它们。
      5. 写完后告诉用户：技能的名字和路径，它会在什么情况下被用上，以及在新对话里输入 \`/<name>\` 可以直接调用。

      如果这次对话还没有完成任何可以复用的任务，说明原因，请用户先完成任务，不要写文件。
      "
    `)
  })
  // File links on Windows need privileges that some test hosts lack.
  it.skipIf(process.platform === 'win32')('fails the catalog when a shipped skill holds a link', async () => {
    const bundled = await temporaryDir('bob-skills-bundled-')
    await writeTree(bundled, {
      'catalog.json': JSON.stringify([{ id: 'a', title: 'A', summary: '', category: 'c', tags: [], version: '1.0.0' }]),
      'a/SKILL.md': skillText('a'),
    })
    await symlink(join(bundled, 'a', 'SKILL.md'), join(bundled, 'a', 'linked.md'))
    const { ctx } = await setup(site(), { bundledDir: bundled, catalogKeys: {} })
    await expect(ctx.bobSkills.catalog({ refresh: false }, signal())).rejects.toThrow('bob-skills: shipped skill a holds a link')
  })
})

describe('owner checks', () => {
  it('serves only the owner', async () => {
    const { ctx } = await setup()
    const other = guest(ctx)
    const refusal = { code: 'bobSkills/owner-only' }
    await expect(other.bobSkills.catalog({ refresh: false }, signal())).rejects.toMatchObject(refusal)
    await expect(other.bobSkills.preview('a', '1.0.0', signal())).rejects.toMatchObject(refusal)
    await expect(other.bobSkills.installSkill('a', '1.0.0', signal())).rejects.toMatchObject(refusal)
    await expect(other.bobSkills.removeSkill('a')).rejects.toMatchObject(refusal)
    await expect(other.bobSkills.userSkills()).rejects.toMatchObject(refusal)
    await expect(other.bobSkills.submit({ id: 'a', title: 't', summary: 's', category: 'c', tags: [] }, signal())).rejects.toMatchObject(refusal)
    await expect(other.bobSkills.submissions(signal())).rejects.toMatchObject(refusal)
  })
})

describe('catalog', () => {
  it('lists the shipped skills by category and title without a key to verify the site\'s catalog', async () => {
    const { ctx, requests } = await setup(site(), { catalogKeys: {} })
    const catalog = await ctx.bobSkills.catalog({ refresh: false }, signal())
    expect(catalog.online).toEqual({ status: 'no-key' })
    expect(catalog.skills.map(skill => [skill.category, skill.id, skill.source, skill.state, skill.version])).toEqual([
      ['办公', 'bob-meeting-minutes', 'bundled', 'not-installed', '1.0.0'],
      ['办公', 'bob-weekly-report', 'bundled', 'not-installed', '1.0.0'],
      ['编程', 'bob-code-review', 'bundled', 'not-installed', '1.0.0'],
      ['编程', 'bob-commit-message', 'bundled', 'not-installed', '1.0.0'],
    ])
    expect(requests).toEqual([])
  })

  it('merges the site\'s verified catalog, where the higher version of a skill wins', async () => {
    const { ctx } = await setup()
    const catalog = await ctx.bobSkills.catalog({ refresh: false }, signal())
    expect(catalog.online).toEqual({ status: 'listed', issuedAt: 1_765_000_000 })
    expect(entry(catalog.skills, 'bob-weekly-report')).toMatchObject({ source: 'online', version: '1.1.0' })
    expect(entry(catalog.skills, 'bob-code-review')).toMatchObject({ source: 'bundled', version: '1.0.0' })
    expect(entry(catalog.skills, 'ppt-outline')).toEqual({
      id: 'ppt-outline', title: 'PPT 大纲', summary: 'ppt-outline summary', category: '办公', tags: ['t'], version: '1.0.0', source: 'online', state: 'not-installed',
    })
    expect(catalog.skills).toHaveLength(6)
  })

  it('reports why the site\'s catalog is missing', async () => {
    const online = async (read: BobSkillRead | Error) => {
      const { ctx } = await setup(() => {
        if (read instanceof Error) throw read
        return read
      })
      return (await ctx.bobSkills.catalog({ refresh: false }, signal())).online
    }
    expect(await online({ status: 'signed-out' })).toEqual({ status: 'signed-out' })
    expect(await online({ status: 'unavailable' })).toEqual({ status: 'unavailable' })
    expect(await online({ status: 'too-large' })).toEqual({ status: 'unavailable' })
    expect(await online(answered({ success: false, message: 'not found' }, 404))).toEqual({ status: 'missing' })
    expect(await online(answered({ success: false, message: 'no signing key' }, 503))).toEqual({ status: 'refused', message: 'no signing key' })
    expect(await online(answered({ success: false }))).toEqual({ status: 'refused', message: 'HTTP 200' })
    expect(await online(answered([], 500))).toEqual({ status: 'refused', message: 'HTTP 500' })
    expect(await online(answered({ success: true, data: { ...signedCatalog(KEY, manifest([])), signature: 'AAAA' } })))
      .toEqual({ status: 'unverified', message: 'the catalog signature does not verify' })
    await expect(online(new Error('broken'))).rejects.toThrow('broken')
  })

  it('reuses a recent read unless asked to refresh, and reads again after a failed read', async () => {
    const test = await setup()
    await test.ctx.bobSkills.catalog({ refresh: false }, signal())
    await test.ctx.bobSkills.catalog({ refresh: false }, signal())
    expect(test.requests).toHaveLength(1)
    await test.ctx.bobSkills.catalog({ refresh: true }, signal())
    expect(test.requests).toHaveLength(2)
    test.serve(() => { throw new Error('lost') })
    await expect(test.ctx.bobSkills.catalog({ refresh: true }, signal())).rejects.toThrow('lost')
    test.serve(site())
    expect((await test.ctx.bobSkills.catalog({ refresh: false }, signal())).online.status).toBe('listed')
    expect(test.requests).toHaveLength(4)
  })

  it('reads again once the read is older than the configured age', async () => {
    const test = await setup(site(), { catalogMaxAgeMs: 0 })
    await test.ctx.bobSkills.catalog({ refresh: false }, signal())
    await new Promise(resolve => setTimeout(resolve, 5))
    await test.ctx.bobSkills.catalog({ refresh: false }, signal())
    expect(test.requests).toHaveLength(2)
  })

  it('refuses a catalog older than one verified before', async () => {
    const test = await setup(site(RELEASES, 5))
    expect((await test.ctx.bobSkills.catalog({ refresh: false }, signal())).online.status).toBe('listed')
    expect(JSON.parse(await readFile(join(test.root, 'catalog-version.json'), 'utf8'))).toEqual({ version: 5 })
    test.serve(site(RELEASES, 3))
    expect((await test.ctx.bobSkills.catalog({ refresh: true }, signal())).online)
      .toEqual({ status: 'unverified', message: 'the catalog is version 3, older than version 5 seen before' })
    test.serve(site(RELEASES, 5))
    expect((await test.ctx.bobSkills.catalog({ refresh: true }, signal())).online.status).toBe('listed')
    await writeFile(join(test.root, 'catalog-version.json'), 'not json')
    test.serve(site(RELEASES, 2))
    expect((await test.ctx.bobSkills.catalog({ refresh: true }, signal())).online.status).toBe('listed')
    await writeFile(join(test.root, 'catalog-version.json'), '{"version":"9"}')
    expect((await test.ctx.bobSkills.catalog({ refresh: true }, signal())).online.status).toBe('listed')
  })
})

describe('previews', () => {
  it('lists the files of a shipped skill and of a verified package, marking scripts', async () => {
    const { ctx, requests } = await setup()
    expect(await ctx.bobSkills.preview('bob-commit-message', '1.0.0', signal())).toEqual({
      status: 'previewed', id: 'bob-commit-message', version: '1.0.0', scripts: false,
      files: [{ path: 'SKILL.md', size: expect.any(Number) as number, script: false }],
    })
    expect(await ctx.bobSkills.preview('data-cleaner', '1.0.0', signal())).toMatchObject({
      status: 'previewed', scripts: true,
      files: [{ path: 'SKILL.md', script: false }, { path: 'scripts/clean.py', script: true }],
    })
    await ctx.bobSkills.preview('data-cleaner', '1.0.0', signal())
    expect(requests.filter(request => request.kind === 'package')).toEqual([{ kind: 'package', path: '/api/skills/packages/data-cleaner/1.0.0', maxBytes: 5 << 20 }])
  })

  it('keeps the packages of the four most recent previews', async () => {
    const releases = ['a', 'b', 'c', 'd', 'e'].map(id => release(`skill-${id}`, '1.0.0', [['SKILL.md', skillText(`skill-${id}`)]]))
    const { ctx, requests } = await setup(site(releases))
    for (const item of releases) await ctx.bobSkills.preview(item.id, '1.0.0', signal())
    await ctx.bobSkills.preview('skill-e', '1.0.0', signal())
    await ctx.bobSkills.preview('skill-a', '1.0.0', signal())
    expect(requests.filter(request => request.kind === 'package')).toHaveLength(6)
  })

  it('refuses an unknown skill, a version the catalog no longer lists, and malformed arguments', async () => {
    const { ctx } = await setup()
    expect(await ctx.bobSkills.preview('absent', '1.0.0', signal())).toEqual({ status: 'unknown' })
    expect(await ctx.bobSkills.preview('ppt-outline', '0.1.0', signal())).toEqual({ status: 'unknown' })
    await expect(ctx.bobSkills.preview('Bad Id', '1.0.0', signal())).rejects.toMatchObject({ code: 'bobSkills/invalid' })
    await expect(ctx.bobSkills.preview('ppt-outline', 'one', signal())).rejects.toMatchObject({ code: 'bobSkills/invalid' })
  })

  it('refuses a package that does not arrive, differs from the signed catalog, or is no skill', async () => {
    const bad = release('broken', '1.0.0', [['notes.md', 'x']])
    const big = release('big', '1.0.0', Array.from({ length: 4 }, (_, index) => [`f${String(index)}.md`, 'x'] as const))
    const preview = async (read: (request: BobSkillRequest) => BobSkillRead | undefined, id: string, config: Partial<Config> = {}) => {
      const serve = site([PPT, bad, big])
      const { ctx } = await setup(request => read(request) ?? serve(request), config)
      return await ctx.bobSkills.preview(id, '1.0.0', signal())
    }
    const onPackage = (answer: BobSkillRead) => (request: BobSkillRequest) => request.kind === 'package' ? answer : undefined
    expect(await preview(onPackage({ status: 'signed-out' }), 'ppt-outline')).toEqual({ status: 'signed-out' })
    expect(await preview(onPackage({ status: 'too-large' }), 'ppt-outline')).toEqual({ status: 'too-large' })
    expect(await preview(onPackage(answered({ success: false, message: 'gone' }, 404)), 'ppt-outline')).toEqual({ status: 'refused', message: 'gone' })
    expect(await preview(onPackage({ status: 'answered', httpStatus: 200, body: undefined, bytes: CLEANER.zip }), 'ppt-outline'))
      .toEqual({ status: 'unverified', message: 'the package differs from the signed catalog' })
    expect(await preview(() => undefined, 'broken')).toEqual({ status: 'unverified', message: 'no SKILL.md at the top level' })
    expect(await preview(() => undefined, 'big', { maxEntries: 3 })).toEqual({ status: 'too-large' })
  })
})

describe('installs and removal', () => {
  it('installs a skill, reports the current version, and lists it as installed', async () => {
    const { ctx, skillsRoot, info } = await setup()
    const installed = await ctx.bobSkills.installSkill('ppt-outline', '1.0.0', signal())
    expect(installed).toMatchObject({ status: 'installed', entry: { id: 'ppt-outline', state: 'installed', installedVersion: '1.0.0' } })
    expect(await readFile(join(skillsRoot, 'ppt-outline', 'references', 'structure.md'), 'utf8')).toBe('# s')
    expect(info).toHaveBeenCalledWith('bob-skills: installed %s %s from the %s catalog', 'ppt-outline', '1.0.0', 'online')
    expect(await ctx.bobSkills.installSkill('ppt-outline', '1.0.0', signal())).toEqual({ status: 'current' })
    expect(entry((await ctx.bobSkills.catalog({ refresh: false }, signal())).skills, 'ppt-outline').state).toBe('installed')
  })

  it('updates an unchanged copy installed at an older version', async () => {
    const { ctx, skillsRoot } = await setup()
    await ctx.bobSkills.store.install('bob-weekly-report', '1.0.0', filesOf({ 'SKILL.md': skillText('bob-weekly-report') }), false)
    const before = entry((await ctx.bobSkills.catalog({ refresh: false }, signal())).skills, 'bob-weekly-report')
    expect(before).toMatchObject({ state: 'outdated', installedVersion: '1.0.0', version: '1.1.0', source: 'online' })
    expect(await ctx.bobSkills.installSkill('bob-weekly-report', '1.1.0', signal()))
      .toMatchObject({ status: 'installed', entry: { state: 'installed', installedVersion: '1.1.0' } })
    expect(await readFile(join(skillsRoot, 'bob-weekly-report', 'SKILL.md'), 'utf8')).toContain('v1.1')
  })

  it('leaves entries alone that Bob Work did not install or that changed since', async () => {
    const { ctx, skillsRoot } = await setup()
    await writeTree(skillsRoot, { 'ppt-outline/SKILL.md': skillText('ppt-outline') })
    expect(await ctx.bobSkills.installSkill('ppt-outline', '1.0.0', signal())).toEqual({ status: 'conflict' })
    await ctx.bobSkills.installSkill('bob-commit-message', '1.0.0', signal())
    await writeFile(join(skillsRoot, 'bob-commit-message', 'SKILL.md'), 'mine now')
    expect(await ctx.bobSkills.installSkill('bob-commit-message', '1.0.0', signal())).toEqual({ status: 'modified' })
    const skills = (await ctx.bobSkills.catalog({ refresh: false }, signal())).skills
    expect(entry(skills, 'ppt-outline').state).toBe('conflict')
    expect(entry(skills, 'bob-commit-message')).toMatchObject({ state: 'modified', installedVersion: '1.0.0' })
    expect(await ctx.bobSkills.installSkill('absent', '1.0.0', signal())).toEqual({ status: 'unknown' })
  })

  it('passes on a package failure and keeps serving after a failed install', async () => {
    const test = await setup(request => request.kind === 'package' ? { status: 'unavailable' } : site()(request))
    expect(await test.ctx.bobSkills.installSkill('ppt-outline', '1.0.0', signal())).toEqual({ status: 'unavailable' })
    vi.spyOn(test.ctx.bobSkills.store, 'install').mockRejectedValueOnce(new Error('disk full'))
    await expect(test.ctx.bobSkills.installSkill('bob-commit-message', '1.0.0', signal())).rejects.toThrow('disk full')
    expect(await test.ctx.bobSkills.installSkill('bob-commit-message', '1.0.0', signal())).toMatchObject({ status: 'installed' })
  })

  it('moves a removed skill into the backups, changed or not, and refuses others', async () => {
    const { ctx, skillsRoot, root, info } = await setup()
    await ctx.bobSkills.installSkill('bob-commit-message', '1.0.0', signal())
    await writeFile(join(skillsRoot, 'bob-commit-message', 'extra.md'), 'mine')
    const removed = await ctx.bobSkills.removeSkill('bob-commit-message')
    expect(removed).toEqual({ status: 'removed', backup: expect.stringMatching(new RegExp(`^${join(root, 'backups', 'bob-commit-message-')}`)) as string })
    expect(info).toHaveBeenCalledWith('bob-skills: removed %s into %s', 'bob-commit-message', 'backup' in removed ? removed.backup : '')
    expect(await ctx.bobSkills.removeSkill('bob-commit-message')).toEqual({ status: 'not-installed' })
    await writeTree(skillsRoot, { 'mine/SKILL.md': skillText('mine') })
    expect(await ctx.bobSkills.removeSkill('mine')).toEqual({ status: 'conflict' })
    await expect(ctx.bobSkills.removeSkill('Bad Id')).rejects.toMatchObject({ code: 'bobSkills/invalid' })
  })
})

describe('the user\'s skills and submissions', () => {
  const INPUT = { id: 'mine', title: '我的技能', summary: '做一件事', category: '办公', tags: ['周报', '汇报'] }
  const VIEW = {
    id: 7, user_id: 101, username: 'demo', title: '我的技能', summary: '做一件事', category: '办公', tags: ['周报'], skill_id: 'mine', version: '1.0.0',
    skill_name: 'mine', skill_description: 'd', sha256: 'x', size: 1, file_count: 1, has_scripts: false, status: 'pending', reject_reason: '',
    reviewed_at: 0, created_at: 1_765_000_000,
  }

  it('lists the skills the user owns', async () => {
    const { ctx, skillsRoot } = await setup()
    await writeTree(skillsRoot, { 'mine/SKILL.md': skillText('mine') })
    await ctx.bobSkills.installSkill('bob-commit-message', '1.0.0', signal())
    expect((await ctx.bobSkills.userSkills()).skills.map(skill => skill.id)).toEqual(['mine'])
  })

  it('zips a skill of the user and submits it with what the user says about it', async () => {
    const { ctx, skillsRoot, requests, info } = await setup(request => request.kind === 'submit' ? answered({ success: true, data: VIEW }) : site()(request))
    await writeTree(skillsRoot, { 'mine/SKILL.md': skillText('mine'), 'mine/refs/a.md': 'a' })
    expect(await ctx.bobSkills.submit(INPUT, signal())).toEqual({
      status: 'submitted', submission: { id: 7, title: '我的技能', skillId: 'mine', version: '1.0.0', status: 'pending', createdAt: 1_765_000_000 },
    })
    const sent = requests.find(request => request.kind === 'submit')
    if (sent?.kind !== 'submit') throw new Error('no submission was sent')
    expect(Object.fromEntries([...sent.form.entries()].filter(([, value]) => typeof value === 'string')))
      .toEqual({ title: '我的技能', summary: '做一件事', category: '办公', tags: '周报,汇报', skill_id: 'mine' })
    const file = sent.form.get('file')
    expect(file instanceof File ? [file.name, file.type] : file).toEqual(['mine.zip', 'application/zip'])
    expect(info).toHaveBeenCalledWith('bob-skills: submitted %s as submission %d', 'mine', 7)
  })

  it('refuses input that is not a skill of the user\'s, or too large, before anything is sent', async () => {
    const { ctx, skillsRoot, requests } = await setup(site(), { maxEntries: 3, maxPackageBytes: 1_024, maxUnpackedBytes: 4_096 })
    await expect(ctx.bobSkills.submit({ ...INPUT, title: ' ' }, signal())).rejects.toMatchObject({ code: 'bobSkills/invalid' })
    expect(await ctx.bobSkills.submit(INPUT, signal())).toEqual({ status: 'invalid', message: 'mine is not a skill of yours with a valid SKILL.md' })
    await writeTree(skillsRoot, { 'mine/SKILL.md': skillText('mine') })
    // A link or an unsafe name appearing between the ownership check and the read stands in for a concurrent change.
    vi.spyOn(ctx.bobSkills.store, 'userFiles').mockResolvedValueOnce('link')
    expect(await ctx.bobSkills.submit(INPUT, signal())).toEqual({ status: 'invalid', message: 'mine holds a link or a special file' })
    vi.spyOn(ctx.bobSkills.store, 'userFiles').mockResolvedValueOnce(filesOf({ 'SKILL.md': skillText('mine'), 'refs/../x.md': 'x' }))
    expect(await ctx.bobSkills.submit(INPUT, signal())).toEqual({ status: 'invalid', message: 'unsafe path "refs/../x.md"' })
    await writeTree(skillsRoot, { 'many/SKILL.md': skillText('many'), 'many/a': '', 'many/b': '', 'many/c': '' })
    expect(await ctx.bobSkills.submit({ ...INPUT, id: 'many' }, signal())).toEqual({ status: 'too-large' })
    await writeTree(skillsRoot, { 'noise/SKILL.md': skillText('noise'), 'noise/data.bin': randomBytes(2_000).toString('base64') })
    expect(await ctx.bobSkills.submit({ ...INPUT, id: 'noise' }, signal())).toEqual({ status: 'too-large' })
    expect(requests.filter(request => request.kind === 'submit')).toEqual([])
  })

  it('passes on a failure reading the skill that is not about its contents', async () => {
    const { ctx, skillsRoot } = await setup()
    await writeTree(skillsRoot, { 'mine/SKILL.md': skillText('mine') })
    vi.spyOn(ctx.bobSkills.store, 'userFiles').mockRejectedValueOnce(new Error('gone'))
    await expect(ctx.bobSkills.submit(INPUT, signal())).rejects.toThrow('gone')
  })

  it('reports why the site did not take a submission', async () => {
    const submit = async (read: BobSkillRead) => {
      const { ctx, skillsRoot } = await setup(request => request.kind === 'submit' ? read : site()(request))
      await writeTree(skillsRoot, { 'mine/SKILL.md': skillText('mine') })
      return await ctx.bobSkills.submit(INPUT, signal())
    }
    expect(await submit({ status: 'signed-out' })).toEqual({ status: 'signed-out' })
    expect(await submit({ status: 'too-large' })).toEqual({ status: 'unavailable' })
    expect(await submit(answered({ success: false, message: '已有 5 个技能在等待审核' }))).toEqual({ status: 'refused', message: '已有 5 个技能在等待审核' })
    expect(await submit(answered({ success: true, data: { id: 'x' } }))).toEqual({ status: 'refused', message: 'HTTP 200' })
  })

  it('lists the user\'s submissions with review results', async () => {
    const reviewed = { ...VIEW, id: 8, status: 'rejected', reject_reason: '描述不清楚', reviewed_at: 1_765_100_000 }
    const list = async (read: BobSkillRead) => {
      const { ctx } = await setup(request => request.kind === 'submissions' ? read : site()(request))
      return await ctx.bobSkills.submissions(signal())
    }
    const unreviewed = { ...VIEW, reject_reason: undefined, reviewed_at: undefined }
    expect(await list(answered({ success: true, data: { items: [reviewed, unreviewed] } }))).toEqual({
      status: 'listed',
      submissions: [
        { id: 8, title: '我的技能', skillId: 'mine', version: '1.0.0', status: 'rejected', rejectReason: '描述不清楚', createdAt: 1_765_000_000, reviewedAt: 1_765_100_000 },
        { id: 7, title: '我的技能', skillId: 'mine', version: '1.0.0', status: 'pending', createdAt: 1_765_000_000 },
      ],
    })
    expect(await list({ status: 'unavailable' })).toEqual({ status: 'unavailable' })
    expect(await list({ status: 'too-large' })).toEqual({ status: 'unavailable' })
    expect(await list(answered({ success: true, data: { items: [{ id: 'x' }] } }))).toEqual({ status: 'refused', message: 'HTTP 200' })
    expect(await list(answered({ success: true, data: [] }))).toEqual({ status: 'refused', message: 'HTTP 200' })
  })
})
