// @vitest-environment jsdom
/** The Cost section and its title total: requests newest first, estimates, the fold, and the states without a cost. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSyncExternalStore } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { PanelDetailsProps, PanelFoldProps } from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { createFoldStore } from '../src/client/fold-store.ts'
import { formatCount, formatMoney, formatTime, utcOffsetMinutes } from '../src/client/format.ts'
import { zh } from '../src/client/locales.ts'
import { TaskCost, TaskCostTotal, type TaskCostProps, type TaskCostTotalProps } from '../src/client/TaskCost.tsx'
import type { TaskCostView, TaskCostViews } from '../src/client/task-source.ts'
import type { BobTaskCost, BobTaskRequest } from '../src/types.ts'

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

const SESSION = brandString<SessionId>('session')
const t: TaskCostProps['t'] = makeTranslate(zh)

function request(n: number, over: Partial<BobTaskRequest> = {}): BobTaskRequest {
  return { requestId: `req-${String(n)}`, at: n * 1000, model: `model-${String(n)}`, inputTokens: 1200, outputTokens: 30, cost: 0.5, estimated: false, ...over }
}

/** A request without an amount: no log match and no price. */
function unpriced(n: number): BobTaskRequest {
  const { cost: _cost, ...rest } = request(n, { estimated: true })
  return rest
}

function ready(requests: BobTaskRequest[], over: Partial<BobTaskCost> = {}): TaskCostView {
  return { state: 'ready', cost: { status: 'ready', currency: 'CNY', requests, total: 1.5, estimated: false, ...over } }
}

function renderPanelFactory(name: string, input: object) {
  if (name === 'conversation.session.panel.details') {
    const { title, lines = [] } = input as PanelDetailsProps
    return <div data-details="" data-title={title}>{lines.map(line => <div key={line}>{line}</div>)}</div>
  }
  const fold = input as PanelFoldProps
  return <button type="button" aria-expanded={fold.expanded} aria-label={fold.name} onClick={fold.onToggle}>{fold.label}</button>
}

function setup(view: TaskCostView | undefined) {
  const state = createSnapshotStore<TaskCostViews>(view === undefined ? {} : { [SESSION]: view })
  const store = createFoldStore().create()
  const release = vi.fn()
  const watch = vi.fn((_sessionId: SessionId) => release)
  const factory = vi.fn(renderPanelFactory)
  function useBobUsageTasks<S>(select: (value: TaskCostViews) => S): S {
    return select(useSyncExternalStore(listener => state.subscribe(listener), () => state.getSnapshot()))
  }
  function useStore<S>(select: (value: { unfolded: boolean }) => S): S {
    return select(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot()))
  }
  const props = {
    sessionId: SESSION, useBobUsageTasks, useStore, actions: store.actions, renderFactorySlot: factory, t, watch,
  } as Pick<TaskCostProps, 'sessionId' | 'useBobUsageTasks' | 'useStore' | 'actions' | 'renderFactorySlot' | 't' | 'watch'> as TaskCostProps
  const totalProps = { sessionId: SESSION, useBobUsageTasks, t } as Pick<TaskCostTotalProps, 'sessionId' | 'useBobUsageTasks' | 't'> as TaskCostTotalProps
  const view$ = (next: TaskCostView) => { act(() => { state.set({ [SESSION]: next }) }) }
  const details = (title: string) => factory.mock.calls
    .filter(([name, input]) => name === 'conversation.session.panel.details' && (input as PanelDetailsProps).title === title)
    .map(([, input]) => (input as PanelDetailsProps).lines)
    .at(-1)
  return { props, totalProps, watch, release, view$, details }
}

