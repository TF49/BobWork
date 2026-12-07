// @vitest-environment jsdom
/** The Usage panel: the request log with its filters, pages and export, daily usage, and the spending caps form. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Mock } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { formatTime } from '../src/client/format.ts'
import { zh } from '../src/client/locales.ts'
import { UsagePage, type UsagePageInjected, type UsagePageProps, type UsageResult } from '../src/client/UsagePage.tsx'
import type { BobSpendingLimits, BobUsageDaily, BobUsageExport, BobUsageLogPage, BobUsageLogRow } from '../src/types.ts'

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

const t: UsagePageProps['t'] = makeTranslate(zh)

function deferred<T>() {
  let resolve: (value: T) => void = () => {}
  const promise = new Promise<T>((settle) => { resolve = settle })
  return { promise, resolve }
}

function row(id: number, over: Partial<BobUsageLogRow> = {}): BobUsageLogRow {
  return { id, at: 1_765_000_000 + id, model: 'deepseek-v4', keyName: 'Bob Work', inputTokens: 1200, outputTokens: 30, cost: 0.5, requestId: `req-${String(id)}`, seconds: 2, ...over }
}

function logPage(rows: BobUsageLogRow[], total = rows.length): BobUsageLogPage {
  return { status: 'listed', currency: 'CNY', rows, total, page: 1, pageSize: 100 }
}

function daily(costs: number[], over: Partial<BobUsageDaily> = {}): BobUsageDaily {
  const days = costs.map((cost, index) => ({
    date: `2026-12-0${String(index + 1)}`, requests: cost > 0 ? 2 : 0, tokens: 10, cost,
    models: cost > 0 ? [{ model: 'deepseek-v4', requests: 2, tokens: 10, cost }] : [],
  }))
  return {
    status: 'listed', currency: 'CNY', days, onlyBobWork: true,
    models: [{ model: 'deepseek-v4', requests: 4, tokens: 20, cost: 1 }, { model: 'glm-5', requests: 1, tokens: 1, cost: 0 }], ...over,
  }
}

const EXPORTED: BobUsageExport = { status: 'exported', csv: 'csv', rows: 3, truncated: false }

/** Each operation of the page as a mock, typed by the operation it stands for. */
type Operations = { [K in keyof UsagePageInjected]: Mock<UsagePageInjected[K]> }

function setup(over: Partial<UsagePageInjected> = {}) {
  const operations = {
    logs: vi.fn(async (): Promise<UsageResult<BobUsageLogPage>> => logPage([row(1), row(2, { requestId: '' })], 150)),
    daily: vi.fn(async (): Promise<UsageResult<BobUsageDaily>> => daily([1, 0])),
    exportLogs: vi.fn(async (): Promise<UsageResult<BobUsageExport>> => EXPORTED),
    exportDaily: vi.fn(async (): Promise<UsageResult<BobUsageExport>> => EXPORTED),
    limits: vi.fn(async (): Promise<BobSpendingLimits | undefined> => ({ task: 5, daily: null, currency: 'CNY' })),
    setLimits: vi.fn(async (_limits: BobSpendingLimits) => true),
    saveCsv: vi.fn(async (_csv: string, _name: string): Promise<'saved' | 'cancelled' | 'failed'> => 'saved'),
    ...over,
  } as Operations
  const props = { t, ...operations } as Pick<UsagePageProps, 't'> & UsagePageInjected as UsagePageProps
  return { operations, props }
}

const tab = (name: string) => { fireEvent.click(screen.getByRole('tab', { name })) }

