/**
 * Wave lifecycle state machine and concurrency-limited dispatch queue for Swarm rooms.
 * Tracks execution strictly by `rootSessionId + waveId + runId` so stale events from prior waves
 * cannot corrupt active waves, prevents early-ended runs from being reactivated by late launch receipts,
 * honors both room `maxConcurrency` and real base `SubagentCapacity { running, limit }`,
 * and produces dense, index-ordered results even on cancellation or duplicate slugs.
 * @module @deepseek-ai/dsh-bob-swarm/wave-runtime
 */

import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SubagentCapacity } from '@deepseek-ai/dsh-subagent'
import { WaveGuard } from './router.ts'
import type {
  SwarmWaveKind,
  SwarmWaveState,
  SwarmWaveStatus,
} from './types.ts'

const MAX_RECENT_ENDED_RUNS = 500
const CAPACITY_RETRY_POLL_MS = 100

/** Legal state transitions for one Swarm wave lifecycle. */
export const ALLOWED_WAVE_TRANSITIONS: Readonly<Record<SwarmWaveStatus, readonly SwarmWaveStatus[]>> = {
  idle: ['planning', 'running', 'reviewing', 'fixing', 'aborted'],
  planning: ['running', 'needs_user', 'reviewing', 'fixing', 'completed', 'aborted', 'failed'],
  running: ['needs_user', 'reviewing', 'fixing', 'completed', 'aborted', 'failed'],
  needs_user: ['running', 'reviewing', 'fixing', 'completed', 'aborted', 'failed'],
  reviewing: ['fixing', 'completed', 'aborted', 'failed'],
  fixing: ['needs_user', 'reviewing', 'completed', 'aborted', 'failed'],
  completed: ['planning', 'running', 'reviewing', 'fixing', 'aborted'],
  aborted: ['planning', 'running', 'reviewing', 'fixing'],
  failed: ['planning', 'running', 'reviewing', 'fixing', 'aborted'],
}

/**
 * Check whether a wave status transition is legal.
 * @param from - current lifecycle status.
 * @param to - requested lifecycle status.
 * @returns whether the transition is permitted, including a repeated status.
 */
export function canTransitionWave(from: SwarmWaveStatus, to: SwarmWaveStatus): boolean {
  if (from === to) return true
  return ALLOWED_WAVE_TRANSITIONS[from].includes(to)
}

/** Lifecycle status of one tracked member run within a wave. */
export type MemberRunPhase = 'starting' | 'running' | 'completed' | 'failed' | 'aborted' | 'skipped'

/** Tracked member execution bound to a specific wave and optional run epoch. */
export interface ActiveMemberRun {
  readonly slug: string
  readonly childSessionId: SessionId
  readonly waveId: string
  readonly runId?: string
  readonly startedAt: number
  readonly ambiguous?: boolean
  phase: MemberRunPhase
}

/** Queued member task waiting for a concurrency slot. */
export interface QueuedMemberTask {
  readonly slug: string
  readonly execute: (signal: AbortSignal) => Promise<{ readonly childSessionId: SessionId; readonly runId?: string }>
}

interface IndexedQueuedTask {
  readonly index: number
  readonly launchId: string
  readonly task: QueuedMemberTask
}

/** Result entry produced when a member dispatch task settles. */
export interface DispatchQueueItemResult {
  readonly slug: string
  readonly status: 'started' | 'failed' | 'cancelled'
  readonly childSessionId?: SessionId
  readonly error?: string
}

/** Optional capacity provider aligned with real `SubagentCapacity`. */
export interface QueueCapacityOptions {
  /** Room-level concurrency cap (`room.maxConcurrency`). */
  readonly getRoomLimit: () => number
  /** Real base `ctx.subagents.capacityOf(root)` snapshot, if available. */
  readonly getBaseCapacity?: () => SubagentCapacity | undefined
}

/** Mutable runtime state for one active wave in one room. */
export interface ActiveWaveRuntime {
  readonly rootSessionId: SessionId
  readonly waveId: string
  readonly kind: SwarmWaveKind
  readonly taskWaveId?: string
  readonly startedAt: number
  readonly controller: AbortController
  readonly isLeadOnly: boolean
  readonly targetSlugs: string[]
  readonly queued: QueuedMemberTask[]
  /** Internal queue preserving original input indices for dense results and duplicate-slug safety. */
  readonly queuedIndexed: IndexedQueuedTask[]
  readonly activeByChild: Map<SessionId, ActiveMemberRun>
  readonly activeSlugs: Set<string>
  readonly completedSlugs: Set<string>
  readonly failedSlugs: Set<string>
  readonly skippedSlugs: Set<string>
  readonly postedKeys: Set<string>
  readonly endedRunKeys: Set<string>
  /** Child session IDs that already received `subagent/end` in this wave (blocks late reactivation). */
  readonly endedChildIds: Set<SessionId>
  /** Active `execute()` promises keyed by unique launchId (safe for duplicate slugs). */
  readonly inFlightStarts: Map<string, Promise<void>>
  /** Active launching slugs -> number of concurrent launches for that slug. */
  readonly inFlightSlugCounts: Map<string, number>
  /** Child session IDs whose launch start has been observed via `subagent/start` (not double-counted). */
  readonly startedConfirmedSlugs: Set<string>
  readonly slotWaiters: Array<() => void>
  /** Optional hook to finalize cancelled queued tasks when removed externally (e.g. `forgetMember`). */
  onQueuedCancel?: (entry: IndexedQueuedTask) => void
  pendingRelays: number
  leadActive: boolean
  dispatchDone: boolean
  settled: boolean
  status: SwarmWaveStatus
  summary?: string
  error?: string
}

