/**
 * The search engines the local provider reads: where each one's result page is, when the page is ready, and how its
 * results, empty results, and human verification read. Pages are parsed without running their scripts.
 */

import { createDocument, type DominoDocument, type DominoNode } from '@mixmark-io/domino'
import type { WebSearchSource } from '@deepseek-ai/dsh-web'
import { onDomain, SEARCH_ENGINE_DOMAINS } from './domains.ts'
import type { SearchEngineId, SearchPage } from './types.ts'

/** What one loaded result page holds. */
export type EnginePageReading =
  | {
    readonly kind: 'results'
    /** Sources in page order; empty when the engine found nothing. */
    readonly sources: readonly WebSearchSource[]
  }
  | {
    /** The engine showed a human verification instead of results. */
    readonly kind: 'verification'
  }

/** One search engine whose result pages the provider reads. */
export interface SearchEngine {
  readonly id: SearchEngineId
  /** Engine name in diagnostics. */
  readonly name: string
  /** Registrable domains whose hosts serve the engine's result pages, verification pages, and redirects. */
  readonly domains: readonly string[]
  /** CSS selector list matching the page's results, its empty-result notice, or its verification. */
  readonly readySelector: string
  /**
   * @param query - the search text.
   * @returns the HTTPS URL of the query's result page.
   */
  pageUrl(query: string): string
  /**
   * @param page - a loaded page of this engine.
   * @returns its results, or the verification it showed instead.
   */
  read(page: SearchPage): EnginePageReading
}

/**
 * Bounds of one parsed title and snippet, in characters. They keep a page whose markup changed from turning a whole
 * result block into one source; the tool that shows sources applies its own limits.
 */
const MAX_TITLE_CHARS = 200
const MAX_SNIPPET_CHARS = 400

/** How an engine's result page reads. */
interface PageReader {
  /** CSS selector list of the result blocks. */
  readonly items: string
  /**
   * @param item - one result block.
   * @param pageUrl - URL of the page, against which relative links resolve.
   * @returns the block's source, or undefined for a block without a title link.
   */
  read(item: DominoNode, pageUrl: string): WebSearchSource | undefined
  /**
   * @param url - URL of a page without results.
   * @param document - the parsed page.
   * @returns whether the page is a human verification.
   */
  verification(url: URL, document: DominoDocument): boolean
}

/**
 * Read one page: its results, or, when it has none, whether it is a verification.
 * @param page - the loaded page.
 * @param reader - the engine's reader.
 * @returns the page's reading.
 */
function readPage(page: SearchPage, reader: PageReader): EnginePageReading {
  const document = createDocument(page.html, true)
  const pageUrl = new URL(page.url)
  const sources: WebSearchSource[] = []
  for (const item of Array.from(document.querySelectorAll(reader.items))) {
    const source = reader.read(item, page.url)
    // A block that links to another result page of the same engine, such as a news digest, cites no source.
    if (source === undefined || sameResultPage(new URL(source.url), pageUrl)) continue
    sources.push(source)
  }
  if (sources.length === 0 && reader.verification(pageUrl, document)) return { kind: 'verification' }
  return { kind: 'results', sources }
}

/**
 * @param url - a result's address.
 * @param page - the result page's address.
 * @returns whether both name the same host and path.
 */
function sameResultPage(url: URL, page: URL): boolean {
  return url.hostname === page.hostname && url.pathname === page.pathname
}

/**
 * @param node - an element, when present.
 * @returns its text with whitespace runs collapsed to single spaces, or an empty string.
 */
function text(node: DominoNode | undefined): string {
  return (node?.textContent ?? '').replace(/\s+/gu, ' ').trim()
}

/** Text cut to `max` characters, ending in an ellipsis when cut. */
function bounded(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`
}

/**
 * Resolve a link as a citeable web address.
 * @param value - an absolute link, or a relative one when `base` is given.
 * @param base - the URL relative links resolve against; without it only absolute links resolve.
 * @returns the absolute HTTP(S) URL, or undefined for any other link, including one that embeds credentials.
 */
function webUrl(value: string | null | undefined, base?: string): string | undefined {
  if (value === null || value === undefined || value.trim().length === 0) return undefined
  let url: URL
  try { url = new URL(value.trim(), base) }
  catch (_invalid) { return undefined /* An unparsable link names no source. */ }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username !== '' || url.password !== '') return undefined
  return url.href
}

/**
 * One source from a result block's parts.
 * @param url - the result's address, when the block has a usable one.
 * @param title - the title link's text.
 * @param snippet - the excerpt text, possibly empty.
 * @returns the source, or undefined without an address or title.
 */
function source(url: string | undefined, title: string, snippet: string): WebSearchSource | undefined {
  if (url === undefined || title.length === 0) return undefined
  return {
    url,
    title: bounded(title, MAX_TITLE_CHARS),
    ...snippet.length > 0 ? { snippet: bounded(snippet, MAX_SNIPPET_CHARS) } : {},
  }
}

/**
 * @param node - a result block.
 * @param selectors - candidate excerpt selectors, most specific first.
 * @returns the text of the first candidate that has any.
 */
function firstText(node: DominoNode, selectors: readonly string[]): string {
  for (const selector of selectors) {
    const value = text(node.querySelector(selector))
    if (value.length > 0) return value
  }
  return ''
}

/** Excerpt containers of Baidu result blocks, in the order Baidu's templates use them. */
const BAIDU_SNIPPETS = ['[class*="content-right"]', '.c-abstract', '[class*="summary-text"]', '[class*="paragraph"]', '.c-span-last']

const baidu: SearchEngine = {
  id: 'baidu',
  name: 'Baidu',
  domains: SEARCH_ENGINE_DOMAINS.baidu,
  readySelector: '#content_left, #wrapper_wrapper, .passMod_dialog-body',
  pageUrl: query => `https://www.baidu.com/s?wd=${encodeURIComponent(query)}`,
  read: page => readPage(page, {
    items: '#content_left > div',
    read(item, pageUrl) {
      const link = item.querySelector('h3 a')
      if (link === undefined) return undefined
      // `mu` holds the destination; the title link goes through Baidu's redirect.
      const url = webUrl(item.getAttribute('mu'), pageUrl) ?? webUrl(link.getAttribute('href'), pageUrl)
      return source(url, text(link), firstText(item, BAIDU_SNIPPETS))
    },
    verification: (url, document) => url.hostname === 'wappass.baidu.com' || document.title.includes('百度安全验证'),
  }),
}

