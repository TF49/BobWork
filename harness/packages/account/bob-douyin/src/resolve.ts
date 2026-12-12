/**
 * Douyin work resolution: the aweme id from pasted share text or a link, short-link expansion inside official Douyin
 * hosts, and the race of Douyin's `detail` and `feed` endpoints for validated work metadata and media URLs.
 */

/** Endpoints, user agents, time limits and host allowlists of Douyin work resolution. */
export interface ResolveConfig {
  /** Base URL of the `detail` endpoint; requests add the aweme id and the fixed web-client query. */
  readonly detailUrl: string
  /** Base URLs of the `feed` endpoints, tried one after another; requests add the aweme id and `aid=1128`. */
  readonly feedUrls: readonly string[]
  /** User agent of `detail` and short-link requests: a mobile browser. */
  readonly mobileUserAgent: string
  /** User agent of `feed` requests: the Douyin app. */
  readonly appUserAgent: string
  /** Time limit of the `detail` request, and of a whole short-link expansion, in milliseconds. */
  readonly detailTimeoutMs: number
  /** Time limit of each `feed` request, in milliseconds. */
  readonly feedTimeoutMs: number
  /** Delay after which `feed` starts while `detail` is still pending, in milliseconds. */
  readonly feedDelayMs: number
  /** Time limit of a whole `detail`/`feed` race, in milliseconds. */
  readonly budgetMs: number
  /** Official Douyin hosts of share links and short-link redirects; an entry matches itself and its subdomains. */
  readonly shareHosts: readonly string[]
  /** Media host suffixes of accepted media URLs; an entry matches itself and its subdomains. */
  readonly mediaHosts: readonly string[]
  /** Most redirects one short-link expansion follows; each redirect costs one request. */
  readonly maxRedirects: number
}

/** The endpoints, user agents, timings and allowlists of the dy.bobdong.cn v1.37.0 Douyin race. */
export const DEFAULT_RESOLVE_CONFIG: ResolveConfig = {
  detailUrl: 'https://api.amemv.com/aweme/v1/aweme/detail/',
  feedUrls: ['https://api5-normal-c-hl.amemv.com/aweme/v1/feed/', 'https://aweme.snssdk.com/aweme/v1/feed/'],
  mobileUserAgent:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  appUserAgent:
    'com.ss.android.ugc.aweme/110101 (Linux; U; Android 5.1.1; zh_CN; MI 9; Build/NMF26X; Cronet/TTNetVersion:b4d74d15 2020-04-23 QuicVersion:0144d358 2020-03-24)',
  detailTimeoutMs: 6000,
  feedTimeoutMs: 4000,
  feedDelayMs: 750,
  budgetMs: 20_000,
  shareHosts: ['douyin.com', 'iesdouyin.com'],
  mediaHosts: ['douyinvod.com', 'douyincdn.com', 'zjcdn.com', 'bytecdn.cn', 'douyinpic.com', 'byteimg.com', 'amemv.com', 'snssdk.com'],
  maxRedirects: 6,
}

/** How long media URLs stay usable after {@link DouyinWork.resolvedAt}, unless a URL declares an earlier expiry. */
export const MEDIA_TTL_MS = 300_000

/** The `fetch` resolution uses; tests pass a fake, the plugin passes the proxy-aware global one. */
export type Fetch = (input: string, init: RequestInit) => Promise<Response>

