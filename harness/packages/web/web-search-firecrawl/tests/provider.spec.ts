/** Requests, response projection, and failures of the Firecrawl provider, against a stubbed network. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { FirecrawlSearchProvider, mapSearchResponse } from '../src/provider.ts'
import type { FirecrawlSearchProviderOptions } from '../src/provider.ts'

const KEY = 'fc-test-key'

afterEach(() => {
  vi.unstubAllGlobals()
})

function provider(options: Partial<FirecrawlSearchProviderOptions> = {}): FirecrawlSearchProvider {
  return new FirecrawlSearchProvider({
    baseURL: 'https://firecrawl.test/v2', keyConfigured: async () => true, resolveKey: async () => KEY, ...options,
  })
}

/** Answer every request with one body, recording the requests. */
function answer(body: unknown, status = 200) {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(text, { status }))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

/** The JSON body of a recorded request. */
const sentBody = (init: RequestInit): unknown => JSON.parse(init.body as string)

const results = (...web: unknown[]) => ({ success: true, data: { web }, creditsUsed: 2 })

describe('FirecrawlSearchProvider requests', () => {
  it('posts the query and the source bound with the bearer key, and refuses redirects', async () => {
    const fetchMock = answer(results())
    await provider({ resolveKey: async () => ` ${KEY}\n` }).search({ query: '上海 天气', maxResults: 5 })
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('https://firecrawl.test/v2/search')
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' })
    expect(new Headers(init.headers).get('authorization')).toBe(`Bearer ${KEY}`)
    expect(sentBody(init)).toEqual({ query: '上海 天气', sources: ['web'], limit: 5 })
  })

  it.each([
    ['leaves the bound to Firecrawl when the request has none', undefined, undefined],
    ['caps the bound at the most the endpoint accepts', 500, 100],
  ])('%s', async (_label, maxResults, limit) => {
    const fetchMock = answer(results())
    await provider().search({ query: 'q', ...maxResults === undefined ? {} : { maxResults } })
    expect((sentBody(fetchMock.mock.calls[0]![1]) as { limit?: number }).limit).toBe(limit)
  })

  it('answers readiness from the key alone, and not ready when the store cannot be read', async () => {
    expect(provider().available()).toBe(true)
    await expect(provider().ready()).resolves.toBe(true)
    await expect(provider({ keyConfigured: async () => false }).ready()).resolves.toBe(false)
    await expect(provider({ keyConfigured: async () => { throw new Error('locked') } }).ready()).resolves.toBe(false)
  })
})

