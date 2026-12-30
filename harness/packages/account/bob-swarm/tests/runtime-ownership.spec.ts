
import { expect, it, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { WaveRuntimeManager } from '../src/wave-runtime.ts'

const id = brandString<SessionId>('root')
const child = brandString<SessionId>('child')

function setup() {
  const manager = new WaveRuntimeManager(6, 3)
  const wave = (waveId: string) => manager.startWave({
    rootSessionId: id, waveId, kind: 'user', targetSlugs: ['dev'], isLeadOnly: false, initialStatus: 'running',
  })
  return { manager, wave }
}

it('clears launch reservations after synchronous errors and asynchronous rejections', async () => {
  const { manager, wave } = setup()
  const current = wave('a')
  const results = await manager.runBoundedQueue(current, [
    { slug: 'one', execute: () => { throw new Error('sync') } },
    { slug: 'two', execute: async () => { throw new Error('async') } },
  ], () => 2)
  expect(results.map(r => r.status)).toEqual(['failed', 'failed'])
  expect(current.inFlightStarts.size).toBe(0)
  expect(current.inFlightSlugCounts.size).toBe(0)
  expect(current.slotWaiters).toEqual([])
  expect(manager.evaluateTerminalStatus(current)).toBe('failed')
})

it.each([['prior', 'prior'], ['prior', undefined], [undefined, undefined], [undefined, 'late']])(
  'does not settle reused child from ambiguous end %s / %s', (prior, stale) => {
    const { manager, wave } = setup()
    wave('old')
    manager.registerSubagentStart(id, child, 'dev', prior)
    const current = wave('new')
    current.dispatchDone = true
    manager.registerSubagentStart(id, child, 'dev', undefined, 'launch')
    expect(manager.consumeSubagentEnd(id, child, stale, 'completed', 'dev')).toBeUndefined()
    manager.registerSubagentStart(id, child, 'dev', 'next')
    expect(manager.consumeSubagentEnd(id, child, 'next', 'completed')?.terminalStatus).toBe('completed')
  },
)

it('replaces failed outcome with the next successful run of the same member', () => {
  const { manager, wave } = setup()
  const current = wave('one')
  manager.registerSubagentStart(id, child, 'dev', 'one')
  manager.consumeSubagentEnd(id, child, 'one', 'error')
  manager.registerSubagentStart(id, child, 'dev', 'two')
  manager.consumeSubagentEnd(id, child, 'two', 'completed')
  expect(manager.snapshot(current)).toMatchObject({ completedSlugs: ['dev'], failedSlugs: [] })
})

it('wakes after an external limit changes with an active child and no parent notification', async () => {
  vi.useFakeTimers()
  const { manager, wave } = setup()
  const current = wave('a')
  try {
    manager.registerSubagentStart(id, child, 'dev', 'one')
    let limit = 1
    const execute = vi.fn(async () => ({ childSessionId: brandString<SessionId>('new') }))
    const pending = manager.runBoundedQueue(current, [{ slug: 'art', execute }],
      { getRoomLimit: () => 2, getBaseCapacity: () => ({ running: 1, limit }) })
    expect(execute).not.toHaveBeenCalled()
    limit = 2
    await vi.advanceTimersByTimeAsync(150)
    expect(execute).toHaveBeenCalledOnce()
    expect((await pending)[0]?.status).toBe('started')
    expect(current.slotWaiters).toEqual([])
  } finally {
    manager.clearAll()
    vi.useRealTimers()
  }
})