/** Terminal status returned when a wave settles. */
export type SwarmTerminalWaveStatus = 'completed' | 'aborted' | 'failed'

/**
 * Classify subagent admission failures separately from execution failures.
 * @param err - failure returned by the subagent service.
 * @returns whether the service reported an exhausted subagent limit.
 */
function isCapacityError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false
  const rec = err as { code?: unknown; message?: unknown }
  const code = typeof rec.code === 'string' ? rec.code : ''
  const message = typeof rec.message === 'string' ? rec.message : ''
  return code === 'CAPACITY_EXCEEDED'
    || code === 'SUBAGENT_LIMIT_REACHED'
    || code === 'MAX_ACTIVE_SUBAGENTS'
    || /capacity|subagent limit|too many active subagents/iu.test(message)
}

/** Manages per-room `WaveGuard` instances and active wave lifecycles. */
export class WaveRuntimeManager {
  private readonly guards = new Map<string, WaveGuard>()
  private readonly waves = new Map<string, ActiveWaveRuntime>()
  private readonly lastRunByChild = new Map<string, ActiveMemberRun>()
  private readonly recentEndedRunKeys = new Set<string>()
  private readonly recentEndedRunOrder: string[] = []
  private readonly reworkRevisions = new Map<string, number>()

  constructor(
    private readonly maxHopsPerWave: number,
    private readonly maxTurnsPerMember: number,
  ) {}

  private rememberEndedRunKey(key: string): void {
    if (this.recentEndedRunKeys.has(key)) return
    this.recentEndedRunKeys.add(key)
    this.recentEndedRunOrder.push(key)
    while (this.recentEndedRunOrder.length > MAX_RECENT_ENDED_RUNS) {
      const oldest = this.recentEndedRunOrder.shift()
      if (oldest !== undefined) this.recentEndedRunKeys.delete(oldest)
    }
  }

  /**
   * Return current revision bumped on every new user wave or manual rework trigger.
   * @param rootSessionId - root Session owning the wave and its subagents.
   * @returns cancellation revision, zero before any user action.
   */
  reworkRevisionOf(rootSessionId: string): number {
    return this.reworkRevisions.get(rootSessionId) ?? 0
  }

  /**
   * Bump the room revision counter (prevents stale auto-rework after user actions).
   * @param rootSessionId - root Session owning the wave and its subagents.
   * @returns new revision invalidating earlier automatic rework decisions.
   */
  bumpReworkRevision(rootSessionId: string): number {
    const next = (this.reworkRevisions.get(rootSessionId) ?? 0) + 1
    this.reworkRevisions.set(rootSessionId, next)
    return next
  }

  /**
   * Return (or create) the hop/turn guard for one root Session.
   * @param rootSessionId - root Session owning the wave and its subagents.
   * @returns shared hop and turn counter for this room.
   */
  guardOf(rootSessionId: string): WaveGuard {
    let guard = this.guards.get(rootSessionId)
    if (guard === undefined) {
      guard = new WaveGuard(this.maxHopsPerWave, this.maxTurnsPerMember)
      this.guards.set(rootSessionId, guard)
    }
    return guard
  }

  /**
   * Return the current active wave runtime for a room, if any.
   * @param rootSessionId - root Session owning the wave and its subagents.
   * @returns latest runtime including its terminal snapshot, or undefined after disposal.
   */
  currentOf(rootSessionId: string): ActiveWaveRuntime | undefined {
    return this.waves.get(rootSessionId)
  }

  /**
   * Wake any waiting dispatch queues when external capacity frees up (e.g. non-Swarm subagent ended).
   * @param rootSessionId - affected tree root, omitted to wake every room.
   */
  notifyCapacityChanged(rootSessionId?: string): void {
    if (rootSessionId !== undefined) {
      const runtime = this.waves.get(rootSessionId)
      if (runtime !== undefined) this.wakeSlotWaiters(runtime)
      return
    }
    for (const runtime of this.waves.values()) {
      this.wakeSlotWaiters(runtime)
    }
  }