describe('request log', () => {
  it('lists a page of requests and turns pages', async () => {
    const { operations, props } = setup()
    render(<UsagePage {...props} />)
    expect(screen.getByRole('heading', { name: zh.title })).toBeTruthy()
    expect(screen.getByText(zh.loading)).toBeTruthy()
    await screen.findByText('共 150 条')
    expect(operations.logs).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, onlyBobWork: true }))
    const [first, second] = screen.getAllByRole('row').slice(1)
    expect(first?.getAttribute('title')).toBe('请求 ID: req-1')
    expect(second?.hasAttribute('title')).toBe(false)
    expect(within(first as HTMLElement).getByText(formatTime(1_765_000_001_000))).toBeTruthy()
    expect(within(first as HTMLElement).getByText('¥0.50')).toBeTruthy()
    expect(screen.getByText('第 1 / 2 页')).toBeTruthy()
    expect(screen.getByRole('button', { name: zh['logs.prev'] }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: zh['logs.next'] }))
    await screen.findByText('第 2 / 2 页')
    expect(operations.logs).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }))
    expect(screen.getByRole('button', { name: zh['logs.next'] }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: zh['logs.prev'] }))
    await screen.findByText('第 1 / 2 页')
  })

  it('filters by period, model and key, starting again at the first page', async () => {
    const { operations, props } = setup()
    render(<UsagePage {...props} />)
    await screen.findByText('共 150 条')
    fireEvent.click(screen.getByRole('button', { name: zh['logs.next'] }))
    await screen.findByText('第 2 / 2 页')
    fireEvent.click(within(screen.getByRole('tablist', { name: zh.period })).getByRole('tab', { name: zh['period.today'] }))
    await screen.findByText('第 1 / 2 页')
    const today = operations.logs.mock.calls.at(-1)?.[0] as { start: number; end: number }
    expect(today.end - today.start).toBeLessThan(86_400)
    fireEvent.click(within(screen.getByRole('tablist', { name: zh.period })).getByRole('tab', { name: zh['period.month'] }))
    await waitFor(() => { expect(operations.logs).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1 })) })
    const month = operations.logs.mock.calls.at(-1)?.[0] as { start: number; end: number }
    expect(month.end - month.start).toBeGreaterThan(28 * 86_400)
    fireEvent.click(screen.getByRole('button', { name: zh.model }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'glm-5' }))
    await waitFor(() => { expect(operations.logs).toHaveBeenLastCalledWith(expect.objectContaining({ model: 'glm-5', page: 1 })) })
    fireEvent.click(screen.getByRole('button', { name: zh.model }))
    fireEvent.click(await screen.findByRole('menuitem', { name: zh['model.all'] }))
    await waitFor(() => { expect(operations.logs.mock.calls.at(-1)?.[0]).not.toHaveProperty('model') })
    fireEvent.click(screen.getAllByRole('switch', { name: zh.onlyBobWork })[0] as HTMLElement)
    await waitFor(() => { expect(operations.logs).toHaveBeenLastCalledWith(expect.objectContaining({ onlyBobWork: false })) })
  })

  it('closes the model menu without changing the filter', async () => {
    const { operations, props } = setup()
    render(<UsagePage {...props} />)
    await screen.findByText('共 150 条')
    const calls = operations.logs.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: zh.model }))
    await screen.findByRole('menuitem', { name: 'glm-5' })
    fireEvent.click(screen.getByRole('button', { name: zh.model }))
    await waitFor(() => { expect(screen.queryByRole('menuitem', { name: 'glm-5' })).toBeNull() })
    fireEvent.click(screen.getByRole('button', { name: zh.model }))
    await screen.findByRole('menuitem', { name: 'glm-5' })
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    expect(operations.logs.mock.calls).toHaveLength(calls)
  })

  it('says when a period has no requests, and keeps only the latest answer', async () => {
    const slow = deferred<UsageResult<BobUsageLogPage>>()
    const answers = [slow.promise, Promise.resolve(logPage([]))]
    const { props } = setup({ logs: vi.fn(() => answers.shift() ?? Promise.resolve(logPage([]))) })
    render(<UsagePage {...props} />)
    fireEvent.click(within(screen.getByRole('tablist', { name: zh.period })).getByRole('tab', { name: zh['period.today'] }))
    await screen.findByText(zh['logs.empty'])
    await act(async () => { slow.resolve(logPage([row(1)])) })
    expect(screen.getByText(zh['logs.empty'])).toBeTruthy()
  })

  it.each<[string, UsageResult<BobUsageLogPage>, string, boolean]>([
    ['refused', { status: 'refused', message: '令牌无效' }, 'Bob API 没有返回数据：令牌无效', true],
    ['signed out', { status: 'signed-out' }, zh['failure.signed-out'], false],
    ['unavailable', { status: 'unavailable' }, zh['failure.unavailable'], true],
    ['failed', { status: 'error' }, zh['failure.unavailable'], true],
  ])('reports a %s answer', async (_name, answer, text, retries) => {
    const logs = vi.fn(async (): Promise<UsageResult<BobUsageLogPage>> => answer)
    const { props } = setup({ logs })
    render(<UsagePage {...props} />)
    expect((await screen.findByRole('alert')).textContent).toContain(text)
    const retry = screen.queryByRole('button', { name: zh.retry })
    expect(retry !== null).toBe(retries)
    if (retry !== null) {
      fireEvent.click(retry)
      await waitFor(() => { expect(logs).toHaveBeenCalledTimes(2) })
    }
  })

  it('exports the filtered requests and reports the outcome', async () => {
    const { operations, props } = setup()
    render(<UsagePage {...props} />)
    await screen.findByText('共 150 条')
    const exportButton = () => screen.getByRole('button', { name: zh.export })
    fireEvent.click(exportButton())
    expect((await screen.findByRole('status')).textContent).toBe('已导出 3 行。')
    expect(operations.exportLogs).toHaveBeenCalledWith(
      expect.objectContaining({ onlyBobWork: true, utcOffsetMinutes: expect.any(Number) as number }),
      ['时间', '模型', 'Key', '输入 token', '输出 token', '花费', '耗时（秒）', '请求 ID'])
    expect(operations.saveCsv.mock.calls[0]?.[1]).toMatch(/^bob-usage-requests-\d{4}-\d{2}-\d{2}\.csv$/u)
    operations.exportLogs.mockResolvedValueOnce({ ...EXPORTED, truncated: true, rows: 50_000 })
    fireEvent.click(exportButton())
    await screen.findByText('已导出前 50000 行，这段时间的记录更多。')
    operations.saveCsv.mockResolvedValueOnce('cancelled')
    fireEvent.click(exportButton())
    await waitFor(() => { expect(exportButton().hasAttribute('disabled')).toBe(false) })
    expect(screen.queryByRole('status')).toBeNull()
    operations.saveCsv.mockResolvedValueOnce('failed')
    fireEvent.click(exportButton())
    await screen.findByText(zh['export.failed'])
    operations.exportLogs.mockResolvedValueOnce({ status: 'signed-out' })
    fireEvent.click(exportButton())
    expect((await screen.findByRole('status')).textContent).toBe(zh['failure.signed-out'])
    fireEvent.click(screen.getByRole('button', { name: zh.model }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'glm-5' }))
    fireEvent.click(exportButton())
    await waitFor(() => { expect(operations.exportLogs).toHaveBeenLastCalledWith(expect.objectContaining({ model: 'glm-5' }), expect.anything()) })
  })

  it('offers no models while daily usage is unavailable, and ignores the answer after the page closed', async () => {
    const slow = deferred<UsageResult<BobUsageDaily>>()
    const { props } = setup({ daily: vi.fn(async (): Promise<UsageResult<BobUsageDaily>> => ({ status: 'error' })) })
    const view = render(<UsagePage {...props} />)
    await screen.findByText('共 150 条')
    fireEvent.click(screen.getByRole('button', { name: zh.model }))
    expect(await screen.findAllByRole('menuitem')).toHaveLength(1)
    view.unmount()
    const closing = setup({ daily: vi.fn(() => slow.promise) })
    render(<UsagePage {...closing.props} />).unmount()
    await act(async () => { slow.resolve(daily([1])) })
  })
})

