// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { subscribeTaskCost } from '../src/client/mount.ts'

afterEach(() => {
  vi.useRealTimers()
})

describe('bob-swarm cost stream subscription backoff', () => {
  it('[P2-12] keeps linear backoff until a valid ready cost frame arrives and cancels cleanly on unsubscribe', async () => {
    vi.useFakeTimers()
    let calls = 0
    const received: number[] = []
    const ctx = {
      remote: {
        bobUsage: {
          watchTask: async function* () {
            calls += 1
            if (calls === 1) {
              // Drops without emitting any valid frame -> backoff must grow (NOT reset to 0).
              yield { status: 'loading' }
              return
            }
            if (calls === 2) {
              throw new Error('dropped')
            }
            yield { status: 'ready', currency: 'CNY', requests: [], total: 1.5, estimated: false }
          },
        },
      },
    }

    const stop = subscribeTaskCost(ctx, brandString<SessionId>('cost-room'), (snap) => {
      received.push(snap.total)
    })

    // First call completes immediately and waits 1000ms (attempt=1)
    await vi.advanceTimersByTimeAsync(100)
    expect(calls).toBe(1)

    // After 1000ms, second call throws and waits 2000ms (attempt=2, NOT reset to 1000ms!)
    await vi.advanceTimersByTimeAsync(1000)
    expect(calls).toBe(2)
    await vi.advanceTimersByTimeAsync(1200)
    expect(calls).toBe(2) // Still backing off!
    await vi.advanceTimersByTimeAsync(1000)
    expect(calls).toBe(3)
    expect(received).toEqual([1.5])
    await vi.advanceTimersByTimeAsync(1000)
    expect(calls).toBe(4)
    stop()
    await vi.advanceTimersByTimeAsync(15000)
    expect(calls).toBe(4)
    expect(vi.getTimerCount()).toBe(0)
  })
})
