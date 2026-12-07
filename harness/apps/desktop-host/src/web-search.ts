/**
 * Desktop Host half of local web search: the `webSearchBrowser` service. Its page loads and verification requests
 * travel over the Electron child-process channel to Main, which runs them in its own windows; this Host never opens
 * a window.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { SearchPage, SearchPageRequest, WebSearchBrowser } from '@deepseek-ai/dsh-web-search-local'
import type { WebSearchHostMessage, WebSearchHostRequest, WebSearchMainReply } from './types.ts'

const WEB_SEARCH_MESSAGE = 'web-search' satisfies WebSearchHostMessage['type']

/** Time a load's reply may take beyond the page deadline, for Main to read the page after it. */
const REPLY_MARGIN_MS = 5_000

interface Pending {
  resolve(value: unknown): void
  reject(error: Error): void
}

/** Electron Main is the only producer; a reply that breaks the envelope fails only its own request. */
function parseReply(message: unknown): WebSearchMainReply | undefined {
  if (typeof message !== 'object' || message === null || !('type' in message) || message.type !== WEB_SEARCH_MESSAGE) return undefined
  if (!('requestId' in message) || typeof message.requestId !== 'number' || !Number.isSafeInteger(message.requestId)) return undefined
  return message as WebSearchMainReply
}

/**
 * @param value - Main's untrusted load reply.
 * @returns the page; throws when the reply has another form.
 */
function parsePage(value: unknown): SearchPage {
  if (typeof value !== 'object' || value === null) throw new Error('Desktop web search returned an invalid page')
  const { url, html } = value as Record<string, unknown>
  if (typeof url !== 'string' || typeof html !== 'string') throw new Error('Desktop web search returned an invalid page')
  return { url, html }
}

/**
 * Correlates the Host's web search requests with Main's replies. Losing the channel, or disposing the service's scope,
 * rejects every unsettled request.
 */
export class DesktopWebSearchBrowser implements WebSearchBrowser {
  private nextRequestId = 1
  private readonly pending = new Map<number, Pending>()

  /** @param ctx - Desktop Host scope; disposing it detaches the service from the channel. */
  constructor(ctx: Context) {
    const receive = (message: unknown): void => { this.receive(message) }
    const disconnect = (): void => { this.rejectAll('Desktop web search disconnected') }
    ctx.effect(() => {
      process.on('message', receive)
      process.on('disconnect', disconnect)
      return () => {
        process.off('message', receive)
        process.off('disconnect', disconnect)
        this.rejectAll('Desktop web search stopped')
      }
    }, 'desktop-web-search: channel')
  }

  async load(request: SearchPageRequest, signal?: AbortSignal): Promise<SearchPage> {
    const { url, readySelector, timeoutMs } = request
    return parsePage(await this.request({ op: 'load', url, readySelector, timeoutMs }, timeoutMs + REPLY_MARGIN_MS, signal))
  }

  async verify(url: string): Promise<boolean> {
    // The user may take any time to complete it, so the request has no deadline of its own.
    const value = await this.request({ op: 'verify', url })
    if (typeof value !== 'boolean') throw new Error('Desktop web search returned an invalid verification result')
    return value
  }

  private receive(message: unknown): void {
    const reply = parseReply(message)
    if (reply === undefined) return
    const request = this.pending.get(reply.requestId)
    if (request === undefined) return
    if (typeof reply.error === 'string') request.reject(new Error(reply.error))
    else request.resolve(reply.value)
  }

  private rejectAll(reason: string): void {
    for (const request of this.pending.values()) request.reject(new Error(reason))
    this.pending.clear()
  }

  /**
   * @param request - the request Main runs.
   * @param timeoutMs - deadline of Main's reply, when the request has one.
   * @param signal - abandons the request; Main's reply is then dropped.
   * @returns Main's reply value.
   */
  private async request(request: WebSearchHostRequest, timeoutMs?: number, signal?: AbortSignal): Promise<unknown> {
    signal?.throwIfAborted()
    const requestId = this.nextRequestId++
    let timeout: ReturnType<typeof setTimeout> | undefined
    let abort: (() => void) | undefined
    try {
      return await new Promise<unknown>((resolve, reject) => {
        if (!process.connected || process.send === undefined) throw new Error('Desktop web search is unavailable')
        this.pending.set(requestId, { resolve, reject })
        if (timeoutMs !== undefined) {
          timeout = setTimeout(() => { reject(new Error('Desktop web search request timed out')) }, timeoutMs)
          timeout.unref()
        }
        abort = () => {
          reject(signal?.reason instanceof Error ? signal.reason : new Error('Desktop web search aborted', { cause: signal?.reason }))
        }
        signal?.addEventListener('abort', abort, { once: true })
        const message: WebSearchHostMessage = { type: WEB_SEARCH_MESSAGE, requestId, request }
        process.send(message, (error) => { if (error !== null) reject(error) })
      })
    } finally {
      clearTimeout(timeout)
      if (abort !== undefined) signal?.removeEventListener('abort', abort)
      this.pending.delete(requestId)
    }
  }
}

/** Loader identity of the Desktop Host web search browser. */
export const name = 'desktop-web-search'

/**
 * Provide the Desktop Host web search browser as `ctx.webSearchBrowser`.
 * @param ctx - Desktop Host scope.
 */
export function apply(ctx: Context): void {
  ctx.provide('webSearchBrowser', new DesktopWebSearchBrowser(ctx))
}
