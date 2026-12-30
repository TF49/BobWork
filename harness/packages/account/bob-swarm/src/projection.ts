/**
 * Incremental Session projection for Bob Work Swarm Rooms (`bobSwarm`).
 * Respects `inheritedEventCount` on Session forks, deduplicates replayed events,
 * and tracks per-wave member states independently of the bounded timeline window.
 * @module @deepseek-ai/dsh-bob-swarm/projection
 */

import { z } from 'zod'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionEvent, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type { TeamTaskId } from '@deepseek-ai/dsh-agent-team/types'
import {
  EMPTY_WAVE,
  emptySwarmState,
  type BobSwarmProjection,
  type SwarmAcceptanceCheckSummary,
  type SwarmAcceptanceRecord,
  type SwarmMemberRecord,
  type SwarmMessageAuthor,
  type SwarmRemovedMemberRecord,
  type SwarmRoomMessage,
  type SwarmWaveState,
} from './types.ts'
export { EMPTY_WAVE, emptySwarmState }
import { roleSpecSchema } from './templates.ts'

/** Maximum room timeline messages retained inside the live projection. */
export const MAX_PROJECTION_MESSAGES = 200
/** Maximum processed acceptance source keys retained for replay idempotency. */
export const MAX_PROCESSED_ACCEPTANCE_KEYS = 100
/** Maximum removed member session records retained for cost attribution. */
export const MAX_REMOVED_MEMBERS = 100

const sessionIdSchema = z.string().min(1).transform(v => brandString<SessionId>(v))
const teamTaskIdSchema = z.string().min(1).transform(v => brandString<TeamTaskId>(v))

const memberWorktreeSchema = z.object({
  branch: z.string().min(1),
  path: z.string().min(1),
  baseRef: z.string().min(1),
  repoRoot: z.string().min(1).exactOptional(),
  roomId: z.string().min(1).exactOptional(),
  slug: z.string().min(1).exactOptional(),
  status: z.enum(['active', 'merged', 'discarded']).exactOptional(),
  lastMergedTree: z.string().min(1).exactOptional(),
  createdAt: z.number().exactOptional(),
  updatedAt: z.number().exactOptional(),
}).strict()

const memberRecordSchema = roleSpecSchema.extend({
  sessionId: sessionIdSchema.exactOptional(),
  agentName: z.string().min(1).exactOptional(),
  worktree: memberWorktreeSchema.exactOptional(),
}) satisfies z.ZodType<SwarmMemberRecord>

const removedMemberSchema = z.object({
  slug: z.string().min(1),
  displayName: z.string().min(1),
  sessionId: sessionIdSchema,
  removedAt: z.number(),
}).strict() as z.ZodType<SwarmRemovedMemberRecord>

const authorSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('user') }).strict(),
  z.object({ kind: z.literal('lead') }).strict(),
  z.object({
    kind: z.literal('member'),
    slug: z.string().min(1),
    displayName: z.string().min(1),
    sessionId: sessionIdSchema,
  }).strict(),
  z.object({ kind: z.literal('system') }).strict(),
]) as z.ZodType<SwarmMessageAuthor>

const messageSchema = z.object({
  id: z.string().min(1),
  eventKey: z.string().min(1).exactOptional(),
  author: authorSchema,
  mentions: z.array(z.string()),
  disposition: z.enum(['reply', 'pass', 'handoff', 'acceptance']),
  content: z.string(),
  taskId: teamTaskIdSchema.exactOptional(),
  waveId: z.string(),
  at: z.number(),
}).strict() as z.ZodType<SwarmRoomMessage>

const waveSchema = z.object({
  waveId: z.string(),
  status: z.enum(['idle', 'planning', 'running', 'needs_user', 'reviewing', 'fixing', 'completed', 'aborted', 'failed']),
  kind: z.enum(['user', 'rework-auto', 'rework-manual', 'relay']).exactOptional(),
  hops: z.number().int().nonnegative(),
  startedAt: z.number(),
  updatedAt: z.number(),
  summary: z.string().exactOptional(),
  error: z.string().exactOptional(),
  taskWaveId: z.string().exactOptional(),
  targetSlugs: z.array(z.string()).exactOptional(),
  queuedSlugs: z.array(z.string()).exactOptional(),
  activeSlugs: z.array(z.string()).exactOptional(),
  completedSlugs: z.array(z.string()).exactOptional(),
  failedSlugs: z.array(z.string()).exactOptional(),
  skippedSlugs: z.array(z.string()).exactOptional(),
}).strict() as z.ZodType<SwarmWaveState>

const acceptanceCheckSchema = z.object({
  requirement: z.string(),
  result: z.enum(['met', 'partial', 'unmet', 'unknown']),
  evidence: z.string(),
  sources: z.array(z.string()),
}).strict() as z.ZodType<SwarmAcceptanceCheckSummary>

