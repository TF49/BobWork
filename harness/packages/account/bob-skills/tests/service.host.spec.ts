/**
 * The skills service against a local stand-in for the skill library on GitHub, signed with a test key: the merged
 * catalog, previews and package verification, streamed installs with components through a stand-in plugin manager,
 * updates and removal in a real skills directory, checks, the user's skills and their export.
 */
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { unzipSync } from 'fflate'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import SpeechToText from '@deepseek-ai/dsh-experimental-speech-to-text'
import type { SkillRegistration } from '@deepseek-ai/dsh-skill'
import type { PeerId, RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import BobSkills from '../src/index.ts'
import { currentPlatform } from '../src/catalog.ts'
import { SAVE_SKILL } from '../src/save-skill.ts'
import type { BobSkillCheck, BobSkillEntry, BobSkillInstallProgress, ConfigInput } from '../src/index.ts'
import { FakePluginManager, FakeSpeechProvider, PROVIDER } from './fixtures/component-fakes.ts'
import {
  filesOf, libraryManifest, libraryServer, publishLibrary, release, signedCatalog, signingKey, skillText, storedZip, temporaryDir,
  writeTree,
} from './fixtures/skill-fixtures.ts'
import type { Asset, Release, ReleaseComponent, SigningKey } from './fixtures/skill-fixtures.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    /** Test-only non-owner caller of the skills Remote methods. */
    'bob-skills-test-guest': { readonly kind: 'bob-skills-test-guest' }
  }
}

const BUNDLED = fileURLToPath(new URL('../skills', import.meta.url))
const KEY = signingKey()
const VOICE = '@deepseek-ai/dsh-experimental-speech-to-text-sensevoice'
const SHORTCUT = '@deepseek-ai/dsh-voice-input'
const WECHAT = '@deepseek-ai/dsh-bob-wechat'
const HELPER = 'wechat-helper'

const PPT = release('ppt-outline', '1.0.0', [['SKILL.md', skillText('ppt-outline')], ['references/structure.md', '# s']], { title: 'PPT 大纲', category: '办公' })
const CLEANER = release('data-cleaner', '1.0.0', [['SKILL.md', skillText('data-cleaner')], ['scripts/clean.py', 'print(1)']], { title: '表格清洗', category: '数据' })
const WEEKLY = release('bob-weekly-report', '1.1.0', [['SKILL.md', skillText('bob-weekly-report', 'v1.1')]], { title: '周报 / 日报整理', category: '办公' })
const REVIEW_OLD = release('bob-code-review', '0.9.0', [['SKILL.md', skillText('bob-code-review')]])
const RELEASES = [PPT, CLEANER, WEEKLY, REVIEW_OLD]

const TGZ: Asset = { path: '/assets/wechat-1.2.0.tgz', bytes: randomBytes(2048) }
const HELPER_ZIP: Asset = { path: '/assets/wechat-helper-2.0.0.zip', bytes: storedZip([['bin/tool', '#!/bin/sh\necho hi\n']]) }
const WECHAT_COMPONENTS: readonly ReleaseComponent[] = [
  { kind: 'official-bundle', name: VOICE },
  { kind: 'plugin-tgz', name: WECHAT, version: '1.2.0', asset: TGZ },
  { kind: 'helper-zip', id: HELPER, version: '2.0.0', asset: HELPER_ZIP },
  { kind: 'enable-bundle', name: SHORTCUT },
  // Applies on no computer, so neither the catalog entry nor the install lists it.
  { kind: 'official-bundle', name: '@deepseek-ai/dsh-bob-elsewhere', platforms: ['plan9-mips'] },
]
const ASSISTANT = release('wechat-assistant', '1.0.0', [['SKILL.md', skillText('wechat-assistant')]], { title: '微信助手', category: '沟通', components: WECHAT_COMPONENTS })

async function setup(config: Partial<ConfigInput> = {}, releases: readonly Release[] = RELEASES) {
  const base = await temporaryDir('bob-skills-service-')
  const server = await libraryServer()
  const publish = (next: readonly Release[], version = 1, key: SigningKey = KEY) => { publishLibrary(server, key, next, version) }
  publish(releases)
  const skillsRoot = join(base, 'skills')
  const root = join(base, 'data')
  const componentsRoot = join(base, 'components')
  const exportDir = join(base, 'exports')
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const registered: SkillRegistration[] = []
  ctx.provide('skills', { register: (skill: SkillRegistration) => { registered.push(skill); return () => {} } } as never)
  const manager = new FakePluginManager()
  // The service reads four plugin manager operations; the stand-in implements exactly those.
  ctx.provide('pluginManager', manager as never)
  await ctx.plugin(BobSkills, {
    skillsRoot, root, bundledDir: BUNDLED, componentsRoot, exportDir, contributeUrl: 'https://github.com/o/r#contribute',
    catalogUrls: [`${server.origin}/catalog.json`], allowLoopbackHttp: true, catalogKeys: { [KEY.id]: KEY.publicKey }, ...config,
  })
  const logger = ctx.bobSkills['ctx'].logger
  return { ctx, skillsRoot, root, componentsRoot, exportDir, server, publish, manager, registered, info: vi.spyOn(logger, 'info') }
}

type Setup = Awaited<ReturnType<typeof setup>>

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

/** Every progress update of an install. */
async function installing(t: Setup, id: string, version: string, abort: AbortSignal = signal()): Promise<BobSkillInstallProgress[]> {
  const updates: BobSkillInstallProgress[] = []
  for await (const update of t.ctx.bobSkills.installSkill(id, version, abort)) updates.push(update)
  return updates
}

/** The result an install ends with. */
async function install(t: Setup, id: string, version: string, abort?: AbortSignal) {
  return (await installing(t, id, version, abort)).at(-1)?.result
}

