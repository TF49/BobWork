/**
 * Real Loader composition: the web seam pinned to `searchProvider: local` and this plugin boot from a `cordis.yml`, as
 * the base bundle composes them. Only the network and the application's browser are stubbed.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { ModuleLoaderV2 } from '@deepseek-ai/cordis-plugin-loader'
import { boot } from '@deepseek-ai/dsh-app-boot'
import WebRuntime from '@deepseek-ai/dsh-web'
import * as localSearch from '@deepseek-ai/dsh-web-search-local'
import type { SearchPageRequest, WebSearchBrowser } from '@deepseek-ai/dsh-web-search-local'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  vi.unstubAllGlobals()
})

const MODULES = new Map<string, unknown>([
  ['@deepseek-ai/dsh-web', WebRuntime],
  ['@deepseek-ai/dsh-web-search-local', localSearch],
])

/** A Bing result page as Bing serves it: result titles link through its `ck/a` redirect. */
const BING_PAGE = `<!DOCTYPE html><html><body><ol id="b_results">
  <li class="b_algo"><h2><a href="https://www.bing.com/ck/a?!&&p=1&u=a1${Buffer.from('https://nodejs.example/blog').toString('base64url')}&ntb=1">Node.js 24 released</a></h2>
    <div class="b_caption"><p class="b_lineclamp2">The release adds a permission model.</p></div></li>
</ol></body></html>`

/**
 * Boot the composition with a stubbed network.
 * @param browser - the application's search browser, when the host provides one.
 * @returns the booted root context and the addresses fetched.
 */
async function bootComposition(browser?: WebSearchBrowser) {
  const fetchMock = vi.fn(async (_url: string) => new Response(BING_PAGE, { headers: { 'content-type': 'text/html' } }))
  vi.stubGlobal('fetch', fetchMock)
  const root = await mkdtemp(join(tmpdir(), 'dsh-web-search-local-composition-'))
  cleanups.push(async () => { await rm(root, { recursive: true, force: true }) })
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = root
  cleanups.push(async () => {
    if (previousHome === undefined) Reflect.deleteProperty(process.env, 'DSH_HOME')
    else process.env.DSH_HOME = previousHome
  })
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, JSON.stringify([
    { id: 'web', name: '@deepseek-ai/dsh-web', config: { searchProvider: 'local' } },
    { id: 'web-search-local', name: '@deepseek-ai/dsh-web-search-local' },
  ]))
  const ctx: Context = await boot('web-search-local-composition', configPath, [], (host) => {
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
    if (browser !== undefined) host.provide('webSearchBrowser', browser)
  })
  cleanups.push(async () => { await ctx.fiber.dispose() })
  return { ctx, fetched: () => fetchMock.mock.calls.map(([url]) => url) }
}

describe('web-search-local through the Loader', () => {
  it('is ready on any model route and returns the sources Bing lists', async () => {
    const { ctx, fetched } = await bootComposition()
    expect([await ctx.web.searchReady(undefined), await ctx.web.searchReady('moonshotai')]).toEqual([true, true])
    await expect(ctx.web.search({ query: 'node 24' })).resolves.toEqual({ truncated: false, sources: [
      { url: 'https://nodejs.example/blog', title: 'Node.js 24 released', snippet: 'The release adds a permission model.' },
    ] })
    expect(fetched()).toEqual([
      'https://www.bing.com/search?q=node%2024&setlang=zh-Hans',
      'https://html.duckduckgo.com/html/?q=node%2024',
    ])
  })

  it('searches Baidu first in the browser the host provides', async () => {
    const load = vi.fn(async (request: SearchPageRequest) => ({
      url: request.url,
      html: '<div id="content_left"><div mu="https://baike.example/node"><h3><a href="/link">Node.js 百科</a></h3></div></div>',
    }))
    const browser: WebSearchBrowser = { load, verify: async () => false }
    const { ctx, fetched } = await bootComposition(browser)
    const result = await ctx.web.search({ query: 'node' })
    expect(result.sources[0]).toEqual({ url: 'https://baike.example/node', title: 'Node.js 百科' })
    expect(load).toHaveBeenNthCalledWith(1, expect.objectContaining({ url: 'https://www.baidu.com/s?wd=node' }), undefined)
    expect(fetched()).toEqual([])
  })
})