describe('Cost section', () => {
  it('watches the Session while it is shown', () => {
    const { props, watch, release } = setup(undefined)
    const { container, unmount } = render(<TaskCost {...props} />)
    expect(watch).toHaveBeenCalledWith(SESSION)
    expect(container.innerHTML).toBe('')
    unmount()
    expect(release).toHaveBeenCalledOnce()
  })

  it.each<[string, TaskCostView]>([
    ['loading', { state: 'loading' }],
    ['down before any cost', { state: 'down' }],
    ['unavailable', { state: 'ready', cost: { status: 'unavailable' } }],
    ['without requests', ready([])],
  ])('shows nothing while %s', (_name, view) => {
    const { props, totalProps } = setup(view)
    expect(render(<TaskCost {...props} />).container.innerHTML).toBe('')
    expect(render(<TaskCostTotal {...totalProps} />).container.innerHTML).toBe('')
  })

  it('asks to sign in when the account is signed out', () => {
    const { props } = setup({ state: 'down', cost: { status: 'signed-out' } })
    render(<TaskCost {...props} />)
    expect(screen.getByText(zh['task.signedOut'])).toBeTruthy()
  })

  it('lists requests newest first with billed, estimated and unpriced costs and their details', () => {
    const { props, totalProps, details } = setup(ready([
      request(1), request(2, { cost: 0.004, estimated: true }), unpriced(3),
    ], { total: 0.504, estimated: true }))
    render(<><TaskCost {...props} /><TaskCostTotal {...totalProps} /></>)
    expect(screen.getByText('3 次请求，共 ¥0.50')).toBeTruthy()
    expect(screen.getByText(zh['task.estimated']).getAttribute('title')).toBe(zh['task.estimatedDetail'])
    const rows = [...document.querySelectorAll('[data-bob-usage-request]')].map(row => row.getAttribute('data-bob-usage-request'))
    expect(rows).toEqual(['req-3', 'req-2', 'req-1'])
    expect(screen.getByText(zh['task.unpriced'])).toBeTruthy()
    expect(screen.getByText('约 ¥0.0040')).toBeTruthy()
    expect(screen.getAllByText('¥0.50')).toHaveLength(2)
    expect(details('model-2')).toEqual([
      `${formatTime(2000)} · 输入 ${formatCount(1200)} token · 输出 30 token`, '请求 ID：req-2', zh['task.estimatedDetail'],
    ])
    expect(details('model-1')).toEqual([`${formatTime(1000)} · 输入 ${formatCount(1200)} token · 输出 30 token`, '请求 ID：req-1'])
  })

  it('folds a long list after five rows and unfolds it on request', () => {
    const { props } = setup(ready(Array.from({ length: 7 }, (_, index) => request(index + 1))))
    render(<TaskCost {...props} />)
    expect(document.querySelectorAll('[data-bob-usage-request]')).toHaveLength(5)
    expect(screen.queryByText(zh['task.estimated'])).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '还有 2 条：花费' }))
    expect(document.querySelectorAll('[data-bob-usage-request]')).toHaveLength(7)
    fireEvent.click(screen.getByRole('button', { name: '收起：花费' }))
    expect(document.querySelectorAll('[data-bob-usage-request]')).toHaveLength(5)
  })

  it('keeps six rows unfolded, since a fold would hold back only one', () => {
    const { props } = setup(ready(Array.from({ length: 6 }, (_, index) => request(index + 1))))
    render(<TaskCost {...props} />)
    expect(document.querySelectorAll('[data-bob-usage-request]')).toHaveLength(6)
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('keeps the last cost shown while the stream reconnects', () => {
    const { props, totalProps, view$ } = setup({ state: 'loading' })
    render(<><TaskCost {...props} /><TaskCostTotal {...totalProps} /></>)
    view$({ state: 'down', cost: { status: 'ready', currency: 'USD', requests: [request(1)], total: 0.5, estimated: false } })
    expect(screen.getAllByText('$0.50')).toHaveLength(2)
  })
})

describe('formatting', () => {
  it('shows amounts, counts, times and the time zone offset', () => {
    expect(formatMoney(0.52, 'CNY')).toBe('¥0.52')
    expect(formatMoney(0.004, 'USD')).toBe('$0.0040')
    expect(formatMoney(0, 'USD')).toBe('$0.00')
    expect(formatCount(1234)).toBe((1234).toLocaleString())
    expect(formatTime(0)).toBe(new Date(0).toLocaleString())
    expect(utcOffsetMinutes()).toBe(-new Date().getTimezoneOffset())
  })
})
