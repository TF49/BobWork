/**
 * Local web search: registers the `local` search provider in `ctx.web`. It reads search engines' result pages from
 * this computer, with no credential and no search API: in the application's browser (`ctx.webSearchBrowser`) when one
 * is provided, and over HTTP otherwise. `web.searchProvider: local` selects it.
 *
 * @module @deepseek-ai/dsh-web-search-local
 */

import type { Context, Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-web'
import { isSearchEngineUrl } from './domains.ts'
import { SEARCH_ENGINE_IDS } from './engines.ts'
import { HttpSearchPageLoader } from './http-loader.ts'
import { LocalSearchProvider } from './provider.ts'
import type { SearchEngineId, WebSearchBrowser } from './types.ts'

export type { EnginePageReading, SearchEngine } from './engines.ts'
export type { HttpSearchPageLoaderOptions } from './http-loader.ts'
export type { LocalSearchProviderOptions, LocalSearchSettings, SearchPageLoader } from './provider.ts'
export type { SearchEngineId, SearchPage, SearchPageRequest, WebSearchBrowser } from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** The application's search browser; optional, read with `ctx.get('webSearchBrowser')`. */
    webSearchBrowser: WebSearchBrowser
  }
}

/** Default `User-Agent` of HTTP page requests: an explicit product agent, never a browser disguise. */
const DEFAULT_USER_AGENT = 'deepseek-harness/0.0.1 (+https://github.com/deepseek-ai)'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'web-search-local'

/** The web seam the provider registers into. */
export const inject = ['web']

/** Plugin config; every field has a default. */
export interface Config {
  /** Engines tried in order while the application provides a browser, read for each search. Defaults to Baidu, Bing, then Sogou. */
  browserEngines: Volatile<SearchEngineId[]>
  /** Engines tried in order over HTTP, where Baidu and Sogou answer with verifications. Defaults to Bing, then DuckDuckGo. */
  httpEngines: SearchEngineId[]
  /** Sources after which no further engine is tried; a smaller source bound of the request wins. Defaults to 5. */
  minResults: number
  /** Deadline of one page load, in milliseconds. Defaults to 15,000. */
  pageTimeoutMs: number
  /** Least time between two page loads from one engine, in milliseconds. Defaults to 1,000. */
  engineIntervalMs: number
  /** How long an engine that showed a human verification is skipped, in milliseconds. Defaults to 30 minutes. */
  verificationPauseMs: number
  /** `User-Agent` header of HTTP page requests. */
  userAgent: string
  /** `Accept-Language` header of HTTP page requests. Defaults to Simplified Chinese, then English. */
  acceptLanguage: string
  /** Bytes of an HTTP page body read at most. Defaults to 3,000,000. */
  maxPageBytes: number
  /** Redirects an HTTP page request follows at most, each to an engine address. Defaults to 3. */
  maxRedirects: number
}

/** At least one engine, tried in the listed order. */
const engineList = (fallback: SearchEngineId[]) => z.array(z.union(SEARCH_ENGINE_IDS)).min(1).default(fallback)

export const Config = z.object({
  browserEngines: engineList(['baidu', 'bing', 'sogou']).volatile(),
  httpEngines: engineList(['bing', 'duckduckgo']),
  minResults: z.number().step(1).min(1).default(5),
  pageTimeoutMs: z.number().step(1).min(1).max(120_000).default(15_000),
  engineIntervalMs: z.number().step(1).min(0).default(1_000),
  verificationPauseMs: z.number().step(1).min(0).default(30 * 60_000),
  userAgent: z.string().default(DEFAULT_USER_AGENT),
  acceptLanguage: z.string().default('zh-CN,zh;q=0.9,en;q=0.8'),
  maxPageBytes: z.number().step(1).min(1).default(3_000_000),
  maxRedirects: z.number().step(1).min(0).default(3),
})

/**
 * Register the local search provider with `ctx.web`.
 * @param ctx - plugin context owning the registration.
 * @param config - the plugin config, with defaults applied.
 */
export function apply(ctx: Context, config: Config): void {
  ctx.web.registerSearchProvider(new LocalSearchProvider({
    settings: () => ({
      browserEngines: config.browserEngines.get(),
      httpEngines: config.httpEngines,
      minResults: config.minResults,
      pageTimeoutMs: config.pageTimeoutMs,
      engineIntervalMs: config.engineIntervalMs,
      verificationPauseMs: config.verificationPauseMs,
    }),
    browser: () => ctx.get('webSearchBrowser'),
    http: new HttpSearchPageLoader({
      userAgent: config.userAgent,
      acceptLanguage: config.acceptLanguage,
      maxPageBytes: config.maxPageBytes,
      maxRedirects: config.maxRedirects,
      allowed: isSearchEngineUrl,
    }),
    warn(message, error) {
      ctx.logger.warn(message)
      ctx.logger.warn(error)
    },
  }))
}
