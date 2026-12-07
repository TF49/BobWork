// @vitest-environment jsdom
/** The Skills panel: the catalog with search, categories, install, update and removal, and the user's skills with submissions. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Mock } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { zh } from '../src/client/locales.ts'
import { failureText, SkillsPage, type SkillsPageInjected, type SkillsPageProps, type SkillsResult } from '../src/client/SkillsPage.tsx'
import type {
  BobSkillCatalog, BobSkillEntry, BobSkillInstalled, BobSkillPreview, BobSkillRemoved, BobSkillSubmissions, BobSkillSubmitted,
  BobUserSkills,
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
  return { id, title: id, summary: `${id} summary`, category: '办公', tags: [], version: '1.0.0', source: 'bundled', state: 'not-installed', ...over }
}

const WEEKLY = skill('weekly', { title: '周报', tags: ['汇报'] })
const OUTLINE = skill('outline', { title: 'PPT 大纲', source: 'online', state: 'outdated', version: '1.1.0', installedVersion: '1.0.0' })
const REVIEW = skill('review', { title: '代码审查', category: '编程', state: 'installed', installedVersion: '1.0.0' })
const MINUTES = skill('minutes', { title: '会议纪要', state: 'modified', installedVersion: '1.0.0' })
const MINE = skill('mine', { title: '同名', category: '编程', state: 'conflict' })

function listed(skills: readonly BobSkillEntry[], online: BobSkillCatalog['online'] = { status: 'listed', issuedAt: 1 }): BobSkillCatalog {
  return { status: 'listed', skills, online }
}

const PREVIEW: BobSkillPreview = {
  status: 'previewed', id: 'weekly', version: '1.0.0', scripts: true,
  files: [{ path: 'SKILL.md', size: 900, script: false }, { path: 'scripts/run.py', size: 2_048, script: true }, { path: 'data.bin', size: 3 << 20, script: false }],
}

const USER: BobUserSkills = { status: 'listed', skills: [{ id: 'mine', name: 'mine', description: 'mine does one thing', files: 2, bytes: 1_500, path: '/s/mine/SKILL.md' }] }
const SENT: BobSkillSubmissions = {
  status: 'listed',
  submissions: [
    { id: 2, title: '我的技能', skillId: 'mine', version: '1.0.0', status: 'rejected', rejectReason: '描述不清楚', createdAt: 1_765_000_000, reviewedAt: 1_765_100_000 },
    { id: 1, title: '旧技能', skillId: 'old', version: '1.0.0', status: 'pending', createdAt: 1_765_000_000 },
  ],
}

/** Each operation of the page as a mock, typed by the operation it stands for. */
type Operations = { [K in keyof SkillsPageInjected]: Mock<SkillsPageInjected[K]> }