const catalogReads = (t: Setup) => t.server.requests.filter(path => path === '/catalog.json').length

describe('loading', () => {
  it('refuses directories that are not absolute and keys that do not match their id', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    ctx.provide('skills', { register: () => () => {} } as never)
    const valid = { skillsRoot: '/s', root: '/r', bundledDir: '/b', componentsRoot: '/c' }
    for (const field of ['skillsRoot', 'root', 'bundledDir', 'componentsRoot', 'exportDir'] as const) {
      await expect(ctx.plugin(BobSkills, { ...valid, [field]: 'relative' }))
        .rejects.toThrow(`bob-skills: ${field} must be an absolute directory, got "relative"`)
    }
    await expect(ctx.plugin(BobSkills, { ...valid, catalogKeys: { wrong: KEY.publicKey } })).rejects.toThrow(`bob-skills: catalog key wrong has id ${KEY.id}`)
    expect(BobSkills.inject).toEqual(['skills'])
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
    const { ctx } = await setup({ bundledDir: bundled, catalogKeys: {} })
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
    await expect(other.bobSkills.installSkill('a', '1.0.0', signal())[Symbol.asyncIterator]().next()).rejects.toMatchObject(refusal)
    await expect(other.bobSkills.removeSkill('a')).rejects.toMatchObject(refusal)
    await expect(other.bobSkills.checkSkill('a', signal())).rejects.toMatchObject(refusal)
    await expect(other.bobSkills.repairCheck('a', 'x')).rejects.toMatchObject(refusal)
    await expect(other.bobSkills.userSkills()).rejects.toMatchObject(refusal)
    await expect(other.bobSkills.exportSkill('a')).rejects.toMatchObject(refusal)
  })
})

