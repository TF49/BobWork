/** The turn Definition: which records reach a turn's `bobAcceptance` value, and when the value changes. */
import { describe, expect, it } from 'vitest'
import type { SessionLiveEventEntry } from '@deepseek-ai/dsh-api-session-controller/client'
import { ConversationNodeAssembler } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {
  ConversationNodeContext, ConversationNodeDefinition, ConversationTimelineSnapshot, ConversationViewDefinition, ConversationViewNode,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import { acceptanceDefinition, type AcceptanceTurnData } from '../src/client/definition.ts'

interface TimelineSnapshot {
  readonly timeline: ConversationTimelineSnapshot
}

const timelineView: ConversationViewDefinition<ConversationViewNode, TimelineSnapshot> = {
  target: 'test',
  create: () => {
    let current: TimelineSnapshot = { timeline: { turnOrder: [], turns: new Map() } }
    return { empty: current, replace: ({ timeline }) => (current = { timeline }), apply: ({ timeline }) => (current = { timeline }) }
  },
}

function at(seq: number, type: string, data: unknown): Extract<SessionLiveEventEntry, { type: 'event' }> {
  return { type: 'event', event: { seq, time: seq * 1_000, type, data } as SessionEvent }
}

function assembler(entries: readonly SessionLiveEventEntry[]): ConversationNodeAssembler {
  const value = new ConversationNodeAssembler(
    { entries: (): readonly ConversationNodeDefinition[] => [acceptanceDefinition], fallbackEntry: () => undefined },
    { entries: () => [timelineView] },
  )
  value.replaceWindow(entries, false)
  value.activateTarget('test')
  return value
}

function dataOf(value: ConversationNodeAssembler, turn = 1): Readonly<AcceptanceTurnData> | undefined {
  return (value.snapshot('test') as TimelineSnapshot).timeline.turns.get(turn)?.data.get('bobAcceptance')
}

const VERDICT = { kind: 'checked', verdict: 'pass', summary: 'ok', checks: [] }

describe('acceptanceDefinition', () => {
  it('publishes nothing for a turn without a check', () => {
    expect(dataOf(assembler([at(1, 'turn/start', { turn: 1 }), at(2, 'turn/end', { turn: 1, reason: { kind: 'completed' } })]))).toBeUndefined()
  })

  it('publishes the request, then adds its outcome', () => {
    const value = assembler([
      at(1, 'turn/start', { turn: 1 }),
      at(2, 'bob-acceptance/request', { turn: 1, files: [], route: {}, system: '', messages: [], maxTokens: 1, timeoutMs: 9_000 }),
    ])
    expect(dataOf(value)).toEqual({ request: { at: 2_000, timeoutMs: 9_000 } })
    value.append(at(3, 'bob-acceptance/result', { turn: 1, outcome: VERDICT }))
    value.flush()
    expect(dataOf(value)).toEqual({ request: { at: 2_000, timeoutMs: 9_000 }, outcome: VERDICT })
  })

  it('lets a newer request replace an older outcome, and keeps each turn apart', () => {
    const value = assembler([
      at(1, 'turn/start', { turn: 1 }),
      at(2, 'bob-acceptance/result', { turn: 1, outcome: { kind: 'skipped', reason: 'spending-cap' } }),
      at(3, 'turn/start', { turn: 2 }),
      at(4, 'bob-acceptance/request', { turn: 1, timeoutMs: 5 }),
      at(5, 'bob-acceptance/result', { turn: 2, outcome: { kind: 'failed', reason: 'timeout' } }),
    ])
    expect(dataOf(value, 1)).toEqual({ request: { at: 4_000, timeoutMs: 5 } })
    expect(dataOf(value, 2)).toEqual({ outcome: { kind: 'failed', reason: 'timeout' } })
  })

  it('ignores records that do not validate', () => {
    expect(acceptanceDefinition.match(at(1, 'bob-acceptance/request', { turn: -1, timeoutMs: 5 }).event)).toBeNull()
    expect(acceptanceDefinition.match(at(1, 'bob-acceptance/result', { turn: 1, outcome: { kind: 'checked' } }).event)).toBeNull()
    expect(acceptanceDefinition.match(at(1, 'assistant/message', {}).event)).toBeNull()
    const value = assembler([
      at(1, 'turn/start', { turn: 1 }),
      at(2, 'bob-acceptance/result', { turn: 1, outcome: { kind: 'failed', reason: 'unplugged' } }),
    ])
    expect(dataOf(value)).toBeUndefined()
  })

  it('starts only from turn/start, and keeps its state for other updates', () => {
    const context: ConversationNodeContext<{ turn: number; data: AcceptanceTurnData }> = {
      key: 'k', kind: 'bobAcceptance', id: '1', matches: [], start: undefined, state: undefined, current: new Map(),
    }
    const { event } = at(1, 'bob-acceptance/result', { turn: 1, outcome: VERDICT })
    expect(() => acceptanceDefinition.start(context, { event, role: 'start', location: { kind: 'unresolved' } }, { previous: () => undefined }))
      .toThrow('bob-acceptance start requires turn/start')
    const state = { turn: 1, data: {} }
    expect(acceptanceDefinition.update({ ...context, state }, { event: at(2, 'turn/end', {}).event, role: 'update', location: { kind: 'unresolved' } }))
      .toBe(state)
  })

  it('publishes only for the turn scope, and returns the previous value while the data is unchanged', () => {
    const data: AcceptanceTurnData = { outcome: { kind: 'skipped', reason: 'spending-cap' } }
    const context: ConversationNodeContext<{ turn: number; data: AcceptanceTurnData }> = {
      key: 'k', kind: 'bobAcceptance', id: '1', matches: [], start: undefined, state: { turn: 1, data }, current: new Map(),
    }
    const build: NonNullable<typeof acceptanceDefinition.buildLocationData> = (...args) =>
      acceptanceDefinition.buildLocationData?.(...args) ?? null
    expect(build(context, 'step', null)).toBeNull()
    expect(build({ ...context, state: undefined }, 'turn', null)).toBeNull()
    const first = build(context, 'turn', null)
    expect(first).toEqual({ kind: 'turn', turn: 1, key: 'bobAcceptance', value: data })
    expect(build(context, 'turn', first)).toBe(first)
    expect(build({ ...context, state: { turn: 1, data: { ...data } } }, 'turn', first)).not.toBe(first)
  })
})