describe('daily usage', () => {
  it('shows bars and models for the period, and switches to seven days and the whole account', async () => {
    const { operations, props } = setup({ daily: vi.fn(async () => daily([2, 0, 1], { onlyBobWork: false })) })
    render(<UsagePage {...props} />)
    tab(zh['tab.daily'])
    await screen.findByText('3 天共 4 次请求，花费 ¥3.00')
    expect(screen.getByText(zh['daily.account'])).toBeTruthy()
    const bars = screen.getAllByRole('listitem')
    expect(bars.map(bar => bar.getAttribute('aria-label'))).toEqual(['2026-12-01：¥2.00，2 次请求', '2026-12-02：¥0.00，0 次请求', '2026-12-03：¥1.00，2 次请求'])
    expect(bars.map(bar => (bar.firstElementChild as HTMLElement).style.height)).toEqual(['100%', '0%', '50%'])
    expect(screen.getByRole('heading', { name: zh['daily.models'] })).toBeTruthy()
    expect(screen.getByText('glm-5')).toBeTruthy()
    expect(operations.daily).toHaveBeenLastCalledWith(expect.objectContaining({ days: 30, onlyBobWork: true }))
    fireEvent.click(within(screen.getByRole('tablist', { name: zh.period })).getByRole('tab', { name: zh['period.week'] }))
    await waitFor(() => { expect(operations.daily).toHaveBeenLastCalledWith(expect.objectContaining({ days: 7 })) })
    fireEvent.click(screen.getAllByRole('switch', { name: zh.onlyBobWork })[0] as HTMLElement)
    await waitFor(() => { expect(operations.daily).toHaveBeenLastCalledWith(expect.objectContaining({ onlyBobWork: false })) })
    await screen.findByText('3 天共 4 次请求，花费 ¥3.00')
    expect(screen.queryByText(zh['daily.account'])).toBeNull()
  })

  it('keeps a small bar for a cheap day and draws none when nothing cost anything', async () => {
    const answers = [daily([1000, 1]), daily([1000, 1]), daily([0], { days: [{ date: '2026-12-01', requests: 3, tokens: 1, cost: 0, models: [] }] })]
    const { props } = setup({ daily: vi.fn(async () => answers.shift() ?? daily([])) })
    render(<UsagePage {...props} />)
    tab(zh['tab.daily'])
    await screen.findByText(/2 天共/u)
    expect(screen.getAllByRole('listitem').map(bar => (bar.firstElementChild as HTMLElement).style.height)).toEqual(['100%', '2%'])
    fireEvent.click(within(screen.getByRole('tablist', { name: zh.period })).getByRole('tab', { name: zh['period.week'] }))
    await screen.findByText(/1 天共 3 次请求/u)
    expect((screen.getAllByRole('listitem')[0]?.firstElementChild as HTMLElement).style.height).toBe('0%')
  })

  it('says when the period has no usage, reports failures, and keeps only the latest answer', async () => {
    const slow = deferred<UsageResult<BobUsageDaily>>()
    const answers: Promise<UsageResult<BobUsageDaily>>[] = [
      Promise.resolve(daily([1])), slow.promise, Promise.resolve(daily([0, 0])), Promise.resolve({ status: 'refused', message: '无权限' }),
    ]
    const dailyCall = vi.fn(() => answers.shift() ?? Promise.resolve(daily([0])))
    const { props } = setup({ daily: dailyCall })
    render(<UsagePage {...props} />)
    tab(zh['tab.daily'])
    fireEvent.click(within(screen.getByRole('tablist', { name: zh.period })).getByRole('tab', { name: zh['period.week'] }))
    await screen.findByText(zh['daily.empty'])
    await act(async () => { slow.resolve(daily([5])) })
    expect(screen.getByText(zh['daily.empty'])).toBeTruthy()
    fireEvent.click(screen.getAllByRole('switch', { name: zh.onlyBobWork })[0] as HTMLElement)
    expect((await screen.findByRole('alert')).textContent).toContain('无权限')
    fireEvent.click(screen.getByRole('button', { name: zh.retry }))
    await screen.findByText(zh['daily.empty'])
  })

  it('exports the daily usage and reports the outcome', async () => {
    const { operations, props } = setup()
    render(<UsagePage {...props} />)
    tab(zh['tab.daily'])
    await screen.findByText(/2 天共/u)
    const exportButton = () => screen.getByRole('button', { name: zh.export })
    fireEvent.click(exportButton())
    await screen.findByText('已导出 3 行。')
    expect(operations.exportDaily).toHaveBeenCalledWith(expect.objectContaining({ days: 30 }), ['日期', '模型', '请求数', 'Token', '花费'])
    expect(operations.saveCsv.mock.calls[0]?.[1]).toMatch(/^bob-usage-daily-\d{4}-\d{2}-\d{2}\.csv$/u)
    operations.exportDaily.mockResolvedValueOnce({ status: 'unavailable' })
    fireEvent.click(exportButton())
    await screen.findByText(zh['failure.unavailable'])
    operations.saveCsv.mockResolvedValueOnce('cancelled')
    fireEvent.click(exportButton())
    await waitFor(() => { expect(screen.queryByRole('status')).toBeNull() })
  })
})