/** One Douyin work with the media URLs one resolution accepted. */
export interface DouyinWork {
  /** The aweme id, a decimal string. */
  readonly awemeId: string
  /** `images` for an image post, `video` otherwise. */
  readonly kind: 'video' | 'images'
  /** Caption text; empty when the work has none. */
  readonly desc: string
  /** The creator. `avatar` is an allowlisted media URL. */
  readonly author: { readonly nickname: string; readonly secUid?: string; readonly uid?: string; readonly avatar?: string }
  /** Publication time in Unix seconds. */
  readonly createTime?: number
  /** Video length in milliseconds. */
  readonly durationMs?: number
  /** Allowlisted cover image URL. */
  readonly cover?: string
  /** Counters as Douyin reported them; zero is a real value. */
  readonly stats: {
    readonly digg?: number
    readonly comment?: number
    readonly share?: number
    readonly collect?: number
    readonly play?: number
  }
  /** Hashtag names without `#`, in first-seen order. */
  readonly hashtags: readonly string[]
  /**
   * Video URLs best first: without watermark before with, H.264 before H.265, higher bit rate first. The size fields
   * describe the first URL's rendition.
   */
  readonly video?: { readonly urls: readonly string[]; readonly width?: number; readonly height?: number; readonly bytes?: number }
  /** One allowlisted URL per image of an image post, in post order. */
  readonly images?: readonly string[]
  /** Title of the background music. */
  readonly music?: string
  /** The endpoint that supplied the work: `detail`, `feed`, or a captured `web` page answer. */
  readonly route: 'detail' | 'feed' | 'web'
  /** Epoch milliseconds of the resolution; see {@link mediaExpiresAt}. */
  readonly resolvedAt: number
}

/**
 * Why a share did not resolve: `no-id` finds no work id, `redirect` refuses a short-link redirect, `unavailable` gets
 * no usable HTTP answer, `rejected` gets answers that fail the acceptance checks, `timeout` runs out of time.
 */
export type ResolveErrorCode = 'no-id' | 'redirect' | 'unavailable' | 'rejected' | 'timeout'

/** One failed request of a race: its route and why it failed. */
export interface ResolveAttempt {
  readonly route: string
  readonly reason: string
}

/** A share that did not resolve to a work, with every failed race request. */
export class ResolveError extends Error {
  override readonly name = 'ResolveError'

  /**
   * @param code - why the share did not resolve.
   * @param message - diagnostic text.
   * @param attempts - the failed race requests, oldest first.
   */
  constructor(readonly code: ResolveErrorCode, message: string, readonly attempts: readonly ResolveAttempt[] = []) {
    super(message)
  }
}

