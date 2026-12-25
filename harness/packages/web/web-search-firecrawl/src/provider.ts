/**
 * The `firecrawl` search provider: one `POST {baseURL}/search` per search, authenticated with the user's Firecrawl
 * API key.
 * @module @deepseek-ai/dsh-web-search-firecrawl/provider
 */

import { normalizeApiKey } from '@deepseek-ai/dsh-credentials'
import { truncateWithoutSplittingSurrogatePair } from '@deepseek-ai/dsh-output-retention'
import {
  WebError, type WebSearchProvider, type WebSearchRequest, type WebSearchResult, type WebSearchSource,
} from '@deepseek-ai/dsh-web'

/** Registry id of the Firecrawl search provider, the value `web.searchProvider` selects. */
export const FIRECRAWL_PROVIDER_ID = 'firecrawl'

/** Largest `limit` the Firecrawl search endpoint accepts. */
const MAX_LIMIT = 100

/** Characters of a source's display snippet; Firecrawl's `description` can hold several page sections. */
const SNIPPET_MAX_CHARS = 300

/** A Markdown image. Its address may hold one level of parentheses. */
const MARKDOWN_IMAGE = /!\[[^[\]]*\]\((?:[^()]|\([^()]*\))*\)/gu

/** A Markdown link, capturing its text. Its address may hold one level of parentheses. */
const MARKDOWN_LINK = /\[([^[\]]*)\]\((?:[^()]|\([^()]*\))*\)/gu

const USER_AGENT = 'deepseek-harness/0.0.1'

/** Where the user replaces the key; ends every diagnostic a different key can resolve. */
const KEY_GUIDANCE = 'Guide the user to Plugins > Web search and fetch, select Firecrawl as the web search provider,'
  + ' and save a valid API key.'

/** What the provider needs from its plugin. */
export interface FirecrawlSearchProviderOptions {
  /** API base including its version prefix, without a trailing slash; `/search` is appended. */
  readonly baseURL: string
  /**
   * Whether a key is configured, without reading its value.
   * @returns the presence answer; rejects when the credential store cannot be read.
   */
  readonly keyConfigured: () => Promise<boolean>
  /**
   * Read the key for one search.
   * @returns the stored value, or `undefined` while none is configured; rejects when the store cannot be read.
   */
  readonly resolveKey: () => Promise<string | undefined>
}

/** Localized picker description: what the provider costs, needs, and sends where. */
const DESCRIPTION: NonNullable<WebSearchProvider['description']> = {
  en: 'Requires a Firecrawl API key; each search uses Firecrawl credits. Search text goes to Firecrawl.',
  zh: '需要 Firecrawl API Key，每次搜索会消耗 Firecrawl 额度。搜索内容会发送给 Firecrawl。',
  ja: 'Firecrawl API キーが必要で、検索のたびに Firecrawl のクレジットを消費します。検索内容は Firecrawl に送られます。',
  es: 'Requiere una clave de API de Firecrawl; cada búsqueda consume créditos de Firecrawl. El texto de búsqueda se envía a Firecrawl.',
  fr: 'Nécessite une clé API Firecrawl ; chaque recherche consomme des crédits Firecrawl. Le texte recherché est envoyé à Firecrawl.',
  de: 'Erfordert einen Firecrawl-API-Schlüssel; jede Suche verbraucht Firecrawl-Guthaben. Der Suchtext geht an Firecrawl.',
  ru: 'Требуется ключ API Firecrawl; каждый поиск расходует кредиты Firecrawl. Текст запроса отправляется в Firecrawl.',
  pt: 'Requer uma chave de API do Firecrawl; cada pesquisa consome créditos do Firecrawl. O texto pesquisado vai para o Firecrawl.',
}

/**
 * Searches the web through the Firecrawl search endpoint. The key is read once per search and never retained, and HTTP
 * redirects fail before the redirect target is contacted.
 */
export class FirecrawlSearchProvider implements WebSearchProvider {
  readonly id = FIRECRAWL_PROVIDER_ID
  readonly title = 'Firecrawl'
  readonly description = DESCRIPTION

  /** @param options - the endpoint and the credential reads. */
  constructor(private readonly options: FirecrawlSearchProviderOptions) {}

  /** @returns true: only the key can be missing, and `ready()` answers for it. */
  available(): boolean {
    return true
  }

  /** @returns whether a key is configured; false when the credential store cannot be read, because the search fails there. */
  async ready(): Promise<boolean> {
    try { return await this.options.keyConfigured() }
    catch (_unreadableCredential) { return false /* The search reports the read failure. */ }
  }

