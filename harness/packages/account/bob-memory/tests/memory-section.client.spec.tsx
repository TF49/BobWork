// @vitest-environment jsdom
/** The Memory section: the project's rows and their details, the empty and unreadable states, add, edit, and delete. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSyncExternalStore } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { PanelDetailsProps, PanelFoldProps } from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { MemoryCount, MemorySection, type MemoryCountProps, type MemorySectionProps } from '../src/client/MemorySection.tsx'
import { zh } from '../src/client/locales.ts'
import { createMemorySectionStore } from '../src/client/section-store.ts'
import type { MemoryViews } from '../src/client/source.ts'
import type { BobMemoryId, BobMemoryRecord } from '../src/types.ts'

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
const DIRECTORY = '/work/app'
const t: MemorySectionProps['t'] = makeTranslate(zh)

function memory(n: number, over: Partial<BobMemoryRecord> = {}): BobMemoryRecord {
  return {
    id: brandString<BobMemoryId>(`mem_a${String(n)}_0000000${String(n % 10)}`),
    title: `记忆 ${String(n)}`,
    content: `内容 ${String(n)}`,
    kind: 'fact',
    keywords: [],
    origin: 'extracted',
    createdAt: '2026-12-06T00:00:00.000Z',
    updatedAt: '2026-12-06T00:00:00.000Z',
    ...over,
  }
}

function renderPanelFactory(name: string, input: object) {
  if (name === 'conversation.session.panel.details') {
    const { title, lines = [] } = input as PanelDetailsProps
    return <div data-details="" data-title={title}>{lines.map(line => <div key={line}>{line}</div>)}</div>
  }
  const fold = input as PanelFoldProps
  return <button type="button" aria-expanded={fold.expanded} onClick={fold.onToggle}>{fold.label}</button>
}

function setup(views: MemoryViews, directory: string | null = DIRECTORY) {
  const state = createSnapshotStore<MemoryViews>(views)
  const store = createMemorySectionStore().create()
  const operations = {
    watch: vi.fn((_directory: string) => () => {}),
    save: vi.fn(async () => ({ ok: true as const })),
    edit: vi.fn(async () => ({ ok: false as const, failure: 'MEMORY_SECRET' as const })),
    forget: vi.fn(async () => true),
  }
  function useBobMemory<S>(select: (value: MemoryViews) => S): S {
    return select(useSyncExternalStore(listener => state.subscribe(listener), () => state.getSnapshot()))
  }
  function useStore<S>(select: (value: { unfolded: boolean }) => S): S {
    return select(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot()))
  }
  const props = {
    sessionId: SESSION,
    useProjection: () => directory,
    useSessions: <S,>(select: (value: { byId: Record<string, { cwd?: string }> }) => S): S => select({ byId: {} }),
    useBobMemory, useStore, actions: store.actions, renderFactorySlot: renderPanelFactory, t, ...operations,
  } as Pick<MemorySectionProps, 'sessionId' | 'useBobMemory' | 'useStore' | 'actions' | 'renderFactorySlot' | 't'> as MemorySectionProps
  return { state, operations, props }
}

describe('Memory section', () => {
  it('watches the Session\'s directory and lists its memories with their details', () => {
    const { operations, props } = setup({ [DIRECTORY]: { state: 'ready', listing: { project: { key: 'k', path: DIRECTORY }, memories: [memory(1, { keywords: ['port'] })], unreadable: [] } } })
    vi.useFakeTimers()
    vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: query === '(any-hover: hover)', addEventListener: () => {}, removeEventListener: () => {} })))
    try {
      const view = render(<MemorySection {...props} />)
      expect(operations.watch).toHaveBeenCalledWith(DIRECTORY)
      expect(screen.getByRole('button', { name: '记忆 1' })).toBeTruthy()
      const anchor = (view.container.querySelector<HTMLElement>('[data-bob-memory-row]') as HTMLElement).parentElement as HTMLElement
      fireEvent.pointerEnter(anchor, { pointerType: 'mouse' })
      act(() => { vi.advanceTimersByTime(500) })
      const card = document.querySelector('[data-details]') as HTMLElement
      expect([...card.children].map(child => child.textContent)).toEqual(['内容 1', '事实 · 自动记下 · 2026-12-06', '关键词：port'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('renders nothing before the directory or its first list is known', () => {
    const unknown = setup({}, null)
    const { container } = render(<MemorySection {...unknown.props} />)
    expect(container.innerHTML).toBe('')
    const loading = setup({ [DIRECTORY]: { state: 'loading' } })
    const second = render(<MemorySection {...loading.props} />)
    expect(second.container.innerHTML).toBe('')
  })

  it('explains an empty project and still offers to add a memory', () => {
    const { props } = setup({ [DIRECTORY]: { state: 'ready', listing: { project: { key: 'k', path: DIRECTORY }, memories: [], unreadable: [] } } })
    render(<MemorySection {...props} />)
    expect(screen.getByText(zh['list.empty'])).toBeTruthy()
    expect(screen.getByRole('button', { name: '添加记忆' })).toBeTruthy()
  })

  it('folds a long list and counts unreadable files', () => {
    const memories = Array.from({ length: 8 }, (_, n) => memory(n))
    const { props } = setup({ [DIRECTORY]: { state: 'ready', listing: { project: { key: 'k', path: DIRECTORY }, memories, unreadable: ['notes.md'] } } })
    render(<MemorySection {...props} />)
    expect(screen.queryByRole('button', { name: '记忆 6' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '还有 3 条' }))
    expect(screen.getByRole('button', { name: '记忆 7' })).toBeTruthy()
    expect(screen.getByText('1 个记忆文件读不了')).toBeTruthy()
  })

  it('adds a memory of the chosen type and closes the dialog', async () => {
    const { operations, props } = setup({ [DIRECTORY]: { state: 'ready', listing: { project: { key: 'k', path: DIRECTORY }, memories: [], unreadable: [] } } })
    render(<MemorySection {...props} />)
    fireEvent.click(screen.getByRole('button', { name: '添加记忆' }))
    fireEvent.change(screen.getByLabelText('标题'), { target: { value: '端口' } })
    fireEvent.change(screen.getByLabelText('内容'), { target: { value: '开发端口是 3100。' } })
    fireEvent.click(screen.getByRole('radio', { name: '约定' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存' })) })
    expect(operations.save).toHaveBeenCalledWith(DIRECTORY, { title: '端口', content: '开发端口是 3100。', kind: 'convention', keywords: [] })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('keeps the editor open with the reason when a change is refused', async () => {
    const record = memory(1)
    const { operations, props } = setup({ [DIRECTORY]: { state: 'ready', listing: { project: { key: 'k', path: DIRECTORY }, memories: [record], unreadable: [] } } })
    render(<MemorySection {...props} />)
    fireEvent.click(screen.getByRole('button', { name: '记忆 1' }))
    expect(screen.queryByRole('radio')).toBeNull()
    fireEvent.change(screen.getByLabelText('内容'), { target: { value: 'sk-...' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存' })) })
    expect(operations.edit).toHaveBeenCalledWith(DIRECTORY, record.id, { title: '记忆 1', content: 'sk-...' })
    expect(screen.getByRole('alert').textContent).toBe(zh['reason.MEMORY_SECRET'])
  })

  it('deletes a memory from its menu', async () => {
    const record = memory(1)
    const { operations, props } = setup({ [DIRECTORY]: { state: 'ready', listing: { project: { key: 'k', path: DIRECTORY }, memories: [record], unreadable: [] } } })
    render(<MemorySection {...props} />)
    fireEvent.click(screen.getByRole('button', { name: '“记忆 1”的更多操作' }))
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: '删除' })) })
    expect(operations.forget).toHaveBeenCalledWith(DIRECTORY, record.id)
  })

  it('says when the list cannot be read, keeping the last list it had', () => {
    const { props } = setup({ [DIRECTORY]: { state: 'down' } })
    render(<MemorySection {...props} />)
    expect(screen.getByRole('status').textContent).toBe(zh['list.down'])
    expect(screen.queryByText(zh['list.empty'])).toBeNull()
    cleanup()
    const kept = setup({ [DIRECTORY]: { state: 'down', listing: { project: { key: 'k', path: DIRECTORY }, memories: [memory(1)], unreadable: [] } } })
    render(<MemorySection {...kept.props} />)
    expect(screen.getByRole('status').textContent).toBe(zh['list.down'])
    expect(screen.getByRole('button', { name: '记忆 1' })).toBeTruthy()
  })

  it('reports a delete that did not happen', async () => {
    const { operations, props } = setup({ [DIRECTORY]: { state: 'ready', listing: { project: { key: 'k', path: DIRECTORY }, memories: [memory(1)], unreadable: [] } } })
    operations.forget.mockResolvedValueOnce(false)
    render(<MemorySection {...props} />)
    fireEvent.click(screen.getByRole('button', { name: '“记忆 1”的更多操作' }))
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: '删除' })) })
    expect(screen.getByRole('alert').textContent).toBe(zh.deleteFailed)
  })

  it('edits from the row menu, and closes the menu on a press outside it', () => {
    const { props } = setup({ [DIRECTORY]: { state: 'ready', listing: { project: { key: 'k', path: DIRECTORY }, memories: [memory(1)], unreadable: [] } } })
    render(<MemorySection {...props} />)
    const trigger = screen.getByRole('button', { name: '“记忆 1”的更多操作' })
    fireEvent.click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    fireEvent.pointerDown(document.body)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: zh['row.edit'] }))
    expect(screen.getByRole('dialog', { name: zh['dialog.editTitle'] })).toBeTruthy()
    expect(screen.getByLabelText<HTMLTextAreaElement>('内容').value).toBe('内容 1')
  })

  it('counts the memories beside the title', () => {
    const { state, props } = setup({ [DIRECTORY]: { state: 'ready', listing: { project: { key: 'k', path: DIRECTORY }, memories: [memory(1), memory(2)], unreadable: [] } } })
    const countProps: Pick<MemoryCountProps, 'sessionId' | 'useBobMemory' | 't'> = { sessionId: props.sessionId, useBobMemory: props.useBobMemory, t }
    const runtime = { useProjection: props.useProjection, useSessions: props.useSessions }
    const { container } = render(<MemoryCount {...{ ...countProps, ...runtime } as MemoryCountProps} />)
    expect(container.textContent).toBe('2')
    act(() => { state.set({}) })
    expect(container.textContent).toBe('')
    act(() => { state.set({ [DIRECTORY]: { state: 'down' } }) })
    expect(container.textContent).toBe('')
    cleanup()
    const unknown = setup({ [DIRECTORY]: { state: 'ready', listing: { project: { key: 'k', path: DIRECTORY }, memories: [memory(1)], unreadable: [] } } }, null)
    const { useBobMemory, useProjection, useSessions } = unknown.props
    const hooks = { useBobMemory, useProjection, useSessions }
    const none = render(<MemoryCount {...{ ...countProps, ...hooks } as MemoryCountProps} />)
    expect(none.container.textContent).toBe('')
  })
})
