// @vitest-environment jsdom
/** The creators tab: the Douyin sign-in banner, adding a creator, and each creator's state, schedule and actions. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { CreatorsTab } from '../src/client/CreatorsTab.tsx'
import { formatTime } from '../src/client/format.ts'
import { zh } from '../src/client/locales.ts'
import type { DouyinCreator, DouyinLogin, DouyinOverview } from '../src/types.ts'
import { creator, deferred, type Over, overview, setup, t } from './fixtures/douyin.client.ts'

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

function show(over: Over<DouyinOverview> = {}, operations = setup().operations) {
  render(<CreatorsTab view={{ state: 'ready', overview: overview(over) }} t={t} {...operations} />)
  return operations
}

function creatorRow(id: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(`[data-creator="${id}"]`)
  if (found === null) throw new Error(`no row of creator ${id}`)
  return found
}

describe('sign-in banner', () => {
  it('shows the signed-in state with the window and sign-out actions and what monitoring does', () => {
    show()
    expect(screen.getByText(zh['login.signedIn'])).toBeTruthy()
    expect(screen.getByText(zh['login.notice'])).toBeTruthy()
    expect(screen.getByRole('button', { name: zh['login.openWindow'] })).toBeTruthy()
    expect(screen.getByRole('button', { name: zh['login.signOut'] })).toBeTruthy()
  })

  it('shows until when the sign-in lasts', () => {
    show({ login: { status: 'signed-in', expiresAt: 1_766_000_000_000 } })
    expect(screen.getByText(`抖音已登录，有效期到 ${formatTime(1_766_000_000_000)}`)).toBeTruthy()
  })

  it('offers to sign in, and says the window is open until the user closes it', async () => {
    const closed = deferred<DouyinLogin>()
    const { operations } = setup({ openDouyin: vi.fn(() => closed.promise) })
    show({ login: { status: 'signed-out' } }, operations)
    expect(screen.getByText(zh['login.signedOut'])).toBeTruthy()
    expect(screen.queryByRole('button', { name: zh['login.signOut'] })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: zh['login.open'] }))
    expect(operations.openDouyin).toHaveBeenCalledOnce()
    expect(screen.getByRole('status').textContent).toBe(zh['login.opening'])
    expect(screen.getByRole('button', { name: zh['login.open'] }).hasAttribute('disabled')).toBe(true)
    await act(async () => { closed.resolve({ status: 'signed-in' }) })
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getByRole('button', { name: zh['login.open'] }).hasAttribute('disabled')).toBe(false)
  })

  it('reports a failed window or sign-out', async () => {
    const { operations } = setup({
      openDouyin: vi.fn(async () => ({ status: 'unavailable' as const })),
      signOut: vi.fn(async () => ({ status: 'error' as const })),
    })
    show({}, operations)
    fireEvent.click(screen.getByRole('button', { name: zh['login.openWindow'] }))
    expect((await screen.findByRole('alert')).textContent).toBe(zh['failure.unavailable'])
    fireEvent.click(screen.getByRole('button', { name: zh['login.signOut'] }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(zh['failure.error']) })
    expect(operations.signOut).toHaveBeenCalledOnce()
  })

  it('signs out', async () => {
    const operations = show()
    fireEvent.click(screen.getByRole('button', { name: zh['login.signOut'] }))
    await waitFor(() => { expect(screen.getByRole('button', { name: zh['login.signOut'] }).hasAttribute('disabled')).toBe(false) })
    expect(operations.signOut).toHaveBeenCalledOnce()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says monitoring needs the desktop app, without the form, and still lists the creators', () => {
    show({ login: { status: 'unavailable' } })
    expect(screen.getByText(zh['login.unavailable'])).toBeTruthy()
    expect(screen.queryByRole('button', { name: zh['login.open'] })).toBeNull()
    expect(screen.queryByRole('form')).toBeNull()
    expect(screen.queryByRole('textbox', { name: zh['add.link'] })).toBeNull()
    expect(screen.getByRole('list', { name: zh['creators.list'] })).toBeTruthy()
  })
})

describe('adding a creator', () => {
  it('adds a creator with the chosen interval and count, and clears the link', async () => {
    const operations = show({ creators: [] })
    expect(screen.getByText(zh['creators.empty'])).toBeTruthy()
    const form = screen.getByRole('form', { name: zh['add.title'] })
    const add = within(form).getByRole('button', { name: zh['add.submit'] })
    expect(add.hasAttribute('disabled')).toBe(true)
    const link = within(form).getByRole('textbox', { name: zh['add.link'] })
    fireEvent.change(link, { target: { value: ' https://www.douyin.com/user/b ' } })
    fireEvent.click(within(form).getByRole('button', { name: '检查间隔：每 6 小时' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '每 12 小时' }))
    fireEvent.change(within(form).getByRole('spinbutton', { name: zh['add.max'] }), { target: { value: '10' } })
    fireEvent.click(add)
    expect(operations.addCreator).toHaveBeenCalledWith('https://www.douyin.com/user/b', 12, 10)
    expect((await within(form).findByRole('status')).textContent).toBe('已添加 博主b')
    expect((link as HTMLInputElement).value).toBe('')
  })

  it('names a creator without a nickname by their page', async () => {
    const { operations } = setup({ addCreator: vi.fn(async () => { const { nickname: _nickname, ...rest } = creator('c'); return rest }) })
    show({}, operations)
    fireEvent.change(screen.getByRole('textbox', { name: zh['add.link'] }), { target: { value: 'https://www.douyin.com/user/c' } })
    fireEvent.click(screen.getByRole('button', { name: zh['add.submit'] }))
    expect((await screen.findByRole('status')).textContent).toBe('已添加 https://www.douyin.com/user/c')
  })

  it('rejects a count outside 1 to 30 without asking the service', () => {
    const operations = show()
    fireEvent.change(screen.getByRole('textbox', { name: zh['add.link'] }), { target: { value: 'https://www.douyin.com/user/b' } })
    for (const value of ['0', '31', '2.5']) {
      fireEvent.change(screen.getByRole('spinbutton', { name: zh['add.max'] }), { target: { value } })
      fireEvent.click(screen.getByRole('button', { name: zh['add.submit'] }))
      expect(screen.getByRole('alert').textContent).toBe('每次最多收录的数量要在 1 到 30 之间')
    }
    expect(operations.addCreator).not.toHaveBeenCalled()
  })

  it('offers the intervals and limits the service accepts', async () => {
    const choices = { intervals: [2, 8], defaultIntervalHours: 8, defaultMaxPerCheck: 3, maxPerCheckLimit: 4, reveal: true }
    const operations = show({ choices })
    const form = screen.getByRole('form', { name: zh['add.title'] })
    expect(within(form).getByRole('spinbutton', { name: zh['add.max'] })).toHaveProperty('value', '3')
    fireEvent.click(within(form).getByRole('button', { name: '检查间隔：每 8 小时' }))
    expect((await screen.findAllByRole('menuitem')).map(item => item.textContent)).toEqual(['每 2 小时', '每 8 小时'])
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    fireEvent.change(within(form).getByRole('textbox', { name: zh['add.link'] }), { target: { value: 'https://www.douyin.com/user/b' } })
    fireEvent.change(within(form).getByRole('spinbutton', { name: zh['add.max'] }), { target: { value: '5' } })
    fireEvent.click(within(form).getByRole('button', { name: zh['add.submit'] }))
    expect(screen.getByRole('alert').textContent).toBe('每次最多收录的数量要在 1 到 4 之间')
    expect(operations.addCreator).not.toHaveBeenCalled()
  })

  it('reports why a creator was not added', async () => {
    const { operations } = setup({ addCreator: vi.fn(async () => ({ status: 'exists' as const })) })
    show({}, operations)
    const link = screen.getByRole('textbox', { name: zh['add.link'] })
    fireEvent.change(link, { target: { value: 'https://www.douyin.com/user/a' } })
    fireEvent.click(screen.getByRole('button', { name: zh['add.submit'] }))
    expect((await screen.findByRole('alert')).textContent).toBe(zh['failure.exists'])
    expect((link as HTMLInputElement).value).toBe('https://www.douyin.com/user/a')
    operations.addCreator.mockResolvedValueOnce({ status: 'invalid', message: '不是抖音博主主页链接' })
    fireEvent.click(screen.getByRole('button', { name: zh['add.submit'] }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('不是抖音博主主页链接') })
  })
})

describe('creators', () => {
  const CREATORS: readonly DouyinCreator[] = [
    creator('a', { message: '主页没有读到作品' }),
    creator('b', { enabled: false, lastCheckAt: undefined, avatar: undefined, intervalHours: 48 }),
    creator('c', { state: 'login-required', message: '抖音未登录' }),
    creator('d', { state: 'verify-required', message: '抖音要求安全验证', nickname: undefined }),
    creator('e', { state: 'error', message: 'timeout', nextCheckAt: undefined }),
  ]

  it('shows each creator with their state, schedule, message and the hint for checks that wait', () => {
    show({ creators: CREATORS })
    const a = creatorRow('a')
    expect(within(a).getByRole('link', { name: '博主a' }).getAttribute('href')).toBe('https://www.douyin.com/user/a')
    expect(within(a).getByText(zh['creator.state.ok'])).toBeTruthy()
    expect(within(a).getByText(`上次检查 ${formatTime(1_765_000_000_000)} · 下次检查 ${formatTime(1_765_020_000_000)} · 12 个作品 · 每次最多 5 个`)).toBeTruthy()
    expect(within(a).getByText('主页没有读到作品')).toBeTruthy()
    expect(a.querySelector('img')?.getAttribute('referrerpolicy')).toBe('no-referrer')
    const b = creatorRow('b')
    expect(within(b).getByText(zh['creator.paused'])).toBeTruthy()
    expect(within(b).getByText('还没检查过 · 12 个作品 · 每次最多 5 个')).toBeTruthy()
    expect(b.querySelector('[data-picture="user"]')).not.toBeNull()
    expect(within(b).getByRole('button', { name: '立即检查 博主b' }).hasAttribute('disabled')).toBe(true)
    expect(within(b).getByRole('button', { name: '博主b 的检查间隔：每 48 小时' })).toBeTruthy()
    const c = creatorRow('c')
    expect(within(c).getByText(zh['creator.state.login-required'])).toBeTruthy()
    expect(within(c).getByText(zh['creator.loginHint'])).toBeTruthy()
    const d = creatorRow('d')
    expect(within(d).getByRole('link', { name: 'https://www.douyin.com/user/d' })).toBeTruthy()
    expect(within(d).getByText(zh['creator.verifyHint'])).toBeTruthy()
    const e = creatorRow('e')
    expect(within(e).getByText(zh['creator.state.error'])).toBeTruthy()
    expect(within(e).getByText(`上次检查 ${formatTime(1_765_000_000_000)} · 12 个作品 · 每次最多 5 个`)).toBeTruthy()
    expect(within(e).getByText('timeout')).toBeTruthy()
  })

  it('checks now, pauses, resumes and changes the interval, reporting failures in the row', async () => {
    const operations = show({ creators: CREATORS.slice(0, 2) })
    const a = creatorRow('a')
    fireEvent.click(within(a).getByRole('button', { name: '立即检查 博主a' }))
    expect(operations.checkNow).toHaveBeenCalledWith('a')
    expect((await within(a).findByRole('status')).textContent).toBe(zh['creator.checkScheduled'])
    fireEvent.click(within(a).getByRole('button', { name: '暂停监控 博主a' }))
    await waitFor(() => { expect(within(a).queryByRole('status')).toBeNull() })
    expect(operations.updateCreator).toHaveBeenLastCalledWith('a', { enabled: false })
    fireEvent.click(within(creatorRow('b')).getByRole('button', { name: '继续监控 博主b' }))
    expect(operations.updateCreator).toHaveBeenLastCalledWith('b', { enabled: true })
    await waitFor(() => { expect(within(a).getByRole('button', { name: '博主a 的检查间隔：每 6 小时' }).hasAttribute('disabled')).toBe(false) })
    fireEvent.click(within(a).getByRole('button', { name: '博主a 的检查间隔：每 6 小时' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '每 24 小时' }))
    expect(operations.updateCreator).toHaveBeenLastCalledWith('a', { intervalHours: 24 })
    await waitFor(() => { expect(within(a).getByRole('button', { name: '立即检查 博主a' }).hasAttribute('disabled')).toBe(false) })
    operations.checkNow.mockResolvedValueOnce({ status: 'not-found' })
    fireEvent.click(within(a).getByRole('button', { name: '立即检查 博主a' }))
    expect((await within(a).findByRole('alert')).textContent).toBe(zh['failure.not-found'])
  })

  it('stops monitoring a creator only after the confirmation', async () => {
    const operations = show()
    fireEvent.click(screen.getByRole('button', { name: '删除 博主a' }))
    let dialog = screen.getByRole('dialog', { name: '不再监控 博主a？' })
    expect(within(dialog).getByText(zh['creator.removeDescription'])).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: zh.cancel }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(operations.removeCreator).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '删除 博主a' }))
    dialog = screen.getByRole('dialog', { name: '不再监控 博主a？' })
    operations.removeCreator.mockResolvedValueOnce({ status: 'error' })
    fireEvent.click(within(dialog).getByRole('button', { name: zh['creator.removeConfirm'] }))
    expect((await within(dialog).findByRole('alert')).textContent).toBe(zh['failure.error'])
    fireEvent.click(within(dialog).getByRole('button', { name: zh['creator.removeConfirm'] }))
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    expect(operations.removeCreator).toHaveBeenLastCalledWith('a')
  })

  it('names a creator without a nickname by their page in the confirmation', () => {
    show({ creators: [creator('d', { nickname: undefined })] })
    fireEvent.click(screen.getByRole('button', { name: '删除 https://www.douyin.com/user/d' }))
    expect(screen.getByRole('dialog', { name: '不再监控 https://www.douyin.com/user/d？' })).toBeTruthy()
  })
})
