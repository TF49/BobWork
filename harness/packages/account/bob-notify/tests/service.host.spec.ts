/**
 * The notification service with stand-in credentials, notifier, scheduled tasks, and Agents: system notifications of
 * long and scheduled turns, robot messages, the owner-only robot settings, and stop commands.
 */
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { WebSocketServer } from 'ws'
import { Context, type Volatile } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { CredentialRecord } from '@deepseek-ai/dsh-credentials/types'
import type { MessageId } from '@deepseek-ai/dsh-llm'
import { ScheduleId } from '@deepseek-ai/dsh-schedule'
import type { Session } from '@deepseek-ai/dsh-session'
import type { PeerId, RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import BobNotify, { type Config } from '../src/index.ts'
import type { SystemNotification } from '../src/types.ts'
import { eventsOf, failure, sessionOf, stopped } from './session-events.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    /** Test-only non-owner caller of the notification Remote methods. */
    'bob-notify-test-guest': { readonly kind: 'bob-notify-test-guest' }
  }
}

const GATEWAY = 'https://gateway.example/open'
const WECOM = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=wecom-key1'
const FEISHU = 'https://open.feishu.cn/open-apis/bot/v2/hook/feishu-key2'

interface Sent { readonly url: string; readonly body: Record<string, unknown> }

let sent: Sent[]
let robotAnswer: () => Response | Promise<Response>
let gatewayAnswer: () => Response | Promise<Response>
beforeEach(() => {
  sent = []
  robotAnswer = () => Response.json({ errcode: 0 })
  gatewayAnswer = () => new Response('', { status: 503 })
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init: RequestInit) => {
    if (String(url) === GATEWAY) return await gatewayAnswer()
    sent.push({ url: String(url), body: JSON.parse(init.body as string) as Record<string, unknown> })
    return await robotAnswer()
  }))
})
afterEach(() => { vi.unstubAllGlobals() })

const textOf = (message: Sent): string => {
  const body = message.body as { text?: { content: string }; content?: { text: string } }
  return body.text?.content ?? body.content?.text ?? ''
}

interface Setup {
  readonly record?: CredentialRecord
  /** Plugin configuration as cordis.yml writes it. */
  readonly config?: { readonly [K in keyof Config]?: Config[K] extends Volatile<infer V> ? V : Config[K] }
  readonly notifier?: 'none' | 'throws'
  readonly schedule?: 'none' | 'throws'
  readonly agents?: 'none'
  /** Holds the first credential read until it settles. */
  readonly gate?: Promise<void>
}

interface FakeAgent { status: 'idle' | 'running'; session: Session; cancel: ReturnType<typeof vi.fn> }

async function setup(options: Setup = {}) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  let record = options.record
  let gate = options.gate
  ctx.provide('credentials', {
    readRecord: async () => {
      const waiting = gate
      gate = undefined
      await waiting
      return record
    },
    modifyRecord: async (_key: string, mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>) => {
      record = await mutate(record)
      return record
    },
  } as never)
  const notified: SystemNotification[] = []
  if (options.notifier !== 'none') {
    ctx.provide('systemNotifier', {
      notify: (notification: SystemNotification) => {
        if (options.notifier === 'throws') return Promise.reject(new Error('no permission'))
        notified.push(notification)
        return Promise.resolve(true)
      },
    })
  }
  const tasks: { title: string; lastDelivery?: { messageId: MessageId } }[] = []
  if (options.schedule !== 'none') {
    ctx.provide('schedule', {
      catalog: () => options.schedule === 'throws' ? Promise.reject(new Error('locked')) : Promise.resolve(tasks),
    } as never)
  }
  const agents: FakeAgent[] = []
  if (options.agents !== 'none') ctx.provide('agents', { list: () => agents } as never)
  const fiber = ctx.plugin(BobNotify, { dingtalkGateway: GATEWAY, reconnectMs: 60_000, ...options.config })
  await fiber.await()
  const logger = ctx.bobNotify['ctx'].logger
  const warn = vi.spyOn(logger, 'warn')
  return { ctx, fiber, notified, tasks, agents, warn, record: () => record }
}

function emitter(ctx: Context, session: Session) {
  return eventsOf((event) => { ctx.emit('session/event', session, event) })
}

const grant = (payload: unknown): CredentialRecord => ({ kind: 'grant', payload })
const settle = () => new Promise(resolve => setTimeout(resolve, 20))

