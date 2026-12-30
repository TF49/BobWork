/**
 * Member spawn, deterministic child-ID association, sibling-name reservation,
 * real `execHostPolicy` compatibility checks, and visible worktree rollback.
 * Ensures concurrent first-time cold starts never mismatch member identities,
 * re-added slugs avoid `DUPLICATE_AGENT_NAME` collisions, and `NOT_RESUMABLE`
 * child sessions can be cleanly rebound to a fresh session.
 * @module @deepseek-ai/dsh-bob-swarm/member-lifecycle
 */

import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import { ensureMemberWorktreeWithMeta, removeMemberWorktree } from './worktree.ts'
import type { BobSwarmProjection, SwarmMemberRecord, SwarmMemberWorktree } from './types.ts'

/** Structured error thrown when a room requests worktree isolation in an unsupported environment. */
export class WorktreeUnsupportedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WorktreeUnsupportedError'
  }
}

/** Result of ensuring a member subagent exists and is ready to receive messages. */
export interface EnsureMemberResult {
  readonly sessionId: SessionId
  readonly spawnedNow: boolean
  readonly member: SwarmMemberRecord
}

interface ExecHostPolicyLike {
  currentHost?: (session: Session) => { readonly kind: 'local' } | { readonly kind: 'exec-host'; readonly id: string; readonly cwd: string }
}

function readExecHostPolicy(agent: Agent): ExecHostPolicyLike | undefined {
  const ctxWithGet = agent.ctx as { get?: (name: string) => unknown } | undefined
  if (typeof ctxWithGet?.get !== 'function') return undefined
  return ctxWithGet.get('execHostPolicy') as ExecHostPolicyLike | undefined
}

function isDuplicateNameError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false
  const rec = err as { code?: unknown; message?: unknown }
  return rec.code === 'DUPLICATE_AGENT_NAME'
    || (typeof rec.message === 'string' && rec.message.includes('DUPLICATE_AGENT_NAME'))
}

/**
 * Check whether an error indicates a persisted child session can no longer be resumed.
 * @param err - failure returned by the subagent service.
 * @returns whether the diagnostic indicates an unavailable continuation.
 */
export function isNotResumableError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false
  const rec = err as { code?: unknown; message?: unknown }
  return rec.code === 'NOT_RESUMABLE'
    || (typeof rec.message === 'string' && rec.message.includes('NOT_RESUMABLE'))
}

function nextAgentName(baseSlug: string, attempt: number): string {
  if (attempt === 0) return baseSlug
  const suffix = `-${String(attempt + 1)}`
  const trimmed = baseSlug.slice(0, 32 - suffix.length).replace(/-+$/u, '') || 'm'
  return `${trimmed}${suffix}`
}

/** Manages concurrent-safe member creation, deterministic pending identity lookup, and worktree rollback. */
export class MemberLifecycleManager {
  private readonly inFlightSpawns = new Map<string, {
    session: Session
    controller: AbortController
    promise: Promise<EnsureMemberResult>
    signal: AbortSignal
  }>()
  /** Deterministic association from pre-allocated `childId` to the exact pending member record. */
  private readonly pendingByChild = new Map<string, { readonly rootSessionId: string; readonly member: SwarmMemberRecord }>()
  /** Optional fallback lookup by root + registered agent name (never scans members in array order). */
  private readonly pendingByAgentName = new Map<string, SwarmMemberRecord>()

  constructor(
    private readonly ctx: {
      subagents: {
        startActivation(spec: Parameters<Context['subagents']['startActivation']>[0] & { childId: SessionId }):
        Promise<{ childId: SessionId; dispose(): Promise<void> }>
      }
    },
    private readonly getWorkspaceDir: (root: Agent) => string | undefined,
    private readonly persistMemberUpsert: (root: Agent, member: SwarmMemberRecord) => void,
    private readonly onMemberWorktreeWarning?: (message: string) => void,
  ) {}

  /**
   * Resolve a pending member record strictly by deterministic `childId`.
   * @param rootSessionId - root Session owning the wave and its subagents.
   * @param childSessionId - child Session identifying the activation.
   * @returns pending role for this exact reservation, or undefined after release.
   */
  pendingByChildId(rootSessionId: string, childSessionId: SessionId): SwarmMemberRecord | undefined {
    const entry = this.pendingByChild.get(childSessionId)
    if (entry === undefined || entry.rootSessionId !== rootSessionId) return undefined
    return entry.member
  }

  /**
   * Resolve a pending member record strictly by exact registered agent name inside `rootSessionId`.
   * @param rootSessionId - root Session owning the wave and its subagents.
   * @param agentName - exact name reserved with the subagent service.
   * @returns pending role for this name, or undefined outside startup.
   */
  pendingByName(rootSessionId: string, agentName: string): SwarmMemberRecord | undefined {
    return this.pendingByAgentName.get(`${rootSessionId}:${agentName}`)
  }

