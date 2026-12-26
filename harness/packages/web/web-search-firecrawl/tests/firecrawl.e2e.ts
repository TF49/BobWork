import { describe, expect, it } from 'vitest'
import { FirecrawlSearchProvider } from '../src/provider.ts'

/** Real API probe; skipped without a key in the environment. */
const apiKey = process.env.FIRECRAWL_API_KEY ?? ''
const maybe = apiKey.length > 0 ? describe : describe.skip

maybe('Firecrawl search real API', () => {
  const provider = (key: string) => new FirecrawlSearchProvider({
    baseURL: 'https://api.firecrawl.dev/v2', keyConfigured: async () => true, resolveKey: async () => key,
  })

  it('returns citeable sources for a Chinese query', async () => {
    const result = await provider(apiKey).search({ query: '上海 天气', maxResults: 3 }, AbortSignal.timeout(30_000))
    expect(result.sources.length).toBeGreaterThan(0)
    expect(result.sources.length).toBeLessThanOrEqual(3)
    for (const source of result.sources) expect(source.url).toMatch(/^https?:\/\//)
  }, 40_000)

  it('reports a rejected key', async () => {
    await expect(provider('fc-00000000000000000000000000000000').search({ query: 'q' }, AbortSignal.timeout(30_000)))
      .rejects.toMatchObject({ code: 'WEB_PROVIDER_ERROR', message: expect.stringContaining('HTTP 401') as string })
  }, 40_000)
})
