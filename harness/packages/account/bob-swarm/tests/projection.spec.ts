import { Context } from '@deepseek-ai/cordis'
import { MemorySessionDataService, restoreCheckpoint } from '@deepseek-ai/dsh-agent-loop-testkit'
import { buildSessionHeader, SessionLogOffset } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionEvent, SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import { MAX_PROJECTION_MESSAGES, swarmProjectionDefinition } from '../src/projection.ts'

const makeEvent = <T extends SessionEvent['type']>(
  seq: number,
  type: T,
  data: Extract<SessionEvent, { type: T }>['data'],
): SessionEvent => ({ seq, time: 1_700_000_000_000 + seq, type, data } as SessionEvent)

describe('bob-swarm projection', () => {
  const header = { id: brandString<SessionId>('room-1') } as SessionHeader

  it('replays room-init, member-upsert, member-remove, message, and wave-state', () => {
    let state = swarmProjectionDefinition.init(header, 0 as SessionLogOffset)
    expect(state.isRoom).toBe(false)

    state = swarmProjectionDefinition.apply(state, makeEvent(1, 'bob-swarm/room-init', {
      version: 1,
      templateId: 'marketing-creative',
      title: '新品发布群',
      mode: 'coordinator',
      maxFixRounds: 1,
      maxConcurrency: 3,
      leadPrompt: '协调发布',
      members: [
        { slug: 'copywriter', displayName: '文案', color: '#f97316', roleSummary: '写文案', systemPrompt: '', writeAccess: 'inherit' },
      ],
    }))
    expect(state.isRoom).toBe(true)
    expect(state.members.length).toBe(1)

    state = swarmProjectionDefinition.apply(state, makeEvent(2, 'bob-swarm/member-upsert', {
      version: 1,
      member: {
        slug: 'copywriter',
        displayName: '文案',
        color: '#f97316',
        roleSummary: '写文案',
        systemPrompt: '',
        writeAccess: 'inherit',
        sessionId: brandString<SessionId>('child-copy'),
      },
    }))
    expect(state.members[0]?.sessionId).toBe('child-copy')

    state = swarmProjectionDefinition.apply(state, makeEvent(3, 'bob-swarm/wave-state', {
      version: 1,
      wave: { waveId: 'wave-1', status: 'running', hops: 1, startedAt: 1, updatedAt: 2 },
    }))
    expect(state.wave.status).toBe('running')

    state = swarmProjectionDefinition.apply(state, makeEvent(4, 'bob-swarm/message', {
      version: 1,
      message: {
        id: 'm1',
        author: { kind: 'member', slug: 'copywriter', displayName: '文案', sessionId: brandString<SessionId>('child-copy') },
        mentions: [],
        disposition: 'pass',
        content: '无需介入',
        waveId: 'wave-1',
        at: 3,
      },
    }))
    expect(state.messages.length).toBe(1)
    expect(state.messages[0]?.disposition).toBe('pass')

    state = swarmProjectionDefinition.apply(state, makeEvent(5, 'bob-swarm/acceptance', {
      version: 1,
      acceptance: {
        turn: 2,
        verdict: 'partial',
        summary: '需要补齐价格。',
        failedChecks: [{ requirement: '价格说明', result: 'unmet', evidence: '缺失', sources: ['deliverables/copy.md:10'] }],
        fixRound: 1,
        at: 4,
      },
    }))
    expect(state.lastAcceptance?.verdict).toBe('partial')
    expect(state.lastAcceptance?.fixRound).toBe(1)

    state = swarmProjectionDefinition.apply(state, makeEvent(6, 'bob-swarm/member-remove', {
      version: 1,
      slug: 'copywriter',
    }))
    expect(state.members.length).toBe(0)
  })

  it('caps retained messages and records failure on corrupt payload without throwing', () => {
    let state = swarmProjectionDefinition.init(header, 0 as SessionLogOffset)
    for (let i = 0; i < MAX_PROJECTION_MESSAGES + 15; i += 1) {
      state = swarmProjectionDefinition.apply(state, makeEvent(i, 'bob-swarm/message', {
        version: 1,
        message: {
          id: `m-${String(i)}`,
          author: { kind: 'user' },
          mentions: [],
          disposition: 'reply',
          content: `msg ${String(i)}`,
          waveId: 'w1',
          at: i,
        },
      }))
    }
    expect(state.messages.length).toBe(MAX_PROJECTION_MESSAGES)
    expect(state.messages[0]?.id).toBe('m-15')

    const brokenEvent = makeEvent(999, 'bob-swarm/message', {
      version: 1, message: state.messages[0]!,
    })
    Object.assign(brokenEvent, { type: 'bob-swarm/room-init', data: { bad: true } })
    const broken = swarmProjectionDefinition.apply(state, brokenEvent)
    expect(broken.failure).toContain('bob-swarm/room-init')
  })
})


it('rebuilds a v1 checkpoint and replays a v2 suffix with fork and retention limits', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(SessionStore)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.sessionProjections.register(swarmProjectionDefinition)
    const header = buildSessionHeader(brandString<SessionId>('checkpoint'))
    const events = [makeEvent(0, 'bob-swarm/room-init', {
      version: 1, title: 'QA', mode: 'coordinator', maxFixRounds: 1, maxConcurrency: 3, leadPrompt: '', members: [],
    })]
    const log = { header, events, inheritedEventCount: SessionLogOffset(0), eventState: 'detached' as const }
    const rows = restoreCheckpoint(ctx, {}, log).checkpoint
    const row = rows.bobSwarm!
    expect(row.ver).toBe(2)
    for (let i = 0; i < 102; i++) {
      events.push(makeEvent(events.length, 'bob-swarm/member-upsert', {
        version: 1, member: { slug: 'dev', displayName: 'Dev', color: '#abc', roleSummary: '', systemPrompt: '',
          writeAccess: 'inherit', sessionId: brandString<SessionId>(`dev-${String(i)}`) },
      }))
      events.push(makeEvent(events.length, 'bob-swarm/acceptance', {
        version: 1, acceptance: { turn: i, verdict: 'pass', failedChecks: [], summary: '', at: i,
          fixRound: 0, sourceEventKey: String(i) },
      }))
    }
    const full = restoreCheckpoint(ctx, {}, log).snapshot.values.bobSwarm
    expect(full?.removedMembers).toHaveLength(100)
    expect(full?.removedMembers[0]?.sessionId).toBe('dev-1')
    expect(full?.processedAcceptanceKeys).toHaveLength(100)
    expect(full?.processedAcceptanceKeys[0]).toBe('2')
    expect(restoreCheckpoint(ctx, rows, log).snapshot.values.bobSwarm).toEqual(full)
    expect(restoreCheckpoint(ctx, { bobSwarm: { ...row, ver: 1, val: {} } }, log).snapshot.values.bobSwarm).toEqual(full)
    const fork = restoreCheckpoint(ctx, {}, {
      ...log, header: { ...header, isSeeded: true }, inheritedEventCount: SessionLogOffset(events.length),
    })
    expect(fork.snapshot.values.bobSwarm?.isRoom).toBe(false)
  } finally {
    await ctx.fiber.dispose()
  }
})