  /**
   * Ensure the member has a live/resumable child Session id, sharing a single creation promise
   * when concurrent calls race for the same member.
   * @param root - live lead Agent owning the member roster.
   * @param room - current room settings and membership.
   * @param member - role and any existing child or worktree binding.
   * @param initialPrompt - first message delivered by the creator only.
   * @param signal - cancellation for the pending activation.
   * @param forceRespawn - whether to replace a non-resumable child.
   * @returns child binding with spawnedNow true only for the caller whose prompt created it.
   * @throws If activation fails or its ownership is revoked.
   */
  async ensureMemberReady(
    root: Agent,
    room: BobSwarmProjection,
    member: SwarmMemberRecord,
    initialPrompt: string,
    signal: AbortSignal,
    forceRespawn = false,
  ): Promise<EnsureMemberResult> {
    if (!forceRespawn && member.sessionId !== undefined) {
      return { sessionId: member.sessionId, spawnedNow: false, member }
    }
    const key = `${root.session.id}:${member.slug}`
    signal.throwIfAborted()
    const existing = this.inFlightSpawns.get(key)
    if (existing !== undefined && existing.session === root.session && !existing.signal.aborted) {
      const result = await existing.promise
      signal.throwIfAborted()
      return { ...result, spawnedNow: false }
    }
    existing?.controller.abort()
    const controller = new AbortController()
    const lifetime = AbortSignal.any([controller.signal, signal])
    const { sessionId: _oldId, ...role } = member
    const promise = Promise.resolve().then(() => this.spawnMember(root, room, role, initialPrompt, lifetime))
    const entry = { session: root.session, controller, promise, signal: lifetime }
    this.inFlightSpawns.set(key, entry)
    try {
      return await promise
    } finally {
      if (this.inFlightSpawns.get(key) === entry) this.inFlightSpawns.delete(key)
    }
  }

  /** Cancel an uncommitted binding before removing or replacing its role.
   * @param id - owning root Session.
   * @param slug - role being retired.
   */
  invalidate(id: string, slug: string): void {
    const key = `${id}:${slug}`
    this.inFlightSpawns.get(key)?.controller.abort()
    this.inFlightSpawns.delete(key)
    for (const [child, pending] of this.pendingByChild) {
      if (pending.rootSessionId === id && pending.member.slug === slug) this.pendingByChild.delete(child)
    }
  }

  /**
   * Clear any tracked in-flight markers on session disposal or teardown.
   * @param rootSessionId - root Session owning the wave and its subagents.
   */
  clearSession(rootSessionId: string): void {
    const prefix = `${rootSessionId}:`
    for (const [childId, entry] of this.pendingByChild) {
      if (entry.rootSessionId === rootSessionId) this.pendingByChild.delete(childId)
    }
    for (const key of this.pendingByAgentName.keys()) {
      if (key.startsWith(prefix)) this.pendingByAgentName.delete(key)
    }
    for (const key of this.inFlightSpawns.keys()) {
      if (key.startsWith(prefix)) {
        this.inFlightSpawns.get(key)?.controller.abort()
        this.inFlightSpawns.delete(key)
      }
    }
  }

  /** Cancel pending bindings and release role lookups on plugin unload. */
  clearAll(): void {
    for (const entry of this.inFlightSpawns.values()) entry.controller.abort()
    this.pendingByChild.clear()
    this.pendingByAgentName.clear()
    this.inFlightSpawns.clear()
  }

  private assertWorktreeSupported(root: Agent, workspaceDir: string | undefined): string {
    if (workspaceDir === undefined || workspaceDir === '') {
      throw new WorktreeUnsupportedError(
        '当前群聊启用了 Git Worktree 隔离，但会话没有绑定本地工作区目录。请为房间选择 Git 仓库工作区，或改用共享工作区模式。',
      )
    }
    const execHostPolicy = readExecHostPolicy(root)
    if (execHostPolicy !== undefined) {
      if (typeof execHostPolicy.currentHost !== 'function') {
        throw new WorktreeUnsupportedError(
          '当前执行环境策略服务（execHostPolicy）不可用，无法安全确认 Worktree 目录兼容性。',
        )
      }
      let currentHost: { readonly kind: 'local' } | { readonly kind: 'exec-host'; readonly id: string; readonly cwd: string }
      try {
        currentHost = execHostPolicy.currentHost(root.session)
      } catch (err: unknown) {
        throw new WorktreeUnsupportedError(
          `读取当前执行环境（execHostPolicy）失败，无法启用 Git Worktree：${err instanceof Error ? err.message : String(err)}`,
        )
      }
      if (currentHost.kind !== 'local') {
        throw new WorktreeUnsupportedError(
          `当前执行环境（exec-host: ${currentHost.id}）不支持为子代理指定独立工作目录（EXEC_HOST_CWD_UNSUPPORTED）。请改用本地执行环境或将群聊隔离模式切换为共享工作区。`,
        )
      }
    }
    return workspaceDir
  }

