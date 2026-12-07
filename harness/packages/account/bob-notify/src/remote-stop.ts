/**
 * DingTalk Stream mode client of the robot that takes stop commands. It opens a connection through the gateway with
 * the application's credentials, answers the gateway's pings, acknowledges each robot message, and replies through
 * the message's session webhook. A closed or failed connection is opened again after a fixed delay.
 */
import { WebSocket, type RawData } from 'ws'
import type { BobNotifyRemoteStopState } from './types.ts'

/** Topic of messages people send to the robot. */
export const ROBOT_TOPIC = '/v1.0/im/bot/messages/get'

/** Host of the session webhooks DingTalk puts in robot messages. */
const REPLY_HOST = 'oapi.dingtalk.com'

/** What the client needs. */
export interface RemoteStopDependencies {
  /** Address of the gateway's connection-open API. */
  readonly gateway: string
  readonly clientId: string
  readonly clientSecret: string
  /** Time limit of the open request and of each reply, in milliseconds. */
  readonly timeoutMs: number
  /** Delay before a closed or failed connection is opened again, in milliseconds. */
  readonly reconnectMs: number
  /**
   * Answer one message.
   * @param text - the message text.
   * @returns the reply.
   */
  readonly answer: (text: string) => Promise<string>
  /** Report a state change. */
  readonly state: (state: BobNotifyRemoteStopState, message?: string) => void
  /** Report a failed reply. */
  readonly warn: (message: string) => void
}

/** One frame the gateway sends. */
interface Frame {
  readonly type: string
  readonly headers: Readonly<Record<string, unknown>>
  readonly data: string
}

function frameOf(raw: RawData): Frame | undefined {
  let value: unknown
  try {
    value = JSON.parse(Buffer.concat([raw].flat().map(part => new Uint8Array(part))).toString('utf8'))
  } catch (_notJson) {
    // A frame that is not JSON carries nothing to answer.
    return undefined
  }
  if (typeof value !== 'object' || value === null) return undefined
  const fields = value as Record<string, unknown>
  const headers = fields.headers
  if (typeof fields.type !== 'string' || typeof headers !== 'object' || headers === null || typeof fields.data !== 'string') return undefined
  return { type: fields.type, headers: headers as Record<string, unknown>, data: fields.data }
}

/** The text and reply address of one robot message. */
function messageOf(data: string): { text: string; webhook: string } | undefined {
  let value: unknown
  try {
    value = JSON.parse(data)
  } catch (_notJson) {
    // A robot message whose data is not JSON has no text to answer.
    return undefined
  }
  if (typeof value !== 'object' || value === null) return undefined
  const fields = value as Record<string, unknown>
  const text = fields.text
  const content = typeof text === 'object' && text !== null ? (text as Record<string, unknown>).content : undefined
  const webhook = fields.sessionWebhook
  if (typeof content !== 'string' || typeof webhook !== 'string') return undefined
  return { text: content, webhook }
}

/** Connects the robot and keeps it connected until closed. */
export class RemoteStopClient {
  private socket: WebSocket | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private closed = false
  private readonly lifetime = new AbortController()

  constructor(private readonly deps: RemoteStopDependencies) {}

  /** Open the first connection. */
  start(): void {
    void this.connect()
  }

  /** Close the connection and stop opening new ones. */
  close(): void {
    this.closed = true
    this.lifetime.abort()
    clearTimeout(this.timer)
    this.socket?.close()
  }

  private async connect(): Promise<void> {
    this.deps.state('connecting')
    let endpoint: URL
    try {
      endpoint = await this.open()
    } catch (error: unknown) {
      if (this.closed) return
      this.fail(error instanceof Error ? error.message : String(error))
      return
    }
    if (this.closed) return
    const socket = new WebSocket(endpoint)
    this.socket = socket
    let failure: string | undefined
    socket.on('open', () => { this.deps.state('connected') })
    socket.on('message', (raw: RawData) => { this.receive(socket, raw) })
    socket.on('error', (error: Error) => { failure = error.message })
    socket.on('close', () => {
      if (this.closed) return
      this.fail(failure ?? 'connection closed')
    })
  }

  /** Ask the gateway for a connection, returning the endpoint with its ticket. */
  private async open(): Promise<URL> {
    const response = await fetch(this.deps.gateway, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        clientId: this.deps.clientId, clientSecret: this.deps.clientSecret, ua: 'bob-work',
        subscriptions: [{ type: 'CALLBACK', topic: ROBOT_TOPIC }],
      }),
      signal: AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(this.deps.timeoutMs)]),
    })
    const answer = await response.text()
    if (!response.ok) throw new Error(`HTTP ${String(response.status)}`)
    let value: unknown
    try {
      value = JSON.parse(answer)
    } catch (_notJson) {
      // The gateway answers JSON; another answer opens nothing.
      throw new Error('unexpected answer')
    }
    const fields = typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}
    if (typeof fields.endpoint !== 'string' || typeof fields.ticket !== 'string') throw new Error('unexpected answer')
    const endpoint = new URL(fields.endpoint)
    if (endpoint.protocol !== 'wss:' && endpoint.protocol !== 'ws:') throw new Error('unexpected answer')
    endpoint.searchParams.set('ticket', fields.ticket)
    return endpoint
  }

  private fail(message: string): void {
    this.socket = undefined
    this.deps.state('failed', message)
    this.timer = setTimeout(() => { void this.connect() }, this.deps.reconnectMs)
    this.timer.unref()
  }

  private receive(socket: WebSocket, raw: RawData): void {
    const frame = frameOf(raw)
    if (frame === undefined) return
    const topic = frame.headers.topic
    if (frame.type === 'SYSTEM') {
      if (topic === 'ping') socket.send(JSON.stringify({ code: 200, headers: frame.headers, message: 'OK', data: frame.data }))
      // The gateway closes the connection after this notice; the close opens another.
      else if (topic === 'disconnect') socket.close()
      return
    }
    if (frame.type !== 'CALLBACK' || topic !== ROBOT_TOPIC) return
    socket.send(JSON.stringify({
      code: 200, headers: { contentType: 'application/json', messageId: frame.headers.messageId },
      message: 'OK', data: JSON.stringify({ response: null }),
    }))
    const message = messageOf(frame.data)
    if (message === undefined) return
    void this.reply(message.webhook, message.text)
  }

  /** Answer a message through its session webhook, which must be DingTalk's robot API. */
  private async reply(webhook: string, message: string): Promise<void> {
    let url: URL
    try {
      url = new URL(webhook)
    } catch (_invalid) {
      // A session webhook that does not parse cannot be answered.
      this.deps.warn('bob-notify: a robot message has no reply address')
      return
    }
    if (url.protocol !== 'https:' || url.hostname !== REPLY_HOST) {
      this.deps.warn('bob-notify: a robot message has no reply address')
      return
    }
    try {
      const text = await this.deps.answer(message)
      const response = await fetch(url, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ msgtype: 'text', text: { content: text } }),
        signal: AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(this.deps.timeoutMs)]), redirect: 'error',
      })
      if (!response.ok) this.deps.warn(`bob-notify: a reply was refused: HTTP ${String(response.status)}`)
    } catch (error: unknown) {
      this.deps.warn(`bob-notify: a reply failed: ${String(error)}`)
    }
  }
}
