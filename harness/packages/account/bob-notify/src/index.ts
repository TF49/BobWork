/**
 * Notifications for Bob Work. A system notification reports a long task that finished or failed and a scheduled task
 * that failed or did not run; the results and failures of scheduled tasks go to WeCom, Feishu, and DingTalk group
 * robots; and a DingTalk robot connected in Stream mode stops running tasks on command. The browser half adds the
 * switches and the robot settings to the Notifications group of the general settings.
 * @module @deepseek-ai/dsh-bob-notify
 */
import { randomUUID } from 'node:crypto'
import type { Context, Volatile } from '@deepseek-ai/cordis'
import { Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { z as zod } from 'zod'
import type { MessageId } from '@deepseek-ai/dsh-llm'
import type { ScheduleDeliveryFailure } from '@deepseek-ai/dsh-schedule'
import type {} from '@deepseek-ai/dsh-session'
import type { Agent } from '@deepseek-ai/dsh-agent/types'
import { principalOf, Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { ImPushError, maskAddress, parseWebhook, pushText, type ImTarget } from './im.ts'
import { RemoteStopClient } from './remote-stop.ts'
import { NotifySecretStore, type NotifySecrets } from './store.ts'
import { clip, formatDuration, notifyText, type NotifyLanguage, type NotifyText } from './text.ts'
import type {
  BobNotifyImSaved, BobNotifyImSent, BobNotifyImTarget, BobNotifyImTargetInput, BobNotifyRemoteStop, BobNotifyRemoteStopInput,
  SystemNotification,
} from './types.ts'
import { TurnWatcher, type EndedTurn } from './watcher.ts'

export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    bobNotify: BobNotifyService
  }
}

/** Deployment settings of the notifications. */
export interface Config {
  /** Whether a long task that finished or failed shows a system notification; the settings switch edits it. */
  taskDone: Volatile<boolean>
  /** Whether a scheduled task that failed or did not run shows a system notification; the settings switch edits it. */
  scheduleFailures: Volatile<boolean>
  /** Milliseconds a turn must last before its end shows a system notification. */
  longTaskMs: number
  /** Language of notifications, robot messages, and stop-command replies. */
  language: NotifyLanguage
  /** Most characters of the agent's last text in the message of a finished scheduled task. */
  maxReportChars: number
  /** Time limit of each robot request, in milliseconds. */
  requestTimeoutMs: number
  /** Address of DingTalk's Stream mode connection-open API. */
  dingtalkGateway: string
  /** Delay before a closed or failed DingTalk connection is opened again, in milliseconds. */
  reconnectMs: number
}

/** Characters of a task name in a notification or a list. */
const NAME_CHARS = 80

const targetInputSchema = zod.object({
  kind: zod.enum(['wecom', 'feishu', 'dingtalk']),
  url: zod.string().max(2048),
  secret: zod.string().trim().max(512).optional(),
}).strict()

const remoteStopInputSchema = zod.object({
  clientId: zod.string().trim().min(1).max(256),
  clientSecret: zod.string().trim().min(1).max(512),
}).strict().nullable()

function invalid(error: zod.ZodError): never {
  throw new RemoteError('bobNotify/invalid', zod.prettifyError(error), {})
}

/** Notifications, robot messages, and remote stop. */
export default class BobNotifyService extends TypertRemoteService {
  static inject = ['credentials']
  static Config = z.object({
    taskDone: z.boolean().default(true).volatile().description('Whether a long task that finished or failed shows a system notification.'),
    scheduleFailures: z.boolean().default(true).volatile()
      .description('Whether a scheduled task that failed or did not run shows a system notification.'),
    longTaskMs: z.number().step(1).min(0).max(86_400_000).default(60_000)
      .description('Milliseconds a turn must last before its end shows a system notification.'),
    language: z.union(['zh', 'en'] as const).default('zh').description('Language of notifications, robot messages, and stop-command replies.'),
    maxReportChars: z.number().step(1).min(0).max(4_000).default(600)
      .description('Most characters of the agent\'s last text in the message of a finished scheduled task.'),
    requestTimeoutMs: z.number().step(1).min(1_000).max(120_000).default(10_000).description('Time limit of each robot request, in milliseconds.'),
    dingtalkGateway: z.string().default('https://api.dingtalk.com/v1.0/gateway/connections/open')
      .description('Address of DingTalk\'s Stream mode connection-open API.'),
    reconnectMs: z.number().step(1).min(1_000).max(3_600_000).default(10_000)
      .description('Delay before a closed or failed DingTalk connection is opened again, in milliseconds.'),
  })