  /**
   * Run one search.
   * @param request - the query and the source bound.
   * @param signal - aborts the search.
   * @returns the web results Firecrawl lists, in its order; throws {@link WebError}
   *   `WEB_PROVIDER_CREDENTIAL_MISSING` without a key, `WEB_PROVIDER_MISCONFIGURED` for a key no HTTP header can carry,
   *   `WEB_PROVIDER_ERROR` when the credential read, the request, or the response fails, and `WEB_ABORTED` after
   *   `signal` aborts.
   */
  async search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    const key = await this.readKey()
    throwIfAborted(signal)
    let response: Response
    let payload: unknown
    try {
      response = await fetch(`${this.options.baseURL}/search`, {
        method: 'POST',
        redirect: 'error',
        headers: {
          'authorization': `Bearer ${key}`,
          'content-type': 'application/json',
          'accept': 'application/json',
          'user-agent': USER_AGENT,
        },
        body: JSON.stringify({
          query: request.query,
          sources: ['web'],
          ...request.maxResults === undefined ? {} : { limit: Math.min(request.maxResults, MAX_LIMIT) },
        }),
        ...signal === undefined ? {} : { signal },
      })
      payload = parseJson(await response.text())
    } catch (error: unknown) {
      throwIfAborted(signal, error)
      throw new WebError(`Firecrawl search request failed: ${String(error)}`, 'WEB_PROVIDER_ERROR', { cause: error })
    }
    if (!response.ok) throw httpError(response.status, payload)
    return mapSearchResponse(payload)
  }

  /** Read and check the key one search sends. */
  private async readKey(): Promise<string> {
    let stored: string | undefined
    try {
      stored = await this.options.resolveKey()
    } catch (error: unknown) {
      throw new WebError(`Firecrawl API key could not be read: ${String(error)}`, 'WEB_PROVIDER_ERROR', { cause: error })
    }
    const key = normalizeApiKey(stored ?? '')
    if (key.ok) return key.value
    // The key is checked here because `fetch` quotes an illegal header value in its error.
    if (key.reason === 'illegalCharacters') {
      throw new WebError(
        `The stored Firecrawl API key contains characters an API key cannot have. ${KEY_GUIDANCE}`, 'WEB_PROVIDER_MISCONFIGURED',
      )
    }
    throw new WebError(`Firecrawl search has no API key. ${KEY_GUIDANCE}`, 'WEB_PROVIDER_CREDENTIAL_MISSING')
  }
}

/**
 * Validate a Firecrawl search response and project its web results.
 * @param response - untrusted JSON from the search endpoint.
 * @returns the sources in Firecrawl's order. A result's `description`, without images and link addresses, becomes the
 *   model-facing `summary`, and its beginning, on one line, the display `snippet`.
 * @throws {@link WebError} `WEB_PROVIDER_ERROR` when the response holds no valid result list.
 */
export function mapSearchResponse(response: unknown): WebSearchResult {
  if (!isRecord(response) || response.success !== true || !isRecord(response.data)) throw invalidResponse()
  const { web } = response.data
  if (!Array.isArray(web)) throw invalidResponse()
  return { sources: web.map(mapSource), truncated: false }
}

/**
 * Remove image and link-address markup, which can fill the length `dsh-tool-web` gives a summary: Firecrawl converts a
 * page's logos and share buttons to Markdown along with its text.
 * @param markdown - a result's description.
 * @returns the description with images removed and each link reduced to its text.
 */
function withoutLinkMarkup(markdown: string): string {
  return markdown.replace(MARKDOWN_IMAGE, '').replace(MARKDOWN_LINK, '$1').trim()
}

/** Project one untrusted web result. */
function mapSource(item: unknown): WebSearchSource {
  if (!isRecord(item) || typeof item.url !== 'string' || item.url.length === 0) throw invalidResponse()
  const { url, title, description } = item
  const summary = typeof description === 'string' ? withoutLinkMarkup(description) : ''
  const line = summary.replace(/\s+/gu, ' ')
  const snippet = line.length > SNIPPET_MAX_CHARS ? `${truncateWithoutSplittingSurrogatePair(line, SNIPPET_MAX_CHARS - 1)}…` : line
  return {
    url,
    ...typeof title === 'string' && title.length > 0 ? { title } : {},
    ...summary.length > 0 ? { snippet, summary } : {},
  }
}

/**
 * Describe a refused search with what the user can do about it.
 * @param status - the HTTP status.
 * @param payload - the parsed error body, or undefined when it is not JSON.
 * @returns the model-facing error.
 */
function httpError(status: number, payload: unknown): WebError {
  const detail = isRecord(payload) && typeof payload.error === 'string' ? `: ${payload.error}` : ''
  const message = `Firecrawl API error (HTTP ${status})${detail}`
  switch (status) {
    case 401: return new WebError(`${message}\n\nFirecrawl rejected the API key. ${KEY_GUIDANCE}`, 'WEB_PROVIDER_ERROR')
    case 402: return new WebError(
      `${message}\n\nThe Firecrawl account has no credits left. Guide the user to add credits at firecrawl.dev, or to`
      + ' select another web search provider in Plugins > Web search and fetch.', 'WEB_PROVIDER_ERROR',
    )
    case 429: return new WebError(
      `${message}\n\nThe Firecrawl rate limit was reached. Wait before searching again.`, 'WEB_PROVIDER_ERROR',
    )
    default: return new WebError(message, 'WEB_PROVIDER_ERROR')
  }
}

/** Parse a body that a gateway may answer as non-JSON; undefined then fails response validation. */
function parseJson(text: string): unknown {
  try { return JSON.parse(text) }
  catch (_notJson) { return undefined /* The HTTP status or the response validation reports the failure. */ }
}

/** Report a malformed response without quoting its content. */
function invalidResponse(): WebError {
  return new WebError('Firecrawl returned an invalid response body', 'WEB_PROVIDER_ERROR')
}

/** Throw the cancellation error once the caller aborted. */
function throwIfAborted(signal: AbortSignal | undefined, cause: unknown = signal?.reason): void {
  if (signal?.aborted === true) throw new WebError('Firecrawl search aborted', 'WEB_ABORTED', { cause })
}

/** Narrow untrusted JSON to an object with readable fields. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
