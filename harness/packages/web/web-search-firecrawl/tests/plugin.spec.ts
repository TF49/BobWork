import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import WebRuntime from '@deepseek-ai/dsh-web'
import * as firecrawl from '@deepseek-ai/dsh-web-search-firecrawl'
import { liveConfig } from '../../../settings/settings/tests/live-config.ts'

afterEach(() => {
  vi.unstubAllEnvs()
})

/** A root context with the web seam selecting Firecrawl. */
async function webContext(): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(WebRuntime, { searchProvider: 'firecrawl' })
  return ctx
}

describe('web-search-firecrawl plugin', () => {
  it('exports a function plugin without a default export', () => {
    expect('default' in firecrawl).toBe(false)
    expect([firecrawl.name, firecrawl.inject]).toEqual(['web-search-firecrawl', ['web']])
  })

  it('lists Firecrawl with its description for the Search menu and removes it on disposal', async () => {
    const ctx = await webContext()
    const { fiber } = await liveConfig(ctx, firecrawl)
    expect(ctx.web.listProviders().search).toEqual([{
      id: 'firecrawl', title: 'Firecrawl',
      description: expect.objectContaining({ zh: '需要 Firecrawl API Key，每次搜索会消耗 Firecrawl 额度。搜索内容会发送给 Firecrawl。' }) as object,
    }])
    await fiber.dispose()
    expect(ctx.web.listProviders().search).toEqual([])
  })

  it('reads the reference named by the live configuration without remounting', async () => {
    vi.stubEnv('FIRECRAWL_API_KEY', '')
    vi.stubEnv('TEAM_FIRECRAWL_KEY', 'fc-team')
    const ctx = await webContext()
    const live = await liveConfig(ctx, firecrawl)
    expect(await ctx.web.searchReady(undefined)).toBe(false)
    await live.update({ apiKeyEnv: 'TEAM_FIRECRAWL_KEY' })
    expect(await ctx.web.searchReady(undefined)).toBe(true)
    expect(live.transitions).toEqual([])
    await ctx.fiber.dispose()
  })

  it.each(['firecrawl', 'ftp://firecrawl.test/v2', 'https://user:pass@firecrawl.test/v2'])('refuses the base %s at load', async (baseURL) => {
    const ctx = await webContext()
    await expect(ctx.plugin(firecrawl, { baseURL })).rejects.toThrow('baseURL must be an HTTP(S) URL without embedded credentials')
  })
})
