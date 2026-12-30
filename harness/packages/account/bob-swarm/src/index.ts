/**
 * Bob Work Swarm Rooms service (`ctx.bobSwarm`, Remote namespace `bobSwarm`).
 * Thin Cordis service entry and Remote facade delegating wave scheduling, member lifecycle,
 * acceptance coordination, worktree isolation, and IM bridging to dedicated modules.
 * @module @deepseek-ai/dsh-bob-swarm
 */

import { randomUUID } from 'node:crypto'
import { isAbsolute, join } from 'node:path'
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { z as zod } from 'zod'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-team'
import type { TeamTaskId } from '@deepseek-ai/dsh-agent-team/types'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import { SessionLogOffset } from '@deepseek-ai/dsh-session/types'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import type { SubagentCapacity } from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-tools'
import { principalOf, Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { AcceptanceCoordinator } from './acceptance-coordinator.ts'
import { buildReworkPrompt, selectReworkTargets } from './acceptance-loop.ts'
import { formatAcceptanceNotice, formatWaveNotice } from './im-bridge.ts'
import { SwarmImController } from './im-controller.ts'
import { isNotResumableError, MemberLifecycleManager, WorktreeUnsupportedError } from './member-lifecycle.ts'
import { swarmProjectionDefinition } from './projection.ts'
import {
  buildLeadPromptSection,
  buildMemberPromptSection,
  DEFAULT_MAX_HOPS_PER_WAVE,
  DEFAULT_MAX_TURNS_PER_MEMBER,
  parseMentions,
} from './router.ts'
import { exportTemplateToSkillDirectory, parseImportedTemplateJson } from './template-export.ts'
import { roleSpecSchema, templateSchema, TemplateStore, validateRoles } from './templates.ts'
import { registerSwarmTools, type SwarmPostToolResult } from './tools.ts'
import { WaveRuntimeManager } from './wave-runtime.ts'
import {
  inspectMemberWorktree,
  mergeMemberWorktreeIntoMain,
  removeMemberWorktree,
} from './worktree.ts'
import { registerSwarmWriteGuard } from './write-guard.ts'
import type {
  BobSwarmProjection,
  ExportTemplateSkillResult,
  HarvestWorktreeResult,
  InitRoomRequest,
  SendRoomMessageReceipt,
  SendRoomMessageRequest,
  SwarmAcceptanceRecord,
  SwarmMemberRecord,
  SwarmMessageAuthor,
  SwarmRoleSpec,
  SwarmRoomMessage,
  SwarmTemplate,
  SwarmWaveKind,
  SwarmWaveState,
  SwarmWorktreeDiffSummary,
} from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Multi-agent group chat rooms and swarm orchestration service. */
    bobSwarm: BobSwarmService
  }
}

export type * from './types.ts'
export { BUILTIN_TEMPLATES, RESERVED_SLUGS, TemplateStore, TemplateStoreError } from './templates.ts'
export { parseMentions, WaveGuard } from './router.ts'
export { swarmProjectionDefinition } from './projection.ts'
export { evaluateWriteGuard, normalizeScopePath, scopesOverlap } from './write-guard.ts'
export { buildReworkPrompt, extractAcceptanceRecord, selectReworkTargets } from './acceptance-loop.ts'
export { buildSkillBundle, exportTemplateToSkillDirectory, parseImportedTemplateJson, toSkillId } from './template-export.ts'
export { formatAcceptanceNotice, formatSwarmRoomsList, formatWaveNotice, parseSwarmImCommand, redactNoticeText } from './im-bridge.ts'
export { SwarmImController } from './im-controller.ts'
export { AcceptanceCoordinator } from './acceptance-coordinator.ts'
export { MemberLifecycleManager, WorktreeUnsupportedError } from './member-lifecycle.ts'
export { ALLOWED_WAVE_TRANSITIONS, canTransitionWave, WaveRuntimeManager } from './wave-runtime.ts'
export {
  deriveWorktreeIdentity,
  ensureMemberWorktree,
  ensureMemberWorktreeWithMeta,
  findGitRoot,
  inspectMemberWorktree,
  mergeMemberWorktreeIntoMain,
  removeMemberWorktree,
} from './worktree.ts'

/** Deployment configuration for `bob-swarm`. */
export interface Config {
  /** Absolute directory storing custom templates (`templates.json`). */
  root: string
  /** Maximum agent-to-agent relay hops allowed within one user wave. */
  maxHopsPerWave: number
  /** Maximum turns one member may take within one user wave. */
  maxTurnsPerMember: number
  /** Whether to push wave/acceptance notices to `bob-notify` group robots. */
  imNotifications: boolean
  /** Optional list of additional absolute roots allowed for template skill exports. */
  exportAllowedRoots: string[]
}

/** Config input as written in a Loader row. */
export type ConfigInput = Pick<Config, 'root'> & Partial<Omit<Config, 'root'>>

const initRoomSchema = zod.object({
  sessionId: zod.string().min(1),
  templateId: zod.string().optional(),
  title: zod.string().trim().min(1).max(80),
  mode: zod.enum(['coordinator', 'roundtable']),
  isolation: zod.enum(['shared', 'worktree']).optional(),
  maxFixRounds: zod.number().int().min(0).max(5).optional(),
  maxConcurrency: zod.number().int().min(1).max(16).optional(),
  leadPrompt: zod.string().max(4000),
  roles: zod.array(roleSpecSchema).min(1).max(12),
}).strict()

const sendMessageSchema = zod.object({
  sessionId: zod.string().min(1),
  text: zod.string().min(1).max(20_000),
  mentions: zod.array(zod.string().min(1)).max(16).optional(),
}).strict()

function textOf(blocks: readonly ContentBlock[]): string {
  return blocks
    .flatMap(block => (block.type === 'text' ? [block.text] : []))
    .join('\n')
    .trim()
}

function invalid(message: string): never {
  throw new RemoteError('bobSwarm/invalid', message, {})
}

function notFound(message: string): never {
  throw new RemoteError('bobSwarm/not-found', message, {})
}

function busy(message: string): never {
  throw new RemoteError('bobSwarm/busy', message, {})
}

function confirmRequired(message: string): never {
  throw new RemoteError('bobSwarm/confirm-required', message, {})
}

/** Host service owning Swarm room templates, projections, @mention routing, and member tools. */
export default class BobSwarmService extends TypertRemoteService {
  static inject = ['agents', 'sessions', 'sessionProjections', 'subagents', 'agentTeams', 'tools', 'systemPrompt']

  static Config: z<ConfigInput, Config> = z.object({
    root: z.string().required().description('Absolute directory storing custom Swarm room templates.'),
    maxHopsPerWave: z.number().step(1).min(1).max(32).default(DEFAULT_MAX_HOPS_PER_WAVE)
      .description('Maximum agent-to-agent relay hops allowed within one wave.'),
    maxTurnsPerMember: z.number().step(1).min(1).max(16).default(DEFAULT_MAX_TURNS_PER_MEMBER)
      .description('Maximum turns one member may take within one wave.'),
    imNotifications: z.boolean().default(true)
      .description('Whether to send Swarm wave and acceptance notices through bob-notify.'),
    exportAllowedRoots: z.array(z.string()).default([])
      .description('Additional absolute root directories permitted for exporting template skill bundles.'),
  })