describe('catalog', () => {
  const SHIPPED = [
    ['办公', 'bob-meeting-minutes', 'bundled', 'not-installed', '1.0.0'],
    ['办公', 'bob-weekly-report', 'bundled', 'not-installed', '1.0.0'],
    ['编程', 'bob-code-review', 'bundled', 'not-installed', '1.0.0'],
    ['编程', 'bob-commit-message', 'bundled', 'not-installed', '1.0.0'],
  ]

  it('lists the shipped skills by category and title without a library address or a key to verify it', async () => {
    const cases: readonly (readonly [Partial<ConfigInput>, 'no-source' | 'no-key'])[] = [[{ catalogUrls: [] }, 'no-source'], [{ catalogKeys: {} }, 'no-key']]
    for (const [config, online] of cases) {
      const t = await setup(config)
      const catalog = await t.ctx.bobSkills.catalog({ refresh: false }, signal())
      expect(catalog.online).toEqual({ status: online })
      expect(catalog.skills.map(skill => [skill.category, skill.id, skill.source, skill.state, skill.version])).toEqual(SHIPPED)
      expect(entry(catalog.skills, 'bob-code-review')).toEqual({
        id: 'bob-code-review', title: '代码审查', summary: '按固定清单检查代码改动，按严重程度列出问题。', category: '编程', tags: ['代码质量', '提交前检查', '排查隐患'],
        version: '1.0.0', source: 'bundled', state: 'not-installed', components: [],
      })
      expect(t.server.requests).toEqual([])
    }
  })

  it('merges the library\'s verified catalog, where the higher version of a skill wins', async () => {
    const { ctx } = await setup()
    const catalog = await ctx.bobSkills.catalog({ refresh: false }, signal())
    expect(catalog.online).toEqual({ status: 'listed', issuedAt: 1_765_000_000 })
    expect(entry(catalog.skills, 'bob-weekly-report')).toMatchObject({ source: 'online', version: '1.1.0' })
    expect(entry(catalog.skills, 'bob-code-review')).toMatchObject({ source: 'bundled', version: '1.0.0' })
    expect(entry(catalog.skills, 'ppt-outline')).toEqual({
      id: 'ppt-outline', title: 'PPT 大纲', summary: 'ppt-outline summary', category: '办公', tags: ['t'], version: '1.0.0', source: 'online',
      state: 'not-installed', components: [],
    })
    expect(catalog.skills).toHaveLength(6)
  })

  it('tries each catalog address and mirror in order, and says why none gave a catalog', async () => {
    const t = await setup()
    const at = (path: string) => `${t.server.origin}${path}`
    t.server.serve('/garbage.json', 'not json')
    t.server.serve('/big.json', 'x'.repeat(2_000))
    const online = async (config: Partial<ConfigInput>) => {
      const other = await setup({ ...config })
      return (await other.ctx.bobSkills.catalog({ refresh: false }, signal())).online
    }
    expect(await online({ catalogUrls: [at('/missing.json'), at('/garbage.json'), at('/catalog.json')] })).toMatchObject({ status: 'listed' })
    expect(await online({ catalogUrls: [at('/missing.json')], mirrors: [`${t.server.origin}/missing/`] }))
      .toEqual({ status: 'unavailable', message: `HTTP 404 from ${new URL(t.server.origin).host}; HTTP 404 from ${new URL(t.server.origin).host}` })
    expect(await online({ catalogUrls: [at('/garbage.json'), at('/big.json')], maxCatalogBytes: 1_024 })).toEqual({
      status: 'unavailable', message: `${at('/garbage.json')}: the catalog file is not JSON; ${at('/big.json')}: the catalog is larger than 1024 bytes`,
    })
    t.server.serve(`/mirror/${at('/moved.json')}`, JSON.stringify(signedCatalog(KEY, libraryManifest(t.server.origin, [PPT], 1))))
    expect(await online({ catalogUrls: [at('/moved.json')], mirrors: [`${t.server.origin}/mirror/`] })).toMatchObject({ status: 'listed' })
  })

  it('refuses a catalog it cannot verify without trying the next address', async () => {
    const t = await setup()
    const other = signingKey()
    t.publish(RELEASES, 1, other)
    const second = await setup({ catalogUrls: [`${t.server.origin}/catalog.json`, `${t.server.origin}/second.json`] })
    expect((await second.ctx.bobSkills.catalog({ refresh: false }, signal())).online)
      .toEqual({ status: 'unverified', message: `the catalog is signed with key ${other.id}, which is not trusted` })
    expect(t.server.requests).toEqual(['/catalog.json'])
  })

  it('reuses a recent read unless asked to refresh, and reads again after a cancelled read', async () => {
    const t = await setup()
    await t.ctx.bobSkills.catalog({ refresh: false }, signal())
    await t.ctx.bobSkills.catalog({ refresh: false }, signal())
    expect(catalogReads(t)).toBe(1)
    await t.ctx.bobSkills.catalog({ refresh: true }, signal())
    expect(catalogReads(t)).toBe(2)
    await expect(t.ctx.bobSkills.catalog({ refresh: true }, AbortSignal.abort(new Error('closed')))).rejects.toThrow('closed')
    expect((await t.ctx.bobSkills.catalog({ refresh: false }, signal())).online.status).toBe('listed')
    expect(catalogReads(t)).toBe(3)
  })

  it('keeps a newer read when an older one is cancelled', async () => {
    const t = await setup()
    const older = new AbortController()
    const first = t.ctx.bobSkills.catalog({ refresh: true }, older.signal)
    const second = t.ctx.bobSkills.catalog({ refresh: true }, signal())
    older.abort(new Error('closed'))
    await expect(first).rejects.toThrow('closed')
    expect((await second).online.status).toBe('listed')
    expect((await t.ctx.bobSkills.catalog({ refresh: false }, signal())).online.status).toBe('listed')
    expect(catalogReads(t)).toBe(1)
  })

  it('reads again once the read is older than the configured age', async () => {
    const t = await setup({ catalogMaxAgeMs: 0 })
    await t.ctx.bobSkills.catalog({ refresh: false }, signal())
    await new Promise(resolve => setTimeout(resolve, 5))
    await t.ctx.bobSkills.catalog({ refresh: false }, signal())
    expect(catalogReads(t)).toBe(2)
  })

  it('refuses a catalog older than one verified before', async () => {
    const t = await setup()
    t.publish(RELEASES, 5)
    expect((await t.ctx.bobSkills.catalog({ refresh: true }, signal())).online.status).toBe('listed')
    expect(JSON.parse(await readFile(join(t.root, 'catalog-version.json'), 'utf8'))).toEqual({ version: 5 })
    t.publish(RELEASES, 3)
    expect((await t.ctx.bobSkills.catalog({ refresh: true }, signal())).online)
      .toEqual({ status: 'unverified', message: 'the catalog is version 3, older than version 5 seen before' })
    t.publish(RELEASES, 5)
    expect((await t.ctx.bobSkills.catalog({ refresh: true }, signal())).online.status).toBe('listed')
    await writeFile(join(t.root, 'catalog-version.json'), 'not json')
    t.publish(RELEASES, 2)
    expect((await t.ctx.bobSkills.catalog({ refresh: true }, signal())).online.status).toBe('listed')
    for (const unreadable of ['{"version":"9"}', '9']) {
      await writeFile(join(t.root, 'catalog-version.json'), unreadable)
      expect((await t.ctx.bobSkills.catalog({ refresh: true }, signal())).online.status).toBe('listed')
    }
  })

  it('marks the skills this computer or this Bob Work version cannot install, and refuses them', async () => {
    const elsewhere = release('mac-only', '1.0.0', [['SKILL.md', skillText('mac-only')]], { platforms: ['plan9-mips'] })
    const newer = release('needs-newer', '1.0.0', [['SKILL.md', skillText('needs-newer')]], { min_app_version: '999.0.0' })
    const both = release('needs-both', '1.0.0', [['SKILL.md', skillText('needs-both')]], { platforms: ['plan9-mips'], min_app_version: '999.0.0' })
    const here = release('runs-here', '1.0.0', [['SKILL.md', skillText('runs-here')]], { platforms: [currentPlatform()], min_app_version: '0.0.1' })
    const t = await setup({}, [elsewhere, newer, both, here])
    const skills = (await t.ctx.bobSkills.catalog({ refresh: false }, signal())).skills
    expect(entry(skills, 'mac-only').unsupported).toEqual({ platforms: ['plan9-mips'] })
    expect(entry(skills, 'needs-newer').unsupported).toEqual({ minAppVersion: '999.0.0' })
    expect(entry(skills, 'needs-both').unsupported).toEqual({ platforms: ['plan9-mips'], minAppVersion: '999.0.0' })
    expect(entry(skills, 'runs-here')).not.toHaveProperty('unsupported')
    expect(await t.ctx.bobSkills.preview('mac-only', '1.0.0', signal())).toEqual({ status: 'unsupported' })
    expect(await install(t, 'needs-newer', '1.0.0')).toEqual({ status: 'unsupported' })
    expect(await install(t, 'runs-here', '1.0.0')).toMatchObject({ status: 'installed' })
    expect(t.server.requests.filter(path => path.startsWith('/packages/'))).toEqual(['/packages/runs-here-1.0.0.zip'])
  })

  it('lists the components that apply here, and calls a copy without its component record outdated', async () => {
    const t = await setup({}, [ASSISTANT])
    const listed = entry((await t.ctx.bobSkills.catalog({ refresh: false }, signal())).skills, 'wechat-assistant')
    expect(listed.components).toEqual([
      { kind: 'official-bundle', name: VOICE }, { kind: 'plugin-tgz', name: WECHAT }, { kind: 'helper-zip', name: HELPER },
      { kind: 'enable-bundle', name: SHORTCUT },
    ])
    await t.ctx.bobSkills.store.install('wechat-assistant', '1.0.0', filesOf({ 'SKILL.md': skillText('wechat-assistant') }), false)
    expect(entry((await t.ctx.bobSkills.catalog({ refresh: false }, signal())).skills, 'wechat-assistant'))
      .toMatchObject({ state: 'outdated', installedVersion: '1.0.0' })
  })
})