function guest(ctx: Context): Context {
  const signal = new AbortController().signal
  const invocation = {
    request: { namespace: 'bobNotify', method: 'imTargets', args: {} },
    service: 'bobNotify',
    peer: { id: brandString<PeerId>('guest'), ctx, principal: { kind: 'bob-notify-test-guest' }, interactions: 'answer', signal, dispose: async () => {} },
    signal,
    uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
  } satisfies RemoteInvocation
  return ctx.extend({ invocation })
}

describe('system notifications of turns', () => {
  it('reports a long turn that finished or failed, and nothing for a short, stopped, or capped one', async () => {
    let now = 0
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const { ctx, notified } = await setup({ config: { language: 'en', longTaskMs: 60_000 } })
    const main = emitter(ctx, sessionOf())
    main.user('Write the weekly report')
    main.start()
    now = 90_000
    main.end({ kind: 'completed' })
    await vi.waitFor(() => { expect(notified).toEqual([{ title: 'Task finished', body: 'Write the weekly report, took 1 min 30 s' }]) })
    main.start(2)
    now = 200_000
    main.end(failure('quota exceeded'), 2)
    await vi.waitFor(() => { expect(notified.at(-1)).toEqual({ title: 'Task failed', body: 'Write the weekly report: quota exceeded' }) })
    main.start(3)
    now = 300_000
    main.end(stopped, 3)
    main.start(4)
    now = 301_000
    main.end({ kind: 'completed' }, 4)
    main.start(5)
    now = 390_000
    main.end({ kind: 'error', error: { message: 'cap reached', code: 'SPENDING_LIMIT' } }, 5)
    const untitled = emitter(ctx, sessionOf())
    now = 400_000
    untitled.start()
    now = 500_000
    untitled.end({ kind: 'completed' })
    await vi.waitFor(() => { expect(notified.at(-1)).toEqual({ title: 'Task finished', body: 'Conversation task, took 1 min 40 s' }) })
    expect(notified).toHaveLength(3)
  })

  it('stays silent when switched off, without a notifier, and reports a notifier that fails', async () => {
    const off = await setup({ config: { taskDone: false, longTaskMs: 0 } })
    const quiet = emitter(off.ctx, sessionOf())
    quiet.start()
    quiet.end({ kind: 'completed' })
    await settle()
    expect(off.notified).toEqual([])

    const none = await setup({ notifier: 'none', config: { longTaskMs: 0 } })
    const unseen = emitter(none.ctx, sessionOf())
    unseen.start()
    unseen.end({ kind: 'completed' })
    await settle()
    expect(none.warn).not.toHaveBeenCalled()

    const broken = await setup({ notifier: 'throws', config: { longTaskMs: 0 } })
    const failing = emitter(broken.ctx, sessionOf())
    failing.start()
    failing.end({ kind: 'completed' })
    await vi.waitFor(() => { expect(broken.warn).toHaveBeenCalledWith('bob-notify: a system notification failed: %s', 'Error: no permission') })
  })
})

