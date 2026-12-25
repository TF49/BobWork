import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebError } from '@deepseek-ai/dsh-web'
import { SEARCH_ENGINES } from '../src/engines.ts'
import { LocalSearchProvider, type LocalSearchSettings } from '../src/provider.ts'
import type { SearchPage, SearchPageRequest, WebSearchBrowser } from '../src/types.ts'

afterEach(() => {
  vi.restoreAllMocks()
})

const SETTINGS: LocalSearchSettings = {
  browserEngines: ['baidu', 'bing', 'sogou'],
  httpEngines: ['bing', 'duckduckgo'],
  minResults: 3,
  pageTimeoutMs: 1_000,
  engineIntervalMs: 0,
  verificationPauseMs: 60_000,
}

/** What a fake loader answers for one result page: a page, or a thrown value. */
type Answer = SearchPage | { readonly throws: unknown }

/** The engine of a result page address. */
function engineOf(url: string): string {
  return new URL(url).hostname.split('.').at(-2)!
}

/** Bing result page listing `urls`. */
function bing(...urls: string[]): SearchPage {
  const items = urls.map(url => `<li class="b_algo"><h2><a href="${url}">Title ${url}</a></h2></li>`).join('')
  return { url: 'https://www.bing.com/search?q=q', html: `<ol id="b_results">${items}</ol>` }
}

/** DuckDuckGo result page listing `urls`. */
function duckduckgo(...urls: string[]): SearchPage {
  const items = urls.map(url => `<div class="result"><a class="result__a" href="${url}">Title ${url}</a></div>`).join('')
  return { url: 'https://html.duckduckgo.com/html/?q=q', html: `<div class="results">${items}</div>` }
}

/** Baidu result page listing `urls`. */
function baidu(...urls: string[]): SearchPage {
  const items = urls.map(url => `<div mu="${url}"><h3><a href="/link">Title ${url}</a></h3></div>`).join('')
  return { url: 'https://www.baidu.com/s?wd=q', html: `<div id="content_left">${items}</div>` }
}

const BAIDU_VERIFICATION: SearchPage = { url: 'https://wappass.baidu.com/static/captcha/tuxing.html', html: '<div></div>' }
const SOGOU_VERIFICATION: SearchPage = { url: 'https://www.sogou.com/antispider/?from=web', html: '<div></div>' }

/**
 * A loader that answers each engine with the next of its answers, repeating the last one.
 * @param answers - answers by engine.
 * @returns the loader and the requests it received.
 */
function fakeLoader(answers: Record<string, Answer[]>) {
  const requests: SearchPageRequest[] = []
  const load = vi.fn(async (request: SearchPageRequest, signal?: AbortSignal): Promise<SearchPage> => {
    requests.push(request)
    signal?.throwIfAborted()
    const queue = answers[engineOf(request.url)] ?? []
    const answer = queue.length > 1 ? queue.shift()! : queue[0]
    if (answer === undefined) throw new Error(`no answer for ${request.url}`)
    if ('throws' in answer) throw answer.throws
    return answer
  })
  return { load, requests, engines: () => requests.map(request => engineOf(request.url)) }
}

/** A browser whose loads `answers` serves and whose verifications resolve as `verify` returns. */
function fakeBrowser(answers: Record<string, Answer[]>, verify: (url: string) => Promise<boolean> = async () => false) {
  const loader = fakeLoader(answers)
  const verifyMock = vi.fn(verify)
  const browser: WebSearchBrowser = { load: loader.load, verify: verifyMock }
  return { ...loader, browser, verify: verifyMock }
}

/** A provider over `http`, with `browser` as the application's browser when given. */
function provider(
  http: Pick<WebSearchBrowser, 'load'>, browser?: WebSearchBrowser, settings: Partial<LocalSearchSettings> = {},
  warn: (message: string, error: unknown) => void = () => {},
) {
  return new LocalSearchProvider({ settings: () => ({ ...SETTINGS, ...settings }), browser: () => browser, http, warn })
}

/** The provider's rejected WebError. */
async function rejected(operation: Promise<unknown>): Promise<WebError> {
  const error = await operation.then(() => undefined, (failure: unknown) => failure)
  if (!(error instanceof WebError)) throw new Error(`expected a WebError, got ${String(error)}`)
  return error
}

