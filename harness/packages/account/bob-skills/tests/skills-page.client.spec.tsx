// @vitest-environment jsdom
/**
 * The Skills panel: the catalog with search, categories, install with component steps, update, removal and checks,
 * and the user's skills with export.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Mock } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { zh } from '../src/client/locales.ts'
import { failureText, SkillsPage, type SkillsPageInjected, type SkillsPageProps, type SkillsResult } from '../src/client/SkillsPage.tsx'
import type {
  BobSkillCatalog, BobSkillChecks, BobSkillComponent, BobSkillEntry, BobSkillExported, BobSkillInstalled, BobSkillInstallStep,
  BobSkillPreview, BobSkillRemoved, BobUserSkills,
} from '../src/types.ts'

beforeEach(() => {
  class Observer implements ResizeObserver {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  vi.stubGlobal('ResizeObserver', Observer)
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} })))
  vi.stubGlobal('CSS', { supports: () => false })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const t: SkillsPageProps['t'] = makeTranslate(zh)

function deferred<T>() {
  let resolve: (value: T) => void = () => {}
  const promise = new Promise<T>((settle) => { resolve = settle })
  return { promise, resolve }
}

function skill(id: string, over: Partial<BobSkillEntry> = {}): BobSkillEntry {
  return { id, title: id, summary: `${id} summary`, category: '办公', tags: [], version: '1.0.0', source: 'bundled', state: 'not-installed', components: [], ...over }
}

const WEEKLY = skill('weekly', { title: '周报', tags: ['汇报'] })
const OUTLINE = skill('outline', { title: 'PPT 大纲', source: 'online', state: 'outdated', version: '1.1.0', installedVersion: '1.0.0' })
const REVIEW = skill('review', { title: '代码审查', category: '编程', state: 'installed', installedVersion: '1.0.0' })
const MINUTES = skill('minutes', { title: '会议纪要', state: 'modified', installedVersion: '1.0.0' })
const MINE = skill('mine', { title: '同名', category: '编程', state: 'conflict' })

const COMPONENTS: readonly BobSkillComponent[] = [
  { kind: 'official-bundle', name: 'voice' }, { kind: 'plugin-tgz', name: 'wechat' }, { kind: 'helper-zip', name: 'helper' },
  { kind: 'model', name: 'sensevoice' }, { kind: 'enable-bundle', name: 'shortcut' },
]
const WECHAT = skill('wechat', { title: '微信助手', category: '沟通', source: 'online', state: 'installed', installedVersion: '1.0.0', components: COMPONENTS })
const NOTES = skill('notes', { title: '语音笔记', category: '沟通', source: 'online', state: 'installed', installedVersion: '1.0.0', components: COMPONENTS.slice(0, 1) })
const FRESH = skill('fresh', { title: '新技能', category: '沟通', source: 'online', components: COMPONENTS.slice(0, 2) })

function listed(skills: readonly BobSkillEntry[], online: BobSkillCatalog['online'] = { status: 'listed', issuedAt: 1 }): BobSkillCatalog {
  return { status: 'listed', skills, online }
}

const PREVIEW: BobSkillPreview = {
  status: 'previewed', id: 'weekly', version: '1.0.0', scripts: true, components: [],
  files: [{ path: 'SKILL.md', size: 900, script: false }, { path: 'scripts/run.py', size: 2_048, script: true }, { path: 'data.bin', size: 3 << 20, script: false }],
}

const CHECKS: BobSkillChecks = {
  status: 'checked', id: 'wechat',
  rows: [
    { id: 'component-0', component: { kind: 'official-bundle', name: 'voice' }, status: 'ok' },
    { id: 'component-1', component: { kind: 'plugin-tgz', name: 'wechat' }, status: 'fail', detail: 'wechat is switched off' },
    { id: 'signed-in', title: '微信已登录', repair: '打开登录窗口', status: 'warn', detail: '需要扫码登录' },
    { id: 'helper-running', title: '辅助程序在运行', status: 'fail', detail: 'not running' },
  ],
}
const ALL_OK: BobSkillChecks = { status: 'checked', id: 'wechat', rows: [{ id: 'component-0', component: { kind: 'official-bundle', name: 'voice' }, status: 'ok' }] }

const USER: BobUserSkills = { status: 'listed', skills: [{ id: 'mine', name: 'mine', description: 'mine does one thing', files: 2, bytes: 1_500, path: '/s/mine/SKILL.md' }] }

/** Each operation of the page as a mock, typed by the operation it stands for. */
type Operations = { [K in keyof SkillsPageInjected]: Mock<SkillsPageInjected[K]> }

