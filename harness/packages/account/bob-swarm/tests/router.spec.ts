import { describe, expect, it } from 'vitest'
import { buildLeadPromptSection, buildMemberPromptSection, parseMentions, WaveGuard } from '../src/router.ts'
import type { BobSwarmProjection, SwarmMemberRecord } from '../src/types.ts'

const MEMBERS: SwarmMemberRecord[] = [
  { slug: 'copywriter', displayName: '文案策划', color: '#f97316', roleSummary: '负责文案', systemPrompt: '简洁', writeAccess: 'inherit', skills: ['wenan'] },
  { slug: 'designer', displayName: '视觉美工', color: '#8b5cf6', roleSummary: '负责海报', systemPrompt: '出图', writeAccess: 'inherit' },
  { slug: 'reviewer', displayName: '质检审稿', color: '#10b981', roleSummary: '负责审核', systemPrompt: '挑刺', writeAccess: 'read-only' },
]

describe('bob-swarm router', () => {
  it('parses @slug, @displayName, @all and ignores emails', () => {
    const res1 = parseMentions('请 @copywriter 和 @视觉美工 处理，联系 foo@copywriter.com', MEMBERS)
    expect(res1.mentions).toEqual(['copywriter', 'designer'])
    expect(res1.isAll).toBe(false)

    const res2 = parseMentions('@全体成员 同步一下进度', MEMBERS)
    expect(res2.isAll).toBe(true)

    const res3 = parseMentions('@文案策划 @copywriter 重复点名去重', MEMBERS)
    expect(res3.mentions).toEqual(['copywriter'])
  })

  it('enforces WaveGuard max hops and per-member turn caps', () => {
    const guard = new WaveGuard(2, 2)
    guard.startWave('wave-1')

    expect(guard.tryConsume('copywriter', true)).toEqual({ allowed: true, hops: 1 })
    expect(guard.tryConsume('designer', true)).toEqual({ allowed: true, hops: 2 })
    // Relay hop cap reached
    expect(guard.tryConsume('reviewer', true).allowed).toBe(false)
    // Non-relay post still allowed until per-member turn cap
    expect(guard.tryConsume('copywriter', false).allowed).toBe(true)
    expect(guard.tryConsume('copywriter', false).allowed).toBe(false)
  })

  it('generates lead and member system prompt sections', () => {
    const room: BobSwarmProjection = {
      isRoom: true,
      inheritedEventCount: 0,
      title: '发布群',
      mode: 'coordinator',
      maxFixRounds: 1,
      maxConcurrency: 4,
      leadPrompt: '先拆解任务',
      members: MEMBERS,
      removedMembers: [],
      messages: [],
      wave: { waveId: '', status: 'idle', hops: 0, startedAt: 0, updatedAt: 0 },
      taskFixRounds: 0,
      processedAcceptanceKeys: [],
    }
    const leadText = buildLeadPromptSection(room)
    expect(leadText).toContain('@copywriter')
    expect(leadText).toContain('team_task_create')

    const reviewerText = buildMemberPromptSection(room, MEMBERS[2]!)
    expect(reviewerText).toContain('只读角色')
    expect(reviewerText).toContain('swarm_pass')
  })
})
