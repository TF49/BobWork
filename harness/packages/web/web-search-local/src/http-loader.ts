/**
 * Result-page loading over HTTP, for applications without a browser. Requests go through the process-wide dispatcher,
 * so the installed proxy policy applies.
 */

import { WebError } from '@deepseek-ai/dsh-web'
import type { SearchPage, SearchPageRequest } from './types.ts'

/** Settings of {@link HttpSearchPageLoader}. */
export interface HttpSearchPageLoaderOptions {
  /** `User-Agent` header of every request. */
  readonly userAgent: string
  /** `Accept-Language` header of every request. */
  readonly acceptLanguage: string
  /** Bytes of a page body read at most; the rest is dropped. */
  readonly maxPageBytes: number
  /** Redirects followed at most. */
  readonly maxRedirects: number
  /**
   * @param url - an address the loader is about to request, including each redirect target.
   * @returns whether the loader may request it.
   */
  readonly allowed: (url: string) => boolean
}

/** Loads one result page with plain HTTP requests, following redirects only to allowed addresses. */
export class HttpSearchPageLoader {
  /** @param options - request headers, limits, and the address check. */
  constructor(private readonly options: HttpSearchPageLoaderOptions) {}

  /**
   * Request a result page and read its body.
   * @param request - the page; `readySelector` is not used, because the body is read once it is complete.
   * @param signal - aborts the request.
   * @returns the final URL and the body, cut to `maxPageBytes`; throws {@link WebError} `WEB_BLOCKED_URL` for a
   *   disallowed address, `WEB_REDIRECT_BLOCKED` past `maxRedirects`, `WEB_PROVIDER_ERROR` for an HTTP error status,
   *   and `WEB_FETCH_TIMEOUT` past the deadline.
   */
  async load(request: SearchPageRequest, signal?: AbortSignal): Promise<SearchPage> {
    const deadline = AbortSignal.timeout(request.timeoutMs)
    const combined = signal === undefined ? deadline : AbortSignal.any([signal, deadline])
    try {
      return await this.follow(request.url, combined)
    } catch (error) {
      if (deadline.aborted && signal?.aborted !== true) {
        throw new WebError(`search page did not load within ${request.timeoutMs} ms`, 'WEB_FETCH_TIMEOUT', { cause: error })
      }
      throw error
    }
  }

  private async follow(start: string, signal: AbortSignal): Promise<SearchPage> {
    let url = start
    for (let redirects = 0; ; redirects++) {
      if (!this.options.allowed(url)) throw new WebError(`search page address is not allowed: ${url}`, 'WEB_BLOCKED_URL')
      const response = await fetch(url, {
        headers: {
          'user-agent': this.options.userAgent,
          'accept': 'text/html,application/xhtml+xml',
          'accept-language': this.options.acceptLanguage,
        },
        redirect: 'manual',
        signal,
      })
      if (response.status >= 400) {
        await response.body?.cancel()
        throw new WebError(`search page answered HTTP ${response.status}`, 'WEB_PROVIDER_ERROR')
      }
      const location = response.headers.get('location')
      if (response.status < 300 || location === null) {
        return { url, html: await readBody(response, this.options.maxPageBytes) }
      }
      await response.body?.cancel()
      if (redirects >= this.options.maxRedirects) {
        throw new WebError(`search page redirected more than ${this.options.maxRedirects} times`, 'WEB_REDIRECT_BLOCKED')
      }
      url = new URL(location, url).href
    }
  }
}

/**
 * Read a body as UTF-8 text, keeping at most `maxBytes` bytes.
 * @param response - the response whose body is read.
 * @param maxBytes - bytes kept at most.
 * @returns the decoded text; a character the limit cuts is dropped.
 */
async function readBody(response: Response, maxBytes: number): Promise<string> {
  if (response.body === null) return ''
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let text = ''
  let read = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return text + decoder.decode()
    const kept = value.subarray(0, Math.max(0, maxBytes - read))
    read += kept.byteLength
    text += decoder.decode(kept, { stream: true })
    if (read >= maxBytes) {
      await reader.cancel()
      return text
    }
  }
}
