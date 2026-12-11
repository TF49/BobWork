/**
 * Host-initiated requests to Electron Main over the child-process channel, correlated with Main's replies by a
 * per-Host request id. Each exchange claims one message `type`; Main validates every request before acting on it.
 */
import type { Context } from '@deepseek-ai/cordis'

interface Pending {
  resolve(value: unknown): void
  reject(error: Error): void
}

/** Main's reply to one request: exactly one of `value` and `error` is present. */
interface MainReply {
  type: string
  requestId: number
  value?: unknown
  error?: string
}

/**
 * Sends one exchange's requests to Main and settles each with its reply. Losing the channel, or disposing the scope
 * that created it, rejects every unsettled request.
 */
export class MainRequester<Request> {
  private nextRequestId = 1
  private readonly pending = new Map<number, Pending>()

  /**
   * @param ctx - Desktop Host scope; disposing it detaches the requester from the channel.
   * @param type - the message `type` this exchange claims.
   * @param label - names the exchange in rejection messages, such as `Desktop web search`.
   * @param effect - names the channel effect in the scope's diagnostics.
   */
  constructor(ctx: Context, private readonly type: string, private readonly label: string, effect: string) {
    const receive = (message: unknown): void => { this.receive(message) }
    const disconnect = (): void => { this.rejectAll(`${label} disconnected`) }
    ctx.effect(() => {
      process.on('message', receive)
      process.on('disconnect', disconnect)
      return () => {
        process.off('message', receive)
        process.off('disconnect', disconnect)
        this.rejectAll(`${label} stopped`)
      }
    }, effect)
  }

  /**
   * Send one request and wait for Main's reply.
   * @param request - the request Main runs.
   * @param timeoutMs - deadline of Main's reply, when the request has one.
   * @param signal - abandons the request; Main's reply is then dropped.
   * @returns Main's reply value.
   * @throws when the channel is unavailable or lost, the deadline passes, the signal aborts, or Main replies with an error.
   */
  async request(request: Request, timeoutMs?: number, signal?: AbortSignal): Promise<unknown> {
    signal?.throwIfAborted()
    const requestId = this.nextRequestId++
    let timeout: ReturnType<typeof setTimeout> | undefined
    let abort: (() => void) | undefined
    try {
      return await new Promise<unknown>((resolve, reject) => {
        if (!process.connected || process.send === undefined) throw new Error(`${this.label} is unavailable`)
        this.pending.set(requestId, { resolve, reject })
        if (timeoutMs !== undefined) {
          timeout = setTimeout(() => { reject(new Error(`${this.label} request timed out`)) }, timeoutMs)
          timeout.unref()
        }
        abort = () => {
          reject(signal?.reason instanceof Error ? signal.reason : new Error(`${this.label} aborted`, { cause: signal?.reason }))
        }
        signal?.addEventListener('abort', abort, { once: true })
        process.send({ type: this.type, requestId, request }, (error) => { if (error !== null) reject(error) })
      })
    } finally {
      clearTimeout(timeout)
      if (abort !== undefined) signal?.removeEventListener('abort', abort)
      this.pending.delete(requestId)
    }
  }

  /** Main is the only producer; a reply that breaks the envelope fails only its own request. */
  private receive(message: unknown): void {
    if (typeof message !== 'object' || message === null || !('type' in message) || message.type !== this.type) return
    if (!('requestId' in message) || typeof message.requestId !== 'number' || !Number.isSafeInteger(message.requestId)) return
    const reply = message as MainReply
    const request = this.pending.get(reply.requestId)
    if (request === undefined) return
    if (typeof reply.error === 'string') request.reject(new Error(reply.error))
    else request.resolve(reply.value)
  }

  private rejectAll(reason: string): void {
    for (const request of this.pending.values()) request.reject(new Error(reason))
    this.pending.clear()
  }
}
