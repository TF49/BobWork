import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { HttpSearchPageLoader, type HttpSearchPageLoaderOptions } from '../src/http-loader.ts'

type Handler = (request: IncomingMessage, response: ServerResponse) => void

let server: Server
let base: string
let handler: Handler

beforeEach(async () => {
  handler = (_request, response) => { response.end('<html></html>') }
  server = createServer((request, response) => { handler(request, response) })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterEach(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
})

/** A loader that allows this test's server and nothing else unless `overrides` says otherwise. */
function loader(overrides: Partial<HttpSearchPageLoaderOptions> = {}): HttpSearchPageLoader {
  return new HttpSearchPageLoader({
    userAgent: 'test-agent/1.0', acceptLanguage: 'zh-CN', maxPageBytes: 1_000, maxRedirects: 2,
    allowed: url => url.startsWith(base), ...overrides,
  })
}

/** A page request for `path` on this test's server. */
function page(path: string, timeoutMs = 5_000) {
  return { url: `${base}${path}`, readySelector: 'body', timeoutMs }
}

describe('HttpSearchPageLoader', () => {
  it('sends its headers and returns the body', async () => {
    let headers: IncomingMessage['headers'] = {}
    handler = (request, response) => { headers = request.headers; response.end('<p>结果</p>') }
    await expect(loader().load(page('/s'))).resolves.toEqual({ url: `${base}/s`, html: '<p>结果</p>' })
    expect(headers).toMatchObject({ 'user-agent': 'test-agent/1.0', 'accept-language': 'zh-CN', 'accept': 'text/html,application/xhtml+xml' })
  })

  it('follows redirects up to the limit and reports the final address', async () => {
    handler = (request, response) => {
      const hop = Number(request.url?.slice(1))
      if (hop < 2) response.writeHead(302, { location: `/${hop + 1}` }).end()
      else response.end(`hop ${hop}`)
    }
    await expect(loader().load(page('/0'))).resolves.toEqual({ url: `${base}/2`, html: 'hop 2' })
    await expect(loader({ maxRedirects: 1 }).load(page('/0'))).rejects.toMatchObject({ code: 'WEB_REDIRECT_BLOCKED' })
  })

  it('reads a redirect status without a location as the page', async () => {
    handler = (_request, response) => { response.writeHead(304).end() }
    await expect(loader().load(page('/'))).resolves.toEqual({ url: `${base}/`, html: '' })
  })

  it('refuses a disallowed start address and a disallowed redirect target', async () => {
    await expect(loader({ allowed: () => false }).load(page('/'))).rejects.toMatchObject({ code: 'WEB_BLOCKED_URL' })
    handler = (_request, response) => { response.writeHead(302, { location: 'https://example.com/' }).end() }
    await expect(loader().load(page('/'))).rejects.toMatchObject({ code: 'WEB_BLOCKED_URL' })
  })

  it('reports an HTTP error status', async () => {
    handler = (_request, response) => { response.writeHead(429).end('slow down') }
    await expect(loader().load(page('/'))).rejects.toMatchObject({ code: 'WEB_PROVIDER_ERROR', message: 'search page answered HTTP 429' })
  })

  it('keeps at most maxPageBytes and drops a character the limit cuts', async () => {
    handler = (_request, response) => { response.write('ab'); response.end('中文') }
    await expect(loader({ maxPageBytes: 5 }).load(page('/'))).resolves.toMatchObject({ html: 'ab中' })
    await expect(loader({ maxPageBytes: 6 }).load(page('/'))).resolves.toMatchObject({ html: 'ab中' })
    await expect(loader({ maxPageBytes: 8 }).load(page('/'))).resolves.toMatchObject({ html: 'ab中文' })
    await expect(loader({ maxPageBytes: 9 }).load(page('/'))).resolves.toMatchObject({ html: 'ab中文' })
  })

  it('times out a page that does not answer', async () => {
    handler = () => { /* never answers */ }
    await expect(loader().load(page('/', 50))).rejects.toMatchObject({ code: 'WEB_FETCH_TIMEOUT' })
  })

  it('passes the caller abort through instead of reporting a timeout', async () => {
    handler = () => { /* never answers */ }
    const controller = new AbortController()
    const loading = loader().load(page('/'), controller.signal)
    controller.abort(new Error('stop'))
    await expect(loading).rejects.toThrow('stop')
  })
})