function setup(over: Partial<SkillsPageInjected> = {}) {
  const operations = {
    catalog: vi.fn(async (_refresh: boolean): Promise<SkillsResult<BobSkillCatalog>> => listed([WEEKLY, OUTLINE, REVIEW, MINUTES, MINE])),
    preview: vi.fn(async (): Promise<SkillsResult<BobSkillPreview>> => PREVIEW),
    install: vi.fn(async (): Promise<SkillsResult<BobSkillInstalled>> => ({ status: 'installed', entry: { ...WEEKLY, state: 'installed' } })),
    remove: vi.fn(async (): Promise<SkillsResult<BobSkillRemoved>> => ({ status: 'removed', backup: '/data/backups/review-1' })),
    userSkills: vi.fn(async (): Promise<SkillsResult<BobUserSkills>> => USER),
    submit: vi.fn(async (): Promise<SkillsResult<BobSkillSubmitted>> => ({ status: 'submitted', submission: SENT.submissions[1] as BobSkillSubmitted['submission'] })),
    submissions: vi.fn(async (): Promise<SkillsResult<BobSkillSubmissions>> => SENT),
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
    expect(card('outline').getByText('在线 · v1.0.0')).toBeTruthy()
    expect(card('review').getByText('已安装')).toBeTruthy()
    expect(card('review').getByRole('button', { name: '移除「代码审查」' })).toBeTruthy()
    expect(card('minutes').getByText('已改动')).toBeTruthy()
    expect(card('mine').getByText('同名冲突')).toBeTruthy()
    expect(card('mine').queryByRole('button')).toBeNull()
    expect(screen.getByText(zh['note.sessions'])).toBeTruthy()
  })

  it('filters by search text and category, and reads the site again on refresh', async () => {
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

  it('shows no category filter for one category, and says why the site\'s catalog is missing', async () => {
    const catalog = vi.fn(async (): Promise<SkillsResult<BobSkillCatalog>> => listed([WEEKLY], { status: 'refused', message: 'no signing key' }))
    const { props } = setup({ catalog })
    const view = render(<SkillsPage {...props} />)
    expect(await screen.findByText('Bob API 没有返回技能库：no signing key')).toBeTruthy()
    expect(screen.queryByRole('group', { name: '分类' })).toBeNull()
    view.unmount()
    catalog.mockResolvedValueOnce(listed([WEEKLY], { status: 'no-key' }))
    render(<SkillsPage {...props} />)
    expect(await screen.findByText(zh['online.no-key'])).toBeTruthy()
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
    const rows = within(dialog.getByRole('list', { name: '技能文件' })).getAllByRole('listitem')
    expect(rows.map(row => row.textContent)).toEqual(['SKILL.md900 B', 'scripts/run.py脚本2.0 KB', 'data.bin3.0 MB'])
    expect(dialog.getByRole('note').textContent).toBe(zh['confirm.scripts'])
    fireEvent.click(dialog.getByRole('button', { name: '安装' }))
    expect((await screen.findByRole('status')).textContent).toBe('已安装「周报」。')
    expect(operations.install).toHaveBeenCalledWith('weekly', '1.0.0')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(operations.catalog).toHaveBeenCalledTimes(2)
  })

  it('updates an outdated skill and reports a refusal', async () => {
    const preview = vi.fn(async (_id: string, _version: string): Promise<SkillsResult<BobSkillPreview>> =>
      ({ ...PREVIEW, scripts: false, files: [{ path: 'SKILL.md', size: 10, script: false }] }))
    const { props } = setup({ preview, install: async () => ({ status: 'modified' }) })
    render(<SkillsPage {...props} />)
    fireEvent.click(await screen.findByRole('button', { name: '把「PPT 大纲」更新到 v1.1.0' }))
    const dialog = within(screen.getByRole('dialog', { name: '把「PPT 大纲」更新到 v1.1.0' }))
    await dialog.findByText('会写入技能目录的 1 个文件：')
    expect(dialog.queryByRole('note')).toBeNull()
    fireEvent.click(dialog.getByRole('button', { name: '更新' }))
    expect((await screen.findByRole('status')).textContent).toBe('你改过这个技能，Bob Work 不会覆盖它。')
    expect(preview).toHaveBeenCalledWith('outline', '1.1.0')
  })

  it('says why a preview failed and keeps install unavailable', async () => {
    const { props } = setup({ preview: async () => ({ status: 'unverified', message: 'the package differs from the signed catalog' }) })
    render(<SkillsPage {...props} />)
    fireEvent.click(await screen.findByRole('button', { name: '安装「周报」' }))
    const dialog = within(screen.getByRole('dialog'))
    expect((await dialog.findByRole('alert')).textContent).toBe('技能包没有通过校验，没有安装：the package differs from the signed catalog')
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
})

describe('the user\'s skills', () => {
  const mine = async (props: SkillsPageProps) => {
    render(<SkillsPage {...props} />)
    fireEvent.click(screen.getByRole('tab', { name: '我的技能' }))
    await screen.findByText(zh['mine.intro'])
  }

  it('lists the user\'s skills and the submissions with their review results', async () => {
    const { props } = setup()
    await mine(props)
    const skills = within(await screen.findByRole('list', { name: '我的技能' }))
    expect(skills.getByText('2 个文件 · 1.5 KB')).toBeTruthy()
    expect(skills.getByText('mine does one thing')).toBeTruthy()
    const sent = within(await screen.findByRole('list', { name: '我的投稿' }))
    const rows = sent.getAllByRole('listitem')
    expect(within(rows[0] as HTMLElement).getByText('未通过')).toBeTruthy()
    expect(within(rows[0] as HTMLElement).getByText('原因：描述不清楚')).toBeTruthy()
    expect(within(rows[0] as HTMLElement).getByText(/^mine · v1\.0\.0 · 2025-12-\d\d$/)).toBeTruthy()
    expect(within(rows[1] as HTMLElement).getByText('审核中')).toBeTruthy()
  })

  it('says when there is nothing yet, and why a list could not be read', async () => {
    const empty = setup({ userSkills: async () => ({ status: 'listed', skills: [] }), submissions: async () => ({ status: 'listed', submissions: [] }) })
    await mine(empty.props)
    expect(await screen.findByText(zh['mine.empty'])).toBeTruthy()
    expect(await screen.findByText('还没有投稿。')).toBeTruthy()
    cleanup()
    const failed = setup({ userSkills: async () => ({ status: 'error' }), submissions: async () => ({ status: 'signed-out' }) })
    await mine(failed.props)
    expect((await screen.findByRole('alert')).textContent).toBe('操作没有完成，请重试。')
    expect(await screen.findByText('登录 Bob API 账号后才能使用在线技能。')).toBeTruthy()
  })

  it('drops answers that arrive after the tab left', async () => {
    const skills = deferred<SkillsResult<BobUserSkills>>()
    const sent = deferred<SkillsResult<BobSkillSubmissions>>()
    const { props } = setup({ userSkills: () => skills.promise, submissions: () => sent.promise })
    await mine(props)
    fireEvent.click(screen.getByRole('tab', { name: '技能库' }))
    skills.resolve(USER)
    sent.resolve(SENT)
    await Promise.all([skills.promise, sent.promise])
    expect(screen.queryByText('mine does one thing')).toBeNull()
  })

  it('submits a skill with what the user fills in', async () => {
    const { props, operations } = setup()
    await mine(props)
    fireEvent.click(await screen.findByRole('button', { name: '投稿「mine」' }))
    const dialog = within(screen.getByRole('dialog', { name: '投稿「mine」' }))
    const field = (label: string) => dialog.getByRole('textbox', { name: label })
    expect((field('标题') as HTMLInputElement).value).toBe('mine')
    expect((field('简介') as HTMLInputElement).value).toBe('mine does one thing')
    fireEvent.click(dialog.getByRole('button', { name: '提交审核' }))
    expect(dialog.getByRole('alert').textContent).toBe('请填写标题、简介和分类。')
    fireEvent.change(field('标题'), { target: { value: '  我的技能 ' } })
    fireEvent.change(field('分类'), { target: { value: '办公' } })
    fireEvent.change(field('标签'), { target: { value: '周报， 汇报,,a,b,c,d,e,f,g' } })
    operations.submit.mockResolvedValueOnce({ status: 'refused', message: '已有 5 个技能在等待审核' })
    fireEvent.submit(dialog.getByRole('textbox', { name: '标题' }).closest('form') as HTMLFormElement)
    expect((await dialog.findByRole('alert')).textContent).toBe('Bob API 拒绝了请求：已有 5 个技能在等待审核')
    fireEvent.click(dialog.getByRole('button', { name: '提交审核' }))
    expect((await screen.findByRole('status')).textContent).toBe('已提交，审核结果会显示在下面。')
    expect(operations.submit).toHaveBeenLastCalledWith({ id: 'mine', title: '我的技能', summary: 'mine does one thing', category: '办公', tags: ['周报', '汇报', 'a', 'b', 'c', 'd', 'e', 'f'] })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(operations.userSkills).toHaveBeenCalledTimes(2)
  })

  it('closes the submission form on cancel', async () => {
    const { props, operations } = setup()
    await mine(props)
    fireEvent.click(await screen.findByRole('button', { name: '投稿「mine」' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(operations.submit).not.toHaveBeenCalled()
  })
})

describe('failure sentences', () => {
  it('words every failure, with the site\'s message where it has one', () => {
    const statuses = ['signed-out', 'unavailable', 'too-large', 'unknown', 'conflict', 'modified', 'current', 'not-installed', 'error'] as const
    for (const status of statuses) expect(failureText({ status }, t)).toBe(zh[`failure.${status}`])
    expect(failureText({ status: 'invalid', message: 'x is not a skill' }, t)).toBe('x is not a skill')
  })
})
