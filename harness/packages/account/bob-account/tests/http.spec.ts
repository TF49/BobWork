/** One site request: JSON and newline-delimited JSON bodies, plain-text answers, and the retry delay. */
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { bobRequest } from '../src/http.ts'

let server: Server | undefined
afterEach(async () => {
  await new Promise<void>((resolve) => {
    if (server === undefined) resolve()
    else server.close(() => { resolve() })
  })
  server = undefined
})

async function site(status: number, headers: Record<string, string>, body: string): Promise<string> {
  server = createServer((_request, response) => {
    response.writeHead(status, headers)
    response.end(body)
  })
  await new Promise<void>((resolve) => { server?.listen(0, '127.0.0.1', resolve) })
  return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
}

const options = () => ({ signal: AbortSignal.timeout(5_000), userAgent: 'bob-account-test' })

describe('site requests', () => {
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
})