/** Excerpt containers of Bing result blocks. */
const BING_SNIPPETS = ['.b_caption p', '.b_algoSlug', 'p']

/**
 * Bing links its results through `bing.com/ck/a`, whose `u` parameter is `a1` followed by the destination in base64url.
 * @param href - a result link.
 * @param pageUrl - the page URL.
 * @returns the destination, or the link itself when it is not such a redirect.
 */
function bingDestination(href: string | null, pageUrl: string): string | undefined {
  const link = webUrl(href, pageUrl)
  if (link === undefined) return undefined
  const url = new URL(link)
  const encoded = url.searchParams.get('u')
  if (!onDomain(url, 'bing.com') || encoded === null || !encoded.startsWith('a1')) return link
  return webUrl(Buffer.from(encoded.slice(2), 'base64url').toString('utf8')) ?? link
}

const bing: SearchEngine = {
  id: 'bing',
  name: 'Bing',
  domains: SEARCH_ENGINE_DOMAINS.bing,
  readySelector: '#b_results, #b_content, form[action*="captcha"]',
  pageUrl: query => `https://www.bing.com/search?q=${encodeURIComponent(query)}&setlang=zh-Hans`,
  read: page => readPage(page, {
    items: '#b_results > li.b_algo',
    read(item, pageUrl) {
      const link = item.querySelector('h2 a')
      if (link === undefined) return undefined
      // The excerpt ends in a "read more" link whose text is not part of it.
      for (const more of Array.from(item.querySelectorAll('.b_algoReadMore'))) more.remove()
      return source(bingDestination(link.getAttribute('href'), pageUrl), text(link), firstText(item, BING_SNIPPETS))
    },
    verification: (url, document) => /\/(?:challenge|captcha)/iu.test(url.pathname)
      || document.querySelector('form[action*="captcha"], #b_captcha, .captcha') !== undefined,
  }),
}

/** Excerpt containers of Sogou result blocks. */
const SOGOU_SNIPPETS = ['.space-txt', '.str-text-info', '.text-layout', '.str_info', '.ft', 'p']

const sogou: SearchEngine = {
  id: 'sogou',
  name: 'Sogou',
  domains: SEARCH_ENGINE_DOMAINS.sogou,
  readySelector: '.results, #noresult_part1_container, .antispider, #seccodeForm',
  pageUrl: query => `https://www.sogou.com/web?query=${encodeURIComponent(query)}`,
  read: page => readPage(page, {
    items: '.results .vrwrap, .results .rb',
    read(item, pageUrl) {
      const link = item.querySelector('h3 a')
      if (link === undefined) return undefined
      // `data-url` holds the destination; the title link goes through Sogou's redirect.
      const url = webUrl(item.querySelector('[data-url]')?.getAttribute('data-url'), pageUrl) ?? webUrl(link.getAttribute('href'), pageUrl)
      return source(url, text(link), firstText(item, SOGOU_SNIPPETS))
    },
    verification: (url, document) => url.pathname.startsWith('/antispider') || document.querySelector('#seccodeForm') !== undefined,
  }),
}

/**
 * DuckDuckGo's HTML results link through `/l/`, whose `uddg` parameter holds the destination.
 * @param href - a result link.
 * @param pageUrl - the page URL.
 * @returns the destination, or the link itself when it is not such a redirect.
 */
function duckDuckGoDestination(href: string | null, pageUrl: string): string | undefined {
  const link = webUrl(href, pageUrl)
  if (link === undefined) return undefined
  return webUrl(new URL(link).searchParams.get('uddg')) ?? link
}

const duckduckgo: SearchEngine = {
  id: 'duckduckgo',
  name: 'DuckDuckGo',
  domains: SEARCH_ENGINE_DOMAINS.duckduckgo,
  readySelector: '.results, .no-results, .anomaly-modal, #challenge-form',
  pageUrl: query => `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
  read: page => readPage(page, {
    items: '.result:not(.result--ad)',
    read(item, pageUrl) {
      const link = item.querySelector('a.result__a')
      if (link === undefined) return undefined
      return source(duckDuckGoDestination(link.getAttribute('href'), pageUrl), text(link), text(item.querySelector('.result__snippet')))
    },
    verification: (_url, document) => document.querySelector('.anomaly-modal, #challenge-form') !== undefined,
  }),
}

/** Every engine by id. */
export const SEARCH_ENGINES: Readonly<Record<SearchEngineId, SearchEngine>> = { baidu, bing, sogou, duckduckgo }

/** Engine ids in the order configuration lists accept them. */
export const SEARCH_ENGINE_IDS = ['baidu', 'bing', 'sogou', 'duckduckgo'] as const satisfies readonly SearchEngineId[]