describe('previews', () => {
  it('lists the files of a shipped skill and of a verified package, marking scripts, with the components', async () => {
    const t = await setup({}, [CLEANER, ASSISTANT])
    expect(await t.ctx.bobSkills.preview('bob-commit-message', '1.0.0', signal())).toEqual({
      status: 'previewed', id: 'bob-commit-message', version: '1.0.0', scripts: false, components: [],
      files: [{ path: 'SKILL.md', size: expect.any(Number) as number, script: false }],
    })
    expect(await t.ctx.bobSkills.preview('data-cleaner', '1.0.0', signal())).toMatchObject({
      status: 'previewed', scripts: true, components: [],
      files: [{ path: 'SKILL.md', script: false }, { path: 'scripts/clean.py', script: true }],
    })
    expect(await t.ctx.bobSkills.preview('wechat-assistant', '1.0.0', signal())).toMatchObject({
      status: 'previewed', scripts: false, components: [{ kind: 'official-bundle', name: VOICE }, { kind: 'plugin-tgz' }, { kind: 'helper-zip' }, { kind: 'enable-bundle' }],
    })
    await t.ctx.bobSkills.preview('data-cleaner', '1.0.0', signal())
    expect(t.server.requests.filter(path => path.startsWith('/packages/'))).toEqual(['/packages/data-cleaner-1.0.0.zip', '/packages/wechat-assistant-1.0.0.zip'])
  })

  it('keeps the packages of the four most recent previews', async () => {
    const releases = ['a', 'b', 'c', 'd', 'e'].map(id => release(`skill-${id}`, '1.0.0', [['SKILL.md', skillText(`skill-${id}`)]]))
    const t = await setup({}, releases)
    for (const item of releases) await t.ctx.bobSkills.preview(item.id, '1.0.0', signal())
    await t.ctx.bobSkills.preview('skill-e', '1.0.0', signal())
    await t.ctx.bobSkills.preview('skill-a', '1.0.0', signal())
    expect(t.server.requests.filter(path => path.startsWith('/packages/'))).toHaveLength(6)
  })

  it('refuses an unknown skill, a version the catalog no longer lists, and malformed arguments', async () => {
    const { ctx } = await setup()
    expect(await ctx.bobSkills.preview('absent', '1.0.0', signal())).toEqual({ status: 'unknown' })
    expect(await ctx.bobSkills.preview('ppt-outline', '0.1.0', signal())).toEqual({ status: 'unknown' })
    await expect(ctx.bobSkills.preview('Bad Id', '1.0.0', signal())).rejects.toMatchObject({ code: 'bobSkills/invalid' })
    await expect(ctx.bobSkills.preview('ppt-outline', 'one', signal())).rejects.toMatchObject({ code: 'bobSkills/invalid' })
  })

  it('refuses a package that does not arrive, differs from the signed catalog, is no skill, or is too large', async () => {
    const preview = async (item: Release, config: Partial<ConfigInput> = {}) => {
      const t = await setup(config, [item])
      return await t.ctx.bobSkills.preview(item.id, item.version, signal())
    }
    const gone = await setup({}, [PPT])
    gone.server.serve('/packages/ppt-outline-1.0.0.zip', undefined)
    expect(await gone.ctx.bobSkills.preview('ppt-outline', '1.0.0', signal()))
      .toEqual({ status: 'unavailable', message: `HTTP 404 from ${new URL(gone.server.origin).host}` })
    expect(await preview({ ...PPT, served: Buffer.concat([PPT.zip, Buffer.from('x')]) }))
      .toEqual({ status: 'unverified', message: 'the package is larger than the signed catalog says' })
    const forged = new Uint8Array(PPT.zip)
    forged[forged.length - 1] = (forged.at(-1) ?? 0) ^ 1
    expect(await preview({ ...PPT, served: forged })).toEqual({ status: 'unverified', message: 'the package differs from the signed catalog' })
    expect(await preview(release('broken', '1.0.0', [['notes.md', 'x']]))).toEqual({ status: 'unverified', message: 'no SKILL.md at the top level' })
    const big = release('big', '1.0.0', Array.from({ length: 4 }, (_, index) => [`f${String(index)}.md`, 'x'] as const))
    expect(await preview(big, { maxEntries: 3 })).toEqual({ status: 'too-large' })
    const huge = release('huge', '1.0.0', [['SKILL.md', skillText('huge')], ['data.txt', randomBytes(1_200).toString('hex')]])
    const t = await setup({ maxPackageBytes: 1_024 }, [huge])
    expect(await t.ctx.bobSkills.preview('huge', '1.0.0', signal())).toEqual({ status: 'too-large' })
    expect(t.server.requests.filter(path => path.startsWith('/packages/'))).toEqual([])
  })
})

