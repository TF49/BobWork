/**
 * Serialized, reentrancy-safe acceptance result coordinator for Swarm rooms.
 * Defers event consumption past `SessionStore` publication via `queueMicrotask`,
 * tracks Session instances (not bare IDs) so reopened same-ID Sessions keep working,
 * distinguishes in-flight / completed / retryable events, revalidates lifecycle/task/revision
 * after every `await`, reads real `agent.model.current()`, and coordinates auto/manual rework.
 * @module @deepseek-ai/dsh-bob-swarm/acceptance-coordinator
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import { buildReworkPrompt, extractAcceptanceRecord, selectReworkTargets } from './acceptance-loop.ts'
import type {
  BobSwarmProjection,
  SwarmAcceptanceRecord,
  SwarmMemberRecord,
} from './types.ts'

const MAX_COMPLETED_KEYS = 2000

/** Queued acceptance event item captured inside `session/event` without reentering `session.append`. */
export interface QueuedAcceptanceEvent {
  readonly session: Session
  readonly sessionId: SessionId
  readonly seq: number
  readonly eventKey: string
  readonly data: unknown
  readonly task: string
  readonly revision: number | undefined
  readonly root: Agent
}

/** Host callbacks required by {@link AcceptanceCoordinator}. */
export interface AcceptanceCoordinatorHost {
  resolveRootAgent(sessionId: SessionId): Agent | undefined
  savedProvider?(sessionId: SessionId): Promise<string | undefined>
  resolveAgent?(sessionId: SessionId): Agent | undefined
  roomOf(session: Session): BobSwarmProjection
  getWorkspaceDir(session: Session): string | undefined
  recordAcceptance(root: Agent, record: SwarmAcceptanceRecord, eventKey: string): void
  recordSystemMessage(root: Agent, content: string, waveId: string, disposition: 'acceptance' | 'reply', eventKey?: string): void
  notifyAcceptance(roomTitle: string, record: SwarmAcceptanceRecord): void
  dispatchReworkWave(
    root: Agent,
    room: BobSwarmProjection,
    record: SwarmAcceptanceRecord,
    targetSlugs: readonly string[],
    prompt: string,
    nextFixRound: number,
    source: 'auto' | 'manual',
  ): Promise<void>
  flushSession(session: Session): Promise<void>
  /** Optional revision counter bumped whenever a user task or manual rework starts on a Session. */
  getReworkRevision?(sessionId: SessionId): number
}

interface UsageBudgetService {
  allowsSpending?: (id: SessionId, provider: string) => Promise<boolean>
}

function readAgentProvider(agent: Agent | undefined): string | undefined {
  const provider = agent?.model.current()?.provider
  return typeof provider === 'string' && provider !== '' ? provider : undefined
}

function resolveTargetBudgetChecks(
  root: Agent,
  room: BobSwarmProjection,
  targetSlugs: readonly string[],
  resolveAgent?: (sessionId: SessionId) => Agent | undefined,
): Array<{ readonly sessionId: SessionId; readonly provider: string }> {
  const leadProvider = readAgentProvider(root)
  const checks: Array<{ sessionId: SessionId; provider: string }> = []
  const seen = new Set<string>()
  const add = (sessionId: SessionId, provider: string | undefined): void => {
    if (provider === undefined || provider === '') return
    const key = `${sessionId}:${provider}`
    if (seen.has(key)) return
    seen.add(key)
    checks.push({ sessionId, provider })
  }

  if (targetSlugs.length === 0) {
    add(root.session.id, leadProvider)
    return checks
  }

  for (const slug of targetSlugs) {
    const member: SwarmMemberRecord | undefined = room.members.find(m => m.slug === slug)
    if (member === undefined) continue
    const liveMemberAgent = member.sessionId === undefined ? undefined : resolveAgent?.(member.sessionId)
    const effectiveProvider = readAgentProvider(liveMemberAgent) ?? member.modelRoute?.provider ?? leadProvider
    const effectiveSession = member.sessionId ?? root.session.id
    add(effectiveSession, effectiveProvider)
  }
  return checks
}

interface SessionQueueState {
  readonly session: Session
  readonly lifetime: AbortController
  tail: Promise<void>
  readonly inFlightKeys: Set<string>
  readonly completedKeys: Set<string>
  readonly completedOrder: string[]
}

/** Coordinates deferred, idempotent, per-session-instance serialized acceptance handling. */
export class AcceptanceCoordinator {
  private readonly states = new Map<Session, SessionQueueState>()
  private readonly activeById = new Map<string, SessionQueueState>()
  private readonly closedSessions = new WeakSet<Session>()
  private disposed = false

