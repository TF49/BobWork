/**
 * Client-safe types, Session events, and Session projection declarations for Bob Work Swarm Rooms.
 * No Node-only module is imported here.
 * @module @deepseek-ai/dsh-bob-swarm/types
 */

import type {} from '@deepseek-ai/dsh-session/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-session-projection/types'
import type {} from '@deepseek-ai/dsh-typert-protocol'
import type { TeamTaskId } from '@deepseek-ai/dsh-agent-team/types'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** Only the owner may manage Swarm rooms or templates. */
    'bobSwarm/owner-only': {}
    /** Request payload failed validation; message names the field. */
    'bobSwarm/invalid': {}
    /** Referenced room, member, or template does not exist. */
    'bobSwarm/not-found': {}
    /** Current wave or live state cannot perform this transition. */
    'bobSwarm/busy': {}
    /** Target execution host or environment does not support the requested capability. */
    'bobSwarm/unsupported': {}
    /** Destructive action requires explicit confirmation. */
    'bobSwarm/confirm-required': {}
  }
}

/** Room orchestration strategy. */
export type SwarmMode = 'coordinator' | 'roundtable'

/** Live four-state board status for a room member (inspired by Alma / Herdr Needs You board). */
export type SwarmMemberStatus = 'needs_you' | 'working' | 'done' | 'idle'

/** Template category used by the Swarm hub page. */
export type SwarmTemplateCategory = 'office' | 'dev' | 'creative' | 'research' | 'custom'

/** File mutation policy for a member role. */
export type SwarmWriteAccess = 'inherit' | 'read-only'

/** Workspace isolation strategy for concurrent writable room members. */
export type SwarmIsolationMode = 'shared' | 'worktree'

/** Lifecycle status of an isolated Git worktree owned by a Swarm member. */
export type SwarmWorktreeStatus = 'active' | 'merged' | 'discarded'

/** Git worktree metadata assigned to an isolated writable member. */
export interface SwarmMemberWorktree {
  readonly branch: string
  readonly path: string
  /** Full commit SHA (or legacy short ref) serving as the baseline for diff/merge. */
  readonly baseRef: string
  /** Canonical enclosing Git repository root owning this worktree. */
  readonly repoRoot?: string
  /** Full owning room Session id (never truncated). */
  readonly roomId?: string
  /** Owning member slug within the room. */
  readonly slug?: string
  /** Current lifecycle state of this worktree. */
  readonly status?: SwarmWorktreeStatus
  /** Tree SHA of the last snapshot merged into the main working tree for idempotent merges. */
  readonly lastMergedTree?: string
  /** Creation time in Unix ms. */
  readonly createdAt?: number
  /** Last status update time in Unix ms. */
  readonly updatedAt?: number
}

/** Diff summary harvested from one member's isolated Git worktree. */
export interface SwarmWorktreeDiffSummary {
  readonly slug: string
  readonly displayName: string
  readonly branch: string
  readonly path: string
  readonly baseRef?: string
  readonly status?: SwarmWorktreeStatus
  readonly changedFiles: readonly string[]
  readonly untrackedFiles: readonly string[]
  readonly binaryFiles?: readonly string[]
  readonly renamedFiles?: readonly string[]
  readonly additions: number
  readonly deletions: number
  readonly diffPreview: string
  readonly previewTruncated?: boolean
  readonly clean: boolean
  /** Populated when inspecting this member's worktree failed so the UI reports it instead of hiding the member. */
  readonly error?: string
}

/** Outcome of harvesting a member's isolated Git worktree patch into the main working tree. */
export interface HarvestWorktreeResult {
  readonly ok: boolean
  readonly message: string
  readonly appliedFiles: number
  readonly alreadyMerged?: boolean
  readonly conflict?: boolean
  readonly mergedTree?: string
}

/** Outcome of exporting a template as a skills-library bundle. */
export interface ExportTemplateSkillResult {
  readonly skillId: string
  readonly directory: string
  readonly files: readonly string[]
}