describe('mapSearchResponse', () => {
  it('keeps the order, passes the whole description to the model, and shows its beginning on one line', () => {
    const long = `# Heading\n\n${'word '.repeat(100)}`
    const { sources, truncated } = mapSearchResponse(results(
      { url: 'https://a.test/', title: 'A', description: 'Short  excerpt.\n', position: 1 },
      { url: 'https://b.test/', title: 'B', description: long, position: 2 },
      { url: 'https://c.test/', title: '', description: '  ' },
      { url: 'https://d.test/' },
    ))
    expect(truncated).toBe(false)
    expect(sources[0]).toEqual({ url: 'https://a.test/', title: 'A', snippet: 'Short excerpt.', summary: 'Short  excerpt.' })
    expect(sources[1]).toMatchObject({ url: 'https://b.test/', summary: long.trim() })
    expect(sources[1]?.snippet).toMatch(/^# Heading word word .*…$/u)
    expect(sources[1]?.snippet).toHaveLength(300)
    expect(sources.slice(2)).toEqual([{ url: 'https://c.test/' }, { url: 'https://d.test/' }])
  })

  it('keeps the text of links and drops images and addresses, which can fill a summary', () => {
    const description = '# 标题 [证券时报](https://a.test/media.html) ![](https://a.test/logo.png) '
      + '[![微博](https://a.test/w.png)](https://share.test/?url=https%3A%2F%2Fa.test&title=%E8%AF%BA) '
      + '[百科](https://b.test/wiki/A_(B)) 正文 [1] (注)'
    expect(mapSearchResponse(results({ url: 'https://a.test/', description })).sources).toEqual([{
      url: 'https://a.test/', snippet: '# 标题 证券时报 百科 正文 [1] (注)', summary: '# 标题 证券时报   百科 正文 [1] (注)',
    }])
  })

  it('leaves out a description that holds only images', () => {
    expect(mapSearchResponse(results({ url: 'https://a.test/', description: '![logo](https://a.test/logo.png)\n' })).sources)
      .toEqual([{ url: 'https://a.test/' }])
  })

  it('returns no sources for an empty result list', () => {
    expect(mapSearchResponse(results())).toEqual({ sources: [], truncated: false })
  })

  it.each([
    ['a non-object', undefined], ['a refused search', { success: false, error: 'x' }], ['no data', { success: true }],
    ['no web list', { success: true, data: {} }], ['a result that is no object', results('x')], ['a result without a URL', results({ title: 'A' })],
    ['a result with an empty URL', results({ url: '' })],
  ])('rejects %s', (_label, body) => {
    expect(() => mapSearchResponse(body)).toThrow(expect.objectContaining({
      code: 'WEB_PROVIDER_ERROR', message: 'Firecrawl returned an invalid response body',
    }))
  })
})

describe('FirecrawlSearchProvider failures', () => {
  it.each([
    [401, { success: false, error: 'Unauthorized: Invalid token' }, /^Firecrawl API error \(HTTP 401\): Unauthorized: Invalid token\n\nFirecrawl rejected the API key\. Guide the user to Plugins > Web search and fetch/u],
    [402, { success: false, error: 'Insufficient credits' }, /no credits left/u],
    [429, { success: false, error: 'Rate limit exceeded' }, /rate limit was reached/u],
    [400, { success: false, error: 'Invalid request body' }, /^Firecrawl API error \(HTTP 400\): Invalid request body$/u],
    [502, '<html>bad gateway</html>', /^Firecrawl API error \(HTTP 502\)$/u],
  ])('reports HTTP %i with what the user can do', async (status, body, message) => {
    answer(body, status)
    await expect(provider().search({ query: 'q' })).rejects.toMatchObject({
      code: 'WEB_PROVIDER_ERROR', message: expect.stringMatching(message) as string,
    })
  })

  it('reports a successful status with a body that is not JSON', async () => {
    answer('<html></html>')
    await expect(provider().search({ query: 'q' })).rejects.toMatchObject({ message: 'Firecrawl returned an invalid response body' })
  })

  it.each([
    ['no stored key', undefined, 'WEB_PROVIDER_CREDENTIAL_MISSING', /^Firecrawl search has no API key\./u],
    ['a blank stored key', '  ', 'WEB_PROVIDER_CREDENTIAL_MISSING', /^Firecrawl search has no API key\./u],
    ['a key no header can carry', 'fc-密钥', 'WEB_PROVIDER_MISCONFIGURED', /^The stored Firecrawl API key contains characters/u],
  ])('sends nothing with %s and never quotes the key', async (_label, stored, code, message) => {
    const fetchMock = answer(results())
    const failure = await provider({ resolveKey: async () => stored }).search({ query: 'q' }).catch((error: unknown) => error)
    expect(failure).toMatchObject({ code, message: expect.stringMatching(message) as string })
    if (stored?.trim()) expect(String(failure)).not.toContain(stored)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('reports a credential store and a network that fail', async () => {
    const cause = new Error('store locked')
    await expect(provider({ resolveKey: async () => { throw cause } }).search({ query: 'q' }))
      .rejects.toMatchObject({ code: 'WEB_PROVIDER_ERROR', message: 'Firecrawl API key could not be read: Error: store locked', cause })
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed') }))
    await expect(provider().search({ query: 'q' }))
      .rejects.toMatchObject({ code: 'WEB_PROVIDER_ERROR', message: 'Firecrawl search request failed: TypeError: fetch failed' })
  })

  it('aborts before the request and during it', async () => {
    const fetchMock = answer(results())
    await expect(provider().search({ query: 'q' }, AbortSignal.abort('stop'))).rejects.toMatchObject({ code: 'WEB_ABORTED', cause: 'stop' })
    expect(fetchMock).not.toHaveBeenCalled()
    const controller = new AbortController()
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => { reject(new DOMException('aborted', 'AbortError')) })
      controller.abort()
    })))
    await expect(provider().search({ query: 'q' }, controller.signal)).rejects.toMatchObject({ code: 'WEB_ABORTED' })
  })
})