const acceptanceRecordSchema = z.object({
  phase: z.enum(['waiting', 'pending', 'failed', 'accepted', 'completed']).exactOptional(),
  turn: z.number().int().nonnegative(),
  verdict: z.enum(['pass', 'partial', 'fail']),
  summary: z.string(),
  failedChecks: z.array(acceptanceCheckSchema),
  fixRound: z.number().int().nonnegative(),
  at: z.number(),
  sourceEventKey: z.string().min(1).exactOptional(),
  taskWaveId: z.string().exactOptional(),
  source: z.enum(['auto', 'manual']).exactOptional(),
  skippedReason: z.string().exactOptional(),
  reworkTargets: z.array(z.string()).exactOptional(),
}).strict() as z.ZodType<SwarmAcceptanceRecord>

const acceptanceEventSchema = z.object({
  version: z.literal(1),
  acceptance: acceptanceRecordSchema,
}).strict()

const roomInitEventSchema = z.object({
  version: z.literal(1),
  templateId: z.string().optional(),
  title: z.string(),
  mode: z.enum(['coordinator', 'roundtable']),
  isolation: z.enum(['shared', 'worktree']).optional(),
  maxFixRounds: z.number().int().min(0).max(5),
  maxConcurrency: z.number().int().min(1).max(16),
  leadPrompt: z.string(),
  members: z.array(memberRecordSchema),
}).strict()

const memberUpsertEventSchema = z.object({
  version: z.literal(1),
  member: memberRecordSchema,
}).strict()

const memberRemoveEventSchema = z.object({
  version: z.literal(1),
  slug: z.string().min(1),
}).strict()

const messageEventSchema = z.object({
  version: z.literal(1),
  message: messageSchema,
}).strict()

const waveStateEventSchema = z.object({
  version: z.literal(1),
  wave: waveSchema,
}).strict()

const bobSwarmProjectionSchema = z.object({
  isRoom: z.boolean(),
  inheritedEventCount: z.number().int().nonnegative(),
  templateId: z.string().exactOptional(),
  title: z.string(),
  mode: z.enum(['coordinator', 'roundtable']),
  isolation: z.enum(['shared', 'worktree']).exactOptional(),
  maxFixRounds: z.number().int().min(0).max(5),
  maxConcurrency: z.number().int().min(1).max(16),
  leadPrompt: z.string(),
  members: z.array(memberRecordSchema),
  removedMembers: z.array(removedMemberSchema),
  messages: z.array(messageSchema),
  wave: waveSchema,
  lastUserWaveId: z.string().exactOptional(),
  openDeliveryTurn: z.number().int().nonnegative().exactOptional(),
  lastUserTurn: z.number().int().nonnegative().exactOptional(),
  taskFixRounds: z.number().int().nonnegative(),
  processedAcceptanceKeys: z.array(z.string()),
  lastAcceptance: acceptanceRecordSchema.exactOptional(),
  failure: z.string().exactOptional(),
}).strict() as z.ZodType<BobSwarmProjection>

function upsertMemberList(members: readonly SwarmMemberRecord[], next: SwarmMemberRecord): SwarmMemberRecord[] {
  const index = members.findIndex(item => item.slug === next.slug)
  if (index < 0) return [...members, next]
  return members.map((item, i) => (i === index ? next : item))
}

function appendBoundedMessage(messages: readonly SwarmRoomMessage[], next: SwarmRoomMessage): SwarmRoomMessage[] {
  if (messages.some(item => item.id === next.id || (next.eventKey !== undefined && item.eventKey === next.eventKey))) {
    return [...messages]
  }
  const combined = [...messages, next]
  return combined.length > MAX_PROJECTION_MESSAGES
    ? combined.slice(combined.length - MAX_PROJECTION_MESSAGES)
    : combined
}

function appendBoundedKeys(keys: readonly string[], next: string | undefined): string[] {
  if (next === undefined || next === '' || keys.includes(next)) return [...keys]
  const combined = [...keys, next]
  return combined.length > MAX_PROCESSED_ACCEPTANCE_KEYS
    ? combined.slice(combined.length - MAX_PROCESSED_ACCEPTANCE_KEYS)
    : combined
}

function appendBoundedRemoved(
  removed: readonly SwarmRemovedMemberRecord[],
  member: SwarmMemberRecord,
  removedAt: number,
): SwarmRemovedMemberRecord[] {
  if (member.sessionId === undefined) return [...removed]
  if (removed.some(item => item.sessionId === member.sessionId)) return [...removed]
  const combined: SwarmRemovedMemberRecord[] = [
    ...removed,
    { slug: member.slug, displayName: member.displayName, sessionId: member.sessionId, removedAt },
  ]
  return combined.length > MAX_REMOVED_MEMBERS
    ? combined.slice(combined.length - MAX_REMOVED_MEMBERS)
    : combined
}

