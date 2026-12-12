/**
 * Desktop Host half of the site browser: the `siteBrowser` service. Each request travels over the Electron
 * child-process channel to Main, which runs it in its own windows; this Host never opens a window. Main's replies are
 * checked here before a caller sees them.
 */
import type { Context } from '@deepseek-ai/cordis'
import { MainRequester } from './main-request.ts'
import type {
  SiteBrowser, SiteCapture, SiteCaptureRequest, SiteCapturedResponse, SiteClearRequest, SiteCookie, SiteCookiesRequest,
  SiteLoadRequest, SitePage, SitePageTarget, SiteWindowClosed,
} from '@deepseek-ai/dsh-site-browser'
import type { SiteBrowserHostMessage, SiteBrowserHostRequest } from './types.ts'

const SITE_BROWSER_MESSAGE = 'site-browser' satisfies SiteBrowserHostMessage['type']

/** Time a load's or capture's reply may take beyond its deadline, for Main to read the page after it. */
const REPLY_MARGIN_MS = 5_000

/** Milliseconds Main may take to list a profile's cookies; a fixed lifecycle bound. */
const COOKIES_TIMEOUT_MS = 10_000

const INVALID_REPLY = 'Desktop site browser returned an invalid reply'

/** @returns whether `value` is a non-null object, whose fields can then be read. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/**
 * @param value - Main's untrusted load reply.
 * @returns the page; throws when the reply has another form.
 */
function parsePage(value: unknown): SitePage {
  if (!isRecord(value) || typeof value.url !== 'string' || typeof value.html !== 'string') throw new Error(INVALID_REPLY)
  return { url: value.url, html: value.html }
}

/**
 * @param value - one untrusted recorded response.
 * @returns the response; throws when it has another form.
 */
function parseResponse(value: unknown): SiteCapturedResponse {
  if (!isRecord(value)) throw new Error(INVALID_REPLY)
  const { url, status, mimeType, body, truncated } = value
  if (typeof url !== 'string' || typeof status !== 'number' || typeof mimeType !== 'string' || typeof body !== 'string'
    || typeof truncated !== 'boolean') throw new Error(INVALID_REPLY)
  return { url, status, mimeType, body, truncated }
}

/**
 * @param value - Main's untrusted capture reply.
 * @returns the page and its responses; throws when the reply has another form.
 */
function parseCapture(value: unknown): SiteCapture {
  const page = parsePage(value)
  if (!isRecord(value) || !Array.isArray(value.responses)) throw new Error(INVALID_REPLY)
  return { ...page, responses: value.responses.map(parseResponse) }
}

/**
 * @param value - one untrusted cookie.
 * @returns the cookie's metadata; throws when it has another form.
 */
function parseCookie(value: unknown): SiteCookie {
  if (!isRecord(value)) throw new Error(INVALID_REPLY)
  const { name, domain, expirationDate, httpOnly, secure } = value
  if (typeof name !== 'string' || typeof domain !== 'string' || typeof httpOnly !== 'boolean' || typeof secure !== 'boolean'
    || (expirationDate !== undefined && typeof expirationDate !== 'number')) throw new Error(INVALID_REPLY)
  return { name, domain, ...(expirationDate === undefined ? {} : { expirationDate }), httpOnly, secure }
}

/**
 * Sends the Host's site browser requests to Main. Losing the channel, or disposing the service's scope, rejects every
 * unsettled request.
 */
export class DesktopSiteBrowser implements SiteBrowser {
  private readonly main: MainRequester<SiteBrowserHostRequest>

  /** @param ctx - Desktop Host scope; disposing it detaches the service from the channel. */
  constructor(ctx: Context) {
    this.main = new MainRequester(ctx, SITE_BROWSER_MESSAGE, 'Desktop site browser', 'desktop-site-browser: channel')
  }

  async load(request: SiteLoadRequest, signal?: AbortSignal): Promise<SitePage> {
    const { readySelector, timeoutMs, scrolls } = request
    const value = await this.main.request({
      op: 'load', ...target(request), timeoutMs,
      ...(readySelector === undefined ? {} : { readySelector }), ...(scrolls === undefined ? {} : { scrolls }),
    }, timeoutMs + REPLY_MARGIN_MS, signal)
    return parsePage(value)
  }

  async capture(request: SiteCaptureRequest, signal?: AbortSignal): Promise<SiteCapture> {
    const { patterns, timeoutMs, scrolls, maxResponses, maxBodyBytes } = request
    const value = await this.main.request({
      op: 'capture', ...target(request), patterns: [...patterns], timeoutMs, maxResponses, maxBodyBytes,
      ...(scrolls === undefined ? {} : { scrolls }),
    }, timeoutMs + REPLY_MARGIN_MS, signal)
    return parseCapture(value)
  }

  async cookies(request: SiteCookiesRequest): Promise<SiteCookie[]> {
    const value = await this.main.request({ op: 'cookies', profile: request.profile, url: request.url }, COOKIES_TIMEOUT_MS)
    if (!Array.isArray(value)) throw new Error(INVALID_REPLY)
    return value.map(parseCookie)
  }

  async show(request: SitePageTarget): Promise<SiteWindowClosed> {
    // The user may take any time to sign in, so the request has no deadline of its own.
    const value = await this.main.request({ op: 'show', ...target(request) })
    if (!isRecord(value) || value.closed !== true) throw new Error(INVALID_REPLY)
    return { closed: true }
  }

  async clear(request: SiteClearRequest): Promise<void> {
    // Main clears after the profile's queued loads, each bounded by its own deadline.
    await this.main.request({ op: 'clear', profile: request.profile })
  }
}

/**
 * @param request - a caller's request, which may carry other fields.
 * @returns only the fields that name the page.
 */
function target(request: SitePageTarget): SitePageTarget {
  return { profile: request.profile, url: request.url, allowedHosts: [...request.allowedHosts] }
}

/** Loader identity of the Desktop Host site browser. */
export const name = 'desktop-site-browser'

/**
 * Provide the Desktop Host site browser as `ctx.siteBrowser`.
 * @param ctx - Desktop Host scope.
 */
export function apply(ctx: Context): void {
  ctx.provide('siteBrowser', new DesktopSiteBrowser(ctx))
}
