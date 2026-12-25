/**
 * Firecrawl web search: registers the `firecrawl` search provider in `ctx.web`. It calls the Firecrawl search endpoint
 * with the API key stored under `apiKeyEnv`. `web.searchProvider: firecrawl` selects it.
 *
 * @module @deepseek-ai/dsh-web-search-firecrawl
 */

import type { Context, Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { credentialRef, credentialRefConfigured, resolveCredentialRef } from '@deepseek-ai/dsh-credentials'
import { WebError } from '@deepseek-ai/dsh-web'
import { FirecrawlSearchProvider } from './provider.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'web-search-firecrawl'

/** The web seam the provider registers into. */
export const inject = ['web']

/** Plugin config; every field has a default. */
export interface Config {
  /** Credential reference of the Firecrawl API key, read for each search. Defaults to `FIRECRAWL_API_KEY`. */
  apiKeyEnv: Volatile<string>
  /** API base including its version prefix; `/search` is appended. Set it for a self-hosted Firecrawl. */
  baseURL: string
}

export const Config = z.object({
  apiKeyEnv: z.string().role('credential-ref').default('FIRECRAWL_API_KEY').volatile(),
  baseURL: z.string().default('https://api.firecrawl.dev/v2'),
})

/**
 * Register the Firecrawl search provider with `ctx.web`. Throws {@link WebError} `WEB_PROVIDER_MISCONFIGURED` when
 * `baseURL` cannot receive a search.
 * @param ctx - plugin context owning the registration and reading the credential.
 * @param config - the plugin config, with defaults applied.
 */
export function apply(ctx: Context, config: Config): void {
  const reference = () => credentialRef(config.apiKeyEnv.get())
  ctx.web.registerSearchProvider(new FirecrawlSearchProvider({
    baseURL: endpointBase(config.baseURL),
    keyConfigured: () => credentialRefConfigured(ctx, reference()),
    resolveKey: () => resolveCredentialRef(ctx, reference()),
  }))
}

/**
 * Check the configured API base.
 * @param baseURL - the configured value.
 * @returns the base without trailing slashes.
 */
function endpointBase(baseURL: string): string {
  const url = URL.canParse(baseURL) ? new URL(baseURL) : undefined
  if (url === undefined || !['https:', 'http:'].includes(url.protocol) || url.username !== '' || url.password !== '') {
    throw new WebError(
      'web-search-firecrawl: baseURL must be an HTTP(S) URL without embedded credentials', 'WEB_PROVIDER_MISCONFIGURED',
    )
  }
  return baseURL.replace(/\/+$/u, '')
}