function applySwarmEvent(state: BobSwarmProjection, event: SessionEvent): BobSwarmProjection {
  // Exclude inherited parent room events when a Session is forked.
  if (event.seq < state.inheritedEventCount) return state
  try {
    switch (event.type) {
      case 'turn/start':
        if (!state.isRoom || !state.lastUserWaveId) return state
        return { ...state, openDeliveryTurn: event.data.turn }
      case 'turn/end': {
        if (state.openDeliveryTurn !== event.data.turn) return state
        const { openDeliveryTurn, ...rest } = state
        return event.data.reason.kind === 'completed' ? { ...rest, lastUserTurn: openDeliveryTurn } : rest
      }
      case 'bob-swarm/room-init': {
        const data = roomInitEventSchema.parse(event.data)
        return {
          isRoom: true,
          inheritedEventCount: state.inheritedEventCount,
          ...data.templateId === undefined ? {} : { templateId: data.templateId },
          title: data.title,
          mode: data.mode,
          ...data.isolation === undefined ? {} : { isolation: data.isolation },
          maxFixRounds: data.maxFixRounds,
          maxConcurrency: data.maxConcurrency,
          leadPrompt: data.leadPrompt,
          members: data.members,
          removedMembers: [],
          messages: state.messages,
          wave: state.wave,
          taskFixRounds: 0,
          processedAcceptanceKeys: [],
        }
      }
      case 'bob-swarm/member-upsert': {
        const data = memberUpsertEventSchema.parse(event.data)
        return {
          ...state,
          members: upsertMemberList(state.members, data.member),
          removedMembers: state.members.reduce((list, prior) =>
            prior.slug === data.member.slug && prior.sessionId !== data.member.sessionId
              ? appendBoundedRemoved(list, prior, event.time) : list, state.removedMembers),
        }
      }
      case 'bob-swarm/member-remove': {
        const data = memberRemoveEventSchema.parse(event.data)
        const target = state.members.find(item => item.slug === data.slug)
        return {
          ...state,
          members: state.members.filter(item => item.slug !== data.slug),
          removedMembers: target === undefined
            ? state.removedMembers
            : appendBoundedRemoved(state.removedMembers, target, event.time),
        }
      }
      case 'bob-swarm/message': {
        const data = messageEventSchema.parse(event.data)
        return {
          ...state,
          messages: appendBoundedMessage(state.messages, data.message),
        }
      }
      case 'bob-swarm/wave-state': {
        const data = waveStateEventSchema.parse(event.data)
        const nextWave = data.wave
        const isNewUserWave = nextWave.kind === 'user'
          && nextWave.waveId !== ''
          && nextWave.waveId !== state.lastUserWaveId
        const { openDeliveryTurn: _open, lastUserTurn: _turn, ...unbound } = state
        const newManual = nextWave.kind === 'rework-manual' && state.wave.waveId !== nextWave.waveId
        const accepted = state.lastAcceptance
        return {
          ...isNewUserWave || newManual ? unbound : state,
          ...accepted?.phase === 'accepted' && nextWave.waveId === state.wave.waveId
            && ['completed', 'failed', 'aborted'].includes(nextWave.status)
            ? { lastAcceptance: { ...accepted, phase: 'completed' as const } } : {},
          wave: nextWave,
          ...isNewUserWave
            ? {
              lastUserWaveId: nextWave.waveId,
              taskFixRounds: 0,
            }
            : state.lastUserWaveId === undefined ? {} : { lastUserWaveId: state.lastUserWaveId },
        }
      }
      case 'bob-swarm/acceptance': {
        const data = acceptanceEventSchema.parse(event.data)
        const acc = data.acceptance
        const retryable = acc.phase === 'waiting' || acc.phase === 'pending' || acc.phase === 'failed'
        const nextKeys = retryable ? state.processedAcceptanceKeys
          : appendBoundedKeys(state.processedAcceptanceKeys, acc.sourceEventKey)
        const sameTask = acc.taskWaveId === undefined
          || state.lastUserWaveId === undefined
          || acc.taskWaveId === state.lastUserWaveId
        const nextTaskFixRounds = sameTask && !retryable
          ? Math.max(state.taskFixRounds, acc.fixRound)
          : state.taskFixRounds
        return {
          ...state,
          lastAcceptance: acc,
          taskFixRounds: nextTaskFixRounds,
          processedAcceptanceKeys: nextKeys,
        }
      }
      default:
        return state
    }
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      ...state,
      failure: state.failure ?? `bob-swarm projection failed on ${event.type}: ${message}`,
    }
  }
}

/** Checkpoint-safe `bobSwarm` projection definition registered on `ctx.sessionProjections`.
 * `stateVersion: 2` invalidates v1 checkpoints automatically so missing fields
 * (`inheritedEventCount`, `removedMembers`, `taskFixRounds`, `processedAcceptanceKeys`)
 * are rebuilt cleanly from the durable Session log.
 */
export const swarmProjectionDefinition = {
  key: 'bobSwarm',
  stateVersion: 2,
  stateSchema: bobSwarmProjectionSchema,
  init: (_header, inheritedEventCount: SessionLogOffset) => emptySwarmState(inheritedEventCount),
  apply: applySwarmEvent,
  wire: {
    viewSchema: bobSwarmProjectionSchema,
    view: (state: BobSwarmProjection) => state,
  },
} satisfies ProjectionDefinition<'bobSwarm', BobSwarmProjection>
