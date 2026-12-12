// @vitest-environment jsdom
/** The Douyin page: its tabs and overview, and the video library with the share box, search, filters and pages. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { DouyinPage } from '../src/client/DouyinPage.tsx'
import { formatClock, formatTime } from '../src/client/format.ts'
import { zh } from '../src/client/locales.ts'
import { ChoiceMenu } from '../src/client/parts.tsx'
import { creator, deferred, listed, overview, row, setup, t } from './fixtures/douyin.client.ts'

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

const tab = (name: string) => { fireEvent.click(screen.getByRole('tab', { name })) }
const choose = async (control: string, item: string) => {
  fireEvent.click(screen.getByRole('button', { name: control }))
  fireEvent.click(await screen.findByRole('menuitem', { name: item }))
}

describe('page', () => {
  it('follows the overview while it is shown and switches tabs', async () => {
    const { operations, release, props } = setup()
    const { unmount } = render(<DouyinPage {...props} />)
    expect(screen.getByRole('heading', { name: zh.title })).toBeTruthy()
    expect(screen.getByText(zh.intro)).toBeTruthy()
    expect(operations.watch).toHaveBeenCalledOnce()
    await screen.findByText('共 45 个作品')
    tab(zh['tab.creators'])
    expect(screen.getByText(zh['login.signedIn'])).toBeTruthy()
    tab(zh['tab.jobs'])
    expect(screen.getByText(zh['jobs.intro'])).toBeTruthy()
    tab(zh['tab.library'])
    await screen.findByText('共 45 个作品')
    unmount()
    expect(release).toHaveBeenCalledOnce()
  })

  it('says when the overview is down, and waits for it before the creator and queue tabs', async () => {
    const { state, props } = setup({}, { state: 'loading' })
    render(<DouyinPage {...props} />)
    await screen.findByText('共 45 个作品')
    expect(screen.queryByText(/已保存的视频占用/)).toBeNull()
    tab(zh['tab.creators'])
    expect(screen.getByText(zh.loading)).toBeTruthy()
    tab(zh['tab.jobs'])
    expect(screen.getAllByText(zh.loading).length).toBeGreaterThan(0)
    act(() => { state.set({ state: 'down' }) })
    expect(screen.getByRole('status').textContent).toBe(zh.down)
    tab(zh['tab.creators'])
    expect(screen.queryByText(zh['login.signedIn'])).toBeNull()
    act(() => { state.set({ state: 'down', overview: overview() }) })
    expect(screen.getByText(zh['login.signedIn'])).toBeTruthy()
  })

  it('opens a work from the library and goes back by the back button or a tab', async () => {
    const { operations, props } = setup()
    render(<DouyinPage {...props} />)
    fireEvent.click(await screen.findByRole('button', { name: /作品 7001/ }))
    await screen.findByRole('heading', { name: '作品 7001', level: 2 })
    expect(operations.work).toHaveBeenCalledWith('7001')
    fireEvent.click(screen.getByRole('button', { name: zh['detail.back'] }))
    await screen.findByText('共 45 个作品')
    fireEvent.click(screen.getByRole('button', { name: /作品 7001/ }))
    await screen.findByRole('heading', { name: '作品 7001', level: 2 })
    tab(zh['tab.library'])
    await screen.findByText('共 45 个作品')
  })
})

describe('library', () => {
  it('lists works with their cover, author, duration, status and summary, and turns pages', async () => {
    const { operations, props } = setup()
    render(<DouyinPage {...props} />)
    expect(screen.getByLabelText(zh.loading).getAttribute('aria-busy')).toBe('true')
    await screen.findByText('共 45 个作品')
    expect(operations.works).toHaveBeenLastCalledWith({ limit: 20, offset: 0 })
    const list = screen.getByRole('list', { name: zh['library.list'] })
    const [first, second] = within(list).getAllByRole('listitem')
    expect(within(first as HTMLElement).getByText(`小王 · 01:05 · ${formatTime(1_765_000_000_000)}`)).toBeTruthy()
    expect(within(first as HTMLElement).getByText('7001 的概要')).toBeTruthy()
    expect(within(first as HTMLElement).getByText(zh['status.done'])).toBeTruthy()
    const cover = (first as HTMLElement).querySelector('img')
    expect(cover?.getAttribute('referrerpolicy')).toBe('no-referrer')
    expect(cover?.getAttribute('src')).toBe('https://p3.douyinpic.com/7001.jpeg')
    expect(within(second as HTMLElement).getByText(zh['library.untitled'])).toBeTruthy()
    expect(within(second as HTMLElement).getByText('下载失败')).toBeTruthy()
    expect(within(second as HTMLElement).getByText(formatTime(1_765_000_000_000))).toBeTruthy()
    expect((second as HTMLElement).querySelector('[data-picture="video"]')).not.toBeNull()
    expect(screen.getByText('已保存的视频占用 5.0MB，上限 2.0GB；超出后先删除最早的视频，文案和分析会保留')).toBeTruthy()
    fireEvent.error(cover as HTMLImageElement)
    expect((first as HTMLElement).querySelector('img')).toBeNull()
    expect((first as HTMLElement).querySelector('[data-picture="video"]')).not.toBeNull()
    expect(screen.getByText('第 1 / 3 页')).toBeTruthy()
    expect(screen.getByRole('button', { name: zh['library.prev'] }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: zh['library.next'] }))
    await screen.findByText('第 2 / 3 页')
    expect(operations.works).toHaveBeenLastCalledWith({ limit: 20, offset: 20 })
    fireEvent.click(screen.getByRole('button', { name: zh['library.next'] }))
    await screen.findByText('第 3 / 3 页')
    expect(screen.getByRole('button', { name: zh['library.next'] }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: zh['library.prev'] }))
    await screen.findByText('第 2 / 3 页')
  })

  it('searches once typing stops and filters by creator and status, from the first page', async () => {
    const { operations, props } = setup({}, { state: 'ready', overview: overview({ creators: [creator('a'), creator('z', { nickname: undefined })] }) })
    render(<DouyinPage {...props} />)
    await screen.findByText('共 45 个作品')
    fireEvent.click(screen.getByRole('button', { name: zh['library.next'] }))
    await screen.findByText('第 2 / 3 页')
    fireEvent.change(screen.getByRole('searchbox', { name: zh.search }), { target: { value: ' 早起 ' } })
    await waitFor(() => { expect(operations.works).toHaveBeenLastCalledWith({ limit: 20, offset: 0, text: '早起' }) })
    fireEvent.click(screen.getByRole('button', { name: '博主：全部博主' }))
    expect(await screen.findByRole('menuitem', { name: 'https://www.douyin.com/user/z' })).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByRole('menuitem')).toBeNull() })
    await choose('博主：全部博主', '博主a')
    await waitFor(() => { expect(operations.works).toHaveBeenLastCalledWith({ limit: 20, offset: 0, text: '早起', creatorId: 'a' }) })
    await choose('状态：全部状态', zh['status.failed'])
    await waitFor(() => { expect(operations.works).toHaveBeenLastCalledWith({ limit: 20, offset: 0, text: '早起', creatorId: 'a', status: 'failed' }) })
    await choose('博主：博主a', zh['filter.creator.all'])
    await waitFor(() => { expect(operations.works).toHaveBeenLastCalledWith({ limit: 20, offset: 0, text: '早起', status: 'failed' }) })
  })

  it('reads the list again when the library changes, keeping the shown page meanwhile', async () => {
    const { operations, state, props } = setup()
    render(<DouyinPage {...props} />)
    await screen.findByText('共 45 个作品')
    const reading = deferred<ReturnType<typeof listed>>()
    operations.works.mockReturnValueOnce(reading.promise)
    act(() => { state.set({ state: 'ready', overview: overview({ revision: 2 }) }) })
    expect(operations.works).toHaveBeenCalledTimes(2)
    expect(screen.getByText('共 45 个作品')).toBeTruthy()
    await act(async () => { reading.resolve(listed([row('7003')])) })
    await screen.findByText('共 1 个作品')
  })

  it('keeps the newest answer when an earlier read settles later, and leaves out a missing summary', async () => {
    const stale = deferred<ReturnType<typeof listed>>()
    const { operations, props } = setup()
    operations.works.mockReturnValueOnce(stale.promise).mockResolvedValueOnce(listed([row('7004', { summary: undefined })]))
    render(<DouyinPage {...props} />)
    await choose('状态：全部状态', zh['status.done'])
    await screen.findByText('共 1 个作品')
    await act(async () => { stale.resolve(listed([row('7001'), row('7002')])) })
    expect(screen.getByText('共 1 个作品')).toBeTruthy()
    const item = within(screen.getByRole('list', { name: zh['library.list'] })).getByRole('listitem')
    expect(item.textContent).not.toContain('概要')
  })

  it('shows the empty library, a search without matches, and a failed read with retry', async () => {
    const { operations, props } = setup({ works: vi.fn(async () => listed([])) })
    render(<DouyinPage {...props} />)
    await screen.findByText(zh['library.empty'])
    fireEvent.change(screen.getByRole('searchbox', { name: zh.search }), { target: { value: '没有' } })
    await screen.findByText(zh['library.noMatch'])
    operations.works.mockResolvedValueOnce({ status: 'error' })
    await choose('状态：全部状态', zh['status.done'])
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(zh['failure.error'])
    fireEvent.click(within(alert).getByRole('button', { name: zh.retry }))
    await screen.findByText(zh['library.noMatch'])
  })

  it('queues a pasted share text and opens the queued work', async () => {
    const answer = deferred<{ readonly status: 'queued'; readonly awemeId: string }>()
    const { operations, props } = setup({ analyze: vi.fn(() => answer.promise) })
    render(<DouyinPage {...props} />)
    const input = screen.getByRole('textbox', { name: zh['share.label'] })
    const submit = screen.getByRole('button', { name: zh['share.submit'] })
    expect(submit.hasAttribute('disabled')).toBe(true)
    fireEvent.change(input, { target: { value: '   ' } })
    fireEvent.submit(input.closest('form') as HTMLFormElement)
    expect(operations.analyze).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: ' 7.43 复制打开抖音 https://v.douyin.com/abc/ ' } })
    fireEvent.click(submit)
    expect(operations.analyze).toHaveBeenCalledWith('7.43 复制打开抖音 https://v.douyin.com/abc/')
    expect(screen.getByRole('button', { name: zh['share.busy'] }).hasAttribute('disabled')).toBe(true)
    await act(async () => { answer.resolve({ status: 'queued', awemeId: '7009' }) })
    const note = await screen.findByRole('status')
    expect(note.textContent).toContain(zh['share.queued'])
    expect((input as HTMLInputElement).value).toBe('')
    fireEvent.click(within(note).getByRole('button', { name: zh['share.open'] }))
    await waitFor(() => { expect(operations.work).toHaveBeenCalledWith('7009') })
  })

  it('reports why a share text was not added', async () => {
    const { operations, props } = setup({ analyze: vi.fn(async () => ({ status: 'invalid' as const, message: '没有找到抖音作品链接或作品 ID' })) })
    render(<DouyinPage {...props} />)
    const input = screen.getByRole('textbox', { name: zh['share.label'] })
    fireEvent.change(input, { target: { value: '随便一段话' } })
    fireEvent.click(screen.getByRole('button', { name: zh['share.submit'] }))
    expect((await screen.findByRole('alert')).textContent).toBe('没有找到抖音作品链接或作品 ID')
    expect((input as HTMLInputElement).value).toBe('随便一段话')
    operations.analyze.mockResolvedValueOnce({ status: 'error' })
    fireEvent.click(screen.getByRole('button', { name: zh['share.submit'] }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(zh['failure.error']) })
  })
})

describe('clock', () => {
  it('reads minutes and seconds, adding hours from one hour on', () => {
    expect(formatClock(65_400)).toBe('01:05')
    expect(formatClock(3_723_000)).toBe('1:02:03')
    expect(formatClock(-1)).toBe('00:00')
  })
})

describe('choice menu', () => {
  it('names a value missing from its choices by the value itself, or by nothing', () => {
    const change = vi.fn()
    const { rerender } = render(<ChoiceMenu name="间隔" value="48" choices={[{ id: '6', label: '每 6 小时' }]} change={change} t={t} />)
    expect(screen.getByRole('button', { name: '间隔：48' })).toBeTruthy()
    rerender(<ChoiceMenu name="间隔" value={undefined} choices={[{ id: '6', label: '每 6 小时' }]} change={change} t={t} />)
    expect(screen.getByRole('button', { name: '间隔：' })).toBeTruthy()
  })
})
