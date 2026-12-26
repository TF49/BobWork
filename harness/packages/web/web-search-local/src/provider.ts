/**
 * The `local` search provider: it reads search engines' result pages from this computer, in the application's browser
 * when one is provided and over HTTP otherwise. It needs no credential, so it is always ready.
 */

import { setTimeout as delay } from 'node:timers/promises'
import {
  WebError, type WebSearchProvider, type WebSearchRequest, type WebSearchResult, type WebSearchSource,
} from '@deepseek-ai/dsh-web'
import { SEARCH_ENGINES, type SearchEngine } from './engines.ts'
import type { SearchEngineId, SearchPage, SearchPageRequest, WebSearchBrowser } from './types.ts'

/** Registry id of the local search provider, the value `web.searchProvider` selects. */
export const LOCAL_SEARCH_PROVIDER_ID = 'local'

/** Loads result pages; the application's browser and the HTTP loader both satisfy it. */
export interface SearchPageLoader {
  /**
   * @param request - the page and the deadline of its load.
   * @param signal - aborts the load.
   * @returns the loaded page.
   */
  load(request: SearchPageRequest, signal?: AbortSignal): Promise<SearchPage>
}

/** Resolved settings of the provider. */
export interface LocalSearchSettings {
  /** Engines tried in order while the application provides a browser. */
  readonly browserEngines: readonly SearchEngineId[]
  /** Engines tried in order over HTTP. */
  readonly httpEngines: readonly SearchEngineId[]
  /** Sources after which no further engine is tried; a smaller `maxResults` of the request wins. */
  readonly minResults: number
  /** Deadline of one page load, in milliseconds. */
  readonly pageTimeoutMs: number
  /** Least time between two page loads from one engine, in milliseconds. */
  readonly engineIntervalMs: number
  /** How long an engine that showed a human verification is skipped, in milliseconds. */
  readonly verificationPauseMs: number
}

/** What the provider needs from its plugin. */
export interface LocalSearchProviderOptions {
  /** The current settings; each search reads them once, when it starts. */
  readonly settings: () => LocalSearchSettings
  /** The application's browser at the time of a search, when it provides one. */
  readonly browser: () => WebSearchBrowser | undefined
  /** The loader used without a browser. */
  readonly http: SearchPageLoader
  /**
   * Report a failure no caller awaits.
   * @param message - what failed.
   * @param error - the failure.
   */
  readonly warn: (message: string, error: unknown) => void
}

/** An engine skipped after it showed a verification. */
interface Pause {
  /** Epoch milliseconds at which the engine is tried again. */
  readonly until: number
  /** The result page whose load showed the verification; loading it again in a visible window shows it to the user. */
  readonly url: string
  /** Whether the user was asked to complete it during this pause. */
  asked: boolean
}

/** How one engine answered a search that found no sources. */
type Outcome =
  | { readonly engine: SearchEngine; readonly kind: 'empty' }
  | { readonly engine: SearchEngine; readonly kind: 'verification' }
  | { readonly engine: SearchEngine; readonly kind: 'failed'; readonly message: string }

/** Localized picker description: what the provider does and what it sends where. */
const DESCRIPTION: NonNullable<WebSearchProvider['description']> = {
  en: 'Free. Reads the result pages of Baidu, Bing, and Sogou from this computer; search text goes to those search engines.',
  zh: '免费。从这台电脑读取百度、必应、搜狗的搜索结果页；搜索内容会发送给这些搜索引擎。',
  ja: '無料。このコンピューターから Baidu、Bing、Sogou の検索結果ページを読み取ります。検索内容はそれらの検索エンジンに送られます。',
  es: 'Gratis. Lee las páginas de resultados de Baidu, Bing y Sogou desde este equipo; el texto de búsqueda se envía a esos buscadores.',
  fr: 'Gratuit. Lit les pages de résultats de Baidu, Bing et Sogou depuis cet ordinateur ; le texte recherché est envoyé à ces moteurs.',
  de: 'Kostenlos. Liest die Ergebnisseiten von Baidu, Bing und Sogou auf diesem Computer; der Suchtext geht an diese Suchmaschinen.',
  ru: 'Бесплатно. Читает страницы результатов Baidu, Bing и Sogou с этого компьютера; текст запроса уходит этим поисковикам.',
  pt: 'Gratuito. Lê as páginas de resultados do Baidu, Bing e Sogou neste computador; o texto pesquisado vai para esses buscadores.',
}

/**
 * Searches engine result pages in configured order. Each search tries the next engine until the sources it collected,
 * deduplicated by URL, reach `minResults`. An engine that shows a human verification is skipped for
 * `verificationPauseMs`; when no engine answers and one showed a verification, the browser asks the user to complete
 * it once per pause, and the engine is tried again as soon as the user closes that window.
 */
export class LocalSearchProvider implements WebSearchProvider {
  readonly id = LOCAL_SEARCH_PROVIDER_ID
  readonly title = 'Local search'
  readonly description = DESCRIPTION
  /** Pauses by loader mode and engine. */
  private readonly pauses = new Map<string, Pause>()
  /** Earliest start of the next page load by loader mode and engine, in epoch milliseconds. */
  private readonly nextStarts = new Map<string, number>()

  /** @param options - settings, loaders, and the failure report. */
  constructor(private readonly options: LocalSearchProviderOptions) {}

  /** @returns true: the provider sends no credential and needs no configuration. */
  available(): boolean {
    return true
  }

