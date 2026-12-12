// @vitest-environment jsdom
/** The queue tab: queued and running works with cancel, and failed works with retry. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { formatTime } from '../src/client/format.ts'
import { JobsTab } from '../src/client/JobsTab.tsx'
import { zh } from '../src/client/locales.ts'
import type { DouyinWorkPage } from '../src/types.ts'
import { deferred, job, listed, overview, row, setup, t } from './fixtures/douyin.client.ts'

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

const LATER = Date.now() + 3_600_000
const JOBS = [
  job('7001', { status: 'transcribing' }),
  job('7002', { status: 'queued', title: '', attempts: 2, runAt: LATER, error: '网络超时' }),
]

describe('jobs', () => {
  it('waits for the overview', () => {
    const { operations } = setup()
    render(<JobsTab overview={undefined} open={vi.fn()} t={t} {...operations} />)
    expect(screen.getByText(zh.loading).getAttribute('aria-busy')).toBe('true')
  })

  it('lists the queue with each step, attempt and next run, and the failed works, opening either', async () => {
    const { operations } = setup({ works: vi.fn(async () => listed([row('7005', { status: 'failed', error: '转写失败' }), row('7006', { status: 'failed', title: '' })])) })
    const open = vi.fn()
    render(<JobsTab overview={overview({ jobs: JOBS })} open={open} t={t} {...operations} />)
    expect(screen.getByText(zh['jobs.intro'])).toBeTruthy()
    const queue = screen.getByRole('list', { name: zh['jobs.queue'] })
    const [running, waiting] = within(queue).getAllByRole('listitem')
    expect(within(running as HTMLElement).getByText(zh['status.transcribing'])).toBeTruthy()
    expect((running as HTMLElement).textContent).not.toContain('已尝试')
    expect(within(waiting as HTMLElement).getByText(zh['library.untitled'])).toBeTruthy()
    expect(within(waiting as HTMLElement).getByText(`已尝试 2 次 · ${formatTime(LATER)} 重试`)).toBeTruthy()
    expect(within(waiting as HTMLElement).getByText('网络超时')).toBeTruthy()
    expect(operations.works).toHaveBeenCalledWith({ status: 'failed', limit: 50, offset: 0 })
    const failed = await screen.findByRole('list', { name: zh['jobs.failed'] })
    expect(within(failed).getByText('转写失败')).toBeTruthy()
    expect(within(failed).getByRole('button', { name: `重试 ${zh['library.untitled']}` })).toBeTruthy()
    fireEvent.click(within(queue).getByRole('button', { name: '作品 7001' }))
    expect(open).toHaveBeenLastCalledWith('7001')
    fireEvent.click(within(failed).getByRole('button', { name: '作品 7005' }))
    expect(open).toHaveBeenLastCalledWith('7005')
  })

  it('cancels a queued work and retries a failed one, reporting a failure', async () => {
    const { operations } = setup({ works: vi.fn(async () => listed([row('7005', { status: 'failed' })])) })
    render(<JobsTab overview={overview({ jobs: JOBS })} open={vi.fn()} t={t} {...operations} />)
    fireEvent.click(screen.getByRole('button', { name: '取消处理 作品 7001' }))
    expect(operations.cancel).toHaveBeenCalledWith('7001')
    await waitFor(() => { expect(screen.getByRole('button', { name: '取消处理 作品 7001' }).hasAttribute('disabled')).toBe(false) })
    expect(screen.queryByRole('alert')).toBeNull()
    operations.retry.mockResolvedValueOnce({ status: 'not-found' })
    fireEvent.click(await screen.findByRole('button', { name: '重试 作品 7005' }))
    expect(operations.retry).toHaveBeenCalledWith('7005', false)
    expect((await screen.findByRole('alert')).textContent).toBe(zh['failure.not-found'])
  })

  it('says when the queue and the failed list are empty, and reads the failed list again on a new revision', async () => {
    const { operations } = setup({ works: vi.fn(async () => listed([])) })
    const { rerender } = render(<JobsTab overview={overview()} open={vi.fn()} t={t} {...operations} />)
    expect(screen.getByText(zh['jobs.empty'])).toBeTruthy()
    await screen.findByText(zh['jobs.failedEmpty'])
    operations.works.mockResolvedValueOnce({ status: 'error' })
    rerender(<JobsTab overview={overview({ revision: 2 })} open={vi.fn()} t={t} {...operations} />)
    expect((await screen.findByRole('alert')).textContent).toBe(zh['failure.error'])
    expect(operations.works).toHaveBeenCalledTimes(2)
  })

  it('ignores a failed list that arrives after a newer read started', async () => {
    const stale = deferred<DouyinWorkPage>()
    const { operations } = setup()
    operations.works.mockReturnValueOnce(stale.promise).mockResolvedValueOnce(listed([]))
    const { rerender } = render(<JobsTab overview={overview()} open={vi.fn()} t={t} {...operations} />)
    rerender(<JobsTab overview={overview({ revision: 2 })} open={vi.fn()} t={t} {...operations} />)
    await screen.findByText(zh['jobs.failedEmpty'])
    await act(async () => { stale.resolve(listed([row('7005', { status: 'failed' })])) })
    expect(screen.getByText(zh['jobs.failedEmpty'])).toBeTruthy()
  })
})