  /**
   * Begin a fresh wave, aborting any previous unsettled wave so old async work cannot leak into the new one.
   * @param params - root, targets and initial status of the replacement wave.
   * @returns newly registered runtime with its own cancellation controller.
   */
  startWave(params: {
    readonly rootSessionId: SessionId
    readonly waveId: string
    readonly kind: SwarmWaveKind
    readonly initialStatus: SwarmWaveStatus
    readonly targetSlugs: readonly string[]
    readonly isLeadOnly: boolean
    readonly taskWaveId?: string
    readonly summary?: string
    readonly now?: number
  }): ActiveWaveRuntime {
    const previous = this.waves.get(params.rootSessionId)
    if (previous !== undefined) {
      // Preserve last known runs so late subagent/end events from the superseded wave are strictly ignored.
      for (const [childId, run] of previous.activeByChild) {
        this.lastRunByChild.set(`${params.rootSessionId}:${childId}`, run)
      }
      if (!previous.settled) {
        previous.settled = true
        this.cancelQueued(previous)
        previous.controller.abort(new Error(`Superseded by wave ${params.waveId}`))
        this.wakeSlotWaiters(previous)
      }
    }

    if (params.kind === 'user' || params.kind === 'rework-manual') {
      this.bumpReworkRevision(params.rootSessionId)
    }

    const now = params.now ?? Date.now()
    const runtime: ActiveWaveRuntime = {
      rootSessionId: params.rootSessionId,
      waveId: params.waveId,
      kind: params.kind,
      ...params.taskWaveId === undefined ? {} : { taskWaveId: params.taskWaveId },
      startedAt: now,
      controller: new AbortController(),
      isLeadOnly: params.isLeadOnly,
      targetSlugs: [...params.targetSlugs],
      queued: [],
      queuedIndexed: [],
      activeByChild: new Map(),
      activeSlugs: new Set(),
      completedSlugs: new Set(),
      failedSlugs: new Set(),
      skippedSlugs: new Set(),
      postedKeys: new Set(),
      endedRunKeys: new Set(),
      endedChildIds: new Set(),
      inFlightStarts: new Map(),
      inFlightSlugCounts: new Map(),
      startedConfirmedSlugs: new Set(),
      slotWaiters: [],
      pendingRelays: 0,
      leadActive: params.isLeadOnly,
      dispatchDone: false,
      settled: false,
      status: params.initialStatus,
      ...params.summary === undefined ? {} : { summary: params.summary },
    }
    this.waves.set(params.rootSessionId, runtime)
    this.guardOf(params.rootSessionId).startWave(params.waveId)
    return runtime
  }

  /**
   * Check whether `runtime` is still the live, unsettled wave for its room.
   * @param runtime - captured wave instance whose lifetime bounds the operation.
   * @returns whether the instance still owns an unsettled wave.
   */
  isCurrent(runtime: ActiveWaveRuntime): boolean {
    return this.waves.get(runtime.rootSessionId) === runtime && !runtime.settled
  }

  /**
   * Build a durable `SwarmWaveState` snapshot from the live runtime.
   * @param runtime - captured wave instance whose lifetime bounds the operation.
   * @param now - timestamp in Unix milliseconds, defaulting to the current time.
   * @returns serializable wave state with detached target and outcome lists.
   */
  snapshot(runtime: ActiveWaveRuntime, now = Date.now()): SwarmWaveState {
    const guard = this.guardOf(runtime.rootSessionId)
    const hops = guard.currentWaveId() === runtime.waveId ? guard.currentHops() : 0
    return {
      waveId: runtime.waveId,
      status: runtime.status,
      kind: runtime.kind,
      hops,
      startedAt: runtime.startedAt,
      updatedAt: now,
      ...runtime.summary === undefined ? {} : { summary: runtime.summary },
      ...runtime.error === undefined ? {} : { error: runtime.error },
      ...runtime.taskWaveId === undefined ? {} : { taskWaveId: runtime.taskWaveId },
      targetSlugs: [...runtime.targetSlugs],
      queuedSlugs: runtime.queued.map(t => t.slug),
      activeSlugs: Array.from(runtime.activeSlugs),
      completedSlugs: Array.from(runtime.completedSlugs),
      failedSlugs: Array.from(runtime.failedSlugs),
      skippedSlugs: Array.from(runtime.skippedSlugs),
    }
  }

  /**
   * Apply a legal status transition to `runtime`.
   * @param runtime - captured wave instance whose lifetime bounds the operation.
   * @param to - requested lifecycle status.
   * @param summary - optional replacement for the displayed progress summary.
   * @param error - failure detail retained for the room.
   * @returns false for an illegal transition, otherwise true after applying it.
   */
  transition(runtime: ActiveWaveRuntime, to: SwarmWaveStatus, summary?: string, error?: string): boolean {
    if (!canTransitionWave(runtime.status, to)) return false
    runtime.status = to
    if (summary !== undefined) runtime.summary = summary
    if (error !== undefined) runtime.error = error
    if (to === 'completed' || to === 'aborted' || to === 'failed') {
      runtime.settled = true
      this.wakeSlotWaiters(runtime)
    }
    return true
  }

  /**
   * Record that a member posted a message or pass in the given wave.
   * @param rootSessionId - root Session owning the wave and its subagents.
   * @param waveId - identity of the wave owning this operation.
   * @param slug - member identifier within the room.
   * @param childSessionId - child Session identifying the activation.
   */
  markPosted(rootSessionId: string, waveId: string, slug: string, childSessionId?: SessionId): void {
    const runtime = this.waves.get(rootSessionId)
    if (runtime === undefined || runtime.waveId !== waveId || runtime.settled) return
    runtime.postedKeys.add(childSessionId ?? slug)
  }