describe('LocalSearchProvider', () => {
  it('is always available and describes what it sends where', () => {
    const local = provider(fakeLoader({}))
    expect([local.id, local.title, local.available()]).toEqual(['local', 'Local search', true])
    expect(JSON.stringify(local.description)).toContain('search text goes to those search engines')
  })

  it('reads engines over HTTP in order, fills from the next engine, and drops repeated addresses', async () => {
    const http = fakeLoader({
      bing: [bing('https://a.example/', 'https://b.example/')],
      duckduckgo: [duckduckgo('https://b.example/', 'https://c.example/', 'https://d.example/')],
    })
    const result = await provider(http).search({ query: 'node 24' })
    expect(result).toEqual({ truncated: false, sources: [
      { url: 'https://a.example/', title: 'Title https://a.example/' },
      { url: 'https://b.example/', title: 'Title https://b.example/' },
      { url: 'https://c.example/', title: 'Title https://c.example/' },
      { url: 'https://d.example/', title: 'Title https://d.example/' },
    ] })
    expect(http.requests).toEqual([
      { url: 'https://www.bing.com/search?q=node%2024&setlang=zh-Hans', readySelector: SEARCH_ENGINES.bing.readySelector, timeoutMs: 1_000 },
      { url: 'https://html.duckduckgo.com/html/?q=node%2024', readySelector: SEARCH_ENGINES.duckduckgo.readySelector, timeoutMs: 1_000 },
    ])
  })

  it('stops at the smaller of minResults and the request bound', async () => {
    const http = fakeLoader({ bing: [bing('https://a.example/')], duckduckgo: [duckduckgo('https://b.example/')] })
    await provider(http).search({ query: 'q', maxResults: 1 })
    expect(http.engines()).toEqual(['bing'])
  })

  it('reads the browser engines in the application browser when one is provided', async () => {
    const http = fakeLoader({})
    const { browser, engines } = fakeBrowser({
      baidu: [baidu('https://a.example/', 'https://b.example/', 'https://c.example/')],
    })
    await expect(provider(http, browser).search({ query: 'q' })).resolves.toMatchObject({ sources: { length: 3 } })
    expect([engines(), http.requests]).toEqual([['baidu'], []])
  })

  it('returns an empty result when an engine found nothing and no engine found sources', async () => {
    const http = fakeLoader({ bing: [bing()], duckduckgo: [{ throws: new Error('reset') }] })
    await expect(provider(http).search({ query: 'q' })).resolves.toEqual({ sources: [], truncated: false })
  })

  it('names every engine failure when no engine answered', async () => {
    const http = fakeLoader({ bing: [{ throws: new Error('reset') }], duckduckgo: [{ throws: 'refused' }] })
    const error = await rejected(provider(http).search({ query: 'q' }))
    expect([error.code, error.message]).toEqual(['WEB_PROVIDER_ERROR', 'Web search failed: Bing: reset; DuckDuckGo: refused.'])
  })

  it('reports an abort, before or during a load, as WEB_ABORTED', async () => {
    const aborted = new AbortController()
    aborted.abort()
    const http = fakeLoader({ bing: [bing('https://a.example/')] })
    expect((await rejected(provider(http).search({ query: 'q' }, aborted.signal))).code).toBe('WEB_ABORTED')
    expect(http.requests).toEqual([])
    const during = new AbortController()
    const slow = { load: vi.fn(async () => { during.abort(); throw new Error('cancelled') }) }
    expect((await rejected(provider(slow).search({ query: 'q' }, during.signal))).code).toBe('WEB_ABORTED')
  })

  it('starts loads from one engine at least engineIntervalMs apart', async () => {
    const starts: number[] = []
    const http = { load: vi.fn(async () => { starts.push(Date.now()); return bing('https://a.example/') }) }
    const local = provider(http, undefined, { httpEngines: ['bing'], engineIntervalMs: 60 })
    await Promise.all([local.search({ query: 'one' }), local.search({ query: 'two' })])
    expect(starts[1]! - starts[0]!).toBeGreaterThanOrEqual(55)
  })

  it('stops waiting for an engine slot when the search aborts', async () => {
    const http = fakeLoader({ bing: [bing('https://a.example/')] })
    const local = provider(http, undefined, { httpEngines: ['bing'], engineIntervalMs: 10_000 })
    await local.search({ query: 'one' })
    const controller = new AbortController()
    const waiting = local.search({ query: 'two' }, controller.signal)
    controller.abort(new Error('stop'))
    expect((await rejected(waiting)).code).toBe('WEB_ABORTED')
    expect(http.requests).toHaveLength(1)
  })
})