/** Optional independent model route for a role. */
export interface SwarmModelRoute {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

/** Role definition shared by templates and live room members. */
export interface SwarmRoleSpec {
  /** Unique subagent-safe slug within a room: 1-32 lowercase letters, digits, or hyphens, never reserved. */
  readonly slug: string
  /** Display name shown on bubbles, kanban cards, and @mention menu. */
  readonly displayName: string
  /** Hex or CSS color token for the role avatar badge. */
  readonly color: string
  /** Brief responsibility description shown to users and injected into coordinator context. */
  readonly roleSummary: string
  /** Role persona and operating rules. */
  readonly systemPrompt: string
  /** Optional independent model route; omitted inherits the room's default route. */
  readonly modelRoute?: SwarmModelRoute
  /** Optional skill slugs this role should prioritize. */
  readonly skills?: readonly string[]
  /** Whether the member may edit workspace files. */
  readonly writeAccess: SwarmWriteAccess
}

/** Member entry persisted in the room projection; `sessionId` is assigned once spawned. */
export interface SwarmMemberRecord extends SwarmRoleSpec {
  readonly sessionId?: SessionId
  /** Unique name registered with `ctx.subagents` if `slug` collided with a previously removed sibling. */
  readonly agentName?: string
  readonly worktree?: SwarmMemberWorktree
}

/** Historical member binding preserved after removal so cost breakdown distinguishes removed members from unknown subagents. */
export interface SwarmRemovedMemberRecord {
  readonly slug: string
  readonly displayName: string
  readonly sessionId: SessionId
  readonly removedAt: number
}

/** Reusable room team template (builtin or user-saved). */
export interface SwarmTemplate {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly category: SwarmTemplateCategory
  readonly mode: SwarmMode
  readonly isolation?: SwarmIsolationMode
  readonly maxFixRounds: number
  readonly maxConcurrency: number
  readonly leadPrompt: string
  readonly roles: readonly SwarmRoleSpec[]
  readonly builtin?: boolean
}

/** Author of one room timeline entry. */
export type SwarmMessageAuthor =
  | { readonly kind: 'user' }
  | { readonly kind: 'lead' }
  | { readonly kind: 'member'; readonly slug: string; readonly displayName: string; readonly sessionId: SessionId }
  | { readonly kind: 'system' }

/** Timeline disposition; `pass` rows are silently folded in the UI by default. */
export type SwarmMessageDisposition = 'reply' | 'pass' | 'handoff' | 'acceptance'

/** One room chat timeline message persisted in the root Session log. */
export interface SwarmRoomMessage {
  readonly id: string
  /** Optional idempotency key preventing duplicate timeline entries on replay. */
  readonly eventKey?: string
  readonly author: SwarmMessageAuthor
  readonly mentions: readonly string[]
  readonly disposition: SwarmMessageDisposition
  readonly content: string
  readonly taskId?: TeamTaskId
  readonly waveId: string
  readonly at: number
}

/** Current wave execution lifecycle. */
export type SwarmWaveStatus =
  | 'idle'
  | 'planning'
  | 'running'
  | 'needs_user'
  | 'reviewing'
  | 'fixing'
  | 'completed'
  | 'aborted'
  | 'failed'

/** Origin kind of one Swarm wave. */
export type SwarmWaveKind = 'user' | 'rework-auto' | 'rework-manual' | 'relay'

/** Current wave metadata persisted in the root Session log. */
export interface SwarmWaveState {
  readonly waveId: string
  readonly status: SwarmWaveStatus
  readonly kind?: SwarmWaveKind
  readonly hops: number
  readonly startedAt: number
  readonly updatedAt: number
  readonly summary?: string
  readonly error?: string
  readonly taskWaveId?: string
  readonly targetSlugs?: readonly string[]
  readonly queuedSlugs?: readonly string[]
  readonly activeSlugs?: readonly string[]
  readonly completedSlugs?: readonly string[]
  readonly failedSlugs?: readonly string[]
  readonly skippedSlugs?: readonly string[]
}

/** Session event payloads appended to the room's root Session log. */
export interface SwarmRoomInitEventData {
  readonly version: 1
  readonly templateId?: string
  readonly title: string
  readonly mode: SwarmMode
  readonly isolation?: SwarmIsolationMode
  readonly maxFixRounds: number
  readonly maxConcurrency: number
  readonly leadPrompt: string
  readonly members: readonly SwarmMemberRecord[]
}

/**
 * Complete role and binding replacing the matching slug in the roster.
 */
export interface SwarmMemberUpsertEventData {
  readonly version: 1
  readonly member: SwarmMemberRecord
}

/**
 * Removal by slug, retaining the previous child identity for historical costs.
 */
export interface SwarmMemberRemoveEventData {
  readonly version: 1
  readonly slug: string
}

/**
 * Room timeline entry with optional replay identity.
 */
export interface SwarmMessageEventData {
  readonly version: 1
  readonly message: SwarmRoomMessage
}

/**
 * Full progress snapshot replacing the preceding wave view.
 */
export interface SwarmWaveStateEventData {
  readonly version: 1
  readonly wave: SwarmWaveState
}

/** One acceptance check entry captured from `bob-acceptance/result`. */
export interface SwarmAcceptanceCheckSummary {
  readonly requirement: string
  readonly result: 'met' | 'partial' | 'unmet' | 'unknown'
  readonly evidence: string
  readonly sources: readonly string[]
}

/** Latest delivery acceptance summary recorded on a Swarm room. */
export interface SwarmAcceptanceRecord {
  /** Waiting checks resume at wave completion. Failed dispatches may retry before admission. */
  readonly phase?: 'waiting' | 'pending' | 'failed' | 'accepted' | 'completed'
  readonly turn: number
  readonly verdict: 'pass' | 'partial' | 'fail'
  readonly summary: string
  readonly failedChecks: readonly SwarmAcceptanceCheckSummary[]
  readonly fixRound: number
  readonly at: number
  /** Unique source event key (`<sessionId>:seq:<seq>`) for idempotent consumption. */
  readonly sourceEventKey?: string
  /** Owning user task wave id so rework rounds reset on each new user task. */
  readonly taskWaveId?: string
  /** Whether the rework was triggered automatically or manually by the user. */
  readonly source?: 'auto' | 'manual'
  /** Reason auto rework was skipped (e.g. budget reached, max rounds exhausted). */
  readonly skippedReason?: string
  /** Target slugs chosen for rework (or `['lead']`). */
  readonly reworkTargets?: readonly string[]
}

/**
 * Delivery check and rework progress for the owning user task.
 */
export interface SwarmAcceptanceEventData {
  readonly version: 1
  readonly acceptance: SwarmAcceptanceRecord
}

/** Durable projection view published as `SessionProjectionMap.bobSwarm`. */
export interface BobSwarmProjection {
  readonly isRoom: boolean
  readonly inheritedEventCount: number
  readonly templateId?: string
  readonly title: string
  readonly mode: SwarmMode
  readonly isolation?: SwarmIsolationMode
  readonly maxFixRounds: number
  readonly maxConcurrency: number
  readonly leadPrompt: string
  readonly members: readonly SwarmMemberRecord[]
  readonly removedMembers: readonly SwarmRemovedMemberRecord[]
  readonly messages: readonly SwarmRoomMessage[]
  readonly wave: SwarmWaveState
  readonly lastUserWaveId?: string
  readonly lastUserTurn?: number
  readonly openDeliveryTurn?: number
  readonly taskFixRounds: number
  readonly processedAcceptanceKeys: readonly string[]
  readonly lastAcceptance?: SwarmAcceptanceRecord
  readonly failure?: string
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /** Initialize a root Session as a Bob Work Swarm room. */
    'bob-swarm/room-init': SwarmRoomInitEventData
    /** Add or update a member role (or bind its spawned child Session id). */
    'bob-swarm/member-upsert': SwarmMemberUpsertEventData
    /** Remove a member role from the room roster. */
    'bob-swarm/member-remove': SwarmMemberRemoveEventData
    /** Append a room chat message or folded silent pass entry. */
    'bob-swarm/message': SwarmMessageEventData
    /** Update current wave state. */
    'bob-swarm/wave-state': SwarmWaveStateEventData
    /** Record latest delivery acceptance outcome and rework round count. */
    'bob-swarm/acceptance': SwarmAcceptanceEventData
  }
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /** Swarm room metadata, roster, wave state, and recent timeline messages. */
    bobSwarm: BobSwarmProjection
  }
}