  /**
   * Check whether a member already posted in the current wave.
   * @param runtime - captured wave instance whose lifetime bounds the operation.
   * @param slug - member identifier within the room.
   * @param childSessionId - child Session identifying the activation.
   * @returns whether this child already supplied a reply or silent pass.
   */
  hasPosted(runtime: ActiveWaveRuntime, slug: string, childSessionId: SessionId): boolean {
    return runtime.postedKeys.has(childSessionId) || runtime.postedKeys.has(slug)
  }

  /**
   * Mark a member as skipped (`swarm_pass`) in the current wave.
   * @param rootSessionId - root Session owning the wave and its subagents.
   * @param waveId - identity of the wave owning this operation.
   * @param slug - member identifier within the room.
   */
  markSkipped(rootSessionId: string, waveId: string, slug: string): void {
    const runtime = this.waves.get(rootSessionId)
    if (runtime === undefined || runtime.waveId !== waveId || runtime.settled) return
    runtime.skippedSlugs.add(slug)
  }

  /**
   * Bind a `subagent/start` event or launch receipt strictly to the current active wave.
   * Never lets a missing `runId` overwrite an existing valid `runId`, and never reactivates
   * a run that has already ended in this wave.
   * @param rootSessionId - root Session owning the wave and its subagents.
   * @param childSessionId - child Session identifying the activation.
   * @param slug - member identifier within the room.
   * @param runId - residency epoch published by the subagent manager, if known.
   * @param source - event for a manager notification or launch for a delivery receipt.
   * @returns matched run, or undefined for stale or retired receipts.
   */
  registerSubagentStart(
    rootSessionId: string,
    childSessionId: SessionId,
    slug: string,
    runId?: string,
    source: 'event' | 'launch' = 'event',
  ): ActiveMemberRun | undefined {
    const runtime = this.waves.get(rootSessionId)
    if (runtime === undefined || runtime.settled) return undefined

    const existing = runtime.activeByChild.get(childSessionId)
    const prior = this.lastRunByChild.get(`${rootSessionId}:${childSessionId}`)
    if (runId !== undefined && prior?.waveId !== runtime.waveId && prior?.runId === runId) return undefined

    // Ignore launch receipts or duplicate starts when this exact runId has already ended.
    if (runId !== undefined) {
      if (runtime.endedRunKeys.has(`${runtime.waveId}:${runId}`) || this.recentEndedRunKeys.has(`${rootSessionId}:${runId}`)) {
        return undefined
      }
    }

    // Never allow a late launch receipt without a runId to reactivate a child that already ended in this wave.
    if (source === 'launch' && runId === undefined) {
      if (existing !== undefined) {
        // Keep existing run intact (especially its real runId from subagent/start!).
        if (existing.runId !== undefined) return existing
        return existing
      }
      if (
        runtime.endedChildIds.has(childSessionId)
        || runtime.completedSlugs.has(slug)
        || runtime.failedSlugs.has(slug)
      ) {
        return undefined
      }
    }

    // Never overwrite a valid runId with undefined.
    if (existing !== undefined) {
      if (existing.runId !== undefined && (runId === undefined || runId === existing.runId)) {
        if (source === 'event') runtime.startedConfirmedSlugs.add(slug)
        return existing
      }
      if (existing.runId === undefined && runId !== undefined) {
        const upgraded: ActiveMemberRun = {
          slug: existing.slug,
          childSessionId,
          waveId: runtime.waveId,
          runId,
          startedAt: existing.startedAt,
          phase: 'running',
        }
        runtime.activeByChild.set(childSessionId, upgraded)
        runtime.activeSlugs.add(upgraded.slug)
        if (source === 'event') runtime.startedConfirmedSlugs.add(upgraded.slug)
        this.lastRunByChild.set(`${rootSessionId}:${childSessionId}`, upgraded)
        return upgraded
      }
      if (existing.runId === undefined && runId === undefined) {
        if (source === 'event') runtime.startedConfirmedSlugs.add(slug)
        return existing
      }
    }

    // Guard against a child already ended in this wave receiving a duplicate event without a new runId.
    if (runId === undefined && runtime.endedChildIds.has(childSessionId)) {
      return undefined
    }

    runtime.completedSlugs.delete(slug)
    runtime.failedSlugs.delete(slug)
    runtime.skippedSlugs.delete(slug)
    runtime.endedChildIds.delete(childSessionId)
    runtime.postedKeys.delete(childSessionId)
    const run: ActiveMemberRun = {
      ambiguous: runId === undefined && prior !== undefined && prior.waveId !== runtime.waveId,
      slug,
      childSessionId,
      waveId: runtime.waveId,
      ...runId === undefined ? {} : { runId },
      startedAt: Date.now(),
      phase: 'running',
    }
    runtime.activeByChild.set(childSessionId, run)
    runtime.activeSlugs.add(slug)
    if (source === 'event') runtime.startedConfirmedSlugs.add(slug)
    this.lastRunByChild.set(`${rootSessionId}:${childSessionId}`, run)
    return run
  }