  private async spawnMember(
    root: Agent,
    room: BobSwarmProjection,
    member: SwarmMemberRecord,
    initialPrompt: string,
    signal: AbortSignal,
  ): Promise<EnsureMemberResult> {
    signal.throwIfAborted()
    let worktree: SwarmMemberWorktree | undefined = member.worktree
    let worktreeCreatedNow = false
    let workspaceDir: string | undefined

    if (room.isolation === 'worktree' && member.writeAccess === 'inherit') {
      workspaceDir = this.assertWorktreeSupported(root, this.getWorkspaceDir(root))
      const wtResult = await ensureMemberWorktreeWithMeta(
        workspaceDir,
        root.session.id,
        member.slug,
        worktree,
      )
      if (wtResult === undefined) {
        throw new WorktreeUnsupportedError(
          `无法为成员 @${member.slug} 创建 Git Worktree：工作区 "${workspaceDir}" 不是已提交的 Git 仓库。请先初始化 Git 仓库并完成首次提交，或切换为共享工作区模式。`,
        )
      }
      worktree = wtResult.worktree
      worktreeCreatedNow = wtResult.created
      if (resolve(worktree.path) === resolve(workspaceDir)) {
        this.onMemberWorktreeWarning?.(`Worktree 路径与主工作区相同: ${worktree.path}`)
      }
    }

    signal.throwIfAborted()
    // Pre-allocate a deterministic childId so concurrent cold starts bind exact identity before `startActivation` returns.
    const reservedChildId = brandString<SessionId>(randomUUID())
    const pendingMember: SwarmMemberRecord = {
      ...member,
      sessionId: reservedChildId,
      ...worktree === undefined ? {} : { worktree },
    }
    this.pendingByChild.set(reservedChildId, { rootSessionId: root.session.id, member: pendingMember })
    let activeNameKey: string | undefined

    try {
      const preferredBase = member.agentName ?? member.slug
      let usedName = preferredBase
      let childId: SessionId | undefined
      let lastError: unknown

      for (let attempt = 0; attempt < 8; attempt++) {
        signal.throwIfAborted()
        usedName = nextAgentName(preferredBase, attempt)
        if (activeNameKey !== undefined && this.pendingByAgentName.get(activeNameKey)?.sessionId === reservedChildId) {
          this.pendingByAgentName.delete(activeNameKey)
        }
        activeNameKey = `${root.session.id}:${usedName}`
        this.pendingByAgentName.set(activeNameKey, { ...pendingMember, agentName: usedName })

        try {
          const activation = await this.ctx.subagents.startActivation({
            provider: 'spawn',
            name: usedName,
            childId: reservedChildId,
            label: member.displayName,
            parent: root,
            delivery: 'parent',
            signal,
            ...worktree === undefined ? {} : { cwd: worktree.path },
            prompt: [{ type: 'text', text: initialPrompt }],
            ...member.modelRoute === undefined
              ? {}
              : {
                agentOptions: {
                  provider: member.modelRoute.provider,
                  model: member.modelRoute.model,
                  ...member.modelRoute.reasoningEffort === undefined
                    ? {}
                    : { reasoningEffort: ReasoningEffortId(member.modelRoute.reasoningEffort) },
                },
              },
          })
          if (signal.aborted) {
            await activation.dispose()
            signal.throwIfAborted()
          }
          childId = activation.childId
          break
        } catch (err: unknown) {
          lastError = err
          if (isDuplicateNameError(err) && attempt < 7) {
            continue
          }
          throw err
        }
      }

      if (childId === undefined) {
        throw lastError instanceof Error ? lastError : new Error(`无法启动成员 @${member.slug}`)
      }

      const updated: SwarmMemberRecord = {
        ...member,
        sessionId: childId,
        agentName: usedName,
        ...worktree === undefined ? {} : { worktree },
      }
      signal.throwIfAborted()
      this.persistMemberUpsert(root, updated)
      return { sessionId: childId, spawnedNow: true, member: updated }
    } catch (err: unknown) {
      if (!signal.aborted && worktreeCreatedNow && worktree !== undefined && workspaceDir !== undefined) {
        try {
          await removeMemberWorktree(workspaceDir, worktree, {
            roomId: root.session.id,
            slug: member.slug,
            confirmDiscard: true,
          })
        } catch (cleanupErr: unknown) {
          const detail = cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)
          this.onMemberWorktreeWarning?.(`成员 @${member.slug} 启动失败后回滚 Worktree 失败（${worktree.path}）：${detail}`)
        }
      }
      throw err
    } finally {
      this.pendingByChild.delete(reservedChildId)
      if (activeNameKey !== undefined && this.pendingByAgentName.get(activeNameKey)?.sessionId === reservedChildId) {
        this.pendingByAgentName.delete(activeNameKey)
      }
    }
  }
}
