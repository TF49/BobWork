// @vitest-environment jsdom
/** The card under a checked turn: the verdict and its findings, the waiting state, and why a turn has no verdict. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type {
  ConversationLocationDataSource, ConversationLocationDataStore, ConversationTurnDataMap, TurnLocation,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { AcceptanceCard, sourcePath, type AcceptanceCardProps } from '../src/client/AcceptanceCard.tsx'
import type { AcceptanceTurnData } from '../src/client/definition.ts'
import { en } from '../src/client/locales.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

class TurnData implements ConversationLocationDataStore<ConversationTurnDataMap> {
  constructor(private readonly value: AcceptanceTurnData | undefined) {}

  get<Key extends Extract<keyof ConversationTurnDataMap, string>>(key: Key): Readonly<ConversationTurnDataMap[Key]> | undefined {
    return key === 'bobAcceptance' ? this.value as Readonly<ConversationTurnDataMap[Key]> | undefined : undefined
  }

  source<Key extends Extract<keyof ConversationTurnDataMap, string>>(
    key: Key,
  ): ConversationLocationDataSource<Readonly<ConversationTurnDataMap[Key]> | undefined> {
    return { getSnapshot: () => this.get(key), subscribe: () => () => {} }
  }
}

function turn(value: AcceptanceTurnData | undefined): TurnLocation {
  return { turn: 1, start: undefined, end: undefined, status: 'closed', steps: [], data: new TurnData(value) }
}

function draw(value: AcceptanceTurnData | undefined) {
  const openFile = vi.fn<(path: string) => void>()
  const props = { seq: 1, turn: turn(value), openFile, t: makeTranslate(en) } as Pick<AcceptanceCardProps, 'seq' | 'turn' | 'openFile' | 't'> as AcceptanceCardProps
  const view = render(<AcceptanceCard {...props} />)
  return { openFile, view, props }
}

const state = (view: ReturnType<typeof render>) => view.container.querySelector('[data-bob-acceptance]')?.getAttribute('data-bob-acceptance')

describe('sourcePath', () => {
  it('names the file of a path source without its line suffix, and nothing for other sources', () => {
    expect(sourcePath('/w/report.md:12-18')).toBe('/w/report.md')
    expect(sourcePath('/w/report.md:3')).toBe('/w/report.md')
    expect(sourcePath('~/notes.md')).toBe('~/notes.md')
    expect(sourcePath('C:\\work\\a.md:2')).toBe('C:\\work\\a.md')
    expect(sourcePath('agent report')).toBeUndefined()
    expect(sourcePath('report.md:3')).toBeUndefined()
  })
})

describe('AcceptanceCard', () => {
  it('shows nothing for a turn that was not checked', () => {
    expect(draw(undefined).view.container.innerHTML).toBe('')
  })

  it('shows the verdict, then the findings with sources that open their files', () => {
    const { view, openFile } = draw({ outcome: { kind: 'checked', verdict: 'partial', summary: '基本完成', checks: [
      { requirement: '有表格', result: 'met', evidence: '第 3 行', sources: ['/w/report.md:3', 'agent report'] },
      { requirement: '有总结', result: 'unknown', evidence: '', sources: [] },
    ] } })
    expect(state(view)).toBe('checked')
    expect(screen.getByText('Partly meets the request')).toBeTruthy()
    expect(screen.getByText('基本完成')).toBeTruthy()
    expect(screen.getByText(en.note)).toBeTruthy()
    expect(screen.queryByText('有表格')).toBeNull()
    const toggle = screen.getByRole('button', { name: 'Show 2 findings' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(toggle.textContent).toBe('Hide findings')
    expect(screen.getByText('Met')).toBeTruthy()
    expect(screen.getByText('Cannot tell')).toBeTruthy()
    expect(screen.getByText('第 3 行')).toBeTruthy()
    expect(screen.getAllByText('Sources')).toHaveLength(1)
    expect(screen.getByText('agent report').tagName).toBe('CODE')
    fireEvent.click(screen.getByRole('button', { name: 'Open /w/report.md' }))
    expect(openFile).toHaveBeenCalledWith('/w/report.md')
    fireEvent.click(toggle)
    expect(screen.queryByText('有表格')).toBeNull()
  })

  it('leaves out an empty summary and the toggle when there are no findings', () => {
    const { view } = draw({ outcome: { kind: 'checked', verdict: 'pass', summary: '', checks: [] } })
    expect(screen.getByText('Meets the request')).toBeTruthy()
    expect(view.container.querySelectorAll('p')).toHaveLength(1)
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('shows the check as running until its time limit and slack pass, then as interrupted', () => {
    vi.useFakeTimers({ now: 10_000 })
    const { view } = draw({ request: { at: 10_000, timeoutMs: 1_000 } })
    expect(state(view)).toBe('checking')
    const text = screen.getByText(en.checking)
    expect(text.getAttribute('aria-live')).toBe('polite')
    act(() => { vi.advanceTimersByTime(5_999) })
    expect(state(view)).toBe('checking')
    act(() => { vi.advanceTimersByTime(1) })
    expect(state(view)).toBe('interrupted')
    expect(screen.getByText(en.interrupted).hasAttribute('data-muted')).toBe(true)
  })

  it('shows a request recorded long ago as interrupted at once, and clears its timer on unmount', () => {
    vi.useFakeTimers({ now: 100_000 })
    expect(state(draw({ request: { at: 0, timeoutMs: 1_000 } }).view)).toBe('interrupted')
    const running = draw({ request: { at: 100_000, timeoutMs: 1_000 } })
    expect(vi.getTimerCount()).toBe(1)
    running.view.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('says why a check failed or was skipped', () => {
    for (const reason of ['invalid-answer', 'request-failed', 'timeout'] as const) {
      const { view } = draw({ request: { at: Date.now(), timeoutMs: 1_000 }, outcome: { kind: 'failed', reason } })
      expect(state(view)).toBe('failed')
      expect(screen.getByText(en[`failed.${reason}`]).hasAttribute('data-muted')).toBe(true)
      cleanup()
    }
    const { view } = draw({ outcome: { kind: 'skipped', reason: 'spending-cap' } })
    expect(state(view)).toBe('skipped')
    expect(screen.getByText(en['skipped.spending-cap'])).toBeTruthy()
  })
})