  /**
   * Match a `subagent/end` event against `rootSessionId + waveId + runId`.
   * Returns `undefined` when the event is stale (from a prior wave), mismatched, or duplicated.
   * @param rootSessionId - root Session owning the wave and its subagents.
   * @param childSessionId - child Session identifying the activation.
   * @param runId - residency epoch published by the subagent manager, if known.
   * @param stopReason - completion reason reported for the matched run.
   * @param memberSlugFallback - roster identity for an end arriving before its launch receipt.
   * @returns matched wave and possible terminal status, or undefined for an unrelated end.
   */
  consumeSubagentEnd(
    rootSessionId: string,
    childSessionId: SessionId,
    runId: string | undefined,
    stopReason: string,
    memberSlugFallback?: string,
  ): {
    readonly runtime: ActiveWaveRuntime
    readonly slug: string
    readonly terminalStatus: SwarmTerminalWaveStatus | undefined
  } | undefined {
    const runtime = this.waves.get(rootSessionId)
    if (runtime === undefined || runtime.settled) return undefined

    // Global cross-wave runId dedupe so a very late end event never replays into a later wave.
    if (runId !== undefined && this.recentEndedRunKeys.has(`${rootSessionId}:${runId}`)) {
      return undefined
    }

    const activeRun = runtime.activeByChild.get(childSessionId)
    if (activeRun?.ambiguous) return undefined
    if (activeRun === undefined) {
      // Drop stale events belonging to a prior wave.
      const last = this.lastRunByChild.get(`${rootSessionId}:${childSessionId}`)
      if (last !== undefined && last.waveId !== runtime.waveId) {
        return undefined
      }
      // Drop events for children not targeted by the active wave.
      if (memberSlugFallback === undefined || !runtime.targetSlugs.includes(memberSlugFallback)) {
        return undefined
      }
      // Drop duplicate end events for a child already settled in this wave without a new runId.
      if (runtime.endedChildIds.has(childSessionId)) {
        return undefined
      }
      if (
        runId === undefined
        && (
          runtime.completedSlugs.has(memberSlugFallback)
          || runtime.failedSlugs.has(memberSlugFallback)
          || runtime.skippedSlugs.has(memberSlugFallback)
        )
      ) {
        return undefined
      }
    } else if (activeRun.runId !== undefined) {
      if (runId === undefined) {
        // Active run carries a concrete runId; refuse unkeyed end events from accidentally closing it.
        return undefined
      }
      if (activeRun.runId !== runId) {
        // Mismatched runId belongs to a superseded or unrelated run.
        return undefined
      }
    }

    const effectiveRunId = runId ?? activeRun?.runId ?? `${childSessionId}:no-run`
    const waveDedupeKey = `${runtime.waveId}:${effectiveRunId}`
    if (runtime.endedRunKeys.has(waveDedupeKey)) return undefined
    runtime.endedRunKeys.add(waveDedupeKey)
    if (runId !== undefined) {
      this.rememberEndedRunKey(`${rootSessionId}:${runId}`)
    }
    runtime.endedChildIds.add(childSessionId)

    const slug = activeRun?.slug ?? memberSlugFallback ?? childSessionId
    if (activeRun !== undefined) {
      activeRun.phase = stopReason === 'completed'
        ? (runtime.skippedSlugs.has(slug) ? 'skipped' : 'completed')
        : (stopReason === 'aborted' || stopReason === 'cancelled' ? 'aborted' : 'failed')
      this.lastRunByChild.set(`${rootSessionId}:${childSessionId}`, activeRun)
    }
    runtime.activeByChild.delete(childSessionId)
    runtime.activeSlugs.delete(slug)

    if (stopReason === 'completed') {
      if (!runtime.skippedSlugs.has(slug)) {
        runtime.completedSlugs.add(slug)
      }
    } else {
      runtime.failedSlugs.add(slug)
    }

    this.wakeSlotWaiters(runtime)
    const terminalStatus = this.evaluateTerminalStatus(runtime)
    return { runtime, slug, terminalStatus }
  }

  /**
   * Record that a queued member failed to start.
   * @param runtime - captured wave instance whose lifetime bounds the operation.
   * @param slug - member identifier within the room.
   * @param error - failure detail retained for the room.
   * @returns terminal outcome if no remaining work prevents settlement.
   */
  markMemberStartFailed(runtime: ActiveWaveRuntime, slug: string, error: string): SwarmTerminalWaveStatus | undefined {
    if (!this.isCurrent(runtime)) return undefined
    const remainingForSlug = runtime.inFlightSlugCounts.get(slug) ?? 0
    if (remainingForSlug <= 1) {
      runtime.activeSlugs.delete(slug)
    }
    runtime.completedSlugs.delete(slug)
    runtime.skippedSlugs.delete(slug)
    runtime.failedSlugs.add(slug)
    runtime.error = runtime.error ?? `@${slug}: ${error}`
    this.wakeSlotWaiters(runtime)
    return this.evaluateTerminalStatus(runtime)
  }

  /**
   * Mark lead turn finished for a lead-only wave.
   * @param rootSessionId - root Session owning the wave and its subagents.
   * @param failed - whether the lead reported an execution error.
   * @param error - failure detail retained for the room.
   * @returns settlement when both lead and member work have finished.
   */
  markLeadSettled(rootSessionId: string, failed: boolean, error?: string): {
    readonly runtime: ActiveWaveRuntime
    readonly terminalStatus: SwarmTerminalWaveStatus
  } | undefined {
    const runtime = this.waves.get(rootSessionId)
    if (runtime === undefined || runtime.settled || !runtime.isLeadOnly || !runtime.leadActive) return undefined
    runtime.leadActive = false
    if (failed) {
      runtime.error = error ?? runtime.error ?? '队长执行失败。'
    }
    const status = this.evaluateTerminalStatus(runtime)
    if (status === undefined) return undefined
    return { runtime, terminalStatus: status }
  }