  /**
   * Run one search through the engines.
   * @param request - the query and the source bound.
   * @param signal - aborts the search.
   * @returns the collected sources, empty when an engine answered that it found nothing; throws {@link WebError}
   *   `WEB_SEARCH_VERIFICATION_REQUIRED` when no engine answered and one showed a verification,
   *   `WEB_PROVIDER_ERROR` when no engine answered otherwise, and `WEB_ABORTED` after `signal` aborts.
   */
  async search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    const settings = this.options.settings()
    const browser = this.options.browser()
    const mode = browser === undefined ? 'http' : 'browser'
    const loader: SearchPageLoader = browser ?? this.options.http
    const enough = Math.min(settings.minResults, request.maxResults ?? settings.minResults)
    const sources: WebSearchSource[] = []
    const seen = new Set<string>()
    const outcomes: Outcome[] = []
    for (const id of mode === 'browser' ? settings.browserEngines : settings.httpEngines) {
      if (sources.length >= enough) break
      const engine = SEARCH_ENGINES[id]
      const key = `${mode}:${id}`
      const pause = this.pauses.get(key)
      if (pause !== undefined && pause.until > Date.now()) {
        outcomes.push({ engine, kind: 'verification' })
        continue
      }
      const url = engine.pageUrl(request.query)
      let page: SearchPage
      try {
        await this.pace(key, settings.engineIntervalMs, signal)
        page = await loader.load({ url, readySelector: engine.readySelector, timeoutMs: settings.pageTimeoutMs }, signal)
      } catch (error) {
        if (signal?.aborted === true) throw new WebError('web search aborted', 'WEB_ABORTED', { cause: error })
        outcomes.push({ engine, kind: 'failed', message: errorMessage(error) })
        continue
      }
      const reading = engine.read(page)
      if (reading.kind === 'verification') {
        this.pauses.set(key, { until: Date.now() + settings.verificationPauseMs, url, asked: false })
        outcomes.push({ engine, kind: 'verification' })
        continue
      }
      if (reading.sources.length === 0) outcomes.push({ engine, kind: 'empty' })
      for (const source of reading.sources) {
        if (seen.has(source.url)) continue
        seen.add(source.url)
        sources.push(source)
      }
    }
    if (sources.length > 0 || outcomes.some(outcome => outcome.kind === 'empty')) return { sources, truncated: false }
    throw this.failure(outcomes, mode, browser)
  }

  /**
   * Wait for the engine's next free start, reserving the one after it, so concurrent searches load its pages at least
   * `engineIntervalMs` apart.
   * @param key - loader mode and engine.
   * @param intervalMs - least time between two starts, in milliseconds.
   * @param signal - aborts the wait.
   */
  private async pace(key: string, intervalMs: number, signal: AbortSignal | undefined): Promise<void> {
    signal?.throwIfAborted()
    const now = Date.now()
    const start = Math.max(now, this.nextStarts.get(key) ?? now)
    this.nextStarts.set(key, start + intervalMs)
    if (start > now) await delay(start - now, undefined, { signal })
  }

  /**
   * The error of a search no engine answered. When an engine showed a verification and the browser has not asked the
   * user during its pause, the browser asks now; the search does not wait for the answer.
   * @param outcomes - how each tried or skipped engine failed.
   * @param mode - the loader the search used.
   * @param browser - the application's browser, when the search used it.
   * @returns the model-facing error.
   */
  private failure(outcomes: readonly Outcome[], mode: 'browser' | 'http', browser: WebSearchBrowser | undefined): WebError {
    const verifying = outcomes.filter(outcome => outcome.kind === 'verification').map(outcome => outcome.engine)
    const failures = outcomes.flatMap(outcome => outcome.kind === 'failed' ? [`${outcome.engine.name}: ${outcome.message}`] : [])
    const failed = failures.length === 0 ? '' : ` Other search engines failed (${failures.join('; ')}).`
    if (verifying.length === 0) return new WebError(`Web search failed: ${failures.join('; ')}.`, 'WEB_PROVIDER_ERROR')
    const names = verifying.map(engine => engine.name).join(', ')
    let next: string
    if (browser === undefined) {
      next = 'This application cannot show the verification. Try again later, or answer without searching.'
    } else if (this.ask(browser, verifying, mode)) {
      next = 'A window asking the user to complete the verification has been shown. Tell the user, and search again after they finish it.'
    } else {
      next = 'The user has already been asked to complete the verification. Search again after they finish it, or answer without searching.'
    }
    return new WebError(`Web search is unavailable: ${names} asked for human verification.${failed} ${next}`, 'WEB_SEARCH_VERIFICATION_REQUIRED')
  }

  /**
   * Ask the user to complete the first verification not yet asked during its pause.
   * @param browser - the browser that shows the verification.
   * @param engines - engines skipped for a verification, in search order.
   * @param mode - the loader mode whose pauses are read.
   * @returns whether a request was sent now.
   */
  private ask(browser: WebSearchBrowser, engines: readonly SearchEngine[], mode: 'browser' | 'http'): boolean {
    for (const engine of engines) {
      const key = `${mode}:${engine.id}`
      const pause = this.pauses.get(key)
      if (pause === undefined || pause.asked) continue
      pause.asked = true
      browser.verify(pause.url).then((completed) => {
        if (completed && this.pauses.get(key) === pause) this.pauses.delete(key)
      }, (error: unknown) => { this.options.warn(`web-search-local: ${engine.name} verification window failed`, error) })
      return true
    }
    return false
  }
}

/** The message of a thrown value. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
