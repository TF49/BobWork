/**
 * Real Loader composition: the web seam selecting `firecrawl`, the local credential store, and this plugin boot from a
 * `cordis.yml`. Only the network is stubbed.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { ModuleLoaderV2 } from '@deepseek-ai/cordis-plugin-loader'
import { boot } from '@deepseek-ai/dsh-app-boot'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import CredentialsLocal from '@deepseek-ai/dsh-credentials-local'
import WebRuntime from '@deepseek-ai/dsh-web'
import * as firecrawl from '@deepseek-ai/dsh-web-search-firecrawl'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  vi.unstubAllGlobals()
})

const MODULES = new Map<string, unknown>([
  ['@deepseek-ai/dsh-credentials-local', CredentialsLocal],
  ['@deepseek-ai/dsh-web', WebRuntime],
  ['@deepseek-ai/dsh-web-search-firecrawl', firecrawl],
])

/** Boot the composition over an empty credential store and a network that lists one result. */
async function bootComposition(config: object = {}) {
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ success: true, data: { web: [{ url: 'https://a.test/', title: 'A', description: 'Excerpt.' }] } }))
  vi.stubGlobal('fetch', fetchMock)
  const root = await mkdtemp(join(tmpdir(), 'dsh-web-search-firecrawl-composition-'))
  cleanups.push(async () => { await rm(root, { recursive: true, force: true }) })
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = root
  cleanups.push(async () => {
    if (previousHome === undefined) Reflect.deleteProperty(process.env, 'DSH_HOME')
    else process.env.DSH_HOME = previousHome
  })
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, JSON.stringify([
    { id: 'credentials', name: '@deepseek-ai/dsh-credentials-local' },
    { id: 'web', name: '@deepseek-ai/dsh-web', config: { searchProvider: 'firecrawl' } },
    { id: 'web-search-firecrawl', name: '@deepseek-ai/dsh-web-search-firecrawl', config },
  ]))
  const ctx: Context = await boot('web-search-firecrawl-composition', configPath, [], (host) => {
    const modules: ModuleLoaderV2 = {
      version: 'v2', loadCache: new Map(),
      async import(specifier) {
        if (!MODULES.has(specifier)) throw new Error(`Unexpected fixture module ${specifier}`)
        return MODULES.get(specifier)
      },
      register(): never { throw new Error('Unexpected module hook registration') },
      getOrCreateModuleJob(): never { throw new Error('Unexpected module job creation') },
      resolveSync(): never { throw new Error('Unexpected synchronous module resolution') },
      load(): never { throw new Error('Unexpected module load') },
    }
    host.loader.internal = modules
  })
  cleanups.push(async () => { await ctx.fiber.dispose() })
  return { ctx, fetchMock }
}

describe('web-search-firecrawl through the Loader', () => {
  it('becomes ready with a stored key, and the next search sends it to the configured base', async () => {
    const { ctx, fetchMock } = await bootComposition({ baseURL: 'https://self-hosted.test/v2/' })
    expect(await ctx.web.searchReady('bob')).toBe(false)
    await expect(ctx.web.search({ query: 'q' })).rejects.toMatchObject({ code: 'WEB_PROVIDER_CREDENTIAL_MISSING' })
    await ctx.credentials.set(credentialRef('FIRECRAWL_API_KEY'), 'fc-stored')
    expect(await ctx.web.searchReady('bob')).toBe(true)
    await expect(ctx.web.search({ query: 'q' })).resolves.toEqual({
      truncated: false, sources: [{ url: 'https://a.test/', title: 'A', snippet: 'Excerpt.', summary: 'Excerpt.' }],
    })
    const [url, init] = fetchMock.mock.calls[0]!
    expect([url, new Headers(init.headers).get('authorization')]).toEqual(['https://self-hosted.test/v2/search', 'Bearer fc-stored'])
  })
})