  /**
   * Determine if the active wave has reached a terminal state.
   * Never reports `completed` when all members failed or zero succeeded.
   * @param runtime - captured wave instance whose lifetime bounds the operation.
   * @returns final status when every required participant has settled, otherwise undefined.
   */
  evaluateTerminalStatus(runtime: ActiveWaveRuntime): SwarmTerminalWaveStatus | undefined {
    if (runtime.settled) return undefined
    if (runtime.pendingRelays > 0 || runtime.activeByChild.size > 0) return undefined
    if (runtime.isLeadOnly) {
      if (runtime.failedSlugs.size) return runtime.leadActive ? undefined : 'failed'
      if (runtime.leadActive) return undefined
      if (runtime.controller.signal.aborted) return 'aborted'
      if (runtime.error !== undefined) return 'failed'
      return 'completed'
    }
    if (!runtime.dispatchDone) return undefined
    if (runtime.queuedIndexed.length > 0 || runtime.inFlightStarts.size > 0 || runtime.activeByChild.size > 0) {
      return undefined
    }
    if (runtime.controller.signal.aborted) return 'aborted'

    const succeeded = runtime.completedSlugs.size + runtime.skippedSlugs.size
    const failed = runtime.failedSlugs.size
    if (failed > 0 && succeeded === 0) return 'failed'
    if (runtime.targetSlugs.length > 0 && succeeded === 0 && failed === 0) {
      return 'failed'
    }
    return 'completed'
  }

  /**
   * Check whether a member slug is currently running or starting in this room.
   * @param rootSessionId - root Session owning the wave and its subagents.
   * @param slug - member identifier within the room.
   * @returns whether the member is launching or executing in the live wave.
   */
  isMemberActive(rootSessionId: string, slug: string): boolean {
    const runtime = this.waves.get(rootSessionId)
    if (runtime === undefined || runtime.settled) return false
    return runtime.activeSlugs.has(slug) || (runtime.inFlightSlugCounts.get(slug) ?? 0) > 0
  }

  /**
   * Run a bounded-concurrency task queue honoring both room `maxConcurrency` and live base `SubagentCapacity`.
   * Guarantees dense, index-ordered results for every input task (even on abort, replace, removal, or duplicate slugs).
   * @param runtime - captured wave instance whose lifetime bounds the operation.
   * @param tasks - launch operations in caller order, including repeated slugs.
   * @param limitOrOptions - room limit reader or combined room and subagent capacity readers.
   * @param onResult - optional callback invoked once for each settled input.
   * @returns one ordered result per input including failures and cancellations.
   */
  async runBoundedQueue(
    runtime: ActiveWaveRuntime,
    tasks: readonly QueuedMemberTask[],
    limitOrOptions: (() => number) | QueueCapacityOptions,
    onResult?: (result: DispatchQueueItemResult) => void,
  ): Promise<DispatchQueueItemResult[]> {
    const options: QueueCapacityOptions = typeof limitOrOptions === 'function'
      ? { getRoomLimit: limitOrOptions }
      : limitOrOptions

    const indexed: IndexedQueuedTask[] = tasks.map((task, index) => ({
      index,
      launchId: `${runtime.waveId}#${String(index)}`,
      task,
    }))
    runtime.queued.push(...tasks)
    runtime.queuedIndexed.push(...indexed)

    const results: Array<DispatchQueueItemResult | undefined> = new Array<DispatchQueueItemResult | undefined>(tasks.length)
    const settledIndices = new Set<number>()

    const recordResult = (index: number, res: DispatchQueueItemResult): void => {
      if (settledIndices.has(index)) return
      settledIndices.add(index)
      results[index] = res
      onResult?.(res)
    }

    const prevOnCancel = runtime.onQueuedCancel
    runtime.onQueuedCancel = (entry) => {
      prevOnCancel?.(entry)
      recordResult(entry.index, { slug: entry.task.slug, status: 'cancelled' })
    }

    const waitForSlot = async (usePollFallback: boolean): Promise<void> => {
      if (!this.isCurrent(runtime) || runtime.controller.signal.aborted) return
      await new Promise<void>((resolvePromise) => {
        let timer: ReturnType<typeof setTimeout> | undefined
        const cleanup = (): void => {
          if (timer !== undefined) {
            clearTimeout(timer)
            timer = undefined
          }
          runtime.controller.signal.removeEventListener('abort', onAbort)
          const pos = runtime.slotWaiters.indexOf(release)
          if (pos >= 0) runtime.slotWaiters.splice(pos, 1)
        }
        const onAbort = (): void => {
          cleanup()
          resolvePromise()
        }
        const release = (): void => {
          cleanup()
          resolvePromise()
        }
        runtime.slotWaiters.push(release)
        runtime.controller.signal.addEventListener('abort', onAbort, { once: true })
        if (usePollFallback) {
          timer = setTimeout(release, CAPACITY_RETRY_POLL_MS)
        }
      })
    }

    const isAborted = (): boolean => runtime.controller.signal.aborted

    const incInFlightSlug = (slug: string): void => {
      runtime.inFlightSlugCounts.set(slug, (runtime.inFlightSlugCounts.get(slug) ?? 0) + 1)
    }

    const decInFlightSlug = (slug: string): void => {
      const next = (runtime.inFlightSlugCounts.get(slug) ?? 1) - 1
      if (next <= 0) runtime.inFlightSlugCounts.delete(slug)
      else runtime.inFlightSlugCounts.set(slug, next)
    }

    let baseFloor = 0

    const launchTask = (entry: IndexedQueuedTask): Promise<void> => {
      const { index, launchId, task } = entry
      runtime.activeSlugs.add(task.slug)
      incInFlightSlug(task.slug)
      const p = Promise.resolve().then(async () => {
        try {
          if (!this.isCurrent(runtime) || isAborted()) {
            recordResult(index, { slug: task.slug, status: 'cancelled' })
            if ((runtime.inFlightSlugCounts.get(task.slug) ?? 0) <= 1 && !this.hasActiveChildForSlug(runtime, task.slug)) {
              runtime.activeSlugs.delete(task.slug)
            }
            return
          }
          const { childSessionId, runId } = await task.execute(runtime.controller.signal)
          if (!this.isCurrent(runtime) || isAborted()) {
            recordResult(index, { slug: task.slug, status: 'cancelled', childSessionId })
            if ((runtime.inFlightSlugCounts.get(task.slug) ?? 0) <= 1 && !this.hasActiveChildForSlug(runtime, task.slug)) {
              runtime.activeSlugs.delete(task.slug)
            }
            return
          }
          this.registerSubagentStart(runtime.rootSessionId, childSessionId, task.slug, runId, 'launch')
          recordResult(index, { slug: task.slug, status: 'started', childSessionId })
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err)
          if (isAborted() || !this.isCurrent(runtime)) {
            recordResult(index, { slug: task.slug, status: 'cancelled', error: msg })
            if ((runtime.inFlightSlugCounts.get(task.slug) ?? 0) <= 1 && !this.hasActiveChildForSlug(runtime, task.slug)) {
              runtime.activeSlugs.delete(task.slug)
            }
          } else {
            this.markMemberStartFailed(runtime, task.slug, msg)
            recordResult(index, { slug: task.slug, status: 'failed', error: msg })
          }
        } finally {
          runtime.inFlightStarts.delete(launchId)
          decInFlightSlug(task.slug)
          this.wakeSlotWaiters(runtime)
        }
      })
      runtime.inFlightStarts.set(launchId, p)
      return p
    }

