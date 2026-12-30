import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { TeamTaskId, TeamTaskView } from '@deepseek-ai/dsh-agent-team/types'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { buildReworkPrompt, extractAcceptanceRecord, selectReworkTargets } from '../src/acceptance-loop.ts'
import type { SwarmMemberRecord } from '../src/types.ts'

const MEMBERS: SwarmMemberRecord[] = [
  {
    slug: 'copywriter',
    displayName: '文案',
    color: '#f97316',
    roleSummary: '文案',
    systemPrompt: '',
    writeAccess: 'inherit',
    sessionId: brandString<SessionId>('child-copy'),
  },
  {
    slug: 'reviewer',
    displayName: '审稿',
    color: '#10b981',
    roleSummary: '审稿',
    systemPrompt: '',
    writeAccess: 'read-only',
    sessionId: brandString<SessionId>('child-rev'),
  },
]

const TASKS: TeamTaskView[] = [
  {
    id: brandString<TeamTaskId>('task-1'),
    revision: 2,
    subject: '写海报文案',
    description: '',
    status: 'completed',
    ownerId: brandString<SessionId>('child-copy'),
    ownerName: 'copywriter',
    blockedBy: [],
    writeScopes: ['deliverables/copy'],
    ready: false,
    writeScopeWarnings: [],
  },
]

describe('bob-swarm acceptance-loop', () => {
  it('parses checked acceptance results and extracts unmet/partial checks', () => {
    const skipped = extractAcceptanceRecord({ turn: 1, outcome: { kind: 'skipped', reason: 'spending-cap' } }, 0)
    expect(skipped).toBeUndefined()

    const parsed = extractAcceptanceRecord({
      turn: 3,
      outcome: {
        kind: 'checked',
        verdict: 'fail',
        summary: '缺少价格说明。',
        checks: [
          { requirement: '包含标题', result: 'met', evidence: '已有', sources: ['deliverables/copy/main.md:1'] },
          { requirement: '包含价格', result: 'unmet', evidence: '未找到', sources: ['deliverables/copy/main.md:10-20'] },
        ],
      },
    }, 0, 12345)

    expect(parsed?.verdict).toBe('fail')
    expect(parsed?.failedChecks).toHaveLength(1)
    expect(parsed?.failedChecks[0]?.requirement).toBe('包含价格')
  })

  it('routes failed checks to responsible writable member by writeScopes and builds prompt', () => {
    const record = extractAcceptanceRecord({
      turn: 2,
      outcome: {
        kind: 'checked',
        verdict: 'partial',
        summary: '文案需补齐卖点。',
        checks: [
          { requirement: '补充卖点', result: 'partial', evidence: '偏短', sources: ['deliverables/copy/main.md:5'] },
        ],
      },
    }, 0, 100)
    expect(record).toBeDefined()
    if (record === undefined) return

    const targets = selectReworkTargets(record.failedChecks, MEMBERS, TASKS, undefined, true)
    expect(targets).toEqual(['copywriter'])

    const fallback = selectReworkTargets([
      { requirement: '总体验收', result: 'unmet', evidence: '缺图', sources: ['agent report'] },
    ], MEMBERS, TASKS, undefined, true)
    expect(fallback).toEqual([])

    const prompt = buildReworkPrompt(record, 1)
    expect(prompt).toContain('第 1 轮返工')
    expect(prompt).toContain('补充卖点')
    expect(prompt).toContain('deliverables/copy/main.md:5')
  })
})