describe('scheduled turns', () => {
  it('notifies a failure and sends each result to every saved robot', async () => {
    const { ctx, notified, tasks, warn } = await setup({
      config: { language: 'en', longTaskMs: 3_600_000 },
      record: grant({ targets: [{ id: 'a', kind: 'wecom', url: WECOM }, { id: 'b', kind: 'feishu', url: FEISHU }] }),
    })
    tasks.push({ title: 'Morning news' }, { title: 'Daily report', lastDelivery: { messageId: brandString<MessageId>('daily') } })
    const main = emitter(ctx, sessionOf())
    main.start()
    main.scheduled('daily')
    main.report('Three items today.')
    main.end({ kind: 'completed' })
    await vi.waitFor(() => { expect(sent).toHaveLength(2) })
    expect(sent.map(textOf)).toEqual([
      '[Bob Work] Scheduled task finished: Daily report\nTook 0 s\n\nThree items today.',
      '[Bob Work] Scheduled task finished: Daily report\nTook 0 s\n\nThree items today.',
    ])
    expect(sent.map(message => message.url)).toEqual([WECOM, FEISHU])
    expect(notified).toEqual([])

    sent.length = 0
    main.start(2)
    main.scheduled('daily')
    main.end(failure('model unavailable'), 2)
    await vi.waitFor(() => { expect(sent).toHaveLength(2) })
    expect(textOf(sent[0]!)).toBe('[Bob Work] Scheduled task failed: Daily report\nmodel unavailable')
    expect(notified).toEqual([{ title: 'Scheduled task failed', body: 'Daily report: model unavailable' }])

    sent.length = 0
    robotAnswer = () => new Response('', { status: 500 })
    main.start(3)
    main.scheduled('unknown')
    main.end(stopped, 3)
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledTimes(2) })
    expect(warn).toHaveBeenCalledWith('bob-notify: a %s robot message failed: %s', 'wecom', 'ImPushError: HTTP 500')
    expect(textOf(sent[0]!)).toBe('[Bob Work] Scheduled task stopped: Conversation task')
  })

  it('describes paused and unnamed runs and leaves the system notification to its switch', async () => {
    const { ctx, notified } = await setup({
      config: { scheduleFailures: false, maxReportChars: 0 },
      record: grant({ targets: [{ id: 'a', kind: 'wecom', url: WECOM }] }),
      schedule: 'none',
    })
    const main = emitter(ctx, sessionOf())
    main.user('整理邮件')
    main.start()
    main.scheduled('m')
    main.end({ kind: 'blocked' })
    await vi.waitFor(() => { expect(sent).toHaveLength(1) })
    expect(textOf(sent[0]!)).toBe('【Bob Work】定时任务已暂停：整理邮件\n请在 Bob Work 中处理后继续。')
    main.start(2)
    main.scheduled('m')
    main.report('不会出现')
    main.end({ kind: 'completed' }, 2)
    main.start(3)
    main.scheduled('m')
    main.end(failure('超时'), 3)
    await vi.waitFor(() => { expect(sent).toHaveLength(3) })
    expect(textOf(sent[1]!)).toBe('【Bob Work】定时任务完成：整理邮件\n用时 0 秒')
    expect(notified).toEqual([])
  })

  it('reports a catalog it cannot read and names the run by its request', async () => {
    const { ctx, warn } = await setup({ schedule: 'throws', record: grant({ targets: [{ id: 'a', kind: 'wecom', url: WECOM }] }) })
    const main = emitter(ctx, sessionOf())
    main.user('日报')
    main.start()
    main.scheduled('m')
    main.end(stopped)
    await vi.waitFor(() => { expect(sent).toHaveLength(1) })
    expect(textOf(sent[0]!)).toBe('【Bob Work】定时任务已停止：日报')
    expect(warn).toHaveBeenCalledWith('bob-notify: the scheduled tasks could not be read: %s', 'Error: locked')
  })

  it('reports deliveries that failed, with or without the system notification', async () => {
    const { ctx, notified } = await setup({ config: { language: 'en' }, record: grant({ targets: [{ id: 'a', kind: 'wecom', url: WECOM }] }) })
    ctx.emit('schedule/delivery-failed', { tasks: [{ id: ScheduleId('x'), title: 'A' }, { id: ScheduleId('y'), title: 'B' }], message: 'unavailable' })
    await vi.waitFor(() => { expect(sent).toHaveLength(1) })
    expect(textOf(sent[0]!)).toBe('[Bob Work] Scheduled task did not run: A、B\nunavailable')
    expect(notified).toEqual([{ title: 'Scheduled task did not run', body: 'A、B: unavailable' }])

    const off = await setup({ config: { scheduleFailures: false } })
    off.ctx.emit('schedule/delivery-failed', { tasks: [{ id: ScheduleId('x'), title: 'A' }], message: 'unavailable' })
    await settle()
    expect(off.notified).toEqual([])
  })
})