    while (runtime.queuedIndexed.length > 0 && this.isCurrent(runtime) && !runtime.controller.signal.aborted) {
      const roomLimit = Math.max(1, options.getRoomLimit())
      const launchingChildren = new Set(Array.from(runtime.activeByChild.values(), run => run.slug)
        .filter(slug => runtime.inFlightSlugCounts.has(slug)))
      const roomOccupied = runtime.activeByChild.size + runtime.inFlightStarts.size - launchingChildren.size
      const baseCap = options.getBaseCapacity?.()
      const baseLimit = baseCap !== undefined && baseCap.limit > 0 ? baseCap.limit : undefined
      const baseRunning = baseCap !== undefined ? Math.max(0, baseCap.running) : 0
      const pending = runtime.inFlightStarts.size - launchingChildren.size
      if (pending === 0) baseFloor = baseRunning
      else baseFloor = Math.min(baseFloor, baseRunning)
      const baseFull = baseLimit !== undefined && Math.max(baseRunning, baseFloor + pending) >= baseLimit
      if (roomOccupied >= roomLimit || baseFull) {
        await waitForSlot(true)
        continue
      }
      const next = runtime.queuedIndexed.shift()
      if (next === undefined) break
      const rawIdx = runtime.queued.indexOf(next.task)
      if (rawIdx >= 0) runtime.queued.splice(rawIdx, 1)
      void launchTask(next)
    }

    // Cancel any remaining queued tasks if aborted/superseded.
    this.cancelQueued(runtime)

    // Wait for all currently launching start calls to finish publishing before marking dispatch done.
    if (runtime.inFlightStarts.size > 0) {
      await Promise.allSettled(Array.from(runtime.inFlightStarts.values()))
    }
    delete runtime.onQueuedCancel
    runtime.dispatchDone = true