  constructor(
    private readonly ctx: {
      logger: Pick<Context['logger'], 'warn'>
      agentTeams: Pick<Context['agentTeams'], 'listTasks'>
      get(name: 'bobUsage'): unknown
    },
    private readonly host: AcceptanceCoordinatorHost,
  ) {}

  private stateOf(session: Session): SessionQueueState {
    let state = this.states.get(session)
    if (state === undefined) {
      state = {
        session,
        lifetime: new AbortController(),
        tail: Promise.resolve(),
        inFlightKeys: new Set(),
        completedKeys: new Set(),
        completedOrder: [],
      }
      const previous = this.activeById.get(session.id)
      if (previous !== undefined) this.forgetSession(previous.session)
      this.states.set(session, state)
      this.activeById.set(session.id, state)
    }
    return state
  }

  private markCompleted(state: SessionQueueState, eventKey: string): void {
    state.inFlightKeys.delete(eventKey)
    if (state.completedKeys.has(eventKey)) return
    state.completedKeys.add(eventKey)
    state.completedOrder.push(eventKey)
    while (state.completedOrder.length > MAX_COMPLETED_KEYS) {
      const oldest = state.completedOrder.shift()
      if (oldest !== undefined) state.completedKeys.delete(oldest)
    }
  }

  /**
   * Enqueue a `bob-acceptance/result` event for deferred execution after `SessionStore` finishes publishing.
   * @param session - live Session instance that published the result.
   * @param seq - committed result sequence within that Session.
   * @param data - raw acceptance payload, ignored when malformed or unowned.
   */
  enqueue(session: Session, seq: number, data: unknown): void {
    if (this.disposed) return
    if (this.closedSessions.has(session)) return
    const root = this.host.resolveRootAgent(session.id)
    if (root?.session !== session) return
    const room = this.host.roomOf(session)
    const task = room.lastUserWaveId
    const source = extractAcceptanceRecord(data, room.taskFixRounds)
    if (!task || !source || room.lastUserTurn !== source.turn) return
    const revision = this.host.getReworkRevision?.(session.id)
    const state = this.stateOf(session)
    const eventKey = `${session.id}:seq:${String(seq)}`
    if (state.inFlightKeys.has(eventKey) || state.completedKeys.has(eventKey)) return
    state.inFlightKeys.add(eventKey)

    const item: QueuedAcceptanceEvent = { session, sessionId: session.id, seq, eventKey, data, task, revision, root }
    const previous = state.tail
    // Hop out of the synchronous `session/event` dispatch frame before running any `session.append`.
    const next = previous
      .then(() => new Promise<void>((resolvePromise) => {
        queueMicrotask(resolvePromise)
      }))
      .then(async () => {
        if (!this.isItemSessionAlive(item)) {
          state.inFlightKeys.delete(eventKey)
          return
        }
        const completed = await this.processOne(item)
        if (completed) {
          this.markCompleted(state, eventKey)
        } else {
          state.inFlightKeys.delete(eventKey)
          if (this.isItemSessionAlive(item)) {
            const current = this.host.roomOf(session)
            if (current.lastAcceptance?.phase === 'waiting' && current.wave.status === 'completed'
              && this.isExecutionValid(item, root, task, revision).valid) this.resume(session)
          }
        }
      })
      .catch((err: unknown) => {
        // Leave failed event out of completedKeys so a subsequent replay or retry can run it.
        state.inFlightKeys.delete(eventKey)
        this.ctx.logger.warn('bob-swarm: acceptance queue failed for %s: %s', item.sessionId, err)
      })
    state.tail = new Promise<void>((resolve) => {
      const signal = state.lifetime.signal
      const close = (): void => { resolve() }
      signal.addEventListener('abort', close, { once: true })
      void next.then(() => {
        signal.removeEventListener('abort', close)
        resolve()
      })
    })
  }

  /**
   * Wait until all queued acceptance jobs (including jobs enqueued while draining) settle.
   * For a closed/disposed coordinator or session, returns once already-scheduled promises settle.
   * @param sessionId - optional room filter, omitted to wait for all live rooms.
   */
  async drain(sessionId?: SessionId): Promise<void> {
    const queues = (): SessionQueueState[] => Array.from(this.states.values())
      .filter(state => sessionId === undefined || state.session.id === sessionId)
    while (!this.disposed) {
      const snapshot = new Set(queues().map(state => state.tail))
      if (!snapshot.size) return
      await Promise.allSettled(snapshot)
      if (queues().every(state => snapshot.has(state.tail))) return
    }
  }