describe('installs', () => {
  it('installs a skill, reporting each step, and reports the current version', async () => {
    const t = await setup()
    const updates = await installing(t, 'ppt-outline', '1.0.0')
    expect(updates.map(update => update.steps.map(step => `${step.kind} ${step.name} ${step.state}`))).toEqual([
      ['files ppt-outline running'], ['files ppt-outline done'], ['files ppt-outline done'],
    ])
    expect(updates.at(-1)?.result).toEqual({
      status: 'installed',
      entry: {
        id: 'ppt-outline', title: 'PPT 大纲', summary: 'ppt-outline summary', category: '办公', tags: ['t'], version: '1.0.0', source: 'online',
        state: 'installed', installedVersion: '1.0.0', components: [],
      },
    })
    expect(await readFile(join(t.skillsRoot, 'ppt-outline', 'references', 'structure.md'), 'utf8')).toBe('# s')
    expect(t.info).toHaveBeenCalledWith('bob-skills: installed %s %s from the %s catalog with %d components', 'ppt-outline', '1.0.0', 'online', 0)
    expect(await installing(t, 'ppt-outline', '1.0.0')).toEqual([{ steps: [{ kind: 'files', name: 'ppt-outline', state: 'pending' }], result: { status: 'current' } }])
    expect(entry((await t.ctx.bobSkills.catalog({ refresh: false }, signal())).skills, 'ppt-outline').state).toBe('installed')
    expect(existsSync(join(t.root, 'components.json'))).toBe(false)
  })

  it('updates an unchanged copy installed at an older version', async () => {
    const t = await setup()
    await t.ctx.bobSkills.store.install('bob-weekly-report', '1.0.0', filesOf({ 'SKILL.md': skillText('bob-weekly-report') }), false)
    const before = entry((await t.ctx.bobSkills.catalog({ refresh: false }, signal())).skills, 'bob-weekly-report')
    expect(before).toMatchObject({ state: 'outdated', installedVersion: '1.0.0', version: '1.1.0', source: 'online' })
    expect(await install(t, 'bob-weekly-report', '1.1.0')).toMatchObject({ status: 'installed', entry: { state: 'installed', installedVersion: '1.1.0' } })
    expect(await readFile(join(t.skillsRoot, 'bob-weekly-report', 'SKILL.md'), 'utf8')).toContain('v1.1')
  })

  it('leaves entries alone that Bob Work did not install or that changed since', async () => {
    const t = await setup()
    await writeTree(t.skillsRoot, { 'ppt-outline/SKILL.md': skillText('ppt-outline') })
    expect(await install(t, 'ppt-outline', '1.0.0')).toEqual({ status: 'conflict' })
    await install(t, 'bob-commit-message', '1.0.0')
    await writeFile(join(t.skillsRoot, 'bob-commit-message', 'SKILL.md'), 'mine now')
    expect(await install(t, 'bob-commit-message', '1.0.0')).toEqual({ status: 'modified' })
    const skills = (await t.ctx.bobSkills.catalog({ refresh: false }, signal())).skills
    expect(entry(skills, 'ppt-outline').state).toBe('conflict')
    expect(entry(skills, 'bob-commit-message')).toMatchObject({ state: 'modified', installedVersion: '1.0.0' })
    expect(await installing(t, 'absent', '1.0.0')).toEqual([{ steps: [], result: { status: 'unknown' } }])
    await expect(installing(t, 'Bad Id', '1.0.0')).rejects.toMatchObject({ code: 'bobSkills/invalid' })
  })

  it('installs the components first, then the files, and records what the components changed', async () => {
    const t = await setup({}, [ASSISTANT])
    t.manager.offer(VOICE, '0.4.0')
    t.manager.has(SHORTCUT, false)
    const updates = await installing(t, 'wechat-assistant', '1.0.0')
    expect(updates[0]?.steps.map(step => step.state)).toEqual(['running', 'pending', 'pending', 'pending', 'pending'])
    expect(updates.flatMap(update => update.steps).find(step => step.kind === 'plugin-tgz' && step.received === TGZ.bytes.byteLength))
      .toMatchObject({ state: 'running', total: TGZ.bytes.byteLength })
    const last = updates.at(-1)
    expect(last?.steps).toEqual([
      { kind: 'official-bundle', name: VOICE, state: 'done' }, { kind: 'plugin-tgz', name: WECHAT, state: 'done' },
      { kind: 'helper-zip', name: HELPER, state: 'done' }, { kind: 'enable-bundle', name: SHORTCUT, state: 'done' },
      { kind: 'files', name: 'wechat-assistant', state: 'done' },
    ])
    expect(last?.result).toMatchObject({ status: 'installed', entry: { state: 'installed', components: [{ name: VOICE }, { name: WECHAT }, { name: HELPER }, { name: SHORTCUT }] } })
    const helperPath = join(t.componentsRoot, HELPER, '2.0.0')
    expect(await readFile(join(helperPath, 'bin', 'tool'), 'utf8')).toBe('#!/bin/sh\necho hi\n')
    const record: unknown = JSON.parse(await readFile(join(t.root, 'components.json'), 'utf8'))
    expect(record).toEqual({
      skills: {
        'wechat-assistant': {
          version: '1.0.0',
          components: libraryManifest(t.server.origin, [ASSISTANT], 1).skills[0]?.components?.slice(0, 4),
          changes: [
            { kind: 'bundle', name: VOICE, installed: true, enabled: true }, { kind: 'bundle', name: WECHAT, installed: true, enabled: true },
            { kind: 'helper', id: HELPER, version: '2.0.0', path: helperPath }, { kind: 'bundle', name: SHORTCUT, installed: false, enabled: true },
          ],
          restartRequired: false,
        },
      },
    })
    expect(t.info).toHaveBeenCalledWith('bob-skills: installed %s %s from the %s catalog with %d components', 'wechat-assistant', '1.0.0', 'online', 4)
    expect(await install(t, 'wechat-assistant', '1.0.0')).toEqual({ status: 'current' })
    expect(entry((await t.ctx.bobSkills.catalog({ refresh: false }, signal())).skills, 'wechat-assistant').state).toBe('installed')
  })

  it('completes a copy whose components were never recorded', async () => {
    const t = await setup({}, [ASSISTANT])
    for (const name of [VOICE, SHORTCUT]) t.manager.has(name, true)
    t.manager.has(WECHAT, true, '1.2.0')
    await t.ctx.bobSkills.store.install('wechat-assistant', '1.0.0', filesOf({ 'SKILL.md': skillText('wechat-assistant') }), false)
    const updates = await installing(t, 'wechat-assistant', '1.0.0')
    expect(updates.at(-1)?.steps.map(step => step.state)).toEqual(['skipped', 'skipped', 'done', 'skipped', 'done'])
    expect(updates.at(-1)?.result).toMatchObject({ status: 'installed' })
    expect(Object.keys((JSON.parse(await readFile(join(t.root, 'components.json'), 'utf8')) as { skills: object }).skills)).toEqual(['wechat-assistant'])
  })

  it('stops at a failing component, undoes the earlier ones, and writes no files', async () => {
    const forged: ReleaseComponent = { kind: 'plugin-tgz', name: WECHAT, version: '1.2.0', asset: { ...TGZ, served: randomBytes(TGZ.bytes.byteLength) } }
    const t = await setup({}, [{ ...ASSISTANT, components: [WECHAT_COMPONENTS[0] as ReleaseComponent, forged] }])
    t.manager.offer(VOICE)
    const last = (await installing(t, 'wechat-assistant', '1.0.0')).at(-1)
    expect(last?.result).toEqual({ status: 'failed', message: expect.stringMatching(/not the signed file$/) as string })
    expect(last?.steps.map(step => step.state)).toEqual(['done', 'failed', 'pending'])
    expect(t.manager.calls.map(call => call.op)).toEqual(['install', 'remove'])
    expect(existsSync(join(t.skillsRoot, 'wechat-assistant'))).toBe(false)
    expect(existsSync(join(t.root, 'components.json'))).toBe(false)
  })

  it('undoes the components and passes on the failure when the files cannot be written, then keeps serving', async () => {
    const t = await setup({}, [{ ...ASSISTANT, components: [WECHAT_COMPONENTS[0] as ReleaseComponent] }])
    t.manager.offer(VOICE)
    vi.spyOn(t.ctx.bobSkills.store, 'install').mockRejectedValueOnce(new Error('disk full'))
    const updates: BobSkillInstallProgress[] = []
    await expect((async () => { for await (const update of t.ctx.bobSkills.installSkill('wechat-assistant', '1.0.0', signal())) updates.push(update) })())
      .rejects.toThrow('disk full')
    expect(updates.at(-1)?.steps).toEqual([{ kind: 'official-bundle', name: VOICE, state: 'done' }, { kind: 'files', name: 'wechat-assistant', state: 'failed', message: 'disk full' }])
    expect(t.manager.calls.map(call => call.op)).toEqual(['install', 'remove'])
    // Removing the bundle took it off the plugin manager's list; the next installs offer it again.
    t.manager.offer(VOICE)
    vi.spyOn(t.ctx.bobSkills.store, 'install').mockRejectedValueOnce('no space')
    await expect(installing(t, 'wechat-assistant', '1.0.0')).rejects.toBe('no space')
    t.manager.offer(VOICE)
    expect(await install(t, 'wechat-assistant', '1.0.0')).toMatchObject({ status: 'installed' })
  })

  it('passes on a package failure', async () => {
    const t = await setup()
    t.server.serve('/packages/ppt-outline-1.0.0.zip', undefined)
    expect(await installing(t, 'ppt-outline', '1.0.0')).toEqual([{ steps: [], result: { status: 'unavailable', message: `HTTP 404 from ${new URL(t.server.origin).host}` } }])
  })

  it('undoes the components when the install is cancelled', async () => {
    const t = await setup({}, [{ ...ASSISTANT, components: [WECHAT_COMPONENTS[0] as ReleaseComponent, { kind: 'model', provider: PROVIDER }] }])
    t.manager.offer(VOICE)
    await t.ctx.plugin(SpeechToText, { defaultProvider: PROVIDER, autoOrder: [PROVIDER] })
    const provider = new FakeSpeechProvider()
    provider.onPrepare = () => {}
    t.ctx.get('speechToText')?.register(provider)
    const controller = new AbortController()
    const updates = installing(t, 'wechat-assistant', '1.0.0', controller.signal)
    await vi.waitFor(() => { expect(provider.prepares).toBe(1) })
    controller.abort(new Error('closed'))
    expect((await updates).at(-1)?.result).toEqual({ status: 'failed', message: 'cancelled' })
    expect(provider.cancels).toBe(1)
    expect(t.manager.calls.map(call => call.op)).toEqual(['install', 'remove'])
  })
})

