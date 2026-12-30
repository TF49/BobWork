import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionEvent, SessionHeader, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import { MAX_PROJECTION_MESSAGES, swarmProjectionDefinition } from '../src/projection.ts'

const makeEvent = <T extends SessionEvent['type']>(
  seq: number,
  type: T,
  data: Extract<SessionEvent, { type: T }>['data'],
): SessionEvent => ({ seq, time: 1_700_000_000_000 + seq, type, data } as SessionEvent)

describe('bob-swarm projection advanced replay & fork isolation', () => {
  const header = { id: brandString<SessionId>('room-fork') } as SessionHeader

  it('ignores inherited parent room events when a Session is forked (inheritedEventCount)', () => {
    const events: SessionEvent[] = [
      makeEvent(0, 'bob-swarm/room-init', {
        version: 1,
        title: '父房间',
        mode: 'coordinator',
        maxFixRounds: 1,
        maxConcurrency: 2,
        leadPrompt: '父',
        members: [
          {
            slug: 'dev',
            displayName: '开发',
            color: '#2563eb',
            roleSummary: '开发',
            systemPrompt: '',
            writeAccess: 'inherit',
            sessionId: brandString<SessionId>('parent-child-1'),
            worktree: { branch: 'bob-swarm/parent/dev', path: '/tmp/wt', baseRef: 'abc' },
          },
        ],
      }),
      makeEvent(1, 'bob-swarm/wave-state', {
        version: 1,
        wave: { waveId: 'w-parent', status: 'running', kind: 'user', hops: 1, startedAt: 1, updatedAt: 2 },
      }),
      makeEvent(2, 'bob-swarm/message', {
        version: 1,
        message: {
          id: 'msg-parent',
          author: { kind: 'user' },
          mentions: [],
          disposition: 'reply',
          content: '父房间消息',
          waveId: 'w-parent',
          at: 2,
        },
      }),
    ]

    // Fork at offset 3: forked session must NOT inherit parent room membership, worktree, or wave state.
    let forked = swarmProjectionDefinition.init(header, 3 as SessionLogOffset)
    for (const event of events) {
      forked = swarmProjectionDefinition.apply(forked, event)
    }
    expect(forked.isRoom).toBe(false)
    expect(forked.members).toHaveLength(0)
    expect(forked.messages).toHaveLength(0)
    expect(forked.wave.status).toBe('idle')

    // Events emitted AFTER fork offset DO apply normally.
    forked = swarmProjectionDefinition.apply(forked, makeEvent(3, 'bob-swarm/room-init', {
      version: 1,
      title: '分叉后的新房间',
      mode: 'roundtable',
      maxFixRounds: 0,
      maxConcurrency: 2,
      leadPrompt: '新',
      members: [
        { slug: 'qa', displayName: '测试', color: '#10b981', roleSummary: '测试', systemPrompt: '', writeAccess: 'read-only' },
      ],
    }))
    expect(forked.isRoom).toBe(true)
    expect(forked.title).toBe('分叉后的新房间')
    expect(forked.members).toHaveLength(1)
    expect(forked.members[0]?.sessionId).toBeUndefined()
    expect(forked.members[0]?.worktree).toBeUndefined()
  })

  it('produces identical state for full replay, incremental replay, and checkpoint restore with duplicate events', () => {
    const events: SessionEvent[] = [
      makeEvent(0, 'bob-swarm/room-init', {
        version: 1,
        title: '一致性测试',
        mode: 'roundtable',
        maxFixRounds: 2,
        maxConcurrency: 3,
        leadPrompt: '主持',
        members: [
          { slug: 'a', displayName: '甲', color: '#111', roleSummary: '', systemPrompt: '', writeAccess: 'inherit' },
          { slug: 'b', displayName: '乙', color: '#222', roleSummary: '', systemPrompt: '', writeAccess: 'inherit' },
        ],
      }),
      makeEvent(1, 'bob-swarm/wave-state', {
        version: 1,
        wave: {
          waveId: 'w-1',
          kind: 'user',
          status: 'running',
          hops: 0,
          startedAt: 10,
          updatedAt: 10,
          targetSlugs: ['a', 'b'],
          completedSlugs: ['a'],
          activeSlugs: ['b'],
        },
      }),
      makeEvent(2, 'bob-swarm/message', {
        version: 1,
        message: {
          id: 'dup-msg',
          eventKey: 'evt-dup-1',
          author: { kind: 'user' },
          mentions: ['all'],
          disposition: 'reply',
          content: '第一条',
          waveId: 'w-1',
          at: 11,
        },
      }),
      // Duplicate message event with same eventKey
      makeEvent(3, 'bob-swarm/message', {
        version: 1,
        message: {
          id: 'dup-msg-retry',
          eventKey: 'evt-dup-1',
          author: { kind: 'user' },
          mentions: ['all'],
          disposition: 'reply',
          content: '第一条',
          waveId: 'w-1',
          at: 11,
        },
      }),
      // Push > MAX_PROJECTION_MESSAGES so timeline truncates, while wave member state stays intact
      ...Array.from({ length: MAX_PROJECTION_MESSAGES + 10 }, (_, i) =>
        makeEvent(4 + i, 'bob-swarm/message', {
          version: 1,
          message: {
            id: `flood-${String(i)}`,
            author: { kind: 'system' },
            mentions: [],
            disposition: 'reply',
            content: `spam ${String(i)}`,
            waveId: 'w-1',
            at: 20 + i,
          },
        })),
    ]

    let full = swarmProjectionDefinition.init(header, 0 as SessionLogOffset)
    for (const event of events) full = swarmProjectionDefinition.apply(full, event)

    const split = 3
    let checkpoint = swarmProjectionDefinition.init(header, 0 as SessionLogOffset)
    for (const event of events.slice(0, split)) checkpoint = swarmProjectionDefinition.apply(checkpoint, event)
    const serialized: unknown = JSON.parse(JSON.stringify(checkpoint))
    let restored = swarmProjectionDefinition.stateSchema.parse(serialized)
    for (const event of events.slice(split)) restored = swarmProjectionDefinition.apply(restored, event)

    expect(restored).toEqual(full)
    expect(full.messages).toHaveLength(MAX_PROJECTION_MESSAGES)
    // Wave member completion persists independently of truncated timeline messages!
    expect(full.wave.completedSlugs).toEqual(['a'])
    expect(full.wave.activeSlugs).toEqual(['b'])
    expect(full.messages.filter(m => m.eventKey === 'evt-dup-1')).toHaveLength(0) // evicted by window, never duplicated at insert time
    expect(checkpoint.messages.filter(m => m.eventKey === 'evt-dup-1')).toHaveLength(1)
  })
})