describe('spending caps', () => {
  it('shows the saved caps and saves changed ones', async () => {
    const { operations, props } = setup()
    render(<UsagePage {...props} />)
    tab(zh['tab.limits'])
    const task = await screen.findByLabelText(new RegExp(zh['limits.task'], 'u')) as HTMLInputElement
    const dailyCap = screen.getByLabelText(new RegExp(zh['limits.daily'], 'u')) as HTMLInputElement
    expect([task.value, dailyCap.value]).toEqual(['5', ''])
    expect(screen.getAllByText('¥')).toHaveLength(2)
    fireEvent.change(task, { target: { value: ' ' } })
    fireEvent.change(dailyCap, { target: { value: '20.5' } })
    fireEvent.click(screen.getByRole('button', { name: zh['limits.save'] }))
    expect((await screen.findByRole('status')).textContent).toBe(zh['limits.saved'])
    expect(operations.setLimits).toHaveBeenCalledWith({ task: null, daily: 20.5, currency: 'CNY' })
    operations.setLimits.mockResolvedValueOnce(false)
    fireEvent.submit(task.form as HTMLFormElement)
    await screen.findByText(zh['limits.failed'])
  })

  it.each(['abc', '0', '2000000'])('refuses the cap %s', async (value) => {
    const { operations, props } = setup({ limits: vi.fn(async () => ({ task: null, daily: 3, currency: 'USD' as const })) })
    render(<UsagePage {...props} />)
    tab(zh['tab.limits'])
    const dailyCap = await screen.findByLabelText(new RegExp(zh['limits.daily'], 'u')) as HTMLInputElement
    expect(dailyCap.value).toBe('3')
    expect(screen.getAllByText('$')).toHaveLength(2)
    fireEvent.change(dailyCap, { target: { value } })
    fireEvent.click(screen.getByRole('button', { name: zh['limits.save'] }))
    expect((await screen.findByRole('status')).textContent).toBe(zh['limits.invalid'])
    expect(operations.setLimits).not.toHaveBeenCalled()
  })

  it('offers a retry when the caps cannot be read, and ignores an answer after the tab closed', async () => {
    const slow = deferred<BobSpendingLimits | undefined>()
    const answers = [Promise.resolve(undefined), Promise.resolve({ task: null, daily: null, currency: 'CNY' as const }), slow.promise]
    const { props } = setup({ limits: vi.fn(() => answers.shift() ?? slow.promise) })
    render(<UsagePage {...props} />)
    tab(zh['tab.limits'])
    expect((await screen.findByRole('alert')).textContent).toContain(zh['failure.unavailable'])
    fireEvent.click(screen.getByRole('button', { name: zh.retry }))
    expect(await screen.findByLabelText(new RegExp(zh['limits.task'], 'u'))).toBeTruthy()
    tab(zh['tab.logs'])
    tab(zh['tab.limits'])
    expect(screen.getByText(zh.loading)).toBeTruthy()
    tab(zh['tab.logs'])
    await act(async () => { slow.resolve({ task: 1, daily: 1, currency: 'CNY' }) })
  })
})
