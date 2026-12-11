/**
 * One check of a monitored creator through Bob Work's built-in browser and the user's own Douyin sign-in: whether the
 * browser profile is signed in, then the creator's page with the work list its own script requests, read from the
 * page's network answers so that Douyin signs the request itself. Without a usable answer the page's video links
 * are the fallback; a verification page stops the check.
 */
import type { SiteBrowser } from '@deepseek-ai/dsh-site-browser'
import { workFromAweme } from './resolve.ts'
import type { DouyinWork, ResolveConfig } from './resolve.ts'

/** Browser profile and hosts of Douyin pages. */
export const DOUYIN_PROFILE = 'douyin'
/** Hosts the Douyin browser windows stay on. */
export const DOUYIN_HOSTS: readonly string[] = ['douyin.com', 'iesdouyin.com']
/** Douyin's home page, where the user signs in. */
export const DOUYIN_HOME = 'https://www.douyin.com/'

/** Settings of a creator check. */
export interface MonitorOptions {
  /** URL substrings of the page's work list requests. */
  readonly postPatterns: readonly string[]
  readonly timeoutMs: number
  /** Page scrolls after load, to make the page request more works. */
  readonly scrolls: number
  readonly maxBodyBytes: number
}

/** What a check found. */
export type CheckResult =
  | { readonly status: 'login-required' }
  | { readonly status: 'verify-required' }
  /** Works from the page's own answers, newest first, with fresh media addresses. */
  | { readonly status: 'works'; readonly works: readonly DouyinWork[]; readonly profile: { readonly nickname?: string; readonly avatar?: string } }
  /** Only work ids from the page's links; each needs resolving. */
  | { readonly status: 'ids'; readonly ids: readonly string[] }
  | { readonly status: 'empty' }

/**
 * Whether the Douyin browser profile holds a session that has not expired.
 * @param browser - the built-in browser.
 * @param now - Unix milliseconds.
 * @returns the expiry of the session cookie in Unix milliseconds, `true` for a session cookie without expiry, or false.
 */
export async function signedIn(browser: SiteBrowser, now: number): Promise<number | boolean> {
  const cookies = await browser.cookies({ profile: DOUYIN_PROFILE, url: DOUYIN_HOME })
  const session = cookies.find(cookie => cookie.name === 'sessionid' || cookie.name === 'sessionid_ss')
  if (session === undefined) return false
  if (session.expirationDate === undefined) return true
  const expires = session.expirationDate * 1000
  return expires > now ? expires : false
}

/**
 * The address of a creator's page from what the user pasted.
 * @param input - a douyin.com/user/<sec_uid> link, possibly inside other text.
 * @returns the page and sec_uid, or undefined for anything else.
 */
export function creatorPage(input: string): { readonly url: string; readonly secUid: string } | undefined {
  const match = /https?:\/\/(?:www\.|m\.)?(?:douyin|iesdouyin)\.com\/(?:share\/)?user\/([A-Za-z0-9_-]{10,120})/u.exec(input)
  if (match?.[1] === undefined) return undefined
  return { url: `https://www.douyin.com/user/${match[1]}`, secUid: match[1] }
}

const VERIFY_MARKERS = ['captcha', 'verify-bar', 'secsdk-captcha', '验证码', '安全验证', 'middle_page_loading']

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

/**
 * Check a creator's page.
 * @param browser - the built-in browser.
 * @param page - the creator's page and sec_uid.
 * @param options - patterns, limits and time.
 * @param resolve - media host allowlist for the works read.
 * @param signal - cancellation.
 * @returns what the page showed.
 */