    // Guarantee dense, non-sparse output matching input length and order.
    const dense: DispatchQueueItemResult[] = new Array<DispatchQueueItemResult>(tasks.length)
    for (let i = 0; i < tasks.length; i++) {
      const existing = results[i]
      if (existing !== undefined) {
        dense[i] = existing
      } else {
        const task = tasks[i]
        if (task !== undefined) {
          dense[i] = { slug: task.slug, status: 'cancelled' }
        }
      }
    }
    return dense
  }

  private hasActiveChildForSlug(runtime: ActiveWaveRuntime, slug: string): boolean {
    for (const run of runtime.activeByChild.values()) {
      if (run.slug === slug) return true
    }
    return false
  }

  private cancelQueued(runtime: ActiveWaveRuntime): string[] {
    const cancelledSlugs: string[] = []
    while (runtime.queuedIndexed.length > 0) {
      const entry = runtime.queuedIndexed.shift()
      if (entry === undefined) break
      cancelledSlugs.push(entry.task.slug)
      runtime.onQueuedCancel?.(entry)
    }
    runtime.queued.length = 0
    return cancelledSlugs
  }

  /**
   * Abort the current wave, cancelling queued tasks and returning active child session IDs to interrupt.
   * @param rootSessionId - root Session owning the wave and its subagents.
   * @returns aborted runtime and lists of children to interrupt and queued roles cancelled.
   */
  abortWave(rootSessionId: string): {
    readonly runtime: ActiveWaveRuntime | undefined
    readonly activeChildIds: SessionId[]
    readonly cancelledSlugs: string[]
  } {
    const runtime = this.waves.get(rootSessionId)
    if (runtime === undefined) {
      return { runtime: undefined, activeChildIds: [], cancelledSlugs: [] }
    }
    const activeChildIds = Array.from(runtime.activeByChild.keys())
    const cancelledSlugs = this.cancelQueued(runtime)
    runtime.controller.abort(new Error('Wave aborted by user'))
    for (const [childId, run] of runtime.activeByChild) {
      run.phase = 'aborted'
      this.lastRunByChild.set(`${rootSessionId}:${childId}`, run)
    }
    runtime.activeByChild.clear()
    runtime.activeSlugs.clear()
    runtime.leadActive = false
    this.transition(runtime, 'aborted')
    this.wakeSlotWaiters(runtime)
    return { runtime, activeChildIds, cancelledSlugs }
  }

  /**
   * Remove one member from active wave tracking (called when a member is removed from the room).
   * @param rootSessionId - root Session owning the wave and its subagents.
   * @param slug - member identifier within the room.
   * @param childSessionId - child Session identifying the activation.
   * @returns terminal status if removing this role finishes the current wave.
   */
  forgetMember(rootSessionId: string, slug: string, childSessionId?: SessionId): SwarmTerminalWaveStatus | undefined {
    const runtime = this.waves.get(rootSessionId)
    if (runtime === undefined || runtime.settled) return undefined
    if (childSessionId !== undefined) {
      const run = runtime.activeByChild.get(childSessionId)
      if (run !== undefined) {
        run.phase = 'aborted'
        this.lastRunByChild.set(`${rootSessionId}:${childSessionId}`, run)
      }
      runtime.activeByChild.delete(childSessionId)
      runtime.endedChildIds.add(childSessionId)
    }
    runtime.activeSlugs.delete(slug)
    for (let i = runtime.queuedIndexed.length - 1; i >= 0; i--) {
      const entry = runtime.queuedIndexed[i]
      if (entry?.task.slug === slug) {
        runtime.queuedIndexed.splice(i, 1)
        runtime.onQueuedCancel?.(entry)
      }
    }
    for (let i = runtime.queued.length - 1; i >= 0; i--) {
      if (runtime.queued[i]?.slug === slug) runtime.queued.splice(i, 1)
    }
    this.wakeSlotWaiters(runtime)
    return this.evaluateTerminalStatus(runtime)
  }

  /**
   * Release all runtime state for one root Session (called on Session disposal).
   * @param rootSessionId - root Session owning the wave and its subagents.
   */
  forgetSession(rootSessionId: string): void {
    const runtime = this.waves.get(rootSessionId)
    if (runtime !== undefined && !runtime.settled) {
      runtime.settled = true
      this.cancelQueued(runtime)
      runtime.controller.abort(new Error('Session disposed'))
      this.wakeSlotWaiters(runtime)
    }
    this.waves.delete(rootSessionId)
    this.guards.delete(rootSessionId)
    this.reworkRevisions.delete(rootSessionId)
    const prefix = `${rootSessionId}:`
    for (const key of this.lastRunByChild.keys()) {
      if (key.startsWith(prefix)) this.lastRunByChild.delete(key)
    }
    for (let i = this.recentEndedRunOrder.length - 1; i >= 0; i--) {
      const key = this.recentEndedRunOrder[i]
      if (key !== undefined && key.startsWith(prefix)) {
        this.recentEndedRunOrder.splice(i, 1)
        this.recentEndedRunKeys.delete(key)
      }
    }
  }

  /** Release all rooms' runtime state (called on plugin teardown). */
  clearAll(): void {
    for (const runtime of this.waves.values()) {
      if (!runtime.settled) {
        runtime.settled = true
        this.cancelQueued(runtime)
        runtime.controller.abort(new Error('Plugin unloaded'))
        this.wakeSlotWaiters(runtime)
      }
    }
    this.waves.clear()
    this.guards.clear()
    this.lastRunByChild.clear()
    this.recentEndedRunKeys.clear()
    this.recentEndedRunOrder.length = 0
    this.reworkRevisions.clear()
  }

  private wakeSlotWaiters(runtime: ActiveWaveRuntime): void {
    if (runtime.slotWaiters.length === 0) return
    const waiters = runtime.slotWaiters.splice(0, runtime.slotWaiters.length)
    for (const wake of waiters) wake()
  }
}

export { isCapacityError }