  private readonly templates: TemplateStore
  private readonly waves: WaveRuntimeManager
  private readonly members: MemberLifecycleManager
  private readonly acceptance: AcceptanceCoordinator
  private readonly im: SwarmImController
  private readonly imNotifications: boolean
  private readonly exportAllowedRoots: readonly string[]
  private projection!: ProjectionHandle<BobSwarmProjection>
  private disposeTools: (() => void) | undefined
  private disposeWriteGuard: (() => void) | undefined

  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'bobSwarm', { namespace: 'bobSwarm' })
    if (!isAbsolute(config.root)) {
      throw new Error(`bob-swarm: root must be an absolute path, received "${config.root}"`)
    }
    this.imNotifications = config.imNotifications
    this.exportAllowedRoots = config.exportAllowedRoots
    this.templates = new TemplateStore(join(config.root, 'templates.json'))
    this.waves = new WaveRuntimeManager(config.maxHopsPerWave, config.maxTurnsPerMember)
    this.members = new MemberLifecycleManager(
      ctx,
      root => this.workspaceDirOf(root.session),
      (root, member) => {
        root.session.append('bob-swarm/member-upsert', { version: 1, member })
      },
      (warning) => { ctx.logger.warn('bob-swarm: %s', warning) },
    )
    this.acceptance = new AcceptanceCoordinator(ctx, {
      resolveRootAgent: id => this.ctx.agents.get(id),
      resolveAgent: id => this.ctx.agents.get(id),
      savedProvider: async (id) => {
        const query = this.ctx.get('sessionQuery')
        if (!query) return undefined
        using lease = await query.observeSession(id)
        const saved = lease.projections?.values.modelSelection?.next?.provider
        if (saved) return saved
        const identity = lease.projections?.values.subagent
        if (!identity) return undefined
        const [event] = await lease.data.readEvents(SessionLogOffset(identity.seq), SessionLogOffset(identity.seq + 1))
        return event?.type === 'subagent/descriptor' && 'agentProvider' in event.data ? event.data.agentProvider : undefined
      },
      roomOf: session => this.roomOf(session),
      getWorkspaceDir: session => this.workspaceDirOf(session),
      getReworkRevision: id => this.waves.reworkRevisionOf(id),
      recordAcceptance: (root, record) => {
        root.session.append('bob-swarm/acceptance', { version: 1, acceptance: record })
      },
      recordSystemMessage: (root, content, waveId, disposition, eventKey) => {
        this.appendMessage(root.session, {
          id: randomUUID(),
          ...eventKey === undefined ? {} : { eventKey },
          author: { kind: 'system' },
          mentions: [],
          disposition,
          content,
          waveId,
          at: Date.now(),
        })
      },
      notifyAcceptance: (title, record) => {
        this.im.notify(formatAcceptanceNotice(title, record))
      },
      dispatchReworkWave: async (root, room, record, targetSlugs, prompt, nextFixRound, source) => {
        await this.dispatchRework(root, room, record, targetSlugs, prompt, nextFixRound, source)
      },
      flushSession: async (session) => {
        await this.ctx.sessions.flush(session)
      },
    })
    this.im = new SwarmImController(
      ctx,
      {
        listActiveRooms: () => this.listActiveRoomEntries(),
        sendMessage: (agent, room, text) => this.dispatchRoomMessage(agent, room, text),
        interruptWave: (agent, room) => this.interruptRoomWave(agent, room),
        triggerRework: async (agent, room) => {
          return await this.executeManualRework(agent, room)
        },
      },
      this.imNotifications,
    )
  }

  /**
   * Wait for all currently queued acceptance events to finish (test helper).
   * @param sessionId - optional room filter, omitted to drain every room.
   */
  async drainAcceptanceQueue(sessionId?: SessionId): Promise<void> {
    await this.acceptance.drain(sessionId)
  }

  protected async [Service.init](): Promise<void> {
    this.projection = await this.ctx.sessionProjections.register(swarmProjectionDefinition)

    // Converge any stale active waves left behind by a prior crash/restart.
    this.reconcileStaleWaves()

    this.ctx.systemPrompt.section({
      name: 'bob-swarm:role',
      order: 350,
      text: ({ agent }) => {
        if (agent === undefined) return ''
        const participant = this.resolveParticipant(agent)
        if (participant === undefined) return ''
        return participant.member === undefined
          ? buildLeadPromptSection(participant.room)
          : buildMemberPromptSection(participant.room, participant.member)
      },
    })

    this.disposeTools = registerSwarmTools(this.ctx, {
      resolveParticipant: agent => this.resolveParticipant(agent),
      recordPass: (root, author, slug, reason) => { this.appendPass(root, author, slug, reason) },
      recordPost: (root, sender, author, slug, content, mentions, taskId, signal) =>
        this.appendPostAndRelay(root, sender, author, slug, content, mentions, taskId, signal),
    })

    this.disposeWriteGuard = registerSwarmWriteGuard(this.ctx, {
      resolveParticipant: agent => this.resolveParticipant(agent),
    })

    this.im.start()

    this.ctx.on('session/event', (session, event) => {
      if ((event.type as string) !== 'bob-acceptance/result') return
      this.acceptance.enqueue(session, event.seq, event.data)
    }, { global: true })

    this.ctx.on('subagent/start', (info) => {
      const parent = this.ctx.agents.get(info.parentSessionId)
      if (parent === undefined) return
      const room = this.roomOf(parent.session)
      if (!room.isRoom) return
      // Deterministic identity resolution: ignore non-Swarm helper subagents spawned by lead.
      const member = room.members.find(m => m.sessionId === info.id)
        ?? this.members.pendingByChildId(parent.session.id, info.id)
      if (member === undefined) return
      this.waves.registerSubagentStart(info.parentSessionId, info.id, member.slug, info.runId, 'event')
    })

    this.ctx.on('subagent/end', (info) => {
      // Always wake waiting bounded queues on the parent tree, even when an unrelated subagent frees capacity.
      const parent = this.ctx.agents.get(info.parentSessionId)
      this.waves.notifyCapacityChanged(parent && this.ctx.subagents.rootOf(parent).id)
      if (parent === undefined) return
      const room = this.roomOf(parent.session)
      if (!room.isRoom) return

      const member = room.members.find(m => m.sessionId === info.id)
      const runtimeNow = this.waves.currentOf(info.parentSessionId)
      const tracked = runtimeNow?.activeByChild.get(info.id)
      if (member === undefined && tracked === undefined) {
        return
      }
      const matched = this.waves.consumeSubagentEnd(
        info.parentSessionId,
        info.id,
        info.runId,
        info.stopReason,
        member?.slug ?? tracked?.slug,
      )
      if (!matched) {
        const child = this.ctx.agents.get(info.id)
        if (tracked?.ambiguous && child && runtimeNow) {
          void child.whenIdle().then(() => {
            if (this.waves.currentOf(parent.id) !== runtimeNow || runtimeNow.activeByChild.get(info.id) !== tracked
              || this.ctx.agents.get(parent.id)?.session !== parent.session) return
            runtimeNow.activeByChild.set(info.id, { ...tracked, ambiguous: false })
            const result = this.waves.consumeSubagentEnd(parent.id, info.id, undefined, 'completed')
            if (result?.terminalStatus) this.finalizeWave(parent.session, room, result.runtime.waveId, result.terminalStatus)
          }).catch((error: unknown) => { this.ctx.logger.warn('bob-swarm: child settlement failed: %s', error) })
        }
        return
      }

      const { runtime, terminalStatus } = matched
      if (member !== undefined && info.stopReason === 'completed' && !this.waves.hasPosted(runtime, member.slug, info.id)) {
        const replyText = info.lastAssistantMessage === undefined ? '' : textOf(info.lastAssistantMessage)
        if (replyText !== '') {
          this.appendMessage(parent.session, {
            id: randomUUID(),
            eventKey: `subagent-reply:${runtime.waveId}:${info.runId}`,
            author: { kind: 'member', slug: member.slug, displayName: member.displayName, sessionId: info.id },
            mentions: [],
            disposition: 'reply',
            content: replyText.slice(0, 4000),
            waveId: runtime.waveId,
            at: Date.now(),
          })
        }
      }

      if (terminalStatus !== undefined) {
        this.finalizeWave(parent.session, room, runtime.waveId, terminalStatus)
      } else {
        this.setWaveState(parent.session, this.waves.snapshot(runtime))
      }
    })

    this.ctx.on('agent/status', ({ agent, status }) => {
      if (status !== 'idle') return
      const runtime = this.waves.currentOf(agent.session.id)
      if (runtime === undefined || !runtime.isLeadOnly || runtime.settled) return
      const settled = this.waves.markLeadSettled(agent.session.id, false)
      if (settled === undefined) return
      const room = this.roomOf(agent.session)
      if (!room.isRoom) return
      this.finalizeWave(agent.session, room, settled.runtime.waveId, settled.terminalStatus)
    })

    this.ctx.on('agent/error', ({ agent, error }) => {
      const runtime = this.waves.currentOf(agent.session.id)
      if (runtime === undefined || !runtime.isLeadOnly || runtime.settled) return
      const msg = error instanceof Error ? error.message : String(error)
      const settled = this.waves.markLeadSettled(agent.session.id, true, msg)
      if (settled === undefined) return
      const room = this.roomOf(agent.session)
      if (!room.isRoom) return
      this.finalizeWave(agent.session, room, settled.runtime.waveId, settled.terminalStatus)
    })

    this.ctx.on('agent/created', ({ agent }) => {
      if (agent.session.header.origin !== 'subagent') this.reconcileStaleWaves([agent])
    })

    this.ctx.on('session/disposed', (session) => {
      this.waves.forgetSession(session.id)
      this.members.clearSession(session.id)
      // Pass the Session object so a reopened Session with the same ID can still process acceptances.
      this.acceptance.forgetSession(session)
    })

    this.ctx.on('agent/disposed', ({ agent }) => {
      this.waves.forgetSession(agent.session.id)
      this.members.clearSession(agent.session.id)
    })

    this.ctx.effect(() => () => {
      this.disposeTools?.()
      this.disposeTools = undefined
      this.disposeWriteGuard?.()
      this.disposeWriteGuard = undefined
      this.im.dispose()
      this.acceptance.dispose()
      this.waves.clearAll()
      this.members.clearAll()
    }, 'bob-swarm: runtime cleanup')
  }

  private reconcileStaleWaves(agents: Iterable<Agent> = this.ctx.agents.list()): void {
    for (const agent of agents) {
      if (agent.session.header.origin === 'subagent') continue
      const room = this.roomOf(agent.session)
      if (!room.isRoom) continue
      if (room.wave.status === 'completed') this.acceptance.resume(agent.session)
      if (room.wave.status === 'running' || room.wave.status === 'fixing' || room.wave.status === 'reviewing') {
        if (this.waves.currentOf(agent.session.id) !== undefined) continue
        // Preserve waves whose live Agent or subagents are still actively running (e.g. plugin hot reload).
        const leadStillRunning = agent.status === 'running'
        const hasLiveMember = room.members.some((m) => {
          if (m.sessionId === undefined) return false
          const memberAgent = this.ctx.agents.get(m.sessionId)
          return memberAgent?.status === 'running'
        })
        if (leadStillRunning || hasLiveMember) {
          const wave = room.wave
          const runtime = this.waves.startWave({
            rootSessionId: agent.id, waveId: wave.waveId, kind: wave.kind ?? 'user',
            initialStatus: wave.status, targetSlugs: wave.targetSlugs ?? [], isLeadOnly: leadStillRunning,
            now: wave.startedAt, ...wave.taskWaveId === undefined ? {} : { taskWaveId: wave.taskWaveId },
          })
          this.waves.guardOf(agent.id).startWave(wave.waveId, wave.hops)
          for (const slug of wave.completedSlugs ?? []) runtime.completedSlugs.add(slug)
          for (const slug of wave.failedSlugs ?? []) runtime.failedSlugs.add(slug)
          for (const slug of wave.skippedSlugs ?? []) runtime.skippedSlugs.add(slug)
          for (const member of room.members) {
            if (member.sessionId && this.ctx.agents.get(member.sessionId)?.status === 'running') {
              this.waves.registerSubagentStart(agent.id, member.sessionId, member.slug, undefined, 'launch')
            }
          }
          runtime.dispatchDone = true
          continue
        }
        const now = Date.now()
        this.setWaveState(agent.session, {
          ...room.wave,
          status: 'aborted',
          error: '服务重启后检测到未完成的遗留波次，已自动收敛为中断状态。',
          activeSlugs: [],
          queuedSlugs: [],
          updatedAt: now,
        })
      }
    }
  }

  private finalizeWave(
    session: Session,
    room: BobSwarmProjection,
    waveId: string,
    status: 'completed' | 'aborted' | 'failed',
  ): void {
    const runtime = this.waves.currentOf(session.id)
    if (runtime !== undefined && runtime.waveId === waveId) {
      this.waves.transition(runtime, status)
      this.setWaveState(session, this.waves.snapshot(runtime))
      const hops = this.waves.guardOf(session.id).currentHops()
      this.im.notify(formatWaveNotice(room.title, status, hops))
      if (status === 'completed') this.acceptance.resume(session)
      return
    }
  }

  private listActiveRoomEntries(): Array<{ agent: Agent; room: BobSwarmProjection }> {
    const entries: Array<{ agent: Agent; room: BobSwarmProjection }> = []
    for (const agent of this.ctx.agents.list()) {
      if (agent.session.header.origin === 'subagent') continue
      const room = this.roomOf(agent.session)
      if (room.isRoom) entries.push({ agent, room })
    }
    return entries
  }

  private workspaceDirOf(session: Session): string | undefined {
    const wdService = this.ctx.get('workingDirectory') as { get(s: Session): string } | undefined
    const dir = wdService?.get(session)
    return dir === undefined || dir === '' ? undefined : dir
  }

  private readBaseCapacity(root: Agent): SubagentCapacity | undefined {
    if (typeof this.ctx.subagents.capacityOf !== 'function') return undefined
    try {
      return this.ctx.subagents.capacityOf(root)
    } catch (error) {
      this.ctx.logger.warn('bob-swarm: cannot read subagent capacity: %s', error)
      return undefined
    }
  }

  private owner(): void {
    if (principalOf(this.ctx.invocation) !== undefined) {
      throw new RemoteError('bobSwarm/owner-only', '只有设备拥有者可以管理群聊与模板。', {})
    }
  }

  private roomOf(session: Session): BobSwarmProjection {
    return this.projection.stateOf(session)
  }

  private rootAgentOf(sessionId: SessionId): Agent {
    const agent = this.ctx.agents.get(sessionId)
    if (agent === undefined) {
      notFound(`未找到活跃会话: ${sessionId}`)
    }
    return this.ctx.subagents.rootOf(agent)
  }

  private resolveParticipant(agent: Agent): {
    readonly root: Agent
    readonly room: BobSwarmProjection
    readonly author: SwarmMessageAuthor
    readonly slug: string
    readonly member?: SwarmMemberRecord
  } | undefined {
    let root: Agent
    try {
      root = this.ctx.subagents.rootOf(agent)
    } catch (_unavailable) {
      return undefined
    }
    const room = this.roomOf(root.session)
    if (!room.isRoom) return undefined
    if (agent === root) {
      return { root, room, author: { kind: 'lead' }, slug: 'lead' }
    }
    const member = room.members.find(m => m.sessionId === agent.session.id)
    if (member !== undefined) {
      return {
        root,
        room,
        author: { kind: 'member', slug: member.slug, displayName: member.displayName, sessionId: agent.session.id },
        slug: member.slug,
        member,
      }
    }
    // Check deterministic pending childId map so systemPrompt and tools bind the exact role during concurrent cold starts.
    const pending = this.members.pendingByChildId(root.session.id, agent.session.id)
    if (pending !== undefined) {
      return {
        root,
        room,
        author: { kind: 'member', slug: pending.slug, displayName: pending.displayName, sessionId: agent.session.id },
        slug: pending.slug,
        member: pending,
      }
    }
    return undefined
  }

  private appendMessage(session: Session, message: SwarmRoomMessage): void {
    session.append('bob-swarm/message', { version: 1, message })
  }

  private setWaveState(session: Session, wave: SwarmWaveState): void {
    session.append('bob-swarm/wave-state', { version: 1, wave })
  }

  private appendPass(root: Agent, author: SwarmMessageAuthor, slug: string, reason: string): void {
    const room = this.roomOf(root.session)
    const waveId = this.waves.guardOf(root.session.id).currentWaveId() || room.wave.waveId
    this.waves.markPosted(root.session.id, waveId, slug, author.kind === 'member' ? author.sessionId : undefined)
    this.waves.markSkipped(root.session.id, waveId, slug)
    this.appendMessage(root.session, {
      id: randomUUID(),
      author,
      mentions: [],
      disposition: 'pass',
      content: reason.trim() || `（@${slug} 选择略过）`,
      waveId,
      at: Date.now(),
    })
  }

  private async appendPostAndRelay(
    root: Agent,
    sender: Agent,
    author: SwarmMessageAuthor,
    slug: string,
    content: string,
    rawMentions: readonly string[],
    taskId?: TeamTaskId,
    signal?: AbortSignal,
  ): Promise<SwarmPostToolResult> {
    const room = this.roomOf(root.session)
    const session = root.session
    const runtime = this.waves.currentOf(session.id)
    const relayedTo: string[] = []
    const cancelled = (): SwarmPostToolResult => ({ ok: false, relayedTo, notice: '本轮转交已取消或被替换。' })
    if (runtime === undefined || !this.waves.isCurrent(runtime) || signal?.aborted
      || this.ctx.agents.get(session.id)?.session !== session) return cancelled()
    const relaySignal = signal === undefined ? runtime.controller.signal : AbortSignal.any([signal, runtime.controller.signal])
    const live = (): boolean => !relaySignal.aborted && this.waves.isCurrent(runtime)
      && this.ctx.agents.get(session.id)?.session === session
    const guard = this.waves.guardOf(session.id)
    const waveId = runtime.waveId
    const parsed = parseMentions(rawMentions.length > 0 ? rawMentions.map(m => `@${m}`).join(' ') : content, room.members)
    const targets = parsed.isAll
      ? room.members.filter(m => m.slug !== slug)
      : parsed.mentions
        .filter(m => m !== slug)
        .map(s => room.members.find(m => m.slug === s))
        .filter((m): m is SwarmMemberRecord => m !== undefined)

    const verdict = guard.tryConsume(slug, targets.length > 0)
    if (!verdict.allowed) {
      this.appendMessage(root.session, {
        id: randomUUID(),
        author: { kind: 'system' },
        mentions: [],
        disposition: 'reply',
        content: verdict.reason,
        waveId,
        at: Date.now(),
      })
      return { ok: false, relayedTo: [], notice: verdict.reason }
    }

    this.waves.markPosted(root.session.id, waveId, slug, author.kind === 'member' ? author.sessionId : undefined)

    this.appendMessage(root.session, {
      id: randomUUID(),
      author,
      mentions: targets.map(t => t.slug),
      disposition: targets.length > 0 ? 'handoff' : 'reply',
      content: content.trim(),
      ...taskId === undefined ? {} : { taskId },
      waveId,
      at: Date.now(),
    })

    const failedTargets: string[] = []
    const errors: string[] = []

    if (targets.length > 0) {
      runtime.pendingRelays++
      try {
        for (const target of targets) {
          if (!live()) return cancelled()
          const latestRoom = this.roomOf(root.session)
          const latestMember = latestRoom.members.find(m => m.slug === target.slug)
          const relayText = `[群聊转交 · 来自 @${slug}]\n${content.trim()}`
          try {
            if (latestMember === undefined) throw new Error('成员已移除')
            const ensured = await this.deliverToMember(root, sender, latestRoom, latestMember, relayText, relaySignal)
            if (!live()) return cancelled()
            this.waves.registerSubagentStart(root.session.id, ensured.sessionId, target.slug, undefined, 'launch')
            relayedTo.push(target.slug)
          } catch (err: unknown) {
            if (!live()) return cancelled()
            failedTargets.push(target.slug)
            const msg = err instanceof Error ? err.message : String(err)
            errors.push(`@${target.slug}: ${msg}`)
            this.ctx.logger.warn('bob-swarm: relay to @%s failed: %s', target.slug, msg)
          }
        }
      } finally {
        runtime.pendingRelays--
        if (this.waves.isCurrent(runtime) && this.ctx.agents.get(session.id)?.session === session) {
          const terminal = this.waves.evaluateTerminalStatus(runtime)
          if (terminal === undefined && live()) this.setWaveState(session, this.waves.snapshot(runtime))
          if (terminal !== undefined) this.finalizeWave(session, room, waveId, terminal)
        }
      }
    }

    if (failedTargets.length > 0) {
      const okPart = relayedTo.length > 0 ? `成功：${relayedTo.map(s => `@${s}`).join('、')}；` : ''
      const notice = `成员转交部分失败（${okPart}失败：${errors.join('；')}）`
      this.appendMessage(root.session, {
        id: randomUUID(),
        author: { kind: 'system' },
        mentions: failedTargets,
        disposition: 'reply',
        content: notice,
        waveId,
        at: Date.now(),
      })
      return { ok: false, relayedTo, failedTargets, notice }
    }
    return { ok: true, relayedTo }
  }

  private async deliverToMember(
    root: Agent,
    sender: Agent,
    room: BobSwarmProjection,
    member: SwarmMemberRecord,
    prompt: string,
    signal: AbortSignal,
  ): Promise<{ readonly sessionId: SessionId; readonly spawnedNow: boolean; readonly member: SwarmMemberRecord }> {
    const session = root.session
    const runtime = this.waves.currentOf(session.id)
    const check = (): SwarmMemberRecord => {
      signal.throwIfAborted()
      if (runtime === undefined || !this.waves.isCurrent(runtime) || this.ctx.agents.get(session.id)?.session !== session) {
        throw new Error('波次已结束')
      }
      const current = this.roomOf(session).members.find(m => m.slug === member.slug)
      if (!current) throw new Error('成员已移除')
      return current
    }
    const deliver = async (id: SessionId): Promise<void> => {
      if (check().sessionId !== id) throw new Error('成员会话已变更')
      await this.ctx.subagents.sendMessage(sender, id, [{ type: 'text', text: prompt }], { signal })
      check()
    }
    const ensured = await this.members.ensureMemberReady(root, room, check(), prompt, signal)
    check()
    if (ensured.spawnedNow) return ensured
    try {
      await deliver(ensured.sessionId)
      return ensured
    } catch (err: unknown) {
      const current = check()
      if (!isNotResumableError(err) || typeof err !== 'object' || err === null
        || !('code' in err) || err.code !== 'NOT_RESUMABLE') {
        throw new Error(`消息交付结果未确认，未自动重发：${String(err)}`, { cause: err })
      }
      const rebound = await this.members.ensureMemberReady(root, this.roomOf(session), current, prompt, signal,
        current.sessionId === ensured.sessionId)
      check()
      if (!rebound.spawnedNow) await deliver(rebound.sessionId)
      check()
      return rebound
    }
  }

  private async dispatchTargetedMembers(
    root: Agent,
    room: BobSwarmProjection,
    waveId: string,
    kind: SwarmWaveKind,
    initialStatus: 'running' | 'fixing',
    targetedMembers: readonly SwarmMemberRecord[],
    buildPrompt: (member: SwarmMemberRecord) => string,
    taskWaveId?: string,
    summary?: string,
    onAdmission?: (routed: readonly string[], uncertain: boolean) => void,
  ): Promise<SendRoomMessageReceipt> {
    const isLeadOnly = targetedMembers.length === 0
    const targetSlugs = isLeadOnly ? ['lead'] : targetedMembers.map(m => m.slug)
    const runtime = this.waves.startWave({
      rootSessionId: root.session.id,
      waveId,
      kind,
      initialStatus,
      targetSlugs,
      isLeadOnly,
      ...taskWaveId === undefined ? {} : { taskWaveId },
      ...summary === undefined ? {} : { summary },
    })

    this.setWaveState(root.session, this.waves.snapshot(runtime))

    const routedTo: string[] = []
    const failedSlugs: string[] = []
    const queuedSlugs: string[] = []

    if (!isLeadOnly) {
      const baseCap = this.readBaseCapacity(root)
      const roomLimit = Math.max(1, room.maxConcurrency)
      const initialEffectiveLimit = baseCap !== undefined && baseCap.limit > 0
        ? Math.max(1, Math.min(roomLimit, Math.max(0, baseCap.limit - baseCap.running)))
        : roomLimit
      const tasks = targetedMembers.map(member => ({
        slug: member.slug,
        execute: async (signal: AbortSignal) => {
          const latestRoom = this.roomOf(root.session)
          const latestMember = latestRoom.members.find(m => m.slug === member.slug)
          if (!latestMember) throw new Error('成员已移除')
          const prompt = buildPrompt(latestMember)
          const ensured = await this.deliverToMember(root, root, latestRoom, latestMember, prompt, signal)
          return { childSessionId: ensured.sessionId }
        },
      }))

      if (tasks.length > initialEffectiveLimit) {
        for (const t of tasks.slice(initialEffectiveLimit)) queuedSlugs.push(t.slug)
      }

      const results = await this.waves.runBoundedQueue(
        runtime,
        tasks,
        {
          getRoomLimit: () => Math.max(1, this.roomOf(root.session).maxConcurrency),
          getBaseCapacity: () => this.readBaseCapacity(root),
        },
      )
      if (this.waves.currentOf(root.id) !== runtime || runtime.controller.signal.aborted
        || this.ctx.agents.get(root.id)?.session !== root.session) busy('本轮派发已取消或被替换。')
      for (const item of results) {
        if (item.status === 'started') routedTo.push(item.slug)
        else if (item.status === 'failed') failedSlugs.push(item.slug)
      }

      if (this.waves.isCurrent(runtime)) {
        const terminal = this.waves.evaluateTerminalStatus(runtime)
        if (terminal !== undefined) {
          this.finalizeWave(root.session, this.roomOf(root.session), runtime.waveId, terminal)
        } else {
          this.setWaveState(root.session, this.waves.snapshot(runtime))
        }
      }
      if (failedSlugs.length > 0) {
        this.appendMessage(root.session, {
          id: randomUUID(),
          author: { kind: 'system' },
          mentions: failedSlugs,
          disposition: 'reply',
          content: `部分成员启动失败（${failedSlugs.map(s => `@${s}`).join('、')}）：${runtime.error ?? '未知错误'}`,
          waveId,
          at: Date.now(),
        })
      }
    } else {
      const prompt = buildPrompt({
        slug: 'lead',
        displayName: '队长',
        color: '#2563eb',
        roleSummary: '',
        systemPrompt: '',
        writeAccess: 'inherit',
      })
      try {
        root.followup(createUserMessage({
          content: [{ type: 'text', text: prompt }],
          source: { kind: 'user' },
        }))
        routedTo.push('lead')
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err)
        failedSlugs.push('lead')
        this.waves.markLeadSettled(root.session.id, true, msg)
        this.finalizeWave(root.session, this.roomOf(root.session), runtime.waveId, 'failed')
      }
    }

    onAdmission?.(routedTo, runtime.error?.includes('消息交付结果未确认') === true)
    await this.ctx.sessions.flush(root.session)
    return {
      waveId,
      routedTo,
      ...queuedSlugs.length === 0 ? {} : { queuedSlugs },
      ...failedSlugs.length === 0 ? {} : { failedSlugs },
      mode: room.mode,
    }
  }

  /**
   * List all builtin and user-saved Swarm templates.
   * @returns builtins followed by validated custom templates.
   */
  @Remote
  async listTemplates(): Promise<SwarmTemplate[]> {
    this.owner()
    return await this.templates.list()
  }

  /**
   * Save or update a custom Swarm template.
   * @param template - room template to validate and persist.
   * @returns custom template after the atomic write succeeds.
   * @throws If the stored document cannot be read or validated.
   */
  @Remote
  async saveTemplate(template: SwarmTemplate): Promise<SwarmTemplate> {
    this.owner()
    try {
      return await this.templates.save(templateSchema.parse(template))
    } catch (err: unknown) {
      invalid(err instanceof Error ? err.message : String(err))
    }
  }

  /**
   * Delete a custom Swarm template by id.
   * @param id - template id, excluding protected builtins for edits.
   */
  @Remote
  async deleteTemplate(id: string): Promise<void> {
    this.owner()
    try {
      await this.templates.delete(id)
    } catch (err: unknown) {
      invalid(err instanceof Error ? err.message : String(err))
    }
  }

  /**
   * Initialize an existing root Session as a Swarm room and enable its shared Team task board.
   * @param request - room settings and initial roster for an existing root.
   * @returns projected room after enabling team tasks and flushing the Session.
   */
  @Remote
  async initRoom(request: InitRoomRequest): Promise<BobSwarmProjection> {
    this.owner()
    const parsed = initRoomSchema.safeParse(request)
    if (!parsed.success) invalid(zod.prettifyError(parsed.error))
    const data = parsed.data
    let roles: SwarmRoleSpec[]
    try {
      roles = validateRoles(data.roles)
    } catch (err: unknown) {
      invalid(err instanceof Error ? err.message : String(err))
    }
    const root = this.rootAgentOf(data.sessionId as SessionId)
    await this.ctx.agentTeams.setEnabled(root, true)
    const now = Date.now()
    root.session.append('bob-swarm/room-init', {
      version: 1,
      ...data.templateId === undefined ? {} : { templateId: data.templateId },
      title: data.title,
      mode: data.mode,
      ...data.isolation === undefined ? {} : { isolation: data.isolation },
      maxFixRounds: data.maxFixRounds ?? 1,
      maxConcurrency: data.maxConcurrency ?? 4,
      leadPrompt: data.leadPrompt,
      members: roles.map(role => ({ ...role })),
    })
    this.setWaveState(root.session, {
      waveId: '',
      status: 'idle',
      hops: 0,
      startedAt: now,
      updatedAt: now,
    })
    this.appendMessage(root.session, {
      id: randomUUID(),
      author: { kind: 'system' },
      mentions: [],
      disposition: 'reply',
      content: `群聊「${data.title}」已创建，成员：${roles.map(r => `@${r.displayName}`).join('、')}。输入 @角色 可点名直派，直接发言将按「${data.mode === 'roundtable' ? '圆桌讨论' : '队长统筹'}」模式调度。`,
      waveId: '',
      at: now,
    })
    await this.ctx.sessions.flush(root.session)
    return this.roomOf(root.session)
  }

  /**
   * Route a user message in a Swarm room to @mentioned members, all roundtable members, or the coordinator lead.
   * @param request - room id, message text and optional explicit recipients.
   * @returns wave id and per-target routing results after dispatch.
   */
  @Remote
  async sendRoomMessage(request: SendRoomMessageRequest): Promise<SendRoomMessageReceipt> {
    this.owner()
    const parsed = sendMessageSchema.safeParse(request)
    if (!parsed.success) invalid(zod.prettifyError(parsed.error))
    const data = parsed.data
    const root = this.rootAgentOf(data.sessionId as SessionId)
    const room = this.roomOf(root.session)
    if (!room.isRoom) invalid('目标会话尚未初始化为群聊房间。')
    return await this.dispatchRoomMessage(root, room, data.text, data.mentions)
  }

  private async dispatchRoomMessage(
    root: Agent,
    room: BobSwarmProjection,
    text: string,
    explicitMentions?: readonly string[],
  ): Promise<SendRoomMessageReceipt> {
    const now = Date.now()
    const waveId = `wave-${randomUUID().slice(0, 8)}`
    const mentionInfo = explicitMentions && explicitMentions.length > 0
      ? {
        mentions: explicitMentions.filter(slug => room.members.some(m => m.slug === slug)),
        isAll: explicitMentions.includes('all'),
        cleanText: text.trim(),
      }
      : parseMentions(text, room.members)

    this.appendMessage(root.session, {
      id: randomUUID(),
      author: { kind: 'user' },
      mentions: mentionInfo.isAll ? ['all'] : mentionInfo.mentions,
      disposition: 'reply',
      content: mentionInfo.cleanText,
      waveId,
      at: now,
    })

    // Never truncate with slice(0, maxConcurrency); pass ALL targeted members into the bounded queue.
    const targetedMembers = mentionInfo.isAll
      ? room.members
      : mentionInfo.mentions.length > 0
        ? mentionInfo.mentions
          .map(slug => room.members.find(m => m.slug === slug))
          .filter((m): m is SwarmMemberRecord => m !== undefined)
        : room.mode === 'roundtable'
          ? room.members
          : []

    return await this.dispatchTargetedMembers(
      root,
      room,
      waveId,
      'user',
      'running',
      targetedMembers,
      member => (member.slug === 'lead'
        ? mentionInfo.cleanText
        : `[群聊指令 · 波次 ${waveId}]\n用户发言：${mentionInfo.cleanText}\n\n请按你的角色（${member.displayName} / @${member.slug}）处理；如与你职责无关或无需补充，请调用 swarm_pass(reason) 静默跳过。`),
      waveId,
    )
  }

  /**
   * Add or update a member role in a room.
   * @param sessionId - root Session id for this room.
   * @param role - role settings keyed by slug, preserving its current child binding.
   * @returns updated projection after the roster change is flushed.
   */
  @Remote
  async upsertMember(sessionId: SessionId, role: SwarmRoleSpec): Promise<BobSwarmProjection> {
    this.owner()
    const parsedRole = roleSpecSchema.safeParse(role)
    if (!parsedRole.success) invalid(zod.prettifyError(parsedRole.error))
    const root = this.rootAgentOf(sessionId)
    const room = this.roomOf(root.session)
    if (!room.isRoom) invalid('目标会话尚未初始化为群聊房间。')
    const existing = room.members.find(m => m.slug === parsedRole.data.slug)
    if (!existing && room.members.length >= 12) invalid('房间最多可设置 12 个角色。')
    const next: SwarmMemberRecord = {
      ...parsedRole.data,
      ...existing?.sessionId === undefined ? {} : { sessionId: existing.sessionId },
      ...existing?.agentName === undefined ? {} : { agentName: existing.agentName },
      ...existing?.worktree === undefined ? {} : { worktree: existing.worktree },
    }
    this.members.invalidate(root.id, next.slug)
    root.session.append('bob-swarm/member-upsert', { version: 1, member: next })
    await this.ctx.sessions.flush(root.session)
    return this.roomOf(root.session)
  }

  /**
   * Remove a member role from a room (interrupting it if currently active).
   * @param sessionId - root Session id for this room.
   * @param slug - member identifier within the room.
   * @returns projection with the retired child removed from routing.
   */
  @Remote
  async removeMember(sessionId: SessionId, slug: string): Promise<BobSwarmProjection> {
    this.owner()
    const root = this.rootAgentOf(sessionId)
    const room = this.roomOf(root.session)
    if (!room.isRoom) invalid('目标会话尚未初始化为群聊房间。')
    const member = room.members.find(m => m.slug === slug)
    if (member === undefined) notFound(`未找到群成员: @${slug}`)
    if (member.sessionId !== undefined) {
      this.ctx.subagents.interrupt(member.sessionId, { kind: 'user' })
    }
    this.members.invalidate(root.id, slug)
    const terminal = this.waves.forgetMember(root.session.id, slug, member.sessionId)
    root.session.append('bob-swarm/member-remove', { version: 1, slug })
    if (terminal !== undefined) {
      const runtime = this.waves.currentOf(root.session.id)
      this.finalizeWave(root.session, this.roomOf(root.session), runtime?.waveId ?? room.wave.waveId, terminal)
    }
    await this.ctx.sessions.flush(root.session)
    return this.roomOf(root.session)
  }

  /**
   * Interrupt one running member in a Swarm room.
   * @param sessionId - root Session id for this room.
   * @param slug - member identifier within the room.
   */
  @Remote
  interruptMember(sessionId: SessionId, slug: string): Promise<void> {
    this.owner()
    const root = this.rootAgentOf(sessionId)
    const room = this.roomOf(root.session)
    const member = room.members.find(m => m.slug === slug)
    if (member === undefined) notFound(`未找到群成员: @${slug}`)
    if (member.sessionId !== undefined) {
      this.ctx.subagents.interrupt(member.sessionId, { kind: 'user' })
    }
    return Promise.resolve()
  }

  /**
   * Interrupt lead, every active member, and all queued tasks in a Swarm room wave.
   * @param sessionId - root Session id for this room.
   */
  @Remote
  async interruptWave(sessionId: SessionId): Promise<void> {
    this.owner()
    const root = this.rootAgentOf(sessionId)
    const room = this.roomOf(root.session)
    await this.interruptRoomWave(root, room)
  }

  private async interruptRoomWave(root: Agent, room: BobSwarmProjection): Promise<void> {
    const aborted = this.waves.abortWave(root.session.id)
    // Cancel lead if supported on the live Agent.
    const cancelFn = (root as { cancel?: (reason: { kind: 'user' }, opts?: { keepInbox?: boolean }) => void }).cancel
    if (typeof cancelFn === 'function') {
      try {
        cancelFn.call(root, { kind: 'user' }, { keepInbox: true })
      } catch (_ignored) {
        // Non-fatal if lead is already idle.
      }
    }
    const childIds = new Set<SessionId>(aborted.activeChildIds)
    for (const member of room.members) {
      if (member.sessionId !== undefined) childIds.add(member.sessionId)
    }
    for (const childId of childIds) {
      this.ctx.subagents.interrupt(childId, { kind: 'user' })
    }

    const now = Date.now()
    const waveState = aborted.runtime !== undefined
      ? this.waves.snapshot(aborted.runtime, now)
      : {
        ...room.wave,
        status: 'aborted' as const,
        activeSlugs: [],
        queuedSlugs: [],
        updatedAt: now,
      }
    this.setWaveState(root.session, waveState)
    const cancelSuffix = aborted.cancelledSlugs.length > 0
      ? `（同时取消待启动成员：${aborted.cancelledSlugs.map(s => `@${s}`).join('、')}）`
      : ''
    this.appendMessage(root.session, {
      id: randomUUID(),
      author: { kind: 'system' },
      mentions: [],
      disposition: 'reply',
      content: `已中断本轮蜂群执行${cancelSuffix}。`,
      waveId: waveState.waveId,
      at: now,
    })
    this.im.notify(formatWaveNotice(room.title, 'aborted', waveState.hops))
    await this.ctx.sessions.flush(root.session)
  }

  private prepareRework(
    root: Agent,
    room: BobSwarmProjection,
    record: SwarmAcceptanceRecord,
    nextFixRound: number,
  ): { targetSlugs: string[]; prompt: string } {
    let tasks: ReturnType<Context['agentTeams']['listTasks']> = []
    try {
      tasks = this.ctx.agentTeams.listTasks(root)
    } catch (_unavailable) {
      tasks = []
    }
    const cwd = this.workspaceDirOf(root.session)
    const targetSlugs = selectReworkTargets(record.failedChecks, room.members, tasks, cwd)
    const prompt = buildReworkPrompt(record, nextFixRound)
    return { targetSlugs, prompt }
  }

  private async dispatchRework(
    root: Agent,
    room: BobSwarmProjection,
    record: SwarmAcceptanceRecord,
    targetSlugs: readonly string[],
    prompt: string,
    nextFixRound: number,
    source: 'auto' | 'manual',
  ): Promise<SendRoomMessageReceipt> {
    const now = Date.now()
    const waveId = `fix-${source}-${String(nextFixRound)}-${randomUUID().slice(0, 6)}`
    const taskWaveId = record.taskWaveId ?? room.lastUserWaveId ?? room.wave.taskWaveId ?? room.wave.waveId

    const onAdmission = (routed: readonly string[], uncertain: boolean): void => {
      if (routed.length === 0 && !uncertain) throw new Error('返工派发失败，未受理任何目标。')
      root.session.append('bob-swarm/acceptance', {
        version: 1,
        acceptance: {
          ...record,
          fixRound: nextFixRound,
          phase: this.waves.currentOf(root.id)?.settled ? 'completed' : 'accepted',
          source,
          reworkTargets: [...routed],
          at: now,
        },
      })
      this.appendMessage(root.session, {
        id: randomUUID(),
        author: { kind: 'system' },
        mentions: [...targetSlugs],
        disposition: 'handoff',
        content: `已发起第 ${String(nextFixRound)} 轮${source === 'manual' ? '手动' : '自动'}验收返工，派发至：${
          targetSlugs.length > 0 ? targetSlugs.map(s => `@${s}`).join('、') : '@lead（统筹修复）'
        }`,
        waveId,
        at: now,
      })
    }

    const targetedMembers = targetSlugs
      .map(slug => room.members.find(m => m.slug === slug))
      .filter((m): m is SwarmMemberRecord => m !== undefined)

    return await this.dispatchTargetedMembers(
      root,
      room,
      waveId,
      source === 'manual' ? 'rework-manual' : 'rework-auto',
      'fixing',
      targetedMembers,
      () => prompt,
      taskWaveId,
      `第 ${String(nextFixRound)} 轮${source === 'manual' ? '手动' : '自动'}验收返工`,
      onAdmission,
    )
  }

  private async executeManualRework(root: Agent, room: BobSwarmProjection): Promise<SendRoomMessageReceipt> {
    if (!room.isRoom) invalid('目标会话尚未初始化为群聊房间。')
    const record = room.lastAcceptance
    if (record === undefined) invalid('当前群聊还没有可返工的验收记录。')
    if (record.verdict === 'pass') invalid('当前验收已通过，无需返工。')
    if (room.wave.status === 'fixing' || room.wave.status === 'running') {
      busy('当前已有正在执行或返工中的波次，请等待完成或先中断后再手动发起返工。')
    }
    if (
      record.taskWaveId !== undefined
      && room.lastUserWaveId !== undefined
      && record.taskWaveId !== room.lastUserWaveId
    ) {
      invalid('该验收记录属于上一项用户任务，请等待当前任务验收完成后再发起返工。')
    }
    // Bump revision immediately before awaiting anything so in-flight auto rework yields to manual rework.
    this.waves.bumpReworkRevision(root.session.id)
    const nextRound = room.taskFixRounds + 1
    const { targetSlugs, prompt } = this.prepareRework(root, room, record, nextRound)
    return await this.dispatchRework(root, room, record, targetSlugs, prompt, nextRound, 'manual')
  }

  /**
   * Manually dispatch a rework wave from the room's latest non-passing acceptance result.
   * @param sessionId - root Session id for this room.
   * @returns routing receipt for the next manual round.
   */
  @Remote
  async triggerAcceptanceRework(sessionId: SessionId): Promise<SendRoomMessageReceipt> {
    this.owner()
    const root = this.rootAgentOf(sessionId)
    const room = this.roomOf(root.session)
    return await this.executeManualRework(root, room)
  }

  /**
   * List diff summaries for all members running inside isolated Git worktrees (keeps error entries visible).
   * @param sessionId - root Session id for this room.
   * @returns per-member change summaries including individual inspection errors.
   */
  @Remote
  async listWorktreeDiffs(sessionId: SessionId): Promise<SwarmWorktreeDiffSummary[]> {
    this.owner()
    const root = this.rootAgentOf(sessionId)
    const room = this.roomOf(root.session)
    if (!room.isRoom) invalid('目标会话尚未初始化为群聊房间。')
    const results: SwarmWorktreeDiffSummary[] = []
    for (const member of room.members) {
      if (member.worktree === undefined) continue
      try {
        const summary = await inspectMemberWorktree(member)
        if (summary !== undefined) results.push(summary)
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err)
        this.ctx.logger.warn('bob-swarm: inspect worktree failed for @%s: %s', member.slug, message)
        results.push({
          slug: member.slug,
          displayName: member.displayName,
          branch: member.worktree.branch,
          path: member.worktree.path,
          baseRef: member.worktree.baseRef,
          ...member.worktree.status === undefined ? {} : { status: member.worktree.status },
          changedFiles: [],
          untrackedFiles: [],
          additions: 0,
          deletions: 0,
          diffPreview: '',
          clean: true,
          error: message,
        })
      }
    }
    return results
  }

  /**
   * Safely harvest one member's isolated Git worktree patch into the main working tree.
   * @param sessionId - root Session id for this room.
   * @param slug - member identifier within the room.
   * @returns merge outcome with any conflict or recovery detail.
   */
  @Remote
  async mergeMemberWorktree(sessionId: SessionId, slug: string): Promise<HarvestWorktreeResult> {
    this.owner()
    const root = this.rootAgentOf(sessionId)
    const room = this.roomOf(root.session)
    const member = room.members.find(m => m.slug === slug)
    if (member === undefined) notFound(`未找到群成员: @${slug}`)
    if (member.worktree === undefined) invalid(`成员 @${slug} 未启用独立 Git Worktree。`)
    if (this.waves.isMemberActive(root.session.id, slug)) {
      busy(`成员 @${slug} 正在运行中，禁止合并其 Worktree。请等待结束或先中断该成员。`)
    }
    const workspaceDir = this.workspaceDirOf(root.session)
    if (workspaceDir === undefined) invalid('无法读取主工作区路径。')
    let res: HarvestWorktreeResult
    try {
      res = await mergeMemberWorktreeIntoMain(workspaceDir, member.worktree, {
        roomId: root.session.id,
        slug,
      })
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      return { ok: false, message: msg, appliedFiles: 0 }
    }
    if (res.ok && res.mergedTree !== undefined) {
      root.session.append('bob-swarm/member-upsert', {
        version: 1,
        member: {
          ...member,
          worktree: {
            ...member.worktree,
            status: 'merged',
            lastMergedTree: res.mergedTree,
            updatedAt: Date.now(),
          },
        },
      })
    }
    this.appendMessage(root.session, {
      id: randomUUID(),
      author: { kind: 'system' },
      mentions: [slug],
      disposition: 'reply',
      content: `Worktree 合入（@${slug}）：${res.message}`,
      waveId: room.wave.waveId,
      at: Date.now(),
    })
    await this.ctx.sessions.flush(root.session)
    return res
  }

  /**
   * Discard one member's isolated Git worktree and detach its metadata only after removal succeeds.
   * @param sessionId - root Session id for this room.
   * @param slug - member identifier within the room.
   * @param confirmDiscard - explicit consent to remove unmerged changes.
   * @throws When an active member or unconfirmed changes prevent removal.
   */
  @Remote
  async discardMemberWorktree(sessionId: SessionId, slug: string, confirmDiscard?: boolean): Promise<void> {
    this.owner()
    const root = this.rootAgentOf(sessionId)
    const room = this.roomOf(root.session)
    const member = room.members.find(m => m.slug === slug)
    if (member === undefined) notFound(`未找到群成员: @${slug}`)
    if (member.worktree === undefined) return
    if (this.waves.isMemberActive(root.session.id, slug)) {
      busy(`成员 @${slug} 正在运行中，禁止清理其 Worktree。请等待结束或先中断该成员。`)
    }
    const workspaceDir = this.workspaceDirOf(root.session)
    if (workspaceDir === undefined) invalid('无法读取主工作区路径，无法验证 Worktree 归属。')

    try {
      await removeMemberWorktree(workspaceDir, member.worktree, {
        roomId: root.session.id,
        slug,
        confirmDiscard: confirmDiscard === true,
      })
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      if (msg.includes('未合并改动')) {
        confirmRequired(msg)
      }
      invalid(msg)
    }

    const { worktree: _removed, ...rest } = member
    root.session.append('bob-swarm/member-upsert', { version: 1, member: rest })
    this.appendMessage(root.session, {
      id: randomUUID(),
      author: { kind: 'system' },
      mentions: [slug],
      disposition: 'reply',
      content: `已清理成员 @${slug} 的独立 Worktree（${member.worktree.branch}）。`,
      waveId: room.wave.waveId,
      at: Date.now(),
    })
    await this.ctx.sessions.flush(root.session)
  }

  /**
   * Export a builtin or custom Swarm template into a `skills-library/`-compatible directory bundle.
   * @param id - template id, excluding protected builtins for edits.
   * @param targetDir - optional export destination under an allowed root.
   * @returns published skill id and destination directory.
   */
  @Remote
  async exportTemplateSkill(id: string, targetDir?: string): Promise<ExportTemplateSkillResult> {
    this.owner()
    const list = await this.templates.list()
    const template = list.find(item => item.id === id)
    if (template === undefined) notFound(`未找到模板: ${id}`)
    const defaultExportRoot = join(this.config.root, 'exports')
    const root = targetDir !== undefined && targetDir.trim() !== ''
      ? targetDir.trim()
      : defaultExportRoot
    if (!isAbsolute(root)) invalid('导出目录必须为绝对路径。')
    const allowedRoots = [defaultExportRoot, ...this.exportAllowedRoots]
    try {
      return await exportTemplateToSkillDirectory(template, root, { allowedRoots })
    } catch (err: unknown) {
      invalid(err instanceof Error ? err.message : String(err))
    }
  }

  /**
   * Import and persist a custom Swarm template from a JSON string.
   * @param rawJson - template file contents supplied by the owner.
   * @returns validated template under its newly assigned custom id.
   */
  @Remote
  async importTemplateJson(rawJson: string): Promise<SwarmTemplate> {
    this.owner()
    try {
      const template = parseImportedTemplateJson(rawJson)
      return await this.templates.save(template)
    } catch (err: unknown) {
      invalid(err instanceof Error ? err.message : String(err))
    }
  }
}

export { WorktreeUnsupportedError as BobSwarmWorktreeUnsupportedError }