  /** Reconsider a deferred check after the owning wave settles or a Session reloads.
   * @param session - live root whose projected wave changed.
   */
  resume(session: Session): void {
    const room = this.host.roomOf(session)
    const record = room.lastAcceptance
    if (!record || !record.sourceEventKey || record.taskWaveId !== room.lastUserWaveId
      || (record.phase !== 'waiting' && record.phase !== 'failed' && record.phase !== 'pending')) return
    const seq = Number(record.sourceEventKey.split(':seq:').at(-1))
    if (!Number.isSafeInteger(seq)) return
    this.enqueue(session, seq, { turn: record.turn, outcome: { kind: 'checked', verdict: record.verdict,
      summary: record.summary, checks: record.failedChecks } })
  }

  /**
   * Mark a Session instance closed so its pending acceptance jobs exit without side effects.
   * Passing the `Session` instance allows a later reopened Session with the same ID to run cleanly.
   * Passing only a `sessionId` string closes the currently active instance registered under that ID.
   * @param sessionOrId - exact closing instance, or the current instance for the given id.
   */
  forgetSession(sessionOrId: Session | string): void {
    if (typeof sessionOrId !== 'string') this.closedSessions.add(sessionOrId)
    const state = typeof sessionOrId === 'string'
      ? this.activeById.get(sessionOrId)
      : this.states.get(sessionOrId)
    if (state === undefined) return
    state.lifetime.abort()
    this.closedSessions.add(state.session)
    state.inFlightKeys.clear()
    state.completedKeys.clear()
    state.completedOrder.length = 0
    this.states.delete(state.session)
    if (this.activeById.get(state.session.id) === state) {
      this.activeById.delete(state.session.id)
    }
  }

  /** Release all queues and prevent any future or in-flight side effects on plugin unload. */
  dispose(): void {
    this.disposed = true
    for (const state of this.states.values()) {
      state.lifetime.abort()
      this.closedSessions.add(state.session)
      state.inFlightKeys.clear()
      state.completedKeys.clear()
      state.completedOrder.length = 0
    }
    this.states.clear()
    this.activeById.clear()
  }

  private isItemSessionAlive(item: QueuedAcceptanceEvent): boolean {
    return !this.disposed && !this.closedSessions.has(item.session)
  }

  private isExecutionValid(
    item: QueuedAcceptanceEvent,
    expectedRoot: Agent,
    expectedTaskWaveId: string,
    expectedRevision: number | undefined,
  ): { readonly valid: true; readonly root: Agent; readonly room: BobSwarmProjection } | { readonly valid: false } {
    if (!this.isItemSessionAlive(item)) return { valid: false }
    const currentRoot = this.host.resolveRootAgent(item.sessionId)
    if (currentRoot === undefined || currentRoot !== expectedRoot || currentRoot.session !== item.session) {
      return { valid: false }
    }
    const latestRoom = this.host.roomOf(currentRoot.session)
    if (latestRoom.lastUserTurn !== extractAcceptanceRecord(item.data, 0)?.turn) return { valid: false }
    if (!latestRoom.isRoom) return { valid: false }
    if (latestRoom.processedAcceptanceKeys.includes(item.eventKey)) return { valid: false }
    const latestTaskWaveId = latestRoom.lastUserWaveId ?? latestRoom.wave.taskWaveId ?? latestRoom.wave.waveId
    if (expectedTaskWaveId !== '' && latestTaskWaveId !== expectedTaskWaveId) {
      return { valid: false }
    }
    if (expectedRevision !== undefined && this.host.getReworkRevision !== undefined) {
      if (this.host.getReworkRevision(item.sessionId) !== expectedRevision) {
        return { valid: false }
      }
    }
    return { valid: true, root: currentRoot, room: latestRoom }
  }

