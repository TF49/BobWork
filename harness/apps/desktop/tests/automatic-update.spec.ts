import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AutomaticUpdate, type AutomaticUpdateOptions } from '../src/automatic-update.ts'
import type { DesktopUpdateState } from '../src/ipc.ts'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

function fixture(results: DesktopUpdateState[] = [{ phase: 'ready', version: '0.4.1' }]) {
  const updates = { state: { phase: 'available', version: '0.4.1' } as DesktopUpdateState, revision: 3,
    download: vi.fn<AutomaticUpdateOptions['updates']['download']>(async () => {
      await Promise.resolve()
      const result = results.shift() ?? { phase: 'ready' as const, version: '0.4.1' }
      // The coordinator returns an automatic failure but publishes the release as still available.
      updates.state = result.phase === 'error' ? { phase: 'available', version: '0.4.1' } : result
      return result
    }) }
  const allowed = vi.fn(() => true)
  const canPrompt = vi.fn(async () => true)
  const prompt = vi.fn()
  const report = vi.fn()
  const automatic = new AutomaticUpdate({ updates, allowed, canPrompt, prompt, report, retryMs: 1_000, maxRetryMs: 3_000 })
  return { updates, allowed, canPrompt, prompt, report, automatic }
}

describe('automatic update', () => {
  it('downloads a found release without a dialog, then offers the restart once', async () => {
    const f = fixture()
    f.automatic.announce()
    f.automatic.announce()
    await vi.advanceTimersByTimeAsync(0)
    expect(f.updates.download.mock.calls).toEqual([['0.4.1', 3, true]])
    expect(f.prompt).not.toHaveBeenCalled()
    f.automatic.announce()
    f.automatic.announce()
    await vi.advanceTimersByTimeAsync(0)
    f.automatic.announce()
    await vi.advanceTimersByTimeAsync(0)
    expect(f.prompt).toHaveBeenCalledOnce()
    expect(f.report.mock.calls).toEqual([['download', '0.4.1'], ['ready', '0.4.1']])
  })

  it('holds the restart prompt while it would interrupt work or stay unseen, and offers it on a later call', async () => {
    const f = fixture()
    f.updates.state = { phase: 'ready', version: '0.4.1' }
    f.canPrompt.mockResolvedValueOnce(false)
    f.automatic.announce()
    await vi.advanceTimersByTimeAsync(0)
    expect(f.prompt).not.toHaveBeenCalled()
    f.automatic.announce()
    await vi.advanceTimersByTimeAsync(0)
    expect(f.prompt).toHaveBeenCalledOnce()
  })

  it('does not offer a restart when the state changed while the running work was inspected', async () => {
    const f = fixture()
    f.updates.state = { phase: 'ready', version: '0.4.1' }
    f.canPrompt.mockImplementationOnce(async () => {
      f.updates.state = { phase: 'installing', version: '0.4.1' }
      return true
    })
    f.automatic.announce()
    await vi.advanceTimersByTimeAsync(0)
    expect(f.prompt).not.toHaveBeenCalled()
  })

  it('retries a failed download later, doubling the delay up to its limit', async () => {
    const failure: DesktopUpdateState = { phase: 'error', version: '0.4.1', failedOperation: 'download', message: 'offline' }
    const f = fixture([failure, failure, failure, failure])
    f.automatic.announce()
    await vi.advanceTimersByTimeAsync(0)
    f.automatic.announce()
    await vi.advanceTimersByTimeAsync(999)
    expect(f.updates.download).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(f.updates.download).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(f.updates.download).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(f.updates.download).toHaveBeenCalledTimes(4)
    expect(f.report).toHaveBeenLastCalledWith('failed', '0.4.1', 'offline')
    f.automatic.dispose()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(f.updates.download).toHaveBeenCalledTimes(4)
  })

  it('leaves skipped versions and downloads the user started alone', async () => {
    const f = fixture()
    f.allowed.mockReturnValue(false)
    f.automatic.announce()
    await vi.advanceTimersByTimeAsync(0)
    expect(f.updates.download).not.toHaveBeenCalled()
    f.allowed.mockReturnValue(true)
    f.updates.state = { phase: 'ready', version: '0.4.1' }
    f.automatic.claim('0.4.1')
    f.automatic.announce()
    await vi.advanceTimersByTimeAsync(0)
    expect(f.prompt).not.toHaveBeenCalled()
  })
})
