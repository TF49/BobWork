/**
 * Delivery acceptance rework loop for Swarm rooms:
 * parses `bob-acceptance/result` events, matches unmet check sources to responsible member `writeScopes`,
 * and constructs structured rework instructions.
 * @module @deepseek-ai/dsh-bob-swarm/acceptance-loop
 */

import { z } from 'zod'
import type { TeamTaskView } from '@deepseek-ai/dsh-agent-team/types'
import { normalizeScopePath, scopesOverlap } from './write-guard.ts'
import type { SwarmAcceptanceCheckSummary, SwarmAcceptanceRecord, SwarmMemberRecord } from './types.ts'

const checkSchema = z.object({
  requirement: z.string(),
  result: z.enum(['met', 'partial', 'unmet', 'unknown']),
  evidence: z.string(),
  sources: z.array(z.string()),
})

const checkedOutcomeSchema = z.object({
  kind: z.literal('checked'),
  verdict: z.enum(['pass', 'partial', 'fail']),
  summary: z.string(),
  checks: z.array(checkSchema),
})

const acceptanceResultDataSchema = z.object({
  turn: z.number().int().nonnegative(),
  outcome: z.unknown(),
})

/**
 * Strip trailing `:line` or `:start-end` suffix from an acceptance source citation.
 * @param source - evidence path with optional line and column suffix.
 * @returns path with the trailing source location removed.
 */
export function stripSourceLineSuffix(source: string): string {
  return source.trim().replace(/:\d+(?:-\d+)?$/u, '')
}

/**
 * Safely parse a `bob-acceptance/result` event payload into a `SwarmAcceptanceRecord`.
 * Returns `undefined` when the event is malformed or represents a skipped/failed check.
 * @param eventData - committed checker payload.
 * @param currentFixRound - number of accepted rework rounds for this task.
 * @param now - timestamp in Unix milliseconds, defaulting to the current time.
 * @returns normalized checked verdict, or undefined for unrecognized or skipped results.
 */
export function extractAcceptanceRecord(
  eventData: unknown,
  currentFixRound: number,
  now = Date.now(),
): SwarmAcceptanceRecord | undefined {
  const outer = acceptanceResultDataSchema.safeParse(eventData)
  if (!outer.success) return undefined
  const outcome = checkedOutcomeSchema.safeParse(outer.data.outcome)
  if (!outcome.success) return undefined

  const failedChecks: SwarmAcceptanceCheckSummary[] = outcome.data.checks
    .filter(item => item.result === 'unmet' || item.result === 'partial')
    .map(item => ({
      requirement: item.requirement,
      result: item.result,
      evidence: item.evidence,
      sources: item.sources,
    }))

  return {
    turn: outer.data.turn,
    verdict: outcome.data.verdict,
    summary: outcome.data.summary,
    failedChecks,
    fixRound: currentFixRound,
    at: now,
  }
}

/**
 * Match failed acceptance check sources against active/completed Team tasks' `writeScopes`
 * to identify responsible writable member slugs. Returns an empty array when routing should fall back to `lead`.
 * @param failedChecks - unmet or partially met delivery requirements.
 * @param members - room roster in routing order.
 * @param tasks - current team task board and ownership scopes.
 * @param cwd - base directory for relative paths.
 * @param caseInsensitive - whether path matching ignores case.
 * @returns distinct member slugs, with an empty list delegating to the lead.
 */
export function selectReworkTargets(
  failedChecks: readonly SwarmAcceptanceCheckSummary[],
  members: readonly SwarmMemberRecord[],
  tasks: readonly TeamTaskView[],
  cwd?: string,
  caseInsensitive = process.platform === 'win32',
): string[] {
  const writableBySlug = new Map<string, SwarmMemberRecord>()
  const writableBySession = new Map<string, SwarmMemberRecord>()
  for (const member of members) {
    if (member.writeAccess === 'read-only') continue
    writableBySlug.set(member.slug, member)
    if (member.sessionId !== undefined) writableBySession.set(member.sessionId, member)
  }

  const matched: string[] = []
  const seen = new Set<string>()
  const add = (slug: string): void => {
    if (!seen.has(slug)) {
      seen.add(slug)
      matched.push(slug)
    }
  }

  for (const check of failedChecks) {
    for (const rawSource of check.sources) {
      const cleaned = stripSourceLineSuffix(rawSource)
      if (cleaned === '' || cleaned === 'agent report') continue
      const normalizedSource = normalizeScopePath(cleaned, cwd, caseInsensitive)
      if (normalizedSource === '') continue

      for (const task of tasks) {
        if (task.writeScopes.length === 0) continue
        const hit = task.writeScopes.some((rawScope) => {
          const scope = normalizeScopePath(rawScope, cwd, caseInsensitive)
          return scopesOverlap(normalizedSource, scope)
        })
        if (!hit) continue

        const byId = task.ownerId === undefined ? undefined : writableBySession.get(task.ownerId)
        const byName = task.ownerName === undefined ? undefined : writableBySlug.get(task.ownerName)
        const owner = byId ?? byName
        if (owner !== undefined) add(owner.slug)
      }
    }
  }

  return matched
}

/**
 * Build a structured Chinese rework prompt from failed acceptance checks.
 * @param record - delivery verdict and supporting evidence.
 * @param nextFixRound - one-based round to announce to the assignee.
 * @returns instructions describing outstanding checks and evidence for this round.
 */
export function buildReworkPrompt(record: SwarmAcceptanceRecord, nextFixRound: number): string {
  const lines: string[] = [
    `[验收未通过 · 第 ${String(nextFixRound)} 轮返工]`,
    `验收结论：${record.verdict === 'fail' ? '未通过' : '部分通过'}`,
    record.summary ? `总体评价：${record.summary}` : '',
    '',
    '待修复条款：',
  ]

  record.failedChecks.forEach((check, index) => {
    const label = check.result === 'unmet' ? '未满足' : '部分满足'
    lines.push(`${String(index + 1)}. [${label}] ${check.requirement}`)
    if (check.evidence !== '') lines.push(`   依据：${check.evidence}`)
    if (check.sources.length > 0) lines.push(`   来源：${check.sources.join(', ')}`)
  })

  lines.push('', '请针对以上未达标项完成修复与自检，完成后通过 swarm_post 简要汇报改动文件与验证结果。')
  return lines.filter(line => line !== '').join('\n')
}