function setup(over: Partial<SkillsPageInjected> = {}) {
  const operations = {
    catalog: vi.fn(async (_refresh: boolean): Promise<SkillsResult<BobSkillCatalog>> => listed([WEEKLY, OUTLINE, REVIEW, MINUTES, MINE])),
    preview: vi.fn(async (): Promise<SkillsResult<BobSkillPreview>> => PREVIEW),
    install: vi.fn(async (): Promise<SkillsResult<BobSkillInstalled>> => ({ status: 'installed', entry: { ...WEEKLY, state: 'installed' } })),
    remove: vi.fn(async (): Promise<SkillsResult<BobSkillRemoved>> => ({ status: 'removed', backup: '/data/backups/review-1' })),
    check: vi.fn(async (): Promise<SkillsResult<BobSkillChecks>> => CHECKS),
    repair: vi.fn(async (): Promise<SkillsResult<{ readonly status: 'repaired' }>> => ({ status: 'repaired' })),
    userSkills: vi.fn(async (): Promise<SkillsResult<BobUserSkills>> => USER),
    exportSkill: vi.fn(async (): Promise<SkillsResult<BobSkillExported>> => ({ status: 'exported', path: '/Users/me/Downloads/mine.zip', contributeUrl: 'https://github.com/o/r#contribute' })),
    ...over,
  } as Operations
  const props = { t, ...operations } as Pick<SkillsPageProps, 't'> & SkillsPageInjected as SkillsPageProps
  return { operations, props }
}

const card = (id: string) => {
  const found = document.querySelector<HTMLElement>(`[data-bob-skill="${id}"]`)
  if (found === null) throw new Error(`no card for ${id}`)
  return within(found)
}

const texts = (list: HTMLElement) => within(list).getAllByRole('listitem').map(row => row.textContent)

