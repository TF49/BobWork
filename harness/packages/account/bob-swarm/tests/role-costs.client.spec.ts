import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { aggregateRoleCosts, formatSwarmMoney } from '../src/client/role-costs.ts'
import type { SwarmMemberRecord, SwarmRemovedMemberRecord } from '../src/types.ts'

describe('bob-swarm role-costs', () => {
  it('separates lead, active members, removed members, unknown subagents, and legacy records', () => {
    const members: SwarmMemberRecord[] = [
      {
        slug: 'copywriter',
        displayName: '文案',
        color: '#f97316',
        roleSummary: '',
        systemPrompt: '',
        writeAccess: 'inherit',
        sessionId: brandString<SessionId>('child-copy'),
      },
      {
        slug: 'designer',
        displayName: '美工',
        color: '#8b5cf6',
        roleSummary: '',
        systemPrompt: '',
        writeAccess: 'inherit',
        sessionId: brandString<SessionId>('child-design'),
      },
    ]
    const removedMembers: SwarmRemovedMemberRecord[] = [
      {
        slug: 'researcher',
        displayName: '调研员',
        sessionId: brandString<SessionId>('child-removed'),
        removedAt: 1000,
      },
    ]

    const summary = aggregateRoleCosts({
      currency: 'CNY',
      total: 1.07,
      estimated: true,
      requests: [
        { sessionId: 'room-root', cost: 0.25, estimated: false },
        { sessionId: 'child-copy', cost: 0.12, estimated: true },
        { sessionId: 'child-design', cost: 0.45, estimated: false },
        { sessionId: 'child-copy', cost: 0.08, estimated: false },
        { sessionId: 'child-removed', cost: 0.09, estimated: false },
        { sessionId: 'unknown-sub', cost: 0.05, estimated: false },
        { cost: 0.03, estimated: true },
      ],
    }, 'room-root', members, removedMembers)

    expect(summary.total).toBe(1.07)
    expect(summary.leadTotal).toBe(0.25)
    expect(summary.removedTotal).toBe(0.09)
    expect(summary.unknownTotal).toBe(0.08)
    expect(summary.bySlug.copywriter).toBe(0.2)
    expect(summary.bySlug.designer).toBe(0.45)
    expect(summary.removedBySlug.researcher).toBe(0.09)
    expect(formatSwarmMoney(0.2, 'CNY', true)).toBe('≈¥0.20')
    expect(formatSwarmMoney(0.0042, 'USD', false)).toBe('$0.0042')
  })
})

it('keeps retired and reused slugs separate and moves evicted sessions to unknown', () => {
  const child = brandString<SessionId>('new')
  const old = brandString<SessionId>('old')
  const ledger = { currency: 'USD' as const, total: 6, estimated: false,
    requests: [child, old, 'evicted'].map((sessionId, index) => ({ sessionId, cost: index + 1, estimated: false })) }
  const result = aggregateRoleCosts(ledger, 'root', [{
    sessionId: child, slug: 'dev', displayName: 'Dev', roleSummary: '', color: '#abc', systemPrompt: '', writeAccess: 'inherit',
  }], [{ slug: 'dev', displayName: 'Old', sessionId: old, removedAt: 1 }])
  expect(result).toMatchObject({ bySlug: { dev: 1 }, removedBySlug: { dev: 2 }, unknownTotal: 3 })
})