const AWEME_ID = /^\d{8,24}$/
const BARE_ID = /(?<!\d)\d{19}(?!\d)/
const WORK_PATH = /\/(?:video|note|slides)\/(\d{8,24})(?:\/|$)/
const CREATOR_PATH = /\/user\//
const ID_PARAMS = ['modal_id', 'aweme_id', 'vid'] as const
const SHORT_LINK_HOST = /^v\./
const REDIRECTS: ReadonlySet<number> = new Set([301, 302, 303, 307, 308])
// A link token: optional scheme, a dotted host name, then printable ASCII; share text continues in other scripts.
const LINK = /(?<![\w@.-])(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:[/?#][^\s"'<>\u0080-\uffff]*)?/gi
const TRAILING_PUNCTUATION = /[.,;:!?)\]}]+$/
const PAGE_LINK = /https?:\/\/[^\s"'<>\\]+/gi
// Short-link pages are read only this far; the work link sits in the document head.
const PAGE_LIMIT_BYTES = 512 * 1024
const DETAIL_QUERY: readonly (readonly [string, string])[] = [
  ['aid', '6383'],
  ['device_platform', 'web'],
  ['version_code', '190500'],
  ['version_name', '19.5.0'],
]
const FEED_QUERY: readonly (readonly [string, string])[] = [['aid', '1128']]

/**
 * Find the share in pasted text: the first link on a default official Douyin host, else a bare 19-digit aweme id.
 * @param text - share text as copied from Douyin, a link, or an id.
 * @returns the link with `https:` and without fragment, the bare id, or `undefined` when the text holds neither.
 */
export function findShare(text: string): { readonly url: string } | { readonly awemeId: string } | undefined {
  const found = locate(text, DEFAULT_RESOLVE_CONFIG.shareHosts)
  return found === undefined || 'awemeId' in found ? found : { url: found.url.href }
}

/**
 * Get the aweme id of a share. Work links yield it without a request; a short link is followed manually through
 * official Douyin hosts, at most `maxRedirects` redirects, refusing loops and creator pages, within `detailTimeoutMs`.
 * When a short link ends on a page instead, the id comes from the official work links in that page's first 512 KiB,
 * and only when they name one work.
 * @param share - share text, a link, or a bare id.
 * @param config - official hosts, user agent, redirect and time limits.
 * @param fetch - the HTTP client.
 * @param signal - aborts the expansion; the promise then rejects with the signal's reason.
 * @returns the aweme id.
 * @throws {ResolveError} `no-id`, `redirect`, `unavailable` or `timeout`.
 */
export async function awemeIdOf(share: string, config: ResolveConfig, fetch: Fetch, signal?: AbortSignal): Promise<string> {
  const caller = signal ?? new AbortController().signal
  throwIfStopped(caller)
  const found = locate(share, config.shareHosts)
  if (found === undefined) throw new ResolveError('no-id', 'bob-douyin: the text holds no Douyin link or work id')
  if ('awemeId' in found) return found.awemeId
  const id = idFromUrl(found.url)
  if (id !== undefined) return id
  if (!SHORT_LINK_HOST.test(found.url.hostname)) {
    throw new ResolveError('no-id', `bob-douyin: ${found.url.href} does not link to a Douyin work`)
  }
  const limit = limitOf(caller, config.detailTimeoutMs)
  try {
    return await follow(found.url, config, fetch, limit.signal)
  } catch (error) {
    throwIfStopped(caller)
    if (limit.expired()) {
      throw new ResolveError('timeout', `bob-douyin: ${found.url.href} did not resolve within ${config.detailTimeoutMs} ms`)
    }
    if (error instanceof ResolveError) throw error
    throw new ResolveError('unavailable', `bob-douyin: ${found.url.href} could not be opened: ${messageOf(error)}`)
  } finally {
    limit.release()
  }
}

/**
 * Race `detail` and `feed` for one work. `detail` starts at once; `feed` starts after `feedDelayMs`, or as soon as
 * `detail` fails, and tries its endpoints one after another. An answer counts only with HTTP 200, JSON, integer
 * `status_code` 0, the exact aweme id, and media on allowlisted hosts. The first such answer wins and aborts the rest.
 * @param awemeId - the decimal aweme id.
 * @param config - endpoints, user agents, time limits and the media allowlist.
 * @param fetch - the HTTP client.
 * @param signal - aborts the race; the promise then rejects with the signal's reason.
 * @returns the work.
 * @throws {ResolveError} `no-id` for a malformed id, `rejected` when some answer failed the checks, `unavailable`
 * when none arrived, `timeout` when `budgetMs` ran out.
 */
export async function resolveWork(awemeId: string, config: ResolveConfig, fetch: Fetch, signal?: AbortSignal): Promise<DouyinWork> {
  if (!AWEME_ID.test(awemeId)) throw new ResolveError('no-id', `bob-douyin: ${JSON.stringify(awemeId)} is not an aweme id`)
  const caller = signal ?? new AbortController().signal
  throwIfStopped(caller)
  const routes: Routes = {
    detail: endpoint(config.detailUrl, awemeId, DETAIL_QUERY),
    feed: config.feedUrls.map(base => ({ route: `feed:${new URL(base).host}`, url: endpoint(base, awemeId, FEED_QUERY) })),
  }
  const attempts: ResolveAttempt[] = []
  const race = new AbortController()
  const stop = Promise.withResolvers<never>()
  const budget = setTimeout(() => {
    stop.reject(new ResolveError('timeout', `bob-douyin: work ${awemeId} did not resolve within ${config.budgetMs} ms`, [...attempts]))
  }, config.budgetMs)
  const onAbort = (): void => { stop.reject(reasonOf(caller)) }
  caller.addEventListener('abort', onAbort, { once: true })
  try {
    return await Promise.race([runRace(awemeId, routes, config, fetch, race.signal, attempts), stop.promise])
  } finally {
    clearTimeout(budget)
    caller.removeEventListener('abort', onAbort)
    race.abort()
  }
}

/**
 * Turn one aweme item into a work: an app `aweme_detail` or `aweme_list` item, or a web
 * `/aweme/v1/web/aweme/post/` `aweme_list` item or `/aweme/v1/web/aweme/detail/` `aweme_detail`.
 * @param aweme - the item, unvalidated.
 * @param awemeId - the id the item must carry exactly.
 * @param route - the endpoint the item came from.
 * @param config - the media allowlist.
 * @param now - the resolution time in epoch milliseconds.
 * @returns the work, or `undefined` when the item has another id, no media, or media only on other hosts.
 */
export function workFromAweme(
  aweme: unknown,
  awemeId: string,
  route: DouyinWork['route'],
  config: Pick<ResolveConfig, 'mediaHosts'>,
  now: number = Date.now(),
): DouyinWork | undefined {
  try {
    const work = inspect(aweme, awemeId, route, config.mediaHosts, now)
    return typeof work === 'string' ? undefined : work
  } catch {
    // Accessor-bearing input can throw while it is read; such an item is not a work.
    return undefined
  }
}

/**
 * When a media URL stops being usable: {@link MEDIA_TTL_MS} after resolution, or earlier at the URL's `x-expires`.
 * @param url - a media URL of the work.
 * @param resolvedAt - the work's {@link DouyinWork.resolvedAt}.
 * @returns epoch milliseconds.
 */
export function mediaExpiresAt(url: string, resolvedAt: number): number {
  const declared = URL.canParse(url) ? Number(new URL(url).searchParams.get('x-expires') ?? Number.NaN) * 1000 : Number.NaN
  return Number.isFinite(declared) && declared > 0 ? Math.min(declared, resolvedAt + MEDIA_TTL_MS) : resolvedAt + MEDIA_TTL_MS
}

type Share = { readonly url: URL } | { readonly awemeId: string }

function locate(text: string, hosts: readonly string[]): Share | undefined {
  for (const match of text.matchAll(LINK)) {
    const token = match[0].replace(TRAILING_PUNCTUATION, '')
    const url = allowedUrl(/^https?:\/\//i.test(token) ? token : `https://${token}`, hosts)
    if (url !== undefined) return { url }
  }
  const bare = BARE_ID.exec(text.replaceAll(LINK, ' '))
  return bare === null ? undefined : { awemeId: bare[0] }
}

function hostMatches(hostname: string, hosts: readonly string[]): boolean {
  return hosts.some(host => hostname === host || hostname.endsWith(`.${host}`))
}

// A public web URL on an allowed host, upgraded to https: and stripped of its fragment.
function allowedUrl(raw: string, hosts: readonly string[], base?: URL): URL | undefined {
  if (!URL.canParse(raw, base)) return undefined
  const url = new URL(raw, base)
  const web = url.protocol === 'https:' || url.protocol === 'http:'
  if (!web || url.username !== '' || url.password !== '' || url.port !== '' || !hostMatches(url.hostname, hosts)) return undefined
  url.protocol = 'https:'
  url.hash = ''
  return url
}

function idFromUrl(url: URL): string | undefined {
  const path = WORK_PATH.exec(url.pathname)
  if (path !== null) return path[1]
  return ID_PARAMS.map(name => url.searchParams.get(name)).find((value): value is string => value !== null && AWEME_ID.test(value))
}

interface Limit {
  readonly signal: AbortSignal
  readonly expired: () => boolean
  readonly release: () => void
}

// A child signal that aborts with its parent or after `ms`; `release` clears the timer and the parent listener.
function limitOf(parent: AbortSignal, ms: number): Limit {
  const controller = new AbortController()
  let expired = false
  const timer = setTimeout(() => {
    expired = true
    controller.abort()
  }, ms)
  const relay = (): void => { controller.abort() }
  parent.addEventListener('abort', relay, { once: true })
  return {
    signal: controller.signal,
    expired: () => expired,
    release: () => {
      clearTimeout(timer)
      parent.removeEventListener('abort', relay)
    },
  }
}

function reasonOf(signal: AbortSignal): Error {
  const reason: unknown = signal.reason
  return reason instanceof Error ? reason : new Error('bob-douyin: the caller stopped the resolution', { cause: reason })
}

function throwIfStopped(signal: AbortSignal): void {
  if (signal.aborted) throw reasonOf(signal)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

// Settle with `work`, or reject when `signal` aborts first: a transport may leave an aborted read pending forever.
function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  const settled = Promise.withResolvers<T>()
  const abort = (): void => { settled.reject(reasonOf(signal)) }
  signal.addEventListener('abort', abort, { once: true })
  void work.then(settled.resolve, settled.reject)
  return settled.promise.finally(() => { signal.removeEventListener('abort', abort) })
}

async function follow(start: URL, config: ResolveConfig, fetch: Fetch, signal: AbortSignal): Promise<string> {
  const seen = new Set([start.href])
  let current = start
  for (let round = 0; round < config.maxRedirects; round++) {
    const response = await abortable(fetch(current.href, {
      method: 'GET',
      redirect: 'manual',
      credentials: 'omit',
      headers: { 'User-Agent': config.mobileUserAgent, Accept: 'text/html' },
      signal,
    }), signal)
    if (!REDIRECTS.has(response.status)) return await idFromPage(response, current, config.shareHosts, signal)
    await response.body?.cancel()
    const location = response.headers.get('location')
    if (location === null) throw new ResolveError('redirect', `bob-douyin: ${current.href} redirects without a location`)
    const next = allowedUrl(location, config.shareHosts, current)
    if (next === undefined) throw new ResolveError('redirect', `bob-douyin: ${current.href} redirects outside official Douyin hosts`)
    if (seen.has(next.href)) throw new ResolveError('redirect', `bob-douyin: ${start.href} redirects in a loop`)
    const id = idFromUrl(next)
    if (id !== undefined) return id
    if (CREATOR_PATH.test(next.pathname)) throw new ResolveError('no-id', `bob-douyin: ${start.href} leads to a creator, not a work`)
    seen.add(next.href)
    current = next
  }
  throw new ResolveError('redirect', `bob-douyin: ${start.href} redirects more than ${config.maxRedirects} times`)
}

async function idFromPage(response: Response, url: URL, hosts: readonly string[], signal: AbortSignal): Promise<string> {
  if (response.status !== 200) {
    await response.body?.cancel()
    throw new ResolveError('unavailable', `bob-douyin: ${url.href} answered HTTP ${response.status}`)
  }
  const page = (await readLimited(response, PAGE_LIMIT_BYTES, signal))
    .replaceAll('\\u002F', '/')
    .replaceAll('\\/', '/')
    .replaceAll('&amp;', '&')
  const ids = new Set<string>()
  for (const match of page.matchAll(PAGE_LINK)) {
    const link = allowedUrl(match[0], hosts)
    const id = link === undefined ? undefined : idFromUrl(link)
    if (id !== undefined) ids.add(id)
  }
  const [only, ...others] = [...ids]
  if (only === undefined || others.length > 0) {
    throw new ResolveError('no-id', `bob-douyin: ${url.href} names ${ids.size} works instead of one`)
  }
  return only
}

async function readLimited(response: Response, limit: number, signal: AbortSignal): Promise<string> {
  const reader = response.body?.getReader()
  if (reader === undefined) return ''
  const decoder = new TextDecoder()
  let text = ''
  let size = 0
  while (size < limit) {
    const chunk = await abortable(reader.read(), signal)
    if (chunk.done) return text + decoder.decode()
    const bytes = chunk.value.subarray(0, limit - size)
    size += bytes.byteLength
    text += decoder.decode(bytes, { stream: true })
  }
  await reader.cancel()
  return text + decoder.decode()
}

function endpoint(base: string, awemeId: string, query: readonly (readonly [string, string])[]): string {
  const url = new URL(base)
  url.searchParams.set('aweme_id', awemeId)
  for (const [name, value] of query) url.searchParams.set(name, value)
  return url.href
}

interface Routes {
  readonly detail: string
  readonly feed: readonly { readonly route: string; readonly url: string }[]
}

interface RouteRequest {
  readonly url: string
  readonly userAgent: string
  readonly timeoutMs: number
  readonly accept: (body: unknown) => DouyinWork | string
}

type Outcome = { readonly work: DouyinWork } | { readonly reason: string; readonly rejected: boolean }

async function runRace(
  awemeId: string,
  routes: Routes,
  config: ResolveConfig,
  fetch: Fetch,
  signal: AbortSignal,
  attempts: ResolveAttempt[],
): Promise<DouyinWork> {
  // `rejected` turns true once an answer arrives and fails the acceptance checks.
  const verdict = { rejected: false }
  const settle = (route: string, outcome: Outcome): DouyinWork | undefined => {
    if ('work' in outcome) return outcome.work
    attempts.push({ route, reason: outcome.reason })
    verdict.rejected ||= outcome.rejected
    return undefined
  }
  const detailFailed = Promise.withResolvers<undefined>()
  const detail = async (): Promise<DouyinWork> => {
    const work = settle('detail', await attempt({
      url: routes.detail,
      userAgent: config.mobileUserAgent,
      timeoutMs: config.detailTimeoutMs,
      accept: body => statusOf(body) ?? inspect(field(body, 'aweme_detail'), awemeId, 'detail', config.mediaHosts, Date.now()),
    }, signal, fetch))
    if (work !== undefined) return work
    detailFailed.resolve(undefined)
    throw new Error('bob-douyin: detail failed')
  }
  const feed = async (): Promise<DouyinWork> => {
    await startAfter(config.feedDelayMs, signal, detailFailed.promise)
    for (const { route, url } of routes.feed) {
      const work = settle(route, await attempt({
        url,
        userAgent: config.appUserAgent,
        timeoutMs: config.feedTimeoutMs,
        accept: body => statusOf(body) ?? feedItem(body, awemeId, config.mediaHosts),
      }, signal, fetch))
      if (work !== undefined) return work
    }
    throw new Error('bob-douyin: feed failed')
  }
  try {
    return await Promise.any([detail(), feed()])
  } catch {
    const summary = attempts.map(({ route, reason }) => `${route}: ${reason}`).join('; ')
    throw new ResolveError(verdict.rejected ? 'rejected' : 'unavailable', `bob-douyin: work ${awemeId} did not resolve (${summary})`, [...attempts])
  }
}

// Resolve after `ms` or when `early` resolves, whichever comes first; reject when `signal` aborts.
function startAfter(ms: number, signal: AbortSignal, early: Promise<undefined>): Promise<undefined> {
  const started = Promise.withResolvers<undefined>()
  const timer = setTimeout(() => { started.resolve(undefined) }, ms)
  const abort = (): void => { started.reject(reasonOf(signal)) }
  signal.addEventListener('abort', abort, { once: true })
  void early.then(started.resolve)
  return started.promise.finally(() => {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
  })
}

async function attempt(request: RouteRequest, race: AbortSignal, fetch: Fetch): Promise<Outcome> {
  const limit = limitOf(race, request.timeoutMs)
  try {
    const response = await abortable(fetch(request.url, {
      method: 'GET',
      redirect: 'follow',
      credentials: 'omit',
      headers: { 'User-Agent': request.userAgent, Accept: 'application/json' },
      signal: limit.signal,
    }), limit.signal)
    if (response.status !== 200) {
      await response.body?.cancel()
      return { reason: `HTTP ${response.status}`, rejected: false }
    }
    const body = parseJson(await abortable(response.text(), limit.signal))
    if (body === undefined) return { reason: 'invalid JSON', rejected: true }
    const work = request.accept(body.value)
    return typeof work === 'string' ? { reason: work, rejected: true } : { work }
  } catch (error) {
    if (race.aborted) throw error
    return { reason: limit.expired() ? `no answer within ${request.timeoutMs} ms` : `request failed: ${messageOf(error)}`, rejected: false }
  } finally {
    limit.release()
  }
}

function parseJson(text: string): { readonly value: unknown } | undefined {
  try {
    const value: unknown = JSON.parse(text)
    return { value }
  } catch {
    return undefined
  }
}

function statusOf(body: unknown): string | undefined {
  const status = field(body, 'status_code')
  if (Number.isInteger(status) && status === 0) return undefined
  return status === undefined ? 'status_code missing' : `status_code ${JSON.stringify(status)}`
}

function feedItem(body: unknown, awemeId: string, mediaHosts: readonly string[]): DouyinWork | string {
  const item = items(field(body, 'aweme_list')).find(entry => field(entry, 'aweme_id') === awemeId)
  return item === undefined ? 'aweme_id mismatch' : inspect(item, awemeId, 'feed', mediaHosts, Date.now())
}

type Media = Pick<DouyinWork, 'kind' | 'video' | 'images'>

const AVATARS = ['avatar_thumb', 'avatar_medium', 'avatar_larger']
const COVERS = ['cover', 'origin_cover']

function inspect(aweme: unknown, awemeId: string, route: DouyinWork['route'], hosts: readonly string[], now: number): DouyinWork | string {
  if (!isRecord(aweme)) return 'no work in the answer'
  if (aweme.aweme_id !== awemeId) return 'aweme_id mismatch'
  const video = aweme.video
  const media = mediaOf(aweme, hosts)
  if (typeof media === 'string') return media
  const author = aweme.author
  const statistics = aweme.statistics
  const hashtags = [
    ...items(aweme.text_extra).map(entry => text(field(entry, 'hashtag_name'))),
    ...items(aweme.cha_list).map(entry => text(field(entry, 'cha_name'))),
  ].filter(tag => tag !== undefined)
  return {
    awemeId,
    kind: media.kind,
    desc: text(aweme.desc) ?? '',
    author: {
      nickname: text(field(author, 'nickname')) ?? '',
      ...optional('secUid', text(field(author, 'sec_uid'))),
      ...optional('uid', text(field(author, 'uid'))),
      ...optional('avatar', firstUrl(AVATARS.map(key => field(field(author, key), 'url_list')), hosts)),
    },
    ...optional('createTime', positive(aweme.create_time)),
    ...optional('durationMs', positive(field(video, 'duration')) ?? positive(aweme.duration)),
    ...optional('cover', firstUrl(COVERS.map(key => field(field(video, key), 'url_list')), hosts) ?? media.images?.[0]),
    stats: {
      ...optional('digg', count(field(statistics, 'digg_count'))),
      ...optional('comment', count(field(statistics, 'comment_count'))),
      ...optional('share', count(field(statistics, 'share_count'))),
      ...optional('collect', count(field(statistics, 'collect_count'))),
      ...optional('play', count(field(statistics, 'play_count'))),
    },
    hashtags: [...new Set(hashtags)],
    ...optional('video', media.video),
    ...optional('images', media.images),
    ...optional('music', text(field(aweme.music, 'title'))),
    route,
    resolvedAt: now,
  }
}

// Images when the item lists any, the video otherwise; a reason when neither has an allowlisted URL.
function mediaOf(aweme: Readonly<Record<string, unknown>>, hosts: readonly string[]): Media | string {
  const offered: string[] = []
  const listed = items(aweme.images)
  const images = listed.length > 0 ? listed : items(field(aweme.image_post_info, 'images'))
  if (images.length > 0) {
    // `url_list` and `display_image` carry no watermark; `download_url_list` does.
    const lists = (image: unknown): unknown[] => [field(image, 'url_list'), field(field(image, 'display_image'), 'url_list'), field(image, 'download_url_list')]
    const urls = images.map(image => firstUrl(lists(image), hosts, offered)).filter(url => url !== undefined)
    return urls.length > 0 ? { kind: 'images', images: urls } : missing(offered)
  }
  const video = videoOf(aweme.video, hosts, offered)
  return video === undefined ? missing(offered) : { kind: 'video', video }
}

function missing(offered: readonly string[]): string {
  return offered.length > 0 ? 'media host not allowed' : 'no media'
}

const H264 = 0
const UNKNOWN_CODEC = 1
const H265 = 2

interface Rendition {
  readonly addr: unknown
  readonly codec: number
  readonly bitRate: number
  readonly watermark: boolean
}

interface Candidate {
  readonly url: string
  readonly watermark: boolean
  readonly codec: number
  readonly bitRate: number
  readonly size: { readonly width?: number; readonly height?: number; readonly bytes?: number }
}

// Codec of a rendition from Douyin's 0/1 `is_bytevc1` and `is_h265` flags.
function codecOf(entry: unknown): number {
  const flags = [field(entry, 'is_bytevc1'), field(entry, 'is_h265')]
  if (flags.includes(1)) return H265
  return flags.includes(0) ? H264 : UNKNOWN_CODEC
}

function videoOf(video: unknown, hosts: readonly string[], offered: string[]): DouyinWork['video'] {
  const renditions: Rendition[] = [
    ...items(field(video, 'bit_rate')).map(rate => ({
      addr: field(rate, 'play_addr'),
      codec: codecOf(rate),
      bitRate: count(field(rate, 'bit_rate')) ?? 0,
      watermark: false,
    })),
    { addr: field(video, 'play_addr_h264'), codec: H264, bitRate: 0, watermark: false },
    { addr: field(video, 'play_addr'), codec: codecOf(video), bitRate: 0, watermark: false },
    { addr: field(video, 'play_addr_265'), codec: H265, bitRate: 0, watermark: false },
    { addr: field(video, 'play_addr_bytevc1'), codec: H265, bitRate: 0, watermark: false },
    { addr: field(video, 'download_addr'), codec: UNKNOWN_CODEC, bitRate: 0, watermark: true },
  ]
  const candidates: Candidate[] = []
  for (const { addr, codec, bitRate, watermark } of renditions) {
    const size = {
      ...optional('width', positive(field(addr, 'width')) ?? positive(field(video, 'width'))),
      ...optional('height', positive(field(addr, 'height')) ?? positive(field(video, 'height'))),
      ...optional('bytes', positive(field(addr, 'data_size'))),
    }
    for (const raw of strings(field(addr, 'url_list'))) {
      offered.push(raw)
      const url = allowedUrl(raw, hosts)
      if (url === undefined) continue
      // `playwm` serves a rendition with the watermark; `play` on the same host serves it without, unless the
      // rendition itself is the watermarked download.
      const marked = url.pathname.includes('/playwm/')
      if (marked) {
        const clean = new URL(url)
        clean.pathname = clean.pathname.replace('/playwm/', '/play/')
        candidates.push({ url: clean.href, watermark, codec, bitRate, size })
      }
      candidates.push({ url: url.href, watermark: watermark || marked, codec, bitRate, size })
    }
  }
  // Stable sorts from the least to the most significant key keep source order among equals.
  candidates.sort((a, b) => b.bitRate - a.bitRate)
  candidates.sort((a, b) => a.codec - b.codec)
  candidates.sort((a, b) => Number(a.watermark) - Number(b.watermark))
  const [best] = candidates
  return best === undefined ? undefined : { urls: [...new Set(candidates.map(candidate => candidate.url))], ...best.size }
}

function firstUrl(lists: readonly unknown[], hosts: readonly string[], offered: string[] = []): string | undefined {
  for (const raw of lists.flatMap(strings)) {
    offered.push(raw)
    const url = allowedUrl(raw, hosts)
    if (url !== undefined) return url.href
  }
  return undefined
}

function optional<K extends string, V>(key: K, value: V | undefined): Partial<Record<K, V>> {
  const entry: Partial<Record<K, V>> = {}
  if (value !== undefined) entry[key] = value
  return entry
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null
}

function field(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined
}

function items(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : []
}

function strings(value: unknown): string[] {
  return items(value).filter(entry => typeof entry === 'string')
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function positive(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}