describe('catalog', () => {
  it('lists the skills with the action their state allows', async () => {
    const { props } = setup()
    render(<SkillsPage {...props} />)
    expect(screen.getByText('正在读取…')).toBeTruthy()
    await screen.findByText('周报')
    expect(card('weekly').getByRole('button', { name: '安装「周报」' })).toBeTruthy()
    expect(card('weekly').getByText('汇报')).toBeTruthy()
    expect(card('weekly').getByText('内置 · v1.0.0')).toBeTruthy()
    expect(card('outline').getByRole('button', { name: '把「PPT 大纲」更新到 v1.1.0' }).textContent).toBe('更新到 v1.1.0')
    expect(card('outline').getByText('技能库 · v1.0.0')).toBeTruthy()
    expect(card('review').getByText('已安装')).toBeTruthy()
    expect(card('review').getByRole('button', { name: '移除「代码审查」' })).toBeTruthy()
    expect(card('review').queryByRole('button', { name: '检查「代码审查」的安装情况' })).toBeNull()
    expect(card('minutes').getByText('已改动')).toBeTruthy()
    expect(card('mine').getByText('同名冲突')).toBeTruthy()
    expect(card('mine').queryByRole('button')).toBeNull()
    expect(screen.getByText(zh['note.sessions'])).toBeTruthy()
  })

  it('marks skills this computer cannot install, and offers checks for installed skills with components', async () => {
    const elsewhere = skill('elsewhere', { title: '只在 Mac', source: 'online', unsupported: { platforms: ['darwin-arm64'] } })
    const older = skill('older', { title: '旧版', source: 'online', state: 'outdated', installedVersion: '0.9.0', unsupported: { minAppVersion: '9.0.0' } })
    const kept = skill('kept', { title: '保留', source: 'online', state: 'installed', installedVersion: '1.0.0', unsupported: { minAppVersion: '9.0.0' } })
    const { props } = setup({ catalog: async () => listed([elsewhere, older, kept, WECHAT]) })
    render(<SkillsPage {...props} />)
    await screen.findByText('只在 Mac')
    for (const id of ['elsewhere', 'older']) {
      expect(card(id).getByText('不支持此电脑')).toBeTruthy()
      expect(card(id).queryByRole('button')).toBeNull()
    }
    expect(card('kept').getByText('已安装')).toBeTruthy()
    expect(card('wechat').getByRole('button', { name: '检查「微信助手」的安装情况' }).textContent).toBe('检查')
  })

  it('filters by search text and category, and reads the library again on refresh', async () => {
    const { props, operations } = setup()
    render(<SkillsPage {...props} />)
    await screen.findByText('周报')
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索技能' }), { target: { value: '汇报' } })
    expect(document.querySelectorAll('[data-bob-skill]')).toHaveLength(1)
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索技能' }), { target: { value: '没有这个' } })
    expect(screen.getByText('没有符合条件的技能。')).toBeTruthy()
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索技能' }), { target: { value: '' } })
    const categories = within(screen.getByRole('group', { name: '分类' }))
    fireEvent.click(categories.getByRole('button', { name: '编程' }))
    expect([...document.querySelectorAll('[data-bob-skill]')].map(node => node.getAttribute('data-bob-skill'))).toEqual(['review', 'mine'])
    expect(categories.getByRole('button', { name: '编程' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(categories.getByRole('button', { name: '全部' }))
    expect(document.querySelectorAll('[data-bob-skill]')).toHaveLength(5)
    fireEvent.click(screen.getByRole('button', { name: '刷新' }))
    await waitFor(() => { expect(operations.catalog).toHaveBeenLastCalledWith(true) })
    await screen.findByText('周报')
  })

  it('shows no category filter for one category, and says why the library\'s catalog is missing', async () => {
    const catalog = vi.fn(async (): Promise<SkillsResult<BobSkillCatalog>> => listed([WEEKLY], { status: 'unavailable', message: 'HTTP 404 from raw.githubusercontent.com' }))
    const { props } = setup({ catalog })
    const view = render(<SkillsPage {...props} />)
    expect(await screen.findByText('暂时连不上 GitHub 技能库，现在只显示内置技能。原因：HTTP 404 from raw.githubusercontent.com')).toBeTruthy()
    expect(screen.queryByRole('group', { name: '分类' })).toBeNull()
    view.unmount()
    for (const online of [{ status: 'no-key' }, { status: 'no-source' }, { status: 'unverified', message: 'bad signature' }] as const) {
      catalog.mockResolvedValueOnce(listed([WEEKLY], online))
      const next = render(<SkillsPage {...props} />)
      expect(await screen.findByText('message' in online ? '技能库没有通过签名验证，已忽略：bad signature' : zh[`online.${online.status}`])).toBeTruthy()
      next.unmount()
    }
  })

  it('reports a catalog that could not be read', async () => {
    const { props } = setup({ catalog: async () => ({ status: 'error' }) })
    render(<SkillsPage {...props} />)
    expect((await screen.findByRole('alert')).textContent).toBe('操作没有完成，请重试。')
  })

  it('drops a catalog answer that arrives after the page left', async () => {
    const late = deferred<SkillsResult<BobSkillCatalog>>()
    const { props } = setup({ catalog: () => late.promise })
    const view = render(<SkillsPage {...props} />)
    view.unmount()
    late.resolve(listed([WEEKLY]))
    await late.promise
  })
})

describe('installs and removal', () => {
  it('lists the files before installing, marks scripts, and installs on confirmation', async () => {
    const files = deferred<SkillsResult<BobSkillPreview>>()
    const { props, operations } = setup({ preview: () => files.promise })
    render(<SkillsPage {...props} />)
    fireEvent.click(await screen.findByRole('button', { name: '安装「周报」' }))
    const dialog = within(screen.getByRole('dialog', { name: '安装「周报」' }))
    expect(dialog.getByText('正在读取技能包…')).toBeTruthy()
    expect(dialog.getByRole('button', { name: '安装' }).hasAttribute('disabled')).toBe(true)
    files.resolve(PREVIEW)
    await dialog.findByText('会写入技能目录的 3 个文件：')
    expect(dialog.queryByRole('list', { name: '组件' })).toBeNull()
    expect(texts(dialog.getByRole('list', { name: '技能文件' }))).toEqual(['SKILL.md900 B', 'scripts/run.py脚本2.0 KB', 'data.bin3.0 MB'])
    expect(dialog.getByRole('note').textContent).toBe(zh['confirm.scripts'])
    fireEvent.click(dialog.getByRole('button', { name: '安装' }))
    await waitFor(() => { expect(screen.getByRole('status').textContent).toBe('已安装「周报」。') })
    expect(operations.install).toHaveBeenCalledWith('weekly', '1.0.0', expect.any(Function))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(operations.catalog).toHaveBeenCalledTimes(2)
  })

  it('lists the components a skill sets up, shows each step while installing, and keeps the dialog open until it ends', async () => {
    const finished = deferred<SkillsResult<BobSkillInstalled>>()
    let progress: (steps: readonly BobSkillInstallStep[]) => void = () => {}
    const install = vi.fn(async (_id: string, _version: string, report: (steps: readonly BobSkillInstallStep[]) => void) => {
      progress = report
      return await finished.promise
    })
    const preview = vi.fn(async (): Promise<SkillsResult<BobSkillPreview>> => ({ ...PREVIEW, id: 'fresh', scripts: false, components: COMPONENTS }))
    const { props, operations } = setup({ catalog: vi.fn(async () => listed([FRESH, WEEKLY])), preview, install })
    render(<SkillsPage {...props} />)
    fireEvent.click(await screen.findByRole('button', { name: '安装「新技能」' }))
    const dialog = within(screen.getByRole('dialog', { name: '安装「新技能」' }))
    expect(await dialog.findByText('会先在这台电脑上装好这些组件：')).toBeTruthy()
    expect(texts(dialog.getByRole('list', { name: '组件' })))
      .toEqual(['官方组件 voice', '插件 wechat', '辅助程序 helper', '语音识别模型（sensevoice）', '开启 shortcut'])
    fireEvent.click(dialog.getByRole('button', { name: '安装' }))
    expect(dialog.getByRole('status').textContent).toBe('正在安装，请不要关闭 Bob Work…')
    expect(dialog.queryByRole('button', { name: '安装' })).toBeNull()
    progress([
      { kind: 'official-bundle', name: 'voice', state: 'done' },
      { kind: 'plugin-tgz', name: 'wechat', state: 'running', received: 512, total: 2_048 },
      { kind: 'helper-zip', name: 'helper', state: 'running', received: 2_000_000 },
      { kind: 'model', name: 'sensevoice', state: 'pending', received: 5 },
      { kind: 'enable-bundle', name: 'shortcut', state: 'skipped' },
      { kind: 'files', name: 'fresh', state: 'failed', message: 'disk full' },
    ])
    const steps = await dialog.findByRole('list', { name: '安装步骤' })
    expect(texts(steps)).toEqual([
      '官方组件 voice完成', '插件 wechat进行中512 B / 2.0 KB', '辅助程序 helper进行中1.9 MB', '语音识别模型（sensevoice）等待', '开启 shortcut已就绪',
      '技能说明文件失败disk full',
    ])
    const closes = dialog.getAllByRole('button', { name: '关闭' })
    expect(closes.map(button => button.hasAttribute('disabled'))).toEqual([false, true])
    fireEvent.click(closes[0] as HTMLElement)
    expect(screen.getByRole('dialog', { name: '安装「新技能」' })).toBeTruthy()
    finished.resolve({ status: 'failed', message: 'disk full' })
    expect((await dialog.findByRole('alert')).textContent).toBe('安装没有完成，这次的改动已撤回：disk full')
    expect(dialog.queryByRole('status')).toBeNull()
    expect(dialog.getByRole('list', { name: '安装步骤' })).toBeTruthy()
    await waitFor(() => { expect(operations.catalog).toHaveBeenCalledTimes(2) })
    fireEvent.click(dialog.getAllByRole('button', { name: '关闭' })[1] as HTMLElement)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('checks a skill with components right after installing it', async () => {
    const { props, operations } = setup({
      catalog: async () => listed([FRESH]),
      install: async () => ({ status: 'installed', entry: { ...FRESH, state: 'installed', installedVersion: '1.0.0' } }),
    })
    render(<SkillsPage {...props} />)
    fireEvent.click(await screen.findByRole('button', { name: '安装「新技能」' }))
    const dialog = within(screen.getByRole('dialog'))
    await dialog.findByText('会写入技能目录的 3 个文件：')
    fireEvent.click(dialog.getByRole('button', { name: '安装' }))
    expect(await screen.findByRole('dialog', { name: '「新技能」的安装情况' })).toBeTruthy()
    expect(screen.getByRole('status').textContent).toBe('已安装「新技能」。')
    expect(operations.check).toHaveBeenCalledWith('fresh')
  })

  it('keeps another dialog the user opened while an install ran', async () => {
    const finished = deferred<SkillsResult<BobSkillInstalled>>()
    let progress: (steps: readonly BobSkillInstallStep[]) => void = () => {}
    const { props } = setup({
      install: async (_id, _version, report) => { progress = report; return await finished.promise },
    })
    render(<SkillsPage {...props} />)
    fireEvent.click(await screen.findByRole('button', { name: '安装「周报」' }))
    const dialog = within(screen.getByRole('dialog'))
    await dialog.findByText('会写入技能目录的 3 个文件：')
    fireEvent.click(dialog.getByRole('button', { name: '安装' }))
    // The card under the dialog stays in the document, so a click reaches it.
    fireEvent.click(card('review').getByRole('button', { name: '移除「代码审查」' }))
    progress([{ kind: 'files', name: 'weekly', state: 'running' }])
    finished.resolve({ status: 'error' })
    await waitFor(() => { expect(screen.getByRole('dialog', { name: '移除「代码审查」' })).toBeTruthy() })
    expect(screen.queryByRole('list', { name: '安装步骤' })).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('updates an outdated skill and says why an update was refused', async () => {
    const preview = vi.fn(async (_id: string, _version: string): Promise<SkillsResult<BobSkillPreview>> =>
      ({ ...PREVIEW, scripts: false, files: [{ path: 'SKILL.md', size: 10, script: false }] }))
    const { props } = setup({ preview, install: async () => ({ status: 'modified' }) })
    render(<SkillsPage {...props} />)
    fireEvent.click(await screen.findByRole('button', { name: '把「PPT 大纲」更新到 v1.1.0' }))
    const dialog = within(screen.getByRole('dialog', { name: '把「PPT 大纲」更新到 v1.1.0' }))
    await dialog.findByText('会写入技能目录的 1 个文件：')
    expect(dialog.queryByRole('note')).toBeNull()
    fireEvent.click(dialog.getByRole('button', { name: '更新' }))
    expect((await dialog.findByRole('alert')).textContent).toBe('你改过这个技能，Bob Work 不会覆盖它。')
    expect(preview).toHaveBeenCalledWith('outline', '1.1.0')
  })

  it('says why a preview failed and keeps install unavailable', async () => {
    const { props } = setup({ preview: async () => ({ status: 'unverified', message: 'the package differs from the signed catalog' }) })
    render(<SkillsPage {...props} />)
    fireEvent.click(await screen.findByRole('button', { name: '安装「周报」' }))
    const dialog = within(screen.getByRole('dialog'))
    expect((await dialog.findByRole('alert')).textContent).toBe('技能包没有通过校验，没有安装：the package differs from the signed catalog')
    expect(dialog.queryByText('正在读取技能包…')).toBeNull()
    expect(dialog.getByRole('button', { name: '安装' }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(dialog.getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('ignores a preview that arrives after its dialog closed or another opened', async () => {
    const first = deferred<SkillsResult<BobSkillPreview>>()
    const preview = vi.fn(() => first.promise)
    const { props } = setup({ preview })
    render(<SkillsPage {...props} />)
    const closed = deferred<SkillsResult<BobSkillPreview>>()
    preview.mockReturnValueOnce(closed.promise)
    fireEvent.click(await screen.findByRole('button', { name: '安装「周报」' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '取消' }))
    closed.resolve(PREVIEW)
    await closed.promise
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '安装「周报」' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '取消' }))
    preview.mockResolvedValueOnce({ ...PREVIEW, id: 'outline' })
    fireEvent.click(screen.getByRole('button', { name: '把「PPT 大纲」更新到 v1.1.0' }))
    const dialog = within(screen.getByRole('dialog', { name: '把「PPT 大纲」更新到 v1.1.0' }))
    await dialog.findByText('会写入技能目录的 3 个文件：')
    first.resolve({ status: 'unknown' })
    await first.promise
    expect(dialog.queryByRole('alert')).toBeNull()
  })

  it('removes a skill after confirmation, naming the backup, and reports a refusal', async () => {
    const remove = vi.fn(async (): Promise<SkillsResult<BobSkillRemoved>> => ({ status: 'removed', backup: '/data/backups/review-1' }))
    const { props } = setup({ remove })
    render(<SkillsPage {...props} />)
    fireEvent.click(await screen.findByRole('button', { name: '移除「代码审查」' }))
    const dialog = within(screen.getByRole('dialog', { name: '移除「代码审查」' }))
    expect(dialog.getByText(zh['remove.description'])).toBeTruthy()
    fireEvent.click(dialog.getByRole('button', { name: '移除' }))
    expect((await screen.findByRole('status')).textContent).toBe('已移除，备份在 /data/backups/review-1')
    expect(remove).toHaveBeenCalledWith('review')
    remove.mockResolvedValueOnce({ status: 'not-installed' })
    fireEvent.click(await screen.findByRole('button', { name: '移除「会议纪要」' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '移除' }))
    await waitFor(() => { expect(screen.getByRole('status').textContent).toBe('这个技能已经不在技能目录里了。') })
  })

  it('says that removal undoes the components, and names those it could not undo', async () => {
    const { props } = setup({
      catalog: async () => listed([WECHAT]),
      remove: async () => ({ status: 'removed', backup: '/data/backups/wechat-1', problems: ['disable shortcut: stop-profile', 'remove wechat: bundle-in-use'] }),
    })
    render(<SkillsPage {...props} />)
    fireEvent.click(await screen.findByRole('button', { name: '移除「微信助手」' }))
    const dialog = within(screen.getByRole('dialog', { name: '移除「微信助手」' }))
    expect(dialog.getByText(zh['remove.componentsDescription'])).toBeTruthy()
    fireEvent.click(dialog.getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '移除「微信助手」' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '移除' }))
    expect((await screen.findByRole('status')).textContent)
      .toBe('已移除，备份在 /data/backups/wechat-1。有些组件没能卸载：disable shortcut: stop-profile; remove wechat: bundle-in-use')
  })
})

describe('checks', () => {
  it('lists each check with what was found, repairs, and checks again', async () => {
    const answer = deferred<SkillsResult<BobSkillChecks>>()
    const check = vi.fn((): Promise<SkillsResult<BobSkillChecks>> => answer.promise)
    const { props, operations } = setup({ catalog: async () => listed([WECHAT]), check })
    render(<SkillsPage {...props} />)
    fireEvent.click(await screen.findByRole('button', { name: '检查「微信助手」的安装情况' }))
    const dialog = within(screen.getByRole('dialog', { name: '「微信助手」的安装情况' }))
    expect(dialog.getByText('正在检查…')).toBeTruthy()
    expect(dialog.getByRole('button', { name: '重新检查' }).hasAttribute('disabled')).toBe(true)
    answer.resolve(CHECKS)
    expect(await dialog.findByText('有 3 项需要处理。')).toBeTruthy()
    expect(texts(dialog.getByRole('list', { name: '检查项' }))).toEqual([
      '官方组件 voice正常', '插件 wechat有问题wechat is switched off重新安装', '微信已登录注意需要扫码登录打开登录窗口', '辅助程序在运行有问题not running',
    ])
    check.mockResolvedValueOnce(ALL_OK)
    fireEvent.click(dialog.getByRole('button', { name: '打开登录窗口' }))
    expect(await dialog.findByText('全部正常。')).toBeTruthy()
    expect(operations.repair).toHaveBeenCalledWith('wechat', 'signed-in')
    expect(check).toHaveBeenCalledTimes(2)
    check.mockResolvedValueOnce({ status: 'error' })
    fireEvent.click(dialog.getByRole('button', { name: '重新检查' }))
    expect((await dialog.findByRole('alert')).textContent).toBe('操作没有完成，请重试。')
    fireEvent.click(dialog.getAllByRole('button', { name: '关闭' })[1] as HTMLElement)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('reports a failed repair and checks again', async () => {
    const { props, operations } = setup({ catalog: async () => listed([WECHAT]), repair: vi.fn(async () => ({ status: 'unknown' as const })) })
    render(<SkillsPage {...props} />)
    fireEvent.click(await screen.findByRole('button', { name: '检查「微信助手」的安装情况' }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(await dialog.findByRole('button', { name: '打开登录窗口' }))
    await waitFor(() => { expect(screen.getByRole('status').textContent).toBe('技能库已经变化，请刷新后再试。') })
    await waitFor(() => { expect(operations.check).toHaveBeenCalledTimes(2) })
  })

  it('installs a skill again from a failed component row', async () => {
    const { props, operations } = setup({ catalog: async () => listed([WECHAT]) })
    render(<SkillsPage {...props} />)
    fireEvent.click(await screen.findByRole('button', { name: '检查「微信助手」的安装情况' }))
    fireEvent.click(await within(screen.getByRole('dialog')).findByRole('button', { name: '重新安装' }))
    expect(await screen.findByRole('dialog', { name: '安装「微信助手」' })).toBeTruthy()
    expect(operations.preview).toHaveBeenCalledWith('wechat', '1.0.0')
  })

  it('ignores checks that arrive after their dialog closed or another skill\'s opened', async () => {
    const answers = [0, 1, 2].map(() => deferred<SkillsResult<BobSkillChecks>>())
    const queue = [...answers]
    const check = vi.fn(() => (queue.shift() ?? answers[2] as (typeof answers)[number]).promise)
    const { props } = setup({ catalog: async () => listed([WECHAT, NOTES]), check })
    render(<SkillsPage {...props} />)
    fireEvent.click(await screen.findByRole('button', { name: '检查「微信助手」的安装情况' }))
    fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: '关闭' })[1] as HTMLElement)
    answers[0]?.resolve(CHECKS)
    fireEvent.click(screen.getByRole('button', { name: '检查「微信助手」的安装情况' }))
    fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: '关闭' })[1] as HTMLElement)
    fireEvent.click(screen.getByRole('button', { name: '检查「语音笔记」的安装情况' }))
    answers[1]?.resolve(CHECKS)
    await Promise.all(answers.slice(0, 2).map(async answer => await answer.promise))
    const dialog = within(screen.getByRole('dialog', { name: '「语音笔记」的安装情况' }))
    expect(dialog.getByText('正在检查…')).toBeTruthy()
    answers[2]?.resolve({ ...ALL_OK, id: 'notes' })
    expect(await dialog.findByText('全部正常。')).toBeTruthy()
  })
})

describe('the user\'s skills', () => {
  const mine = async (props: SkillsPageProps) => {
    render(<SkillsPage {...props} />)
    fireEvent.click(screen.getByRole('tab', { name: '我的技能' }))
    await screen.findByText(zh['mine.intro'])
  }

  it('lists the user\'s skills', async () => {
    const { props } = setup()
    await mine(props)
    const skills = within(await screen.findByRole('list', { name: '我的技能' }))
    expect(skills.getByText('2 个文件 · 1.5 KB')).toBeTruthy()
    expect(skills.getByText('mine does one thing')).toBeTruthy()
  })

  it('says when there is nothing yet, and why the list could not be read', async () => {
    const empty = setup({ userSkills: async () => ({ status: 'listed', skills: [] }) })
    await mine(empty.props)
    expect(await screen.findByText(zh['mine.empty'])).toBeTruthy()
    cleanup()
    const failed = setup({ userSkills: async () => ({ status: 'error' }) })
    await mine(failed.props)
    expect((await screen.findByRole('alert')).textContent).toBe('操作没有完成，请重试。')
  })

  it('drops an answer that arrives after the tab left', async () => {
    const skills = deferred<SkillsResult<BobUserSkills>>()
    const { props } = setup({ userSkills: () => skills.promise })
    await mine(props)
    fireEvent.click(screen.getByRole('tab', { name: '技能库' }))
    skills.resolve(USER)
    await skills.promise
    expect(screen.queryByText('mine does one thing')).toBeNull()
  })

  it('exports a skill, linking how to propose it to the library', async () => {
    const exported = deferred<SkillsResult<BobSkillExported>>()
    const exportSkill = vi.fn((_id: string) => exported.promise)
    const { props } = setup({ exportSkill })
    await mine(props)
    const button = await screen.findByRole('button', { name: '导出「mine」' })
    fireEvent.click(button)
    expect(button.hasAttribute('disabled')).toBe(true)
    exported.resolve({ status: 'exported', path: '/Users/me/Downloads/mine.zip', contributeUrl: 'https://github.com/o/r#contribute' })
    const notice = await screen.findByRole('status')
    expect(notice.textContent).toBe('已导出到 /Users/me/Downloads/mine.zip。 如何提交到技能库')
    expect(within(notice).getByRole('link', { name: '如何提交到技能库' }).getAttribute('href')).toBe('https://github.com/o/r#contribute')
    expect(exportSkill).toHaveBeenCalledWith('mine')
    expect(button.hasAttribute('disabled')).toBe(false)
    exportSkill.mockResolvedValueOnce({ status: 'exported', path: '/x/mine.zip', contributeUrl: '' })
    fireEvent.click(button)
    await waitFor(() => { expect(screen.getByRole('status').textContent).toBe('已导出到 /x/mine.zip。') })
    expect(screen.queryByRole('link')).toBeNull()
    exportSkill.mockResolvedValueOnce({ status: 'invalid', message: 'export is not configured' })
    fireEvent.click(button)
    await waitFor(() => { expect(screen.getByRole('status').textContent).toBe('export is not configured') })
  })
})

describe('failure sentences', () => {
  it('words every failure, with the message where it has one', () => {
    const statuses = ['too-large', 'unknown', 'unsupported', 'conflict', 'modified', 'current', 'not-installed', 'error'] as const
    for (const status of statuses) expect(failureText({ status }, t)).toBe(zh[`failure.${status}`])
    expect(failureText({ status: 'unavailable', message: 'offline' }, t)).toBe('暂时连不上技能库，请稍后重试：offline')
    expect(failureText({ status: 'unverified', message: 'bad digest' }, t)).toBe('技能包没有通过校验，没有安装：bad digest')
    expect(failureText({ status: 'failed', message: 'disk full' }, t)).toBe('安装没有完成，这次的改动已撤回：disk full')
    expect(failureText({ status: 'invalid', message: 'x is not a skill' }, t)).toBe('x is not a skill')
  })
})
