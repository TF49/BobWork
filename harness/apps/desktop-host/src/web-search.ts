/**
 * Desktop Host half of local web search: the `webSearchBrowser` service. Its page loads and verification requests
 * travel over the Electron child-process channel to Main, which runs them in its own windows; this Host never opens
 * a window.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { SearchPage, SearchPageRequest, WebSearchBrowser } from '@deepseek-ai/dsh-web-search-local'
import type { WebSearchHostMessage, WebSearchHostRequest } from './types.ts'
import { MainRequester } from './main-request.ts'

const WEB_SEARCH_MESSAGE = 'web-search' satisfies WebSearchHostMessage['type']

/** Time a load's reply may take beyond the page deadline, for Main to read the page after it. */
const REPLY_MARGIN_MS = 5_000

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
 * Sends the Host's web search requests to Main. Losing the channel, or disposing the service's scope, rejects every
 * unsettled request.
 */
export class DesktopWebSearchBrowser implements WebSearchBrowser {
  private readonly main: MainRequester<WebSearchHostRequest>

  /** @param ctx - Desktop Host scope; disposing it detaches the service from the channel. */
  constructor(ctx: Context) {
    this.main = new MainRequester(ctx, WEB_SEARCH_MESSAGE, 'Desktop web search', 'desktop-web-search: channel')
  }

  async load(request: SearchPageRequest, signal?: AbortSignal): Promise<SearchPage> {
    const { url, readySelector, timeoutMs } = request
    return parsePage(await this.main.request({ op: 'load', url, readySelector, timeoutMs }, timeoutMs + REPLY_MARGIN_MS, signal))
  }

  async verify(url: string): Promise<boolean> {
    // The user may take any time to complete it, so the request has no deadline of its own.
    const value = await this.main.request({ op: 'verify', url })
    if (typeof value !== 'boolean') throw new Error('Desktop web search returned an invalid verification result')
    return value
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
