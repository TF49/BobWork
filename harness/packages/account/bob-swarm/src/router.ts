/**
 * Pure routing logic, @mention parsing, loop-prevention wave guard, and role prompt builders.
 * @module @deepseek-ai/dsh-bob-swarm/router
 */

import type { BobSwarmProjection, SwarmMemberRecord } from './types.ts'

/** Default hard limit on agent-to-agent hops inside a single user wave. */
export const DEFAULT_MAX_HOPS_PER_WAVE = 6
/** Default hard limit on turns one member may take inside a single user wave. */
export const DEFAULT_MAX_TURNS_PER_MEMBER = 3

const ALL_MENTIONS = new Set(['all', '全体', '全体成员', 'everyone'])

/** Parsed result of extracting @mentions from a room message. */
export interface ParsedMentions {
  /** Matched member slugs in order of first appearance (deduplicated). */
  readonly mentions: readonly string[]
  /** True when the message explicitly addresses `@all` / `@全体成员`. */
  readonly isAll: boolean
  /** Original message text with leading/trailing whitespace trimmed. */
  readonly cleanText: string
}

/**
 * Parse `@slug`, `@displayName`, and `@all`/`@全体成员` mentions from user or agent text.
 * Email-like tokens (`foo@bar.com`) are ignored.
 * @param text - raw message text.
 * @param members - room member roster.
 * @returns matched unique slugs, whether all members were mentioned, and trimmed text.
 */