describe('LocalSearchProvider human verification', () => {
  it('pauses an engine that asked for verification and asks the user once per pause', async () => {
    const { browser, verify, engines } = fakeBrowser({
      baidu: [BAIDU_VERIFICATION], bing: [{ throws: new Error('timeout') }], sogou: [SOGOU_VERIFICATION],
    })
    const local = provider(fakeLoader({}), browser)

    const first = await rejected(local.search({ query: 'q' }))
    expect(first.code).toBe('WEB_SEARCH_VERIFICATION_REQUIRED')
    expect(first.message).toBe('Web search is unavailable: Baidu, Sogou asked for human verification. Other search engines failed '
      + '(Bing: timeout). A window asking the user to complete the verification has been shown. Tell the user, and search again '
      + 'after they finish it.')
    expect(verify).toHaveBeenLastCalledWith('https://www.baidu.com/s?wd=q')

    const second = await rejected(local.search({ query: 'q' }))
    expect(second.message).toContain('has been shown')
    expect(verify).toHaveBeenLastCalledWith('https://www.sogou.com/web?query=q')

    const third = await rejected(local.search({ query: 'q' }))
    expect(third.message).toBe('Web search is unavailable: Baidu, Sogou asked for human verification. Other search engines failed '
      + '(Bing: timeout). The user has already been asked to complete the verification. Search again after they finish it, or '
      + 'answer without searching.')
    expect(verify).toHaveBeenCalledTimes(2)
    expect(engines()).toEqual(['baidu', 'bing', 'sogou', 'bing', 'bing'])
  })

  it('tries the engine again once the user completes the verification', async () => {
    let complete = (_completed: boolean): void => {}
    const { browser, engines } = fakeBrowser(
      { baidu: [BAIDU_VERIFICATION, baidu('https://a.example/')] },
      () => new Promise((resolve) => { complete = resolve }),
    )
    const local = provider(fakeLoader({}), browser, { browserEngines: ['baidu'] })
    await rejected(local.search({ query: 'q' }))
    complete(true)
    await vi.waitFor(() => local.search({ query: 'q' }).then((result) => { expect(result.sources).toHaveLength(1) }))
    expect(engines()).toEqual(['baidu', 'baidu'])
  })

  it('keeps the pause when the user declines', async () => {
    const { browser, engines } = fakeBrowser({ baidu: [BAIDU_VERIFICATION] }, async () => false)
    const local = provider(fakeLoader({}), browser, { browserEngines: ['baidu'] })
    await rejected(local.search({ query: 'q' }))
    await Promise.resolve()
    expect((await rejected(local.search({ query: 'q' }))).message).toContain('already been asked')
    expect(engines()).toEqual(['baidu'])
  })

  it('keeps a newer pause when an older verification completes', async () => {
    const completions: Array<(completed: boolean) => void> = []
    const { browser, engines } = fakeBrowser(
      { baidu: [BAIDU_VERIFICATION] },
      () => new Promise((resolve) => { completions.push(resolve) }),
    )
    const local = provider(fakeLoader({}), browser, { browserEngines: ['baidu'], verificationPauseMs: 1_000 })
    const now = vi.spyOn(Date, 'now').mockReturnValue(10_000)
    await rejected(local.search({ query: 'q' }))
    now.mockReturnValue(20_000)
    await rejected(local.search({ query: 'q' }))
    completions[0]!(true)
    await Promise.resolve()
    expect((await rejected(local.search({ query: 'q' }))).message).toContain('already been asked')
    expect(engines()).toEqual(['baidu', 'baidu'])
  })

  it('reports a verification window that fails to open', async () => {
    const warn = vi.fn()
    const failure = new Error('no window')
    const { browser } = fakeBrowser({ baidu: [BAIDU_VERIFICATION] }, async () => { throw failure })
    await rejected(provider(fakeLoader({}), browser, { browserEngines: ['baidu'] }, warn).search({ query: 'q' }))
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith('web-search-local: Baidu verification window failed', failure) })
  })

  it('tells the model when the application cannot show a verification', async () => {
    const http = fakeLoader({ bing: [{ url: 'https://www.bing.com/challenge', html: '' }], duckduckgo: [{ throws: new Error('reset') }] })
    const error = await rejected(provider(http).search({ query: 'q' }))
    expect(error.message).toBe('Web search is unavailable: Bing asked for human verification. Other search engines failed '
      + '(DuckDuckGo: reset). This application cannot show the verification. Try again later, or answer without searching.')
  })
})