/** Request to initialize an existing root Session as a Swarm room. */
export interface InitRoomRequest {
  readonly sessionId: SessionId
  readonly templateId?: string
  readonly title: string
  readonly mode: SwarmMode
  readonly isolation?: SwarmIsolationMode
  readonly maxFixRounds?: number
  readonly maxConcurrency?: number
  readonly leadPrompt: string
  readonly roles: readonly SwarmRoleSpec[]
}

/** Request to send a message inside a Swarm room and route it to @mentions / mode handlers. */
export interface SendRoomMessageRequest {
  readonly sessionId: SessionId
  readonly text: string
  /** Optional explicit mentions overriding text parsing. */
  readonly mentions?: readonly string[]
}

/** Receipt after routing one room message. */
export interface SendRoomMessageReceipt {
  readonly waveId: string
  readonly routedTo: readonly string[]
  readonly queuedSlugs?: readonly string[]
  readonly failedSlugs?: readonly string[]
  readonly mode: SwarmMode
}

/** Empty wave used before the first user turn in a room (client-safe). */
export const EMPTY_WAVE: SwarmWaveState = {
  waveId: '',
  status: 'idle',
  hops: 0,
  startedAt: 0,
  updatedAt: 0,
}

/**
 * Construct default projection state for a non-room or freshly forked Session (client-safe).
 * @param inheritedEventCount - number of parent events excluded on fork.
 * @returns initial non-room projection with no retained member or message history.
 */
export function emptySwarmState(inheritedEventCount = 0): BobSwarmProjection {
  return {
    isRoom: false,
    inheritedEventCount,
    title: '',
    mode: 'coordinator',
    maxFixRounds: 1,
    maxConcurrency: 4,
    leadPrompt: '',
    members: [],
    removedMembers: [],
    messages: [],
    wave: EMPTY_WAVE,
    taskFixRounds: 0,
    processedAcceptanceKeys: [],
  }
}
