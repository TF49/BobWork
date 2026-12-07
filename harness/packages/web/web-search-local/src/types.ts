/**
 * Vocabulary of the local web search provider: the search engines whose result pages it reads, the pages it loads,
 * and the optional browser an application provides to load them on this computer.
 * @module @deepseek-ai/dsh-web-search-local/types
 */

// Resolves the module the declaration below merges into.
import type {} from '@deepseek-ai/cordis'

/** Search engines whose result pages the provider reads. */
export type SearchEngineId = 'baidu' | 'bing' | 'sogou' | 'duckduckgo'

/** One result page to load. */
export interface SearchPageRequest {
  /** HTTPS URL of an engine's result page. */
  readonly url: string
  /**
   * CSS selector list that matches once the page shows its results, its empty-result notice, or its human
   * verification; a loader may read the page as soon as it matches.
   */
  readonly readySelector: string
  /** Deadline of the whole load, in milliseconds. */
  readonly timeoutMs: number
}

/** A loaded result page. */
export interface SearchPage {
  /** URL of the document after redirects. */
  readonly url: string
  /** The serialized document. */
  readonly html: string
}

/**
 * Loads result pages and reads them as a person's browser would, with the engines' own scripts and cookies. An
 * application that has a browser provides it as `ctx.webSearchBrowser` (Bob Work desktop does); without one the
 * provider requests the pages over HTTP.
 */
export interface WebSearchBrowser {
  /**
   * Load one result page in a hidden window.
   * @param request - the page and the deadline of its load.
   * @param signal - aborts the load.
   * @returns the page once `readySelector` matches or the deadline leaves no time to wait; rejects when the page
   *   does not load.
   */
  load(request: SearchPageRequest, signal?: AbortSignal): Promise<SearchPage>
  /**
   * Ask the user to complete an engine's human verification in a visible window. The provider never completes one.
   * @param url - the page that showed the verification.
   * @returns true after the user opened the page and closed its window; false when the user declined or another
   *   verification window is open.
   */
  verify(url: string): Promise<boolean>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** The application's search browser; optional, read with `ctx.get('webSearchBrowser')`. */
    webSearchBrowser: WebSearchBrowser
  }
}
