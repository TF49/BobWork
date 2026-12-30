/**
 * Model-facing Swarm tools registered dynamically for live room leads and member subagents:
 * `swarm_pass` (silent skip folded in the UI) and `swarm_post` (structured room message with hop guard
 * and cold-start member spawning on handoffs).
 * @module @deepseek-ai/dsh-bob-swarm/tools
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { TeamTaskId } from '@deepseek-ai/dsh-agent-team/types'
import { defineTool, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import { AgentToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import type { BobSwarmProjection, SwarmMemberRecord, SwarmMessageAuthor } from './types.ts'

/** Names of tools injected into Swarm room participants. */
export const SWARM_TOOL_NAMES: readonly string[] = ['swarm_pass', 'swarm_post']

/** Result returned by `swarm_post`. */
export interface SwarmPostToolResult {
  readonly ok: boolean
  readonly relayedTo: string[]
  readonly failedTargets?: string[]
  readonly notice?: string
}

/** Host callbacks required by the Swarm tools. */
export interface SwarmToolsHost {
  /** Resolve the room root Agent and projection if `agent` belongs to a Swarm room. */
  resolveParticipant(agent: Agent): {
    readonly root: Agent
    readonly room: BobSwarmProjection
    readonly author: SwarmMessageAuthor
    readonly slug: string
    readonly member?: SwarmMemberRecord
  } | undefined
  /** Record a silent pass entry on the room root timeline. */
  recordPass(root: Agent, author: SwarmMessageAuthor, slug: string, reason: string): void
  /** Record a reply entry and optionally spawn/relay mentions under the wave guard. */
  recordPost(
    root: Agent,
    sender: Agent,
    author: SwarmMessageAuthor,
    slug: string,
    content: string,
    mentions: readonly string[],
    taskId?: TeamTaskId,
    signal?: AbortSignal,
  ): Promise<SwarmPostToolResult>
}

function callingAgent(agent: Agent | undefined, toolName: string): Agent {
  if (agent === undefined) throw new ToolContextUnavailableError(`${toolName} requires a calling Agent`)
  return agent
}

/**
 * Register `swarm_pass` and `swarm_post` and keep their visibility synced with Swarm room membership.
 * @param ctx - plugin context carrying `tools`, `agents`, and `subagents`.
 * @param host - callbacks owned by `BobSwarmService`.
 * @returns disposer removing both member tools.
 */
export function registerSwarmTools(ctx: Context, host: SwarmToolsHost): () => void {
  const registry = new AgentToolRegistry()
  const syncedByRoom = new Map<string, string>()

  const sync = (agent: Agent): void => {
    registry.set(agent, host.resolveParticipant(agent) !== undefined ? SWARM_TOOL_NAMES : [])
  }
  const syncAll = (): void => {
    for (const agent of ctx.agents.list()) sync(agent)
  }

  const offCreated = ctx.on('agent/created', ({ agent }) => { sync(agent) })
  const offSubStart = ctx.on('subagent/start', ({ id }) => {
    const child = ctx.agents.get(id)
    if (child !== undefined) sync(child)
  })
  const offSessionEvent = ctx.on('session/event', (session, event) => {
    if (event.type === 'bob-swarm/room-init' || event.type === 'bob-swarm/member-upsert' || event.type === 'bob-swarm/member-remove') {
      const root = ctx.agents.get(session.id)
      if (root !== undefined) {
        sync(root)
        const participant = host.resolveParticipant(root)
        if (participant !== undefined) {
          const sig = participant.room.members.map(m => `${m.slug}:${m.sessionId ?? ''}`).join(',')
          if (syncedByRoom.get(session.id) !== sig) {
            syncedByRoom.set(session.id, sig)
            for (const member of participant.room.members) {
              if (member.sessionId === undefined) continue
              const child = ctx.agents.get(member.sessionId)
              if (child !== undefined) sync(child)
            }
          }
        }
      } else {
        syncAll()
      }
    }
  }, { global: true })
  const offDisposed = ctx.on('agent/disposed', ({ agent }) => {
    syncedByRoom.delete(agent.session.id)
    registry.set(agent, [])
  })

  const disposePass = registry.register(defineTool({
    name: 'swarm_pass',
    host: 'independent',
    description: 'Silently skip responding in the Swarm room when the current message is outside your role or already covered by teammates. Folded in the room UI to save noise.',
    parameters: {
      reason: { type: 'string', required: true, description: 'Brief internal reason for skipping (shown only when the user expands folded passes).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          skipped: { type: 'boolean', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    execute(args, exec) {
      const caller = callingAgent(exec.agent, 'swarm_pass')
      const participant = host.resolveParticipant(caller)
      if (participant === undefined) {
        return Promise.resolve({ ok: false, skipped: false })
      }
      host.recordPass(participant.root, participant.author, participant.slug, args.reason)
      return Promise.resolve({ ok: true, skipped: true })
    },
  }))

  const disposePost = registry.register(defineTool({
    name: 'swarm_post',
    host: 'independent',
    description: 'Post a concise message or status update to the shared Swarm room timeline. Optionally mention teammate slugs to hand off work (spawns unstarted teammates on demand, subject to wave hop limits).',
    parameters: {
      content: { type: 'string', required: true, description: 'Concise update, deliverable summary, or review findings.' },
      mentions: { type: 'array', items: { type: 'string' }, description: 'Optional teammate slugs to notify (e.g. ["copywriter", "reviewer"]).' },
      task_id: { type: 'string', description: 'Optional shared Team task id (e.g. "task-1") related to this update.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          relayedTo: { type: 'array', required: true, items: { type: 'string' } },
          failedTargets: { type: 'array', items: { type: 'string' } },
          notice: { type: 'string' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      const caller = callingAgent(exec.agent, 'swarm_post')
      const participant = host.resolveParticipant(caller)
      if (participant === undefined) {
        return { ok: false, relayedTo: [], notice: '当前会话不是群聊房间成员。' }
      }
      return await host.recordPost(
        participant.root,
        caller,
        participant.author,
        participant.slug,
        args.content,
        args.mentions ?? [],
        args.task_id === undefined ? undefined : brandString<TeamTaskId>(args.task_id),
        exec.signal,
      )
    },
  }))

  const disposeInclude = ctx.tools.include(registry)
  syncAll()

  return () => {
    offCreated()
    offSubStart()
    offSessionEvent()
    offDisposed()
    syncedByRoom.clear()
    disposePass()
    disposePost()
    disposeInclude()
  }
}
