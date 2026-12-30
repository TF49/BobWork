import { describe, expect, it, vi } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import BobNotifyService from '../../bob-notify/src/index.ts'
import { formatAcceptanceNotice, formatSwarmRoomsList, parseSwarmImCommand } from '../src/im-bridge.ts'
import { SwarmImController } from '../src/im-controller.ts'
import { emptySwarmState } from '../src/projection.ts'

describe('bob-swarm IM bridge & bob-notify lifecycle', () => {
  it('supports stable room IDs and redacts sensitive tokens and paths in notices', () => {
    expect(parseSwarmImCommand('群发 ab12cd34 @dev 修复一下')).toEqual({
      kind: 'send',
      target: 'ab12cd34',
      text: '@dev 修复一下',
    })
    expect(parseSwarmImCommand('停群 ab12cd34')).toEqual({ kind: 'stop', target: 'ab12cd34' })
    expect(parseSwarmImCommand('返工 ab12cd34')).toEqual({ kind: 'rework', target: 'ab12cd34' })

    const list = formatSwarmRoomsList([
      { shortId: 'ab12cd34', title: '研发群', mode: 'coordinator', status: 'failed', memberCount: 3, hasFailedAcceptance: true },
    ])
    expect(list).toContain('[ab12cd34]')
    expect(list).toContain('失败')

    const notice = formatAcceptanceNotice('研发群', {
      turn: 1,
      verdict: 'fail',
      summary: '读取 C:\\Users\\admin\\secret.env 失败，token sk-1234567890abcdef',
      failedChecks: [{ requirement: '配置', result: 'unmet', evidence: '', sources: [] }],
      fixRound: 0,
      at: 1,
    })
    expect(notice).not.toContain('sk-1234567890abcdef')
    expect(notice).not.toContain('C:\\Users\\admin\\secret.env')
    expect(notice).toContain('[已脱敏]')
    expect(notice).toContain('[本地路径]')
  })

  it('isolates crashing remote handlers inside BobNotifyService so built-in stop commands keep working', async () => {
    const ctx = new Context()
    const cancel = vi.fn()
    ctx.provide('credentials', { read: async () => undefined, write: async () => {} } as never)
    ctx.provide('agents', {
      list: () => [{
        status: 'running',
        session: { id: 's1', header: { id: 's1', origin: 'user' } },
        cancel,
      }],
    } as never)

    const notify = new BobNotifyService(ctx, {
      taskDone: { get: () => true },
      scheduleFailures: { get: () => true },
      longTaskMs: 60_000,
      language: 'zh',
      maxReportChars: 200,
      requestTimeoutMs: 5_000,
      dingtalkGateway: 'https://example.invalid',
      reconnectMs: 10_000,
    })

    const disposeBad = notify.registerRemoteHandler(async () => {
      throw new Error('extension exploded')
    })

    const reply = await notify.answer('停止 1')
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(reply).toContain('已')
    disposeBad()
    await ctx.fiber.dispose()
  })

  it('handles bob-notify starting after bob-swarm, hot-reloading, and unloading without duplicate registrations', async () => {
    const ctx = new Context()
    const sendMessage = vi.fn(async () => ({ routedTo: ['dev'] }))
    const interruptWave = vi.fn(async () => {})
    const triggerRework = vi.fn(async () => ({ routedTo: ['lead'] }))
    const sessionId = brandString<SessionId>('ab12cd34-room-uuid')

    const controller = new SwarmImController(ctx, {
      listActiveRooms: () => [{
        agent: { session: { id: sessionId } } as never,
        room: { ...emptySwarmState(0), isRoom: true, title: '测试房间' },
      }],
      sendMessage,
      interruptWave,
      triggerRework,
    }, true)

    controller.start()

    const handlersA = new Set<(text: string) => Promise<string | undefined>>()
    const pushNoticeA = vi.fn(async () => {})
    class FakeNotifyA extends Service {
      constructor(c: Context) { super(c, 'bobNotify') }
      pushNotice = pushNoticeA
      registerRemoteHandler(fn: (text: string) => Promise<string | undefined>) {
        handlersA.add(fn)
        return () => { handlersA.delete(fn) }
      }
    }

    const fiberA = await ctx.plugin(FakeNotifyA)
    expect(handlersA.size).toBe(1)

    const [handlerA] = [...handlersA]
    const listReply = await handlerA!('群聊')
    expect(listReply).toContain('[ab12cd34]')
    await handlerA!('群发 ab12cd34 你好')
    expect(sendMessage).toHaveBeenCalledTimes(1)

    controller.notify('测试通知')
    expect(pushNoticeA).toHaveBeenCalledWith('测试通知')

    // Unload bob-notify -> callback must be cleanly removed
    await fiberA.dispose()
    expect(handlersA.size).toBe(0)

    // Hot-reload new bob-notify instance -> re-registers cleanly with zero duplicates
    const handlersB = new Set<(text: string) => Promise<string | undefined>>()
    class FakeNotifyB extends Service {
      constructor(c: Context) { super(c, 'bobNotify') }
      pushNotice = vi.fn(async () => {})
      registerRemoteHandler(fn: (text: string) => Promise<string | undefined>) {
        handlersB.add(fn)
        return () => { handlersB.delete(fn) }
      }
    }
    const fiberB = await ctx.plugin(FakeNotifyB)
    expect(handlersB.size).toBe(1)

    await fiberB.dispose()
    expect(handlersB.size).toBe(0)

    controller.dispose()
    await ctx.fiber.dispose()
  })
})
