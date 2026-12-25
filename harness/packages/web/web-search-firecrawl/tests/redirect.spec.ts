/** Real HTTP coverage that a redirect never carries the Firecrawl key or the query to another origin. */

import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { FirecrawlSearchProvider } from '../src/provider.ts'

let contacted = 0
let targetOrigin: string
let redirectOrigin: string

const target = createServer((request, response) => {
  contacted++
  request.resume()
  response.writeHead(204).end()
})
const redirect = createServer((request, response) => {
  request.resume()
  response.writeHead(Number(request.url?.split('/')[1]), { location: `${targetOrigin}/collect` }).end()
})

/** Listen on an ephemeral loopback port and return the origin. */
async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
}

beforeAll(async () => {
  targetOrigin = await listen(target)
  redirectOrigin = await listen(redirect)
})

afterAll(async () => {
  await Promise.all([target, redirect].map(server => new Promise((resolve) => { server.close(resolve) })))
})

describe('FirecrawlSearchProvider redirect policy', () => {
  it.each([301, 302, 303, 307, 308])('rejects HTTP %i before contacting Location', async (status) => {
    const provider = new FirecrawlSearchProvider({
      baseURL: `${redirectOrigin}/${String(status)}`, keyConfigured: async () => true, resolveKey: async () => 'fc-redirect-test',
    })
    await expect(provider.search({ query: 'private query' })).rejects.toMatchObject({ code: 'WEB_PROVIDER_ERROR' })
    expect(contacted).toBe(0)
  })
})
