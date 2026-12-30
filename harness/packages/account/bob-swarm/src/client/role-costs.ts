/**
 * Client-safe helpers that split `bob-usage`'s `BobTaskCost` by `sessionId` into lead,
 * active member slugs, removed members, and unattributed/legacy request totals.
 * @module @deepseek-ai/dsh-bob-swarm/client/role-costs
 */

import type { SwarmMemberRecord, SwarmRemovedMemberRecord } from '../types.ts'

/** Minimal subset of `bob-usage`'s `BobTaskRequest` consumed by the Swarm panel. */
export interface SwarmCostRequest {
  readonly sessionId?: string
  readonly cost?: number
  readonly estimated: boolean
}

/** Minimal subset of `bob-usage`'s `BobTaskCost` consumed by the Swarm panel. */
export interface SwarmTaskCostSnapshot {
  readonly currency: 'CNY' | 'USD'
  readonly requests: readonly SwarmCostRequest[]
  readonly total: number
  readonly estimated: boolean
}

/** Aggregated cost breakdown for a Swarm room. */
export interface SwarmRoleCostSummary {
  readonly currency: 'CNY' | 'USD'
  readonly total: number
  readonly estimated: boolean
  /** Requests explicitly issued by the room root (`lead`) Session. */
  readonly leadTotal: number
  /** Requests issued by members that have since been removed from the room roster. */
  readonly removedTotal: number
  /** Requests from unknown subagents or legacy records lacking `sessionId`. */
  readonly unknownTotal: number
  /** Active member spend keyed by slug. */
  readonly bySlug: Readonly<Record<string, number>>
  /** Removed member spend keyed by slug. */
  readonly removedBySlug: Readonly<Record<string, number>>
}

/**
 * Format one amount cleanly matching `bob-usage` conventions.
 * @param amount - cost in the supplied currency.
 * @param currency - ledger currency used for the symbol.
 * @param estimated - whether to mark the displayed amount as an estimate.
 * @returns currency text with an optional estimate marker.
 */
export function formatSwarmMoney(amount: number, currency: 'CNY' | 'USD', estimated = false): string {
  const symbol = currency === 'CNY' ? '¥' : '$'
  const digits = amount > 0 && amount < 0.01 ? 4 : 2
  return `${estimated ? '≈' : ''}${symbol}${amount.toFixed(digits)}`
}

function roundCost(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000
}

/**
 * Aggregate a room's task cost into root `lead` spend, active member spend,
 * removed member spend, and unattributed/legacy request spend.
 * @param cost - task ledger snapshot with request-level Session ids.
 * @param rootSessionId - root Session owning the wave and its subagents.
 * @param members - room roster in routing order.
 * @param removedMembers - historical child identities retained for attribution.
 * @returns cost totals by participant including historical and unattributed requests.
 */
export function aggregateRoleCosts(
  cost: SwarmTaskCostSnapshot,
  rootSessionId: string,
  members: readonly SwarmMemberRecord[],
  removedMembers: readonly SwarmRemovedMemberRecord[] = [],
): SwarmRoleCostSummary {
  const slugBySession = new Map<string, string>()
  for (const member of members) {
    if (member.sessionId !== undefined) slugBySession.set(member.sessionId, member.slug)
  }
  const removedSlugBySession = new Map<string, string>()
  for (const removed of removedMembers) {
    removedSlugBySession.set(removed.sessionId, removed.slug)
  }

  let leadTotal = 0
  let removedTotal = 0
  let unknownTotal = 0
  const bySlug: Record<string, number> = {}
  const removedBySlug: Record<string, number> = {}

  for (const request of cost.requests) {
    if (request.cost === undefined || request.cost <= 0) continue
    if (request.sessionId === rootSessionId) {
      leadTotal += request.cost
      continue
    }
    if (request.sessionId === undefined || request.sessionId === '') {
      unknownTotal += request.cost
      continue
    }
    const slug = slugBySession.get(request.sessionId)
    if (slug !== undefined) {
      bySlug[slug] = (bySlug[slug] ?? 0) + request.cost
      continue
    }
    const removedSlug = removedSlugBySession.get(request.sessionId)
    if (removedSlug !== undefined) {
      removedTotal += request.cost
      removedBySlug[removedSlug] = (removedBySlug[removedSlug] ?? 0) + request.cost
      continue
    }
    unknownTotal += request.cost
  }

  const normalizedBySlug: Record<string, number> = {}
  for (const [slug, value] of Object.entries(bySlug)) {
    normalizedBySlug[slug] = roundCost(value)
  }
  const normalizedRemovedBySlug: Record<string, number> = {}
  for (const [slug, value] of Object.entries(removedBySlug)) {
    normalizedRemovedBySlug[slug] = roundCost(value)
  }

  return {
    currency: cost.currency,
    total: roundCost(cost.total),
    estimated: cost.estimated,
    leadTotal: roundCost(leadTotal),
    removedTotal: roundCost(removedTotal),
    unknownTotal: roundCost(unknownTotal),
    bySlug: normalizedBySlug,
    removedBySlug: normalizedRemovedBySlug,
  }
}