  private readonly text: NotifyText
  private readonly store: NotifySecretStore
  private readonly watcher: TurnWatcher
  private readonly remoteHandlers = new Set<(text: string) => Promise<string | undefined>>()
  private remote: RemoteStopClient | undefined
  private remoteState: Pick<BobNotifyRemoteStop, 'state' | 'message'> = { state: 'off' }

  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'bobNotify', { namespace: 'bobNotify' })
    this.text = notifyText(config.language)
    this.store = new NotifySecretStore(ctx.credentials, (message) => { ctx.logger.warn(message) })
    this.watcher = new TurnWatcher((turn) => { void this.turnEnded(turn) })
    ctx.on('session/event', (session, event) => { this.watcher.observe(session, event) })
    ctx.on('session/disposed', (session) => { this.watcher.forget(session) })
    ctx.on('schedule/delivery-failed', (failure) => { void this.deliveryFailed(failure) })
    // Loading finishes before unloading starts, so the connection Service.init opens is closed here.
    ctx.effect(() => () => { this.remote?.close() }, 'bob-notify: remote stop')
  }

  async [Service.init](): Promise<void> {
    const secrets = await this.store.read()
    this.connect(secrets.remoteStop)
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Turns and scheduled deliveries

  private async turnEnded(turn: EndedTurn): Promise<void> {
    const t = this.text
    const scheduled = turn.scheduled === undefined ? undefined : await this.scheduledTitle(turn.scheduled)
    const task = clip(scheduled ?? (turn.request === '' ? t('task.untitled') : turn.request), NAME_CHARS)
    const error = turn.reason.kind === 'error' ? turn.reason.error.message : ''
    if (turn.scheduled !== undefined) {
      if (turn.reason.kind === 'error' && this.config.scheduleFailures.get()) {
        await this.notify({ title: t('scheduleFailed.title'), body: t('failed.body', { task, error }) })
      }
      await this.pushAll(this.scheduledMessage(turn, task, error))
      return
    }
    if (turn.durationMs < this.config.longTaskMs || !this.config.taskDone.get()) return
    if (turn.reason.kind === 'completed') {
      await this.notify({ title: t('taskDone.title'), body: t('taskDone.body', { task, duration: formatDuration(turn.durationMs, t) }) })
    } else if (turn.reason.kind === 'error' && turn.reason.error.code !== 'SPENDING_LIMIT') {
      // At a spending cap the task ends on the user's own answer, so it did not fail.
      await this.notify({ title: t('taskFailed.title'), body: t('failed.body', { task, error }) })
    }
  }

  private scheduledMessage(turn: EndedTurn, task: string, error: string): string {
    const t = this.text
    switch (turn.reason.kind) {
      case 'completed': {
        const text = t('im.done', { task, duration: formatDuration(turn.durationMs, t) })
        const report = clip(turn.report, this.config.maxReportChars)
        return report === '' ? text : t('im.report', { text, report })
      }
      case 'error': return t('im.failed', { task, error })
      case 'aborted': return t('im.stopped', { task })
      default: return t('im.blocked', { task })
    }
  }

  private async deliveryFailed(failure: ScheduleDeliveryFailure): Promise<void> {
    const t = this.text
    const task = clip(failure.tasks.map(entry => entry.title).join('、'), NAME_CHARS)
    if (this.config.scheduleFailures.get()) {
      await this.notify({ title: t('deliveryFailed.title'), body: t('failed.body', { task, error: failure.message }) })
    }
    await this.pushAll(t('im.deliveryFailed', { task, error: failure.message }))
  }

  /** Title of the scheduled task whose latest delivery is the message. */
  private async scheduledTitle(message: MessageId): Promise<string | undefined> {
    const schedule = this.ctx.get('schedule')
    if (schedule === undefined) return undefined
    try {
      const tasks = await schedule.catalog()
      return tasks.find(task => task.lastDelivery?.messageId === message)?.title
    } catch (error: unknown) {
      this.ctx.logger.warn('bob-notify: the scheduled tasks could not be read: %s', String(error))
      return undefined
    }
  }

  private async notify(notification: SystemNotification): Promise<void> {
    const notifier = this.ctx.get('systemNotifier')
    if (notifier === undefined) return
    try {
      await notifier.notify(notification)
    } catch (error: unknown) {
      this.ctx.logger.warn('bob-notify: a system notification failed: %s', String(error))
    }
  }

  private async pushAll(text: string): Promise<void> {
    const { targets } = await this.store.read()
    await Promise.all(targets.map(async (target) => {
      try {
        await pushText(target, text, { timeoutMs: this.config.requestTimeoutMs, now: Date.now() })
      } catch (error: unknown) {
        this.ctx.logger.warn('bob-notify: a %s robot message failed: %s', target.kind, String(error))
      }
    }))
  }

  /**
   * Push a plain-text notice to every configured WeCom, Feishu, and DingTalk group robot.
   * Used by companion plugins such as `bob-swarm` without introducing a hard dependency.
   * @param text - message body to broadcast.
   */
  async pushNotice(text: string): Promise<void> {
    const trimmed = text.trim()
    if (trimmed === '') return
    await this.pushAll(trimmed)
  }

  /**
   * Register an optional inbound handler for DingTalk Stream messages before the built-in stop commands.
   * Returning `undefined` lets the next handler or the default stop-command handler answer.
   * @param handler - async message handler.
   * @returns disposer removing this handler.
   */
  registerRemoteHandler(handler: (text: string) => Promise<string | undefined>): () => void {
    this.remoteHandlers.add(handler)
    return () => {
      this.remoteHandlers.delete(handler)
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Remote stop

  private connect(credentials: NotifySecrets['remoteStop']): void {
    this.remote?.close()
    this.remote = undefined
    if (credentials === undefined) {
      this.remoteState = { state: 'off' }
      return
    }
    const client = new RemoteStopClient({
      gateway: this.config.dingtalkGateway, clientId: credentials.clientId, clientSecret: credentials.clientSecret,
      timeoutMs: this.config.requestTimeoutMs, reconnectMs: this.config.reconnectMs,
      answer: text => this.answer(text),
      // A closed client reports nothing more, so every report is the current client's.
      state: (state, message) => { this.remoteState = message === undefined ? { state } : { state, message } },
      warn: (message) => { this.ctx.logger.warn(message) },
    })
    this.remote = client
    client.start()
  }

  /** The running top-level Agents, in the order the registry lists them. */
  private running(): Agent[] {
    return (this.ctx.get('agents')?.list() ?? []).filter(agent => agent.status === 'running' && agent.session.header.origin !== 'subagent')
  }

  /** Numbered names of Agents: a scheduled turn's task title, otherwise the latest request. */
  private async list(agents: readonly Agent[]): Promise<string> {
    const names = await Promise.all(agents.map(async (agent) => {
      const described = this.watcher.describe(agent.session)
      const scheduled = described.scheduled === undefined ? undefined : await this.scheduledTitle(described.scheduled)
      return clip(scheduled ?? (described.request === '' ? this.text('task.untitled') : described.request), NAME_CHARS)
    }))
    return names.map((name, index) => `${String(index + 1)}. ${name}`).join('\n')
  }

  /**
   * Answer one robot message: list the running tasks, stop all of them, or stop one by its number in the list.
   * @param message - the message text.
   * @returns the reply.
   */
  async answer(message: string): Promise<string> {
    for (const handler of [...this.remoteHandlers]) {
      try {
        const handled = await handler(message)
        if (handled !== undefined) return handled
      } catch (error: unknown) {
        this.ctx.logger.warn('bob-notify: a remote handler failed: %s', String(error))
      }
    }
    const t = this.text
    const command = message.trim().toLowerCase()
    const running = this.running()
    if (/^(任务|状态|tasks?|status)$/.test(command)) {
      return running.length === 0 ? t('stop.none') : t('stop.list', { tasks: await this.list(running) })
    }
    const stop = /^(停止|stop)(?:\s*(\d+))?$/.exec(command)
    if (stop === null) return t('stop.help')
    if (running.length === 0) return t('stop.none')
    const index = stop[2] === undefined ? undefined : Number(stop[2])
    if (index !== undefined && (index < 1 || index > running.length)) return t('stop.unknown', { index })
    const chosen = index === undefined ? running : running.slice(index - 1, index)
    const names = await this.list(chosen)
    for (const agent of chosen) agent.cancel({ kind: 'user' }, { keepInbox: true })
    return t('stop.done', { tasks: names })
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Remote methods

  private owner(): void {
    if (principalOf(this.ctx.invocation) !== undefined) throw new RemoteError('bobNotify/owner-only', 'only the owner may change notifications', {})
  }

  /**
   * List the saved group robots.
   * @returns each robot without its address or secret.
   * @throws {RemoteError} `bobNotify/owner-only` for a caller that is not the owner.
   */
  @Remote
  async imTargets(): Promise<BobNotifyImTarget[]> {
    this.owner()
    const { targets } = await this.store.read()
    return targets.map(view)
  }

  /**
   * Save a group robot.
   * @param input - its platform, webhook address, and optional signing secret.
   * @returns the saved robot, or `invalid` when the address is not a webhook of that platform.
   * @throws {RemoteError} `bobNotify/owner-only` for a caller that is not the owner, `bobNotify/invalid` for a malformed input.
   */
  @Remote
  async addImTarget(input: BobNotifyImTargetInput): Promise<BobNotifyImSaved> {
    this.owner()
    const parsed = targetInputSchema.safeParse(input)
    if (!parsed.success) invalid(parsed.error)
    const url = parseWebhook(parsed.data.kind, parsed.data.url)
    if (url === undefined) return { status: 'invalid' }
    const secret = parsed.data.secret === undefined || parsed.data.secret === '' ? {} : { secret: parsed.data.secret }
    const target: ImTarget = { id: randomUUID(), kind: parsed.data.kind, url: url.href, ...secret }
    await this.store.modify(current => ({ ...current, targets: [...current.targets, target] }))
    return { status: 'saved', target: view(target) }
  }

  /**
   * Remove a group robot.
   * @param id - the robot's identity.
   * @throws {RemoteError} `bobNotify/owner-only` for a caller that is not the owner.
   */
  @Remote
  async removeImTarget(id: string): Promise<void> {
    this.owner()
    await this.store.modify(current => ({ ...current, targets: current.targets.filter(target => target.id !== id) }))
  }

  /**
   * Send a test message to a group robot.
   * @param id - the robot's identity.
   * @returns whether the robot accepted it, or `missing` for a robot that is not saved.
   * @throws {RemoteError} `bobNotify/owner-only` for a caller that is not the owner.
   */
  @Remote
  async testImTarget(id: string): Promise<BobNotifyImSent> {
    this.owner()
    const { targets } = await this.store.read()
    const target = targets.find(candidate => candidate.id === id)
    if (target === undefined) return { status: 'missing' }
    try {
      await pushText(target, this.text('im.test'), { timeoutMs: this.config.requestTimeoutMs, now: Date.now() })
      return { status: 'sent' }
    } catch (error: unknown) {
      if (!(error instanceof ImPushError)) throw error
      return { status: 'failed', message: error.message }
    }
  }

  /**
   * Read the DingTalk robot that takes stop commands.
   * @returns its connection state and client ID.
   * @throws {RemoteError} `bobNotify/owner-only` for a caller that is not the owner.
   */
  @Remote
  async remoteStop(): Promise<BobNotifyRemoteStop> {
    this.owner()
    const { remoteStop } = await this.store.read()
    return { ...this.remoteState, ...remoteStop === undefined ? {} : { clientId: remoteStop.clientId } }
  }

  /**
   * Save or remove the DingTalk robot that takes stop commands, and connect it.
   * @param input - the application's credentials, or null to remove them.
   * @returns the robot's state after the change.
   * @throws {RemoteError} `bobNotify/owner-only` for a caller that is not the owner, `bobNotify/invalid` for a malformed input.
   */
  @Remote
  async setRemoteStop(input: BobNotifyRemoteStopInput | null): Promise<BobNotifyRemoteStop> {
    this.owner()
    const parsed = remoteStopInputSchema.safeParse(input)
    if (!parsed.success) invalid(parsed.error)
    const credentials = parsed.data ?? undefined
    await this.store.modify(({ remoteStop: _previous, ...current }) =>
      credentials === undefined ? current : { ...current, remoteStop: credentials })
    this.connect(credentials)
    return await this.remoteStop()
  }
}

function view(target: ImTarget): BobNotifyImTarget {
  return { id: target.id, kind: target.kind, address: maskAddress(target), signed: target.secret !== undefined }
}
