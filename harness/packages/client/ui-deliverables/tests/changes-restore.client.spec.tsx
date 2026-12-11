// @vitest-environment jsdom
/** Restoration requests publish one outcome per turn, and the card footer confirms, warns, and reports them. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { changesRestoreUrl, changesSummaryUrl, isChangesRestoreResult } from '../src/changes.ts'
import { ChangesRestoreController, type ChangesRestoreState } from '../src/client/changes-restore.ts'
import { ChangesRestore } from '../src/client/ChangesRestore.tsx'
import { en, zh } from '../src/client/locales.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const SESSION = brandString<SessionId>('viewed')
const KEY = changesSummaryUrl(SESSION, 5)
const restored = { status: 'restored', restored: ['a.ts'], removed: ['new.ts'], unavailable: [], omitted: 0 } as const

describe('isChangesRestoreResult', () => {
  it('accepts the three outcomes and rejects malformed ones', () => {
    expect(isChangesRestoreResult({ status: 'busy' })).toBe(true)
    expect(isChangesRestoreResult({ status: 'conflict', conflicts: [{ display: 'a', reason: 'changed' }, { display: 'b', reason: 'unverifiable' }] })).toBe(true)
    expect(isChangesRestoreResult(restored)).toBe(true)
    for (const value of [
      null, [], { status: 'other' }, { status: 'conflict', conflicts: [] }, { status: 'conflict', conflicts: 'a' },
      { status: 'conflict', conflicts: [{ display: 'a', reason: 'gone' }] }, { status: 'conflict', conflicts: [null] },
      { ...restored, restored: [1] }, { ...restored, removed: 'x' }, { ...restored, unavailable: undefined },
      { ...restored, omitted: -1 }, { ...restored, omitted: 0.5 },
    ]) expect(isChangesRestoreResult(value)).toBe(false)
  })

  it('addresses the route with an explicit force flag', () => {
    expect(changesRestoreUrl(SESSION, 5, false)).toBe('api/changes.restore?sessionId=viewed&seq=5&force=0')
    expect(changesRestoreUrl(SESSION, 5, true)).toBe('api/changes.restore?sessionId=viewed&seq=5&force=1')
  })
})

describe('ChangesRestoreController', () => {
  it('posts once per running turn, publishes each outcome, and forgets it on dismissal', async () => {
    const reply = Promise.withResolvers<Response>()
    const fetcher = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>().mockReturnValueOnce(reply.promise)
    vi.stubGlobal('fetch', fetcher)
    const controller = new ChangesRestoreController()
    const first = controller.restore(SESSION, 5, false)
    await controller.restore(SESSION, 5, true)
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(changesRestoreUrl(SESSION, 5, false), { method: 'POST', signal: expect.any(AbortSignal) as AbortSignal })
    expect(controller.state.getSnapshot()[KEY]).toBe('restoring')
    controller.dismiss(SESSION, 5)
    expect(controller.state.getSnapshot()[KEY]).toBe('restoring')
    reply.resolve(Response.json(restored))
    await first
    expect(controller.state.getSnapshot()[KEY]).toEqual(restored)
    controller.dismiss(SESSION, 5)
    expect(controller.state.getSnapshot()[KEY]).toBeUndefined()

    const outcomes: Array<[Response | Error, ChangesRestoreState]> = [
      [new Response('gone', { status: 404 }), 'missing'],
      [new Response('failed', { status: 500 }), 'error'],
      [Response.json({ status: 'other' }), 'error'],
      [new Error('offline'), 'error'],
      [Response.json({ status: 'busy' }), { status: 'busy' }],
    ]
    for (const [answer, state] of outcomes) {
      if (answer instanceof Error) fetcher.mockRejectedValueOnce(answer)
      else fetcher.mockResolvedValueOnce(answer)
      await controller.restore(SESSION, 5, true)
      expect(controller.state.getSnapshot()[KEY]).toEqual(state)
    }
    await controller.dispose()
  })

  it('drops outcomes after a connection reset and refuses requests after disposal', async () => {
    const reply = Promise.withResolvers<Response>()
    const fetcher = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>().mockReturnValueOnce(reply.promise)
    vi.stubGlobal('fetch', fetcher)
    const controller = new ChangesRestoreController()
    const running = controller.restore(SESSION, 5, false)
    controller.reset()
    expect(controller.state.getSnapshot()).toEqual({})
    reply.resolve(Response.json(restored))
    await running
    expect(controller.state.getSnapshot()).toEqual({})
    await controller.dispose()
    await controller.restore(SESSION, 5, false)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(controller.state.getSnapshot()).toEqual({})
  })
})

describe('ChangesRestore', () => {
  function footer(state: ChangesRestoreState | undefined, locale = en) {
    const restore = vi.fn<(force: boolean) => void>()
    const dismiss = vi.fn<() => void>()
    const view = render(<ChangesRestore state={state} restore={restore} dismiss={dismiss} t={makeTranslate(locale)} />)
    return { restore, dismiss, view }
  }

  it.each([en, zh])('confirms inline before restoring and can be cancelled', (locale) => {
    const t = makeTranslate(locale)
    const { restore, view } = footer(undefined, locale)
    fireEvent.click(view.getByRole('button', { name: t('changes.restore') }))
    expect(view.getByText(t('changes.restoreConfirm'))).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: t('changes.restoreCancel') }))
    expect(view.queryByText(t('changes.restoreConfirm'))).toBeNull()
    fireEvent.click(view.getByRole('button', { name: t('changes.restore') }))
    fireEvent.click(view.getByRole('button', { name: t('changes.restoreRun') }))
    expect(restore).toHaveBeenCalledExactlyOnceWith(false)
    expect(view.getByRole('button', { name: t('changes.restore') })).toBeTruthy()
  })

  it('shows progress without actions', () => {
    const { view } = footer('restoring')
    expect(view.getByRole('status').textContent).toBe(en['changes.restoring'])
    expect(view.queryByRole('button')).toBeNull()
  })

  it('lists conflicts and restores over them only on request', () => {
    const { restore, dismiss, view } = footer({ status: 'conflict', conflicts: [{ display: 'a.ts', reason: 'changed' }, { display: 'b.bin', reason: 'unverifiable' }] })
    expect(view.getByText(en['changes.restoreConflict'])).toBeTruthy()
    expect(view.getAllByRole('listitem').map(item => item.textContent)).toEqual([
      `a.ts${en['changes.restoreChanged']}`, `b.bin${en['changes.restoreUnverifiable']}`,
    ])
    fireEvent.click(view.getByRole('button', { name: en['changes.restoreCancel'] }))
    expect(dismiss).toHaveBeenCalledTimes(1)
    fireEvent.click(view.getByRole('button', { name: en['changes.restoreForce'] }))
    expect(restore).toHaveBeenCalledExactlyOnceWith(true)
  })

  it.each([
    [{ status: 'busy' } as const, en['changes.restoreBusy']],
    ['missing' as const, en['changes.restoreMissing']],
  ])('reports a refusal until it is dismissed', (state, text) => {
    const { dismiss, view } = footer(state)
    expect(view.getByText(text)).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: en['changes.restoreDismiss'] }))
    expect(dismiss).toHaveBeenCalledTimes(1)
  })

  it('offers another attempt after a failure', () => {
    const { restore, dismiss, view } = footer('error')
    expect(view.getByText(en['changes.restoreError'])).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: en['changes.restoreRetry'] }))
    expect(restore).toHaveBeenCalledExactlyOnceWith(false)
    fireEvent.click(view.getByRole('button', { name: en['changes.restoreCancel'] }))
    expect(dismiss).toHaveBeenCalledTimes(1)
  })

  it('reports restored, removed, unavailable, and omitted files, and that the agent is not told', () => {
    const t = makeTranslate(en)
    const { dismiss, view } = footer({ status: 'restored', restored: ['a', 'b'], removed: ['c'], unavailable: ['big.bin', 'huge.iso'], omitted: 3 })
    expect([...view.container.querySelectorAll('p')].map(line => line.textContent)).toEqual([
      t('changes.restoreDone', { count: 2 }), t('changes.restoreRemoved', { count: 1 }),
      t('changes.restoreUnavailable', { count: 2, names: 'big.bin, huge.iso' }), t('changes.restoreOmitted', { count: 3 }),
      t('changes.restoreAgentNote'),
    ])
    fireEvent.click(view.getByRole('button', { name: en['changes.restoreDismiss'] }))
    expect(dismiss).toHaveBeenCalledTimes(1)
  })

  it('says when nothing needed restoring', () => {
    const { view } = footer({ status: 'restored', restored: [], removed: [], unavailable: [], omitted: 0 })
    expect([...view.container.querySelectorAll('p')].map(line => line.textContent)).toEqual([en['changes.restoreNothing'], en['changes.restoreAgentNote']])
  })
})