describe('removal', () => {
  it('moves a removed skill into the backups, changed or not, and refuses others', async () => {
    const t = await setup()
    await install(t, 'bob-commit-message', '1.0.0')
    await writeFile(join(t.skillsRoot, 'bob-commit-message', 'extra.md'), 'mine')
    const removed = await t.ctx.bobSkills.removeSkill('bob-commit-message')
    expect(removed).toEqual({ status: 'removed', backup: expect.stringMatching(new RegExp(`^${join(t.root, 'backups', 'bob-commit-message-')}`)) as string })
    expect(t.info).toHaveBeenCalledWith('bob-skills: removed %s into %s', 'bob-commit-message', 'backup' in removed ? removed.backup : '')
    expect(await t.ctx.bobSkills.removeSkill('bob-commit-message')).toEqual({ status: 'not-installed' })
    await writeTree(t.skillsRoot, { 'mine/SKILL.md': skillText('mine') })
    expect(await t.ctx.bobSkills.removeSkill('mine')).toEqual({ status: 'conflict' })
    await expect(t.ctx.bobSkills.removeSkill('Bad Id')).rejects.toMatchObject({ code: 'bobSkills/invalid' })
  })

  it('undoes what the components changed, keeping bundles another installed skill uses, and says what it could not undo', async () => {
    const sibling = release('voice-notes', '1.0.0', [['SKILL.md', skillText('voice-notes')]], {
      components: [{ kind: 'official-bundle', name: VOICE }, { kind: 'helper-zip', id: 'notes-helper', version: '1.0.0', asset: HELPER_ZIP }],
    })
    const t = await setup({}, [ASSISTANT, sibling])
    t.manager.offer(VOICE)
    t.manager.has(SHORTCUT, false)
    await install(t, 'wechat-assistant', '1.0.0')
    expect(await install(t, 'voice-notes', '1.0.0')).toMatchObject({ status: 'installed' })
    t.manager.calls.length = 0
    t.manager.answers.set(`disable ${SHORTCUT}`, { application: 'failed', error: { code: 'stop-profile' } })
    const removed = await t.ctx.bobSkills.removeSkill('wechat-assistant')
    expect(removed).toMatchObject({ status: 'removed', problems: [`disable ${SHORTCUT}: stop-profile`] })
    expect(t.manager.calls).toEqual([{ op: 'disable', name: SHORTCUT }, { op: 'remove', name: WECHAT }])
    expect(t.manager.bundles.get(VOICE)).toMatchObject({ installed: true })
    expect(existsSync(join(t.componentsRoot, HELPER, '2.0.0'))).toBe(false)
    expect(existsSync(join(t.componentsRoot, 'notes-helper', '1.0.0'))).toBe(true)
    expect(Object.keys((JSON.parse(await readFile(join(t.root, 'components.json'), 'utf8')) as { skills: object }).skills)).toEqual(['voice-notes'])
    expect(await t.ctx.bobSkills.removeSkill('voice-notes')).toEqual({ status: 'removed', backup: expect.any(String) as string })
  })
})

