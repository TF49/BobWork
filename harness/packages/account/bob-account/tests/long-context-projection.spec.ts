import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { describe, expect, it } from 'vitest'
import { longContextProjection } from '../src/long-context-projection.ts'
import type { LongContextState } from '../src/long-context-projection.ts'

const event = (type: string, data: object, extra: object = {}): SessionEvent => ({ type, seq: 0, time: 0, data, ...extra }) as SessionEvent
const start = (turn: number) => event('turn/start', { turn })
const context = (inputLimit?: number) => event('request/context', { provider: 'bob-gpt', model: 'gpt-6-sol', ...inputLimit === undefined ? {} : { inputLimit } })
const answer = (inputTokens: number, cacheReadTokens = 0) =>
  event('assistant/message', { turn: 1, step: 1, stream: [], usage: { inputTokens, outputTokens: 1, cacheReadTokens } }, { surfaceOp: 'append' })
const fold = (events: readonly SessionEvent[], from: LongContextState = longContextProjection.init()): LongContextState =>
  events.reduce((state, item) => longContextProjection.apply(state, item), from)

describe('longContextProjection', () => {
  it('counts cached input and keeps the longest request of a turn', () => {
    const state = fold([
      start(1), context(1000), answer(100, 1500), answer(100, 2000), answer(500, 700), start(2), answer(100, 900), start(3), answer(1001),
    ])
    expect(state.overruns).toEqual([{ turn: 1, tokens: 2100, limit: 1000 }, { turn: 3, tokens: 1001, limit: 1000 }])
  })

  it('records nothing for a conversation whose requests have no limit', () => {
    expect(fold([start(1), context(), answer(9000), start(2), context(1000), context(), answer(9000)]).overruns).toEqual([])
  })

  it('counts the request that wrote a summary', () => {
    const summary = event('compaction/summary', { usage: { inputTokens: 1200, outputTokens: 1 } })
    expect(fold([start(4), context(1000), summary]).overruns).toEqual([{ turn: 4, tokens: 1200, limit: 1000 }])
  })

  it('counts the summary written right after long context was closed, once its model has a limit', () => {
    const summary = (model: string) => event('compaction/summary', { provider: 'bob-gpt', model, usage: { inputTokens: 1200, outputTokens: 1 } })
    expect(fold([start(4), context(), summary('gpt-6-sol'), context(1000)]).overruns).toEqual([{ turn: 4, tokens: 1200, limit: 1000 }])
    expect(fold([start(4), context(), summary('gpt-6-sol'), context(2000)]).overruns).toEqual([])
    // Another model wrote the summary at its own price, or the summary belongs to an earlier turn.
    expect(fold([start(4), context(), summary('claude-opus-5-6'), context(1000)]).overruns).toEqual([])
    expect(fold([start(4), context(), summary('gpt-6-sol'), start(5), context(1000)]).overruns).toEqual([])
  })

  it('keeps the latest twenty turns', () => {
    const { overruns } = fold([context(1000), ...Array.from({ length: 25 }, (_, turn) => [start(turn), answer(2000)]).flat()])
    expect(overruns.map(overrun => overrun.turn)).toEqual(Array.from({ length: 20 }, (_, index) => index + 5))
  })

  it('knows whether messages were replaced since the last answer', () => {
    const replaced = event('user/message', {}, { surfaceOp: { op: 'replace', startSeq: 0, endSeq: 1 } })
    expect(fold([answer(1)]).replaced).toBe(false)
    expect(fold([answer(1), replaced]).replaced).toBe(true)
    expect(fold([answer(1), replaced, event('user/message', {}, { surfaceOp: 'append' })]).replaced).toBe(true)
    expect(fold([answer(1), replaced, answer(1)]).replaced).toBe(false)
  })

  it('gives clients the choice and the overruns, the same object while both stay', () => {
    const open = fold([event('bob-account/long-context', { enabled: true })])
    const { view } = longContextProjection.wire
    expect(view(open)).toEqual({ enabled: true, overruns: [] })
    expect(view(fold([start(1), context(1000)], open))).toBe(view(open))
    expect(longContextProjection.apply(open, event('bob-account/long-context', { enabled: true }))).toBe(open)
    expect(longContextProjection.apply(open, event('todo/upsert', {}))).toBe(open)
  })

  it('continues from a stored state as from the whole log', () => {
    const events = [start(1), context(1000), answer(2000), event('bob-account/long-context', { enabled: true }), start(2), answer(3000)]
    for (let cut = 0; cut <= events.length; cut++) {
      const stored = longContextProjection.stateSchema.parse(JSON.parse(JSON.stringify(fold(events.slice(0, cut)))))
      expect(fold(events.slice(cut), stored)).toEqual(fold(events))
    }
  })
})
