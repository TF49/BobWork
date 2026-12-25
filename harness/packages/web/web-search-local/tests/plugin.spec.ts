import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import WebRuntime from '@deepseek-ai/dsh-web'
import * as localSearch from '@deepseek-ai/dsh-web-search-local'
import type { WebSearchBrowser } from '@deepseek-ai/dsh-web-search-local'
import { LOCAL_SEARCH_PROVIDER_ID } from '../src/provider.ts'

afterEach(() => {
  vi.unstubAllGlobals()
})

/** A root context with the web seam selecting the local provider. */
async function webContext(): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(WebRuntime, { searchProvider: LOCAL_SEARCH_PROVIDER_ID })
  return ctx
}

describe('web-search-local plugin', () => {
  it('exports a function plugin without a default export', () => {
    expect('default' in localSearch).toBe(false)
    expect([localSearch.name, localSearch.inject]).toEqual(['web-search-local', ['web']])
  })

  it('registers the local provider and removes it on disposal', async () => {
    const ctx = await webContext()
    const fiber = await ctx.plugin(localSearch, {})
    expect(ctx.web.listProviders().search.map(entry => entry.id)).toEqual(['local'])
    await expect(ctx.web.searchReady(undefined)).resolves.toBe(true)
    await fiber.dispose()
    expect(ctx.web.listProviders().search).toEqual([])
  })

  it('rejects an empty engine list at load', async () => {
    const ctx = await webContext()
    await expect(ctx.plugin(localSearch, { httpEngines: [] })).rejects.toThrow('expected array length >= 1 but got 0')
    await expect(ctx.plugin(localSearch, { browserEngines: [] })).rejects.toThrow('expected array length >= 1 but got 0')
  })

  it('reads saved browser engines for the next search without remounting, and refuses an empty list', async () => {
    const { liveConfig } = await import('../../../settings/settings/tests/live-config.ts')
    const ctx = await webContext()
    const loaded: string[] = []
    ctx.provide('webSearchBrowser', {
      load: async ({ url }) => { loaded.push(new URL(url).hostname); return { url, html: '' } },
      verify: async () => false,
    } satisfies WebSearchBrowser)
    const live = await liveConfig(ctx, localSearch, { engineIntervalMs: 0 })
    await ctx.web.search({ query: 'q' })
    expect(loaded.splice(0)).toEqual(['www.baidu.com', 'www.bing.com', 'www.sogou.com'])
    await live.update({ browserEngines: ['duckduckgo', 'bing'] })
    await ctx.web.search({ query: 'q' })
    expect(loaded.splice(0)).toEqual(['html.duckduckgo.com', 'www.bing.com'])
    await expect(live.update({ browserEngines: [] })).rejects.toThrow('expected array length >= 1 but got 0')
    await ctx.web.search({ query: 'q' })
    expect(loaded).toEqual(['html.duckduckgo.com', 'www.bing.com'])
    expect(live.transitions).toEqual([])
  })

  it('requests pages over HTTP with the configured headers when no browser is provided', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response('<ol id="b_results"><li class="b_algo"><h2><a href="https://a.example/">A</a></h2></li></ol>'))
    vi.stubGlobal('fetch', fetchMock)
    const ctx = await webContext()
    await ctx.plugin(localSearch, { httpEngines: ['bing'], userAgent: 'agent/1', acceptLanguage: 'en' })
    await expect(ctx.web.search({ query: 'q' })).resolves.toMatchObject({ sources: [{ url: 'https://a.example/', title: 'A' }] })
    const [url, init] = fetchMock.mock.calls[0]!
    const headers = new Headers(init?.headers)
    expect([url, headers.get('user-agent'), headers.get('accept-language')]).toEqual(['https://www.bing.com/search?q=q&setlang=zh-Hans', 'agent/1', 'en'])
  })

  it('loads pages in the browser the application provides and logs a verification window that fails', async () => {
    const load = vi.fn(async () => ({ url: 'https://wappass.baidu.com/static/captcha', html: '<div></div>' }))
    const browser: WebSearchBrowser = { load, verify: async () => { throw new Error('no window') } }
    const ctx = await webContext()
    ctx.provide('webSearchBrowser', browser)
    const fiber = await ctx.plugin(localSearch, { browserEngines: ['baidu'] })
    const warn = vi.spyOn(fiber.ctx.logger, 'warn').mockImplementation(() => {})
    await expect(ctx.web.search({ query: 'q' })).rejects.toMatchObject({ code: 'WEB_SEARCH_VERIFICATION_REQUIRED' })
    expect(load).toHaveBeenCalledWith(expect.objectContaining({ url: 'https://www.baidu.com/s?wd=q' }), undefined)
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith('web-search-local: Baidu verification window failed') })
    expect(warn).toHaveBeenCalledWith(new Error('no window'))
  })
})