describe('checks', () => {
  const check = (over: Partial<BobSkillCheck> = {}): BobSkillCheck => ({
    skill: 'wechat-assistant', id: 'signed-in', title: '微信已登录', run: async () => ({ status: 'warn', detail: '需要扫码登录' }), ...over,
  })

  it('checks each component and each registered check, reading a check that throws as failed', async () => {
    const t = await setup({}, [ASSISTANT])
    t.manager.offer(VOICE)
    t.manager.has(SHORTCUT, false)
    await install(t, 'wechat-assistant', '1.0.0')
    const repair = vi.fn(async () => {})
    t.ctx.bobSkills.registerCheck(check({ repair: { label: '打开登录窗口', run: repair } }))
    t.ctx.bobSkills.registerCheck(check({ id: 'helper-running', title: '辅助程序在运行', run: async () => { throw new Error('not running') } }))
    t.ctx.bobSkills.registerCheck(check({ id: 'odd', title: '奇怪的检查', run: async () => { throw 'odd failure' } }))
    t.manager.has(WECHAT, false, '1.2.0')
    expect(await t.ctx.bobSkills.checkSkill('wechat-assistant', signal())).toEqual({
      status: 'checked', id: 'wechat-assistant',
      rows: [
        { id: 'component-0', component: { kind: 'official-bundle', name: VOICE }, status: 'ok' },
        { id: 'component-1', component: { kind: 'plugin-tgz', name: WECHAT }, status: 'fail', detail: `${WECHAT} is switched off` },
        { id: 'component-2', component: { kind: 'helper-zip', name: HELPER }, status: 'ok' },
        { id: 'component-3', component: { kind: 'enable-bundle', name: SHORTCUT }, status: 'ok' },
        { id: 'signed-in', title: '微信已登录', repair: '打开登录窗口', status: 'warn', detail: '需要扫码登录' },
        { id: 'helper-running', title: '辅助程序在运行', status: 'fail', detail: 'not running' },
        { id: 'odd', title: '奇怪的检查', status: 'fail', detail: 'odd failure' },
      ],
    })
    expect(await t.ctx.bobSkills.repairCheck('wechat-assistant', 'signed-in')).toEqual({ status: 'repaired' })
    expect(repair).toHaveBeenCalledOnce()
    expect(await t.ctx.bobSkills.repairCheck('wechat-assistant', 'helper-running')).toEqual({ status: 'unknown' })
    expect(await t.ctx.bobSkills.repairCheck('wechat-assistant', 'absent')).toEqual({ status: 'unknown' })
    expect(await t.ctx.bobSkills.repairCheck('ppt-outline', 'signed-in')).toEqual({ status: 'unknown' })
    await expect(t.ctx.bobSkills.repairCheck('Bad Id', 'signed-in')).rejects.toMatchObject({ code: 'bobSkills/invalid' })
  })

  it('checks a skill by its registered checks alone, says when there is nothing to check, and stops when cancelled', async () => {
    const t = await setup()
    expect(await t.ctx.bobSkills.checkSkill('wechat-assistant', signal())).toEqual({ status: 'not-installed' })
    await expect(t.ctx.bobSkills.checkSkill('Bad Id', signal())).rejects.toMatchObject({ code: 'bobSkills/invalid' })
    t.ctx.bobSkills.registerCheck(check())
    expect(await t.ctx.bobSkills.checkSkill('wechat-assistant', signal())).toEqual({
      status: 'checked', id: 'wechat-assistant', rows: [{ id: 'signed-in', title: '微信已登录', status: 'warn', detail: '需要扫码登录' }],
    })
    t.ctx.bobSkills.registerCheck(check({ id: 'slow', run: async (abort) => { abort.throwIfAborted(); return { status: 'ok' } } }))
    await expect(t.ctx.bobSkills.checkSkill('wechat-assistant', AbortSignal.abort(new Error('closed')))).rejects.toThrow('closed')
  })

  it('refuses a second check of the same id, and withdraws a check once', async () => {
    const t = await setup()
    const first = check()
    const dispose = t.ctx.bobSkills.registerCheck(first)
    expect(() => t.ctx.bobSkills.registerCheck(check())).toThrow('bob-skills: check wechat-assistant/signed-in is already registered')
    const other = t.ctx.bobSkills.registerCheck(check({ id: 'other' }))
    dispose()
    dispose()
    const replacement = t.ctx.bobSkills.registerCheck(check({ title: '新的标题' }))
    dispose()
    expect(await t.ctx.bobSkills.checkSkill('wechat-assistant', signal())).toMatchObject({ rows: [{ id: 'other' }, { id: 'signed-in', title: '新的标题' }] })
    other()
    replacement()
    expect(await t.ctx.bobSkills.checkSkill('wechat-assistant', signal())).toEqual({ status: 'not-installed' })
  })

  it('withdraws a plugin\'s check when the plugin unloads', async () => {
    const t = await setup()
    const fiber = t.ctx.plugin({
      name: 'wechat-checks',
      inject: ['bobSkills'],
      apply: (ctx: Context) => { ctx.effect(() => ctx.bobSkills.registerCheck(check())) },
    })
    await fiber
    expect(await t.ctx.bobSkills.checkSkill('wechat-assistant', signal())).toMatchObject({ status: 'checked', rows: [{ id: 'signed-in' }] })
    await fiber.dispose()
    expect(await t.ctx.bobSkills.checkSkill('wechat-assistant', signal())).toEqual({ status: 'not-installed' })
  })
})