describe('robot settings', () => {
  it('serves only the owner', async () => {
    const { ctx } = await setup()
    const other = guest(ctx).bobNotify
    const refusal = { code: 'bobNotify/owner-only' }
    await expect(other.imTargets()).rejects.toMatchObject(refusal)
    await expect(other.addImTarget({ kind: 'wecom', url: WECOM })).rejects.toMatchObject(refusal)
    await expect(other.removeImTarget('a')).rejects.toMatchObject(refusal)
    await expect(other.testImTarget('a')).rejects.toMatchObject(refusal)
    await expect(other.remoteStop()).rejects.toMatchObject(refusal)
    await expect(other.setRemoteStop(null)).rejects.toMatchObject(refusal)
  })

  it('saves, lists, tests, and removes robots without returning their addresses or secrets', async () => {
    const { ctx, record } = await setup({ config: { language: 'en' } })
    const service = ctx.bobNotify
    await expect(service.addImTarget({ kind: 'feishu', url: WECOM })).resolves.toEqual({ status: 'invalid' })
    await expect(service.addImTarget({ kind: 'wecom', url: 'x'.repeat(3000) })).rejects.toMatchObject({ code: 'bobNotify/invalid' })
    await expect(service.addImTarget({ kind: 'qq', url: WECOM } as never)).rejects.toMatchObject({ code: 'bobNotify/invalid' })
    const plain = await service.addImTarget({ kind: 'wecom', url: WECOM, secret: '  ' })
    const signed = await service.addImTarget({ kind: 'feishu', url: FEISHU, secret: 'sign-secret' })
    expect(plain).toMatchObject({ status: 'saved', target: { kind: 'wecom', address: 'qyapi.weixin.qq.com · …key1', signed: false } })
    expect(signed).toMatchObject({ status: 'saved', target: { kind: 'feishu', address: 'open.feishu.cn · …key2', signed: true } })
    const listed = await service.imTargets()
    expect(listed).toHaveLength(2)
    expect(JSON.stringify(listed)).not.toContain('wecom-key1')
    expect(JSON.stringify(record())).toContain('sign-secret')

    const id = listed[0]!.id
    await expect(service.testImTarget(id)).resolves.toEqual({ status: 'sent' })
    expect(textOf(sent[0]!)).toBe('[Bob Work] Test message: this group will receive the results and failures of scheduled tasks.')
    robotAnswer = () => Response.json({ errcode: 93000, errmsg: 'invalid webhook' })
    await expect(service.testImTarget(id)).resolves.toEqual({ status: 'failed', message: 'invalid webhook' })
    await expect(service.testImTarget('missing')).resolves.toEqual({ status: 'missing' })
    await service.removeImTarget(id)
    expect((await service.imTargets()).map(target => target.id)).toEqual([listed[1]!.id])
  })

  it('ignores and reports a saved record it cannot read', async () => {
    const { ctx, warn } = await setup({ record: grant({ targets: 'none' }) })
    await expect(ctx.bobNotify.imTargets()).resolves.toEqual([])
    expect(warn).toHaveBeenCalledWith('bob-notify: the saved robots could not be read and are ignored')
  })

  it('passes on a failure that is not the robot API’s answer', async () => {
    const { ctx } = await setup({ record: grant({ targets: [{ id: 'broken', kind: 'wecom', url: 'not a url' }] }) })
    await expect(ctx.bobNotify.testImTarget('broken')).rejects.toThrow(TypeError)
  })
})

