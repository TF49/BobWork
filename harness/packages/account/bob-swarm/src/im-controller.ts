/**
 * IM bridge lifecycle controller using Cordis optional dependency injection (`ctx.inject(['bobNotify'])`).
 * Handles `bob-notify` loading before/after `bob-swarm`, hot reloads, unloads, duplicate registration prevention,
 * stable room identifiers, and notification toggles/redaction.
 * @module @deepseek-ai/dsh-bob-swarm/im-controller
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { formatSwarmRoomsList, parseSwarmImCommand } from './im-bridge.ts'
import type { BobSwarmProjection, SwarmAcceptanceRecord } from './types.ts'

interface BobNotifyBridge {
  pushNotice?: (text: string) => Promise<void>
  registerRemoteHandler?: (handler: (text: string) => Promise<string | undefined>) => () => void
}

/** Snapshot of one active room entry exposed to IM commands. */
export interface ImRoomEntry {
  readonly agent: Agent
  readonly room: BobSwarmProjection
}

/** Host callbacks required by {@link SwarmImController}. */
export interface SwarmImControllerHost {
  listActiveRooms(): ImRoomEntry[]
  sendMessage(agent: Agent, room: BobSwarmProjection, text: string): Promise<{ routedTo: readonly string[] }>
  interruptWave(agent: Agent, room: BobSwarmProjection): Promise<void>
  triggerRework(agent: Agent, room: BobSwarmProjection, record: SwarmAcceptanceRecord): Promise<{ routedTo: readonly string[] }>
}

/**
 * Compute a short, stable room reference from the root Session id.
 * @param sessionId - root Session id for this room.
 * @returns abbreviated selector shown in IM replies.
 */
export function shortRoomId(sessionId: string): string {
  return sessionId.slice(0, 8)
}

/** Manages optional `bob-notify` handler registration and outbound notification redaction. */
export class SwarmImController {
  private activeNotify: BobNotifyBridge | undefined
  private disposeCurrent: (() => void) | undefined
  private disposeInject: (() => void) | undefined

  constructor(
    private readonly ctx: Context,
    private readonly host: SwarmImControllerHost,
    private readonly notificationsEnabled: boolean,
  ) {}

  /** Attach optional Cordis injection listener for `bobNotify`. */
  start(): void {
    const scope = this.ctx.inject(['bobNotify'], (childCtx) => {
      const notify = childCtx.get('bobNotify') as BobNotifyBridge | undefined
      if (notify === undefined) return
      this.activeNotify = notify
      if (notify.registerRemoteHandler !== undefined) {
        this.disposeCurrent?.()
        const unregister = notify.registerRemoteHandler(text => this.handleCommand(text))
        this.disposeCurrent = unregister
        childCtx.effect(() => () => {
          if (this.disposeCurrent === unregister) {
            this.disposeCurrent = undefined
          }
          if (this.activeNotify === notify) {
            this.activeNotify = undefined
          }
          unregister()
        }, 'bob-swarm: bob-notify bridge')
      }
    })
    this.disposeInject = () => {
      void scope.dispose()
    }
  }

  /**
   * Push a concise, redacted notice when notifications are enabled and `bobNotify` is available.
   * @param text - outbound notification body.
   */
  notify(text: string): void {
    if (!this.notificationsEnabled) return
    const notify = this.activeNotify ?? (this.ctx.get('bobNotify') as BobNotifyBridge | undefined)
    if (notify?.pushNotice === undefined) return
    const safe = text.trim().slice(0, 500)
    if (safe === '') return
    void notify.pushNotice(safe).catch((err: unknown) => {
      this.ctx.logger.warn('bob-swarm: im notice failed: %s', err)
    })
  }

  /** Dispose injection scope and unregister any active callback. */
  dispose(): void {
    this.disposeCurrent?.()
    this.disposeCurrent = undefined
    this.activeNotify = undefined
    this.disposeInject?.()
    this.disposeInject = undefined
  }

  private resolveTarget(rooms: readonly ImRoomEntry[], ref: string | number): ImRoomEntry | undefined {
    if (typeof ref === 'number') {
      return rooms[ref - 1]
    }
    const lower = ref.trim().toLowerCase()
    return rooms.find(entry =>
      entry.agent.session.id.toLowerCase() === lower
      || shortRoomId(entry.agent.session.id).toLowerCase() === lower,
    )
  }

  private async handleCommand(raw: string): Promise<string | undefined> {
    const command = parseSwarmImCommand(raw)
    if (command === undefined) return undefined
    const rooms = this.host.listActiveRooms()
    if (command.kind === 'list') {
      return formatSwarmRoomsList(rooms.map(({ agent, room }) => ({
        shortId: shortRoomId(agent.session.id),
        title: room.title,
        mode: room.mode,
        status: room.wave.status,
        memberCount: room.members.length,
        hasFailedAcceptance: room.lastAcceptance !== undefined && room.lastAcceptance.verdict !== 'pass',
      })))
    }
    const target = this.resolveTarget(rooms, command.target)
    if (target === undefined) {
      return `未找到目标群聊 "${String(command.target)}"。发送“群聊”查看活跃房间列表与稳定 ID。`
    }
    if (command.kind === 'send') {
      const receipt = await this.host.sendMessage(target.agent, target.room, command.text)
      return `已派发至群聊「${target.room.title}」[${shortRoomId(target.agent.session.id)}]：${receipt.routedTo.map(s => `@${s}`).join('、')}`
    }
    if (command.kind === 'stop') {
      await this.host.interruptWave(target.agent, target.room)
      return `已中断群聊「${target.room.title}」[${shortRoomId(target.agent.session.id)}] 当前波次。`
    }
    const record = target.room.lastAcceptance
    if (record === undefined || record.verdict === 'pass') {
      return `群聊「${target.room.title}」[${shortRoomId(target.agent.session.id)}] 当前没有待返工的验收记录。`
    }
    const receipt = await this.host.triggerRework(target.agent, target.room, record)
    return `已发起群聊「${target.room.title}」[${shortRoomId(target.agent.session.id)}] 验收返工：${receipt.routedTo.map(s => `@${s}`).join('、')}`
  }
}