  private async processOne(item: QueuedAcceptanceEvent): Promise<boolean> {
    if (!this.isItemSessionAlive(item)) return false
    const root = this.host.resolveRootAgent(item.sessionId)
    if (root === undefined || root.session !== item.session) return false
    const room = this.host.roomOf(root.session)
    if (!room.isRoom) return false

    // Durable idempotency check across plugin restarts / replays.
    if (room.processedAcceptanceKeys.includes(item.eventKey)) {
      await this.host.flushSession(item.session)
      return true
    }

    const taskWaveId = item.task
    const currentFixRound = room.taskFixRounds
    const expectedRevision = item.revision
    if (!this.isExecutionValid(item, item.root, taskWaveId, expectedRevision).valid) return false
    const rawRecord = extractAcceptanceRecord(item.data, currentFixRound)
    if (rawRecord === undefined) return true

    // Ignore stale acceptance results belonging to an earlier turn than the latest processed acceptance in the same task.
    if (
      room.lastAcceptance !== undefined
      && room.lastAcceptance.taskWaveId === taskWaveId
      && rawRecord.turn < room.lastAcceptance.turn
    ) {
      return true
    }

    const record: SwarmAcceptanceRecord = {
      ...rawRecord,
      sourceEventKey: item.eventKey,
      ...taskWaveId === '' ? {} : { taskWaveId },
      source: 'auto',
    }

    const summaryLabel = record.verdict === 'pass' ? '通过' : record.verdict === 'partial' ? '部分通过' : '未通过'
    const failedCount = record.failedChecks.length

    if (record.verdict === 'pass' || failedCount === 0) {
      const check = this.isExecutionValid(item, root, taskWaveId, expectedRevision)
      if (!check.valid) return false
      this.host.recordAcceptance(check.root, record, item.eventKey)
      this.host.recordSystemMessage(
        check.root,
        `交付验收：${summaryLabel}。${record.summary}`,
        check.room.wave.waveId,
        'acceptance',
        `acc-msg:${item.eventKey}`,
      )
      this.host.notifyAcceptance(check.room.title, record)
      await this.host.flushSession(check.root.session)
      return true
    }

    if (room.maxFixRounds <= 0 || currentFixRound >= room.maxFixRounds) {
      const check = this.isExecutionValid(item, root, taskWaveId, expectedRevision)
      if (!check.valid) return false
      const skippedReason = room.maxFixRounds <= 0 ? '未启用自动验收返工' : '已达到最大自动返工轮次'
      const finalRecord: SwarmAcceptanceRecord = { ...record, skippedReason }
      this.host.recordAcceptance(check.root, finalRecord, item.eventKey)
      this.host.recordSystemMessage(
        check.root,
        `交付验收：${summaryLabel}（${String(failedCount)} 项待修复，${skippedReason}）。${record.summary}`,
        check.room.wave.waveId,
        'acceptance',
        `acc-msg:${item.eventKey}`,
      )
      this.host.notifyAcceptance(check.room.title, finalRecord)
      await this.host.flushSession(check.root.session)
      return true
    }

    const waiting = (current: BobSwarmProjection): boolean => {
      if (current.wave.status !== 'running' && current.wave.status !== 'fixing') return false
      if (current.lastAcceptance?.sourceEventKey !== item.eventKey) {
        this.host.recordAcceptance(root, { ...record, phase: 'waiting' }, item.eventKey)
      }
      return true
    }
    if (waiting(room)) {
      await this.host.flushSession(item.session)
      return false
    }

    // Determine actual rework targets FIRST, then evaluate spending caps for each target's effective model/provider.
    let tasks: ReturnType<Context['agentTeams']['listTasks']> = []
    try {
      tasks = this.ctx.agentTeams.listTasks(root)
    } catch (_unavailable) {
      tasks = []
    }
    const cwd = this.host.getWorkspaceDir(root.session)
    const targetSlugs = selectReworkTargets(record.failedChecks, room.members, tasks, cwd)
    const resolveAgent = this.host.resolveAgent === undefined
      ? undefined
      : (id: SessionId) => this.host.resolveAgent?.(id)
    const budgetChecks = resolveTargetBudgetChecks(root, room, targetSlugs, resolveAgent)
    const usage = this.ctx.get('bobUsage') as UsageBudgetService | undefined

    let blockedProvider: string | undefined
    let budgetError: string | undefined
    if (usage?.allowsSpending !== undefined) {
      for (const budgetCheck of budgetChecks) {
        try {
          let provider = budgetCheck.provider
          if (budgetCheck.sessionId !== root.id && !resolveAgent?.(budgetCheck.sessionId) && this.host.savedProvider) {
            const saved = await this.host.savedProvider(budgetCheck.sessionId)
            if (!this.isExecutionValid(item, root, taskWaveId, expectedRevision).valid) return false
            const selected = readAgentProvider(resolveAgent?.(budgetCheck.sessionId)) ?? saved
            if (!selected) throw new Error('无法确认成员恢复后的模型，已停止自动返工。')
            provider = selected
          }
          const allowed = await usage.allowsSpending(budgetCheck.sessionId, provider)
          // Revalidate after every single await before continuing or performing any side effect.
          if (!this.isExecutionValid(item, root, taskWaveId, expectedRevision).valid) {
            return false
          }
          if (!allowed) {
            blockedProvider = provider
            break
          }
        } catch (err: unknown) {
          if (!this.isExecutionValid(item, root, taskWaveId, expectedRevision).valid) {
            return false
          }
          budgetError = err instanceof Error ? err.message : String(err)
          this.ctx.logger.warn('bob-swarm: budget check failed for %s (%s): %s', budgetCheck.sessionId, budgetCheck.provider, budgetError)
          break
        }
      }
    }

    // Unified post-await validation for blocked, errored, and allowed branches.
    const latest = this.isExecutionValid(item, root, taskWaveId, expectedRevision)
    if (!latest.valid) return false

    if (budgetError !== undefined) {
      const skippedReason = `预算检查异常（${budgetError}）`
      const finalRecord: SwarmAcceptanceRecord = {
        ...record,
        skippedReason,
        reworkTargets: targetSlugs.length > 0 ? targetSlugs : ['lead'],
      }
      this.host.recordAcceptance(latest.root, finalRecord, item.eventKey)
      this.host.recordSystemMessage(
        latest.root,
        `交付验收：${summaryLabel}（${String(failedCount)} 项待修复）。${record.summary}`,
        latest.room.wave.waveId,
        'acceptance',
        `acc-msg:${item.eventKey}`,
      )
      this.host.recordSystemMessage(
        latest.root,
        `预算检查异常，已跳过本轮自动验收返工：${budgetError}`,
        latest.room.wave.waveId,
        'reply',
        `acc-budget-err:${item.eventKey}`,
      )
      this.host.notifyAcceptance(latest.room.title, finalRecord)
      await this.host.flushSession(latest.root.session)
      return true
    }

    if (blockedProvider !== undefined) {
      const skippedReason = `预算上限（${blockedProvider}）`
      const finalRecord: SwarmAcceptanceRecord = {
        ...record,
        skippedReason,
        reworkTargets: targetSlugs.length > 0 ? targetSlugs : ['lead'],
      }
      this.host.recordAcceptance(latest.root, finalRecord, item.eventKey)
      this.host.recordSystemMessage(
        latest.root,
        `交付验收：${summaryLabel}（${String(failedCount)} 项待修复）。${record.summary}`,
        latest.room.wave.waveId,
        'acceptance',
        `acc-msg:${item.eventKey}`,
      )
      this.host.recordSystemMessage(
        latest.root,
        `已达到预算上限（${blockedProvider}），跳过本轮自动验收返工。`,
        latest.room.wave.waveId,
        'reply',
        `acc-budget:${item.eventKey}`,
      )
      this.host.notifyAcceptance(latest.room.title, finalRecord)
      await this.host.flushSession(latest.root.session)
      return true
    }

    if (waiting(latest.room)) return false
    const nextFixRound = latest.room.taskFixRounds + 1
    const reworkRecord: SwarmAcceptanceRecord = {
      ...record, phase: 'pending',
      reworkTargets: targetSlugs.length > 0 ? targetSlugs : ['lead'],
    }
    const prior = latest.room.lastAcceptance
    const announced = prior?.sourceEventKey === item.eventKey && prior.phase !== 'waiting'
    this.host.recordAcceptance(root, reworkRecord, item.eventKey)
    if (!announced) {
      this.host.recordSystemMessage(root, `交付验收：${summaryLabel}（${String(failedCount)} 项待修复）。${record.summary}`,
        latest.room.wave.waveId, 'acceptance', `acc-msg:${item.eventKey}`)
      this.host.notifyAcceptance(latest.room.title, reworkRecord)
    }
    await this.host.flushSession(item.session)
    const ready = this.isExecutionValid(item, root, taskWaveId, expectedRevision)
    if (!ready.valid || waiting(ready.room)) return false
    try {
      await this.host.dispatchReworkWave(root, ready.room, reworkRecord, targetSlugs,
        buildReworkPrompt(reworkRecord, nextFixRound), nextFixRound, 'auto')
    } catch (error) {
      if (this.isExecutionValid(item, root, taskWaveId, expectedRevision).valid) {
        this.host.recordAcceptance(root, { ...reworkRecord, phase: 'failed' }, item.eventKey)
        await this.host.flushSession(item.session)
      }
      throw error
    }
    if (this.isExecutionValid(item, root, taskWaveId, expectedRevision).valid) {
      this.host.recordAcceptance(root, { ...reworkRecord, phase: 'accepted', fixRound: nextFixRound }, item.eventKey)
      await this.host.flushSession(item.session)
    }
    return true
  }
}