describe('remote stop', () => {
  it('connects saved credentials at start, reports the state, and removes them', async () => {
    const { ctx, record } = await setup({ record: grant({ targets: [], remoteStop: { clientId: 'ding-id', clientSecret: 'ding-secret' } }) })
    await vi.waitFor(async () => { expect(await ctx.bobNotify.remoteStop()).toEqual({ state: 'failed', message: 'HTTP 503', clientId: 'ding-id' }) })
    await expect(ctx.bobNotify.setRemoteStop({ clientId: ' ', clientSecret: 'x' })).rejects.toMatchObject({ code: 'bobNotify/invalid' })
    let release!: () => void
    gatewayAnswer = () => new Promise<Response>((resolve) => { release = () => { resolve(new Response('', { status: 401 })) } })
    await expect(ctx.bobNotify.setRemoteStop({ clientId: 'other', clientSecret: 'secret' })).resolves.toEqual({ state: 'connecting', clientId: 'other' })
    expect(record()).toEqual(grant({ targets: [], remoteStop: { clientId: 'other', clientSecret: 'secret' } }))
    release()
    await vi.waitFor(async () => { expect(await ctx.bobNotify.remoteStop()).toEqual({ state: 'failed', message: 'HTTP 401', clientId: 'other' }) })
    await expect(ctx.bobNotify.setRemoteStop(null)).resolves.toEqual({ state: 'off' })
    expect(record()).toEqual(grant({ targets: [] }))
  })

  it('closes the connection it opens when unloaded while the saved credentials are read', async () => {
    let open!: () => void
    const gate = new Promise<void>((resolve) => { open = resolve })
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const readRecord = vi.fn(async () => {
      await gate
      return grant({ targets: [], remoteStop: { clientId: 'id', clientSecret: 'secret' } })
    })
    ctx.provide('credentials', { readRecord } as never)
    const fiber = ctx.plugin(BobNotify, { dingtalkGateway: GATEWAY })
    await vi.waitFor(() => { expect(readRecord).toHaveBeenCalled() })
    const unloaded = fiber.dispose()
    open()
    await unloaded
    await settle()
    const opened = vi.mocked(fetch).mock.calls.map(([, init]) => init?.signal?.aborted)
    expect(opened.every(aborted => aborted === true)).toBe(true)
  })

  it('lists, stops all, and stops one running top-level task', async () => {
    const { ctx, agents, tasks } = await setup({ config: { language: 'en' } })
    const service = ctx.bobNotify
    await expect(service.answer('status')).resolves.toBe('No task is running.')
    await expect(service.answer('stop')).resolves.toBe('No task is running.')
    const first = sessionOf()
    const second = sessionOf()
    const child = sessionOf('subagent')
    const events = emitter(ctx, first)
    events.user('Write the report')
    const scheduled = emitter(ctx, second)
    scheduled.start()
    scheduled.scheduled('daily')
    tasks.push({ title: 'Daily news', lastDelivery: { messageId: brandString<MessageId>('daily') } })
    const agent = (session: Session, status: FakeAgent['status'] = 'running'): FakeAgent => ({ status, session, cancel: vi.fn() })
    agents.push(agent(first), agent(sessionOf(), 'idle'), agent(child), agent(second), agent(sessionOf()))
    await expect(service.answer(' Tasks ')).resolves.toBe(
      'Running tasks:\n1. Write the report\n2. Daily news\n3. Conversation task\n\nSend "stop" to stop them all, or "stop 1" to stop the first.')
    await expect(service.answer('hello')).resolves.toBe('You can send:\ntasks: list the running tasks\nstop: stop every task\nstop 2: stop the second task')
    await expect(service.answer('stop 0')).resolves.toBe('There is no task 0. Send "tasks" to list the running tasks.')
    await expect(service.answer('stop 4')).resolves.toBe('There is no task 4. Send "tasks" to list the running tasks.')
    await expect(service.answer('停止 2')).resolves.toBe('Stopped:\n1. Daily news')
    expect(agents[3]!.cancel).toHaveBeenCalledWith({ kind: 'user' }, { keepInbox: true })
    expect(agents[0]!.cancel).not.toHaveBeenCalled()
    await expect(service.answer('stop')).resolves.toBe('Stopped:\n1. Write the report\n2. Daily news\n3. Conversation task')
    expect(agents[0]!.cancel).toHaveBeenCalledOnce()
    expect(agents[2]!.cancel).not.toHaveBeenCalled()
    ctx.emit('session/disposed', first)
    await expect(service.answer('tasks')).resolves.toContain('1. Conversation task')
  })

  it('answers robot messages over the DingTalk connection', async () => {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    onTestFinished(async () => {
      for (const socket of server.clients) socket.terminate()
      await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    })
    await once(server, 'listening')
    const connected = once(server, 'connection')
    gatewayAnswer = () => Response.json({ endpoint: `ws://127.0.0.1:${String((server.address() as AddressInfo).port)}/`, ticket: 't' })
    const { ctx, warn } = await setup({ config: { language: 'en' }, record: grant({ targets: [], remoteStop: { clientId: 'id', clientSecret: 's' } }) })
    const [socket] = await connected as [import('ws').WebSocket]
    await vi.waitFor(async () => { expect(await ctx.bobNotify.remoteStop()).toEqual({ state: 'connected', clientId: 'id' }) })
    const message = (sessionWebhook: string) => JSON.stringify({
      type: 'CALLBACK', headers: { topic: '/v1.0/im/bot/messages/get', messageId: 'm' },
      data: JSON.stringify({ text: { content: 'tasks' }, sessionWebhook }),
    })
    socket.send(message('https://oapi.dingtalk.com/robot/sendBySession?session=1'))
    await vi.waitFor(() => { expect(sent).toHaveLength(1) })
    expect(textOf(sent[0]!)).toBe('No task is running.')
    socket.send(message('https://evil.example/'))
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith('bob-notify: a robot message has no reply address') })
  })

  it('finds no running task without the Agent registry', async () => {
    const { ctx } = await setup({ agents: 'none' })
    await expect(ctx.bobNotify.answer('任务')).resolves.toBe('没有正在运行的任务。')
  })
})
