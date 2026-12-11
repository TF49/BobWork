import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GitHubRateLimitError, GitHubReleaseFeed, type GitHubFetch } from '../src/updates/github/feed.ts'

const URL = 'https://api.github.com/repos/owner/app/releases?per_page=30'
const list = [{ tag_name: 'v1.0.0', name: 'v1.0.0', draft: false, prerelease: false, published_at: '2026-12-01T00:00:00Z',
  body: 'notes', assets: [] }]
const directories: string[] = []
afterEach(async () => { for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true }) })

async function fixture(responses: Response[], now = () => 1_000_000) {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-github-feed-'))
  directories.push(directory)
  const statePath = join(directory, 'desktop', 'github-releases.json')
  const fetch = vi.fn<GitHubFetch>(async () => {
    const next = responses.shift()
    if (next === undefined) throw new Error('unexpected request')
    return next
  })
  const create = () => new GitHubReleaseFeed({ url: URL, statePath, fetch, userAgent: 'test-agent', timeoutMs: 5000, now })
  return { statePath, fetch, create, feed: create() }
}

const json = (body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json', ...headers } })

function sentHeaders(fetch: ReturnType<typeof vi.fn<GitHubFetch>>, call: number): Record<string, string> {
  const headers = fetch.mock.calls[call]?.[1].headers
  return headers !== undefined && !Array.isArray(headers) && !(headers instanceof Headers) ? headers : {}
}

describe('GitHub release feed', () => {
  it('revalidates with the persisted ETag and serves 304 from the cache, also after a restart', async () => {
    const f = await fixture([json(list, { etag: '"v1"' }), new Response(null, { status: 304 }), new Response(null, { status: 304 })])
    expect(await f.feed.releases()).toMatchObject([{ tag: 'v1.0.0' }])
    expect(sentHeaders(f.fetch, 0)['If-None-Match']).toBeUndefined()
    expect(sentHeaders(f.fetch, 0)).toMatchObject({ Accept: 'application/vnd.github+json', 'User-Agent': 'test-agent' })
    expect(await f.feed.releases()).toMatchObject([{ tag: 'v1.0.0' }])
    expect(sentHeaders(f.fetch, 1)['If-None-Match']).toBe('"v1"')
    const restarted = f.create()
    expect(await restarted.releases()).toMatchObject([{ tag: 'v1.0.0' }])
    expect(sentHeaders(f.fetch, 2)['If-None-Match']).toBe('"v1"')
    expect(f.fetch.mock.calls[0]?.[0]).toBe(URL)
  })

  it('pauses until the primary rate-limit reset, persists the pause, and sends nothing meanwhile', async () => {
    let now = 1_000_000
    const reset = 1_000 + 30 * 60
    const f = await fixture([new Response('{}', { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) } }),
      json(list)], () => now)
    await expect(f.feed.releases()).rejects.toEqual(new GitHubRateLimitError(reset * 1000))
    await expect(f.create().releases()).rejects.toBeInstanceOf(GitHubRateLimitError)
    expect(f.fetch).toHaveBeenCalledOnce()
    now = reset * 1000
    expect(await f.create().releases()).toHaveLength(1)
    expect(JSON.parse(await readFile(f.statePath, 'utf8'))).not.toHaveProperty('blockedUntil')
  })

  it.each([
    ['retry-after', new Response(null, { status: 429, headers: { 'retry-after': '120' } }), 1_000_000 + 120_000],
    ['a secondary limit without headers', new Response(null, { status: 429 }), 1_000_000 + 60_000],
  ])('honors %s', async (_name, response, retryAt) => {
    const f = await fixture([response])
    await expect(f.feed.releases()).rejects.toEqual(new GitHubRateLimitError(retryAt))
  })

  it('reports other failures without pausing', async () => {
    const f = await fixture([new Response(null, { status: 403 }), new Response('[', { status: 200 }), json(list)])
    await expect(f.feed.releases()).rejects.toThrow('HTTP 403')
    await expect(f.feed.releases()).rejects.toThrow(SyntaxError)
    expect(await f.feed.releases()).toHaveLength(1)
  })

  it('ignores an invalid cache, a cache for another URL, and a pause beyond a day', async () => {
    const f = await fixture([json(list), json(list), json(list)])
    await mkdir(join(f.statePath, '..'), { recursive: true })
    await writeFile(f.statePath, '{')
    expect(await f.create().releases()).toHaveLength(1)
    await writeFile(f.statePath, JSON.stringify({ version: 1, url: 'https://other.example', etag: '"x"', releases: list }))
    await f.create().releases()
    expect(sentHeaders(f.fetch, 1)['If-None-Match']).toBeUndefined()
    await writeFile(f.statePath, JSON.stringify({ version: 1, url: URL, blockedUntil: 1_000_000 + 2 * 86_400_000 }))
    expect(await f.create().releases()).toHaveLength(1)
  })
})