describe('the user\'s skills and export', () => {
  it('lists the skills the user owns', async () => {
    const t = await setup()
    await writeTree(t.skillsRoot, { 'mine/SKILL.md': skillText('mine') })
    await install(t, 'bob-commit-message', '1.0.0')
    expect((await t.ctx.bobSkills.userSkills()).skills.map(skill => skill.id)).toEqual(['mine'])
  })

  it('writes a skill of the user as a zip for a pull request to the library', async () => {
    const t = await setup()
    await writeTree(t.skillsRoot, { 'mine/SKILL.md': skillText('mine'), 'mine/refs/a.md': 'a' })
    const path = join(t.exportDir, 'mine.zip')
    expect(await t.ctx.bobSkills.exportSkill('mine')).toEqual({ status: 'exported', path, contributeUrl: 'https://github.com/o/r#contribute' })
    const files = unzipSync(await readFile(path))
    expect(Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, new TextDecoder().decode(bytes)])))
      .toEqual({ 'SKILL.md': skillText('mine'), 'refs/a.md': 'a' })
    await writeTree(t.skillsRoot, { 'mine/refs/a.md': 'b' })
    expect(await t.ctx.bobSkills.exportSkill('mine')).toMatchObject({ status: 'exported', path })
    expect(new TextDecoder().decode(unzipSync(await readFile(path))['refs/a.md'])).toBe('b')
  })

  it('refuses a skill that is not the user\'s, holds a link or an unsafe path, or is too large, and export when it is off', async () => {
    const off = await setup({ exportDir: '' })
    expect(await off.ctx.bobSkills.exportSkill('mine')).toEqual({ status: 'invalid', message: 'export is not configured' })
    const t = await setup({ maxEntries: 3, maxPackageBytes: 1_024, maxUnpackedBytes: 4_096 })
    await expect(t.ctx.bobSkills.exportSkill('Bad Id')).rejects.toMatchObject({ code: 'bobSkills/invalid' })
    expect(await t.ctx.bobSkills.exportSkill('mine')).toEqual({ status: 'invalid', message: 'mine is not a skill of yours with a valid SKILL.md' })
    await writeTree(t.skillsRoot, { 'mine/SKILL.md': skillText('mine') })
    // A link or an unsafe name appearing between the ownership check and the read stands in for a concurrent change.
    vi.spyOn(t.ctx.bobSkills.store, 'userFiles').mockResolvedValueOnce('link')
    expect(await t.ctx.bobSkills.exportSkill('mine')).toEqual({ status: 'invalid', message: 'mine holds a link or a special file' })
    vi.spyOn(t.ctx.bobSkills.store, 'userFiles').mockResolvedValueOnce(filesOf({ 'SKILL.md': skillText('mine'), 'refs/../x.md': 'x' }))
    expect(await t.ctx.bobSkills.exportSkill('mine')).toEqual({ status: 'invalid', message: 'unsafe path "refs/../x.md"' })
    await writeTree(t.skillsRoot, { 'many/SKILL.md': skillText('many'), 'many/a': '', 'many/b': '', 'many/c': '' })
    expect(await t.ctx.bobSkills.exportSkill('many')).toEqual({ status: 'too-large' })
    await writeTree(t.skillsRoot, { 'noise/SKILL.md': skillText('noise'), 'noise/data.bin': randomBytes(2_000).toString('base64') })
    expect(await t.ctx.bobSkills.exportSkill('noise')).toEqual({ status: 'too-large' })
    expect(existsSync(t.exportDir)).toBe(false)
  })

  it('passes on a failure reading the skill that is not about its contents', async () => {
    const t = await setup()
    await writeTree(t.skillsRoot, { 'mine/SKILL.md': skillText('mine') })
    vi.spyOn(t.ctx.bobSkills.store, 'userFiles').mockRejectedValueOnce(new Error('gone'))
    await expect(t.ctx.bobSkills.exportSkill('mine')).rejects.toThrow('gone')
  })
})
