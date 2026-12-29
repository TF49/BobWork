/** One site request: JSON and newline-delimited JSON bodies, plain-text answers, the retry delay, and byte bodies up to a limit. */
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { bobRequest, conversationHeaders } from '../src/http.ts'

let server: Server | undefined
afterEach(async () => {
  await new Promise<void>((resolve) => {
    if (server === undefined) resolve()
    else server.close(() => { resolve() })
  })
  server = undefined
})

async function site(status: number, headers: Record<string, string>, body: string | readonly string[],
  received?: (headers: IncomingHttpHeaders) => void): Promise<string> {
  server = createServer((request, response) => {
    received?.(request.headers)
    response.writeHead(status, headers)
    // Several parts go out as separate chunks of a body without a declared length.
    for (const part of typeof body === 'string' ? [] : body) response.write(part)
    response.end(typeof body === 'string' ? body : undefined)
  })
  await new Promise<void>((resolve) => { server?.listen(0, '127.0.0.1', resolve) })
  return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
}

const options = () => ({ signal: AbortSignal.timeout(5_000), userAgent: 'bob-account-test' })

describe('site requests', () => {
  it('names this application on every request, beside the caller\'s own headers', async () => {
    let received: IncomingHttpHeaders = {}
    const origin = await site(200, { 'content-type': 'application/json' }, '{}', (headers) => { received = headers })
    await bobRequest(origin, 'GET', '/api/status', { ...options(), headers: conversationHeaders('session-1') })
    expect(received).toMatchObject({
      'x-request-source': 'bob-work', 'user-agent': 'bob-account-test', 'session-id': 'session-1', 'thread-id': 'session-1',
    })
  })

  it('reads each line of a newline-delimited JSON answer and leaves out a line cut short', async () => {
    const origin = await site(200, { 'content-type': 'application/x-ndjson' }, '{"id":1}\n\n{"id":2}\n{"success":true,"data":{"count":2}}\n{"id":')
    const response = await bobRequest(origin, 'GET', '/api/log/self/export', options())
    expect(response).toEqual({ status: 200, body: undefined, lines: [{ id: 1 }, { id: 2 }, { success: true, data: { count: 2 } }] })
  })

  it('reads a JSON answer without lines, and the retry delay of a refusal', async () => {
    const origin = await site(429, { 'content-type': 'application/json', 'retry-after': '1.5' }, '{"success":false}')
    expect(await bobRequest(origin, 'GET', '/api/log/self', options())).toEqual({ status: 429, body: { success: false }, retryAfterSeconds: 2 })
  })

  it('keeps the status of an answer that is not JSON', async () => {
    const origin = await site(502, { 'content-type': 'text/html' }, '<h1>Bad gateway</h1>')
    expect(await bobRequest(origin, 'GET', '/api/log/self', options())).toEqual({ status: 502, body: undefined })
  })

  it('reads a body as bytes up to a limit, and stops at a longer one', async () => {
    const zip = { 'content-type': 'application/zip' }
    expect(await bobRequest(await site(200, zip, 'PK12'), 'GET', '/api/skills/packages/a/1.0.0', { ...options(), maxBytes: 4 }))
      .toEqual({ status: 200, body: undefined, bytes: new TextEncoder().encode('PK12') })
    expect(await bobRequest(await site(200, { ...zip, 'content-length': '5' }, 'PK123'), 'GET', '/p', { ...options(), maxBytes: 4 }))
      .toEqual({ status: 200, body: undefined, tooLarge: true })
    expect(await bobRequest(await site(200, zip, ['PK', '12', '3']), 'GET', '/p', { ...options(), maxBytes: 4 }))
      .toEqual({ status: 200, body: undefined, tooLarge: true })
    expect(await bobRequest(await site(204, {}, ''), 'GET', '/p', { ...options(), maxBytes: 4 }))
      .toEqual({ status: 204, body: undefined, bytes: new Uint8Array() })
  })

  it('reads a refusal as JSON when a limit is set', async () => {
    const origin = await site(404, { 'content-type': 'application/json' }, '{"success":false,"message":"gone"}')
    expect(await bobRequest(origin, 'GET', '/p', { ...options(), maxBytes: 4 })).toEqual({ status: 404, body: { success: false, message: 'gone' } })
  })
})