export async function checkCreator(
  browser: SiteBrowser, page: { readonly url: string; readonly secUid: string }, options: MonitorOptions,
  resolve: Pick<ResolveConfig, 'mediaHosts'>, signal: AbortSignal,
): Promise<CheckResult> {
  if (await signedIn(browser, Date.now()) === false) return { status: 'login-required' }
  const captured = await browser.capture({
    profile: DOUYIN_PROFILE, url: page.url, allowedHosts: [...DOUYIN_HOSTS], patterns: [...options.postPatterns],
    timeoutMs: options.timeoutMs, scrolls: options.scrolls, maxResponses: 4, maxBodyBytes: options.maxBodyBytes,
  }, signal)
  const works = new Map<string, DouyinWork>()
  let profile: { nickname?: string; avatar?: string } = {}
  for (const response of captured.responses) {
    let body: unknown
    try {
      body = JSON.parse(response.body)
    } catch (_malformed) {
      // A non-JSON answer to a matching request carries no works; the other answers still count.
      continue
    }
    const list = record(body)?.aweme_list
    if (!Array.isArray(list)) continue
    for (const item of list) {
      const id = record(item)?.aweme_id
      if (typeof id !== 'string') continue
      const work = workFromAweme(item, id, 'web', resolve)
      if (work === undefined) continue
      if (work.author.secUid !== undefined && work.author.secUid !== page.secUid) continue
      works.set(work.awemeId, work)
      if (profile.nickname === undefined) {
        profile = { nickname: work.author.nickname, ...work.author.avatar === undefined ? {} : { avatar: work.author.avatar } }
      }
    }
  }
  if (works.size > 0) {
    const sorted = [...works.values()].sort((left, right) => (right.createTime ?? 0) - (left.createTime ?? 0))
    return { status: 'works', works: sorted, profile }
  }
  const html = captured.html
  if (VERIFY_MARKERS.some(marker => html.includes(marker)) && !html.includes('/video/')) return { status: 'verify-required' }
  const ids = [...new Set([...html.matchAll(/\/(?:video|note)\/(\d{15,21})/gu)].map(match => match[1]))].filter(id => id !== undefined)
  return ids.length > 0 ? { status: 'ids', ids } : { status: 'empty' }
}

/** Settings of reading one work's page. */
export interface WorkPageOptions {
  /** URL substrings of the page's work detail requests. */
  readonly detailPatterns: readonly string[]
  readonly timeoutMs: number
  readonly maxBodyBytes: number
}

/**
 * Read a work from its page in the signed-in browser, from the detail answer the page's own script requests; the
 * fallback when the public endpoints refuse a work.
 * @param browser - the built-in browser.
 * @param awemeId - the work.
 * @param pageUrl - the work's page on douyin.com.
 * @param options - patterns, limits and time.
 * @param resolve - media host allowlist.
 * @param signal - cancellation.
 * @returns the work, or undefined when the page gave no usable answer.
 */
export async function readWorkPage(
  browser: SiteBrowser, awemeId: string, pageUrl: string, options: WorkPageOptions, resolve: Pick<ResolveConfig, 'mediaHosts'>,
  signal: AbortSignal,
): Promise<DouyinWork | undefined> {
  const captured = await browser.capture({
    profile: DOUYIN_PROFILE, url: pageUrl, allowedHosts: [...DOUYIN_HOSTS], patterns: [...options.detailPatterns],
    timeoutMs: options.timeoutMs, maxResponses: 2, maxBodyBytes: options.maxBodyBytes,
  }, signal)
  for (const response of captured.responses) {
    let body: unknown
    try {
      body = JSON.parse(response.body)
    } catch (_malformed) {
      // A non-JSON answer carries no work; the next answer may.
      continue
    }
    const work = workFromAweme(record(body)?.aweme_detail, awemeId, 'web', resolve)
    if (work !== undefined) return work
  }
  return undefined
}

/**
 * Follow a share link's redirects, without leaving `hosts`, to the page it points to.
 * @param url - an https link on one of `hosts`.
 * @param hosts - hosts the link and each redirect may use.
 * @param maxRedirects - most redirects followed.
 * @param fetcher - fetch.
 * @param signal - cancellation.
 * @returns the final address, or undefined when a redirect leaves `hosts` or there are too many.
 */
export async function followShare(
  url: string, hosts: readonly string[], maxRedirects: number, fetcher: typeof fetch, signal: AbortSignal,
): Promise<string | undefined> {
  let current = url
  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (!URL.canParse(current)) return undefined
    const address = new URL(current)
    const host = address.hostname.toLowerCase()
    if (address.protocol !== 'https:' || !hosts.some(item => host === item || host.endsWith(`.${item}`))) return undefined
    if (creatorPage(current) !== undefined) return current
    const response = await fetcher(current, { method: 'GET', redirect: 'manual', signal })
    await response.body?.cancel()
    const location = response.headers.get('location')
    if (response.status < 300 || response.status >= 400 || location === null) return current
    current = new URL(location, current).href
  }
  return undefined
}