export function parseMentions(text: string, members: readonly SwarmMemberRecord[]): ParsedMentions {
  const cleanText = text.trim()
  const mentions: string[] = []
  const seen = new Set<string>()
  let isAll = false

  const bySlug = new Map<string, SwarmMemberRecord>()
  const byDisplay = new Map<string, SwarmMemberRecord>()
  for (const member of members) {
    bySlug.set(member.slug.toLowerCase(), member)
    byDisplay.set(member.displayName.toLowerCase(), member)
  }

  // Require start-of-string or non-identifier char before '@' so emails like a@b.com do not match.
  const pattern = /(?:^|[^\p{L}\p{N}_.-])@([^\s@,，。！!？?：:;；/\\()\[\]{}<>"'`]+)/gu
  for (const match of cleanText.matchAll(pattern)) {
    const token = match[1]?.trim()
    if (!token) continue
    const lower = token.toLowerCase()
    if (ALL_MENTIONS.has(lower)) {
      isAll = true
      continue
    }
    const target = bySlug.get(lower) ?? byDisplay.get(lower)
    if (target !== undefined && !seen.has(target.slug)) {
      seen.add(target.slug)
      mentions.push(target.slug)
    }
  }

  return { mentions, isAll, cleanText }
}

/** Per-wave hop and per-member turn limiter that prevents multi-agent ping-pong loops. */
export class WaveGuard {
  private waveId = ''
  private hops = 0
  private readonly memberTurns = new Map<string, number>()

  constructor(
    private readonly maxHopsPerWave = DEFAULT_MAX_HOPS_PER_WAVE,
    private readonly maxTurnsPerMember = DEFAULT_MAX_TURNS_PER_MEMBER,
  ) {}

  /**
   * Start a fresh wave, resetting hop and member turn counters.
   * @param waveId - identity of the wave owning this operation.
   * @param hops - relay count to restore, defaulting to zero.
   */
  startWave(waveId: string, hops = 0): void {
    this.waveId = waveId
    this.hops = hops
    this.memberTurns.clear()
  }

  /**
   * Current wave identifier.
   * @returns active guard identity, empty before the first wave.
   */
  currentWaveId(): string {
    return this.waveId
  }

  /**
   * Current hop count in the active wave.
   * @returns number of admitted relays since the guard was reset.
   */
  currentHops(): number {
    return this.hops
  }

  /**
   * Number of turns taken by one member in the active wave.
   * @param slug - member identifier within the room.
   * @returns number of admitted posts by this member in the current wave.
   */
  turnsOf(slug: string): number {
    return this.memberTurns.get(slug) ?? 0
  }

  /**
   * Check and consume one hop for `fromSlug`.
   * @param fromSlug - sender slug (`lead` or member slug).
   * @param isRelay - true when triggering another agent hop (counts toward `maxHopsPerWave`).
   * @returns whether the action is allowed and a human-readable reason if blocked.
   */
  tryConsume(
    fromSlug: string,
    isRelay: boolean,
  ): { readonly allowed: true; readonly hops: number } | { readonly allowed: false; readonly reason: string } {
    const turns = this.memberTurns.get(fromSlug) ?? 0
    if (turns >= this.maxTurnsPerMember) {
      return {
        allowed: false,
        reason: `成员 @${fromSlug} 在当前波次已达发言上限（${String(this.maxTurnsPerMember)} 轮），请由队长汇总收敛。`,
      }
    }
    if (isRelay && this.hops >= this.maxHopsPerWave) {
      return {
        allowed: false,
        reason: `当前波次成员协作跳数已达上限（${String(this.maxHopsPerWave)} 次），已阻止继续互相转发以防死循环。`,
      }
    }
    this.memberTurns.set(fromSlug, turns + 1)
    if (isRelay) this.hops += 1
    return { allowed: true, hops: this.hops }
  }
}

/**
 * Build the room coordinator (lead) system prompt section listing every member role.
 * @param room - current room settings and membership.
 * @returns team coordination instructions for the root model.
 */
export function buildLeadPromptSection(room: BobSwarmProjection): string {
  const roster = room.members.map((m) => {
    const access = m.writeAccess === 'read-only' ? '只读评审' : '可读写工作区'
    const skills = m.skills && m.skills.length > 0 ? `；推荐技能: ${m.skills.join(', ')}` : ''
    const route = m.modelRoute ? `；独立模型: ${m.modelRoute.provider}:${m.modelRoute.model}` : ''
    return `- @${m.slug}（${m.displayName}，${access}${skills}${route}）：${m.roleSummary}`
  }).join('\n')

  const modeHint = room.mode === 'roundtable'
    ? '当前群聊为「圆桌讨论」模式：鼓励每位评委从各自视角独立发表观点或调用 swarm_pass 略过，你最后汇总共识、分歧与行动建议。'
    : '当前群聊为「队长统筹」模式：先拆解目标，用 team_task_create 为各任务声明互不重叠的 write_scopes 与 blockedBy 依赖，再使用 subagent / send_message 并行派活，等成员完成后统一核验交付。'

  return [
    `## Bob Work 智能体群聊「${room.title}」`,
    modeHint,
    room.leadPrompt ? `\n队长职责：\n${room.leadPrompt}` : '',
    '\n### 群成员花名册',
    roster || '- （暂无成员）',
    '\n### 协作纪律',
    '- 可调用 `swarm_post` 向群聊时间线发布简明进度或汇总结论。',
    '- 如果某个并行子任务没有需要你立即重做的阻塞，不要反复空转询问；直接收敛并向用户汇报真实结果。',
  ].filter(Boolean).join('\n')
}

/**
 * Build the role-specific system prompt section for one spawned Swarm member.
 * @param room - current room settings and membership.
 * @param member - role and any existing child or worktree binding.
 * @returns role instructions and handoff rules for this child.
 */
export function buildMemberPromptSection(room: BobSwarmProjection, member: SwarmMemberRecord): string {
  const accessRule = member.writeAccess === 'read-only'
    ? '你是【只读角色】，不要修改、新建或删除工作区文件；仅做阅读、检索、分析与评审。'
    : '你可以在分配给你的任务范围内读写工作区文件，避免改动其他成员声明的 write_scopes。'
  const skillsRule = member.skills && member.skills.length > 0
    ? `优先参考并运用以下技能：${member.skills.join('、')}。`
    : ''

  return [
    `## 你在智能体群聊「${room.title}」中的身份`,
    `- 角色名称：${member.displayName}（@${member.slug}）`,
    `- 职责范围：${member.roleSummary}`,
    `- 权限要求：${accessRule}`,
    skillsRule ? `- 推荐技能：${skillsRule}` : '',
    member.systemPrompt ? `\n### 角色准则\n${member.systemPrompt}` : '',
    '\n### 群聊发言规范',
    '- **静默跳过（Pass）**：如果当前消息不在你的职责范围内、或前面队友已经完整覆盖且你没有实质补充，请调用 `swarm_pass(reason)` 静默略过，不要回复“收到/好的/没问题”。',
    '- **群内同步**：完成工作或有关键进展时，调用 `swarm_post` 发布简明结论（附文件路径、验证结果或遗留风险）。',
    '- 如需交接给其他成员，可在 `swarm_post` 的 `mentions` 中列出对方 slug（系统有跳数保护，禁止无效互相客套）。',
  ].filter(Boolean).join('\n')
}
