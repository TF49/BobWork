/**
 * The hosts each search engine serves its result pages, verification pages, and redirects from. A loader requests and
 * follows only these HTTPS addresses; Bob Work desktop's main process enforces the same list on its search windows.
 * This module has no dependencies, so a process can import it without the page parser.
 */

import type { SearchEngineId } from './types.ts'

/** Registrable domains, or exact hosts, of each engine; a host matches a domain itself or any of its subdomains. */
export const SEARCH_ENGINE_DOMAINS: Readonly<Record<SearchEngineId, readonly string[]>> = {
  // Baidu serves its verification page from its cloud storage host.
  baidu: ['baidu.com', 'bioc-static.cdn.bcebos.com'],
  bing: ['bing.com'],
  sogou: ['sogou.com'],
  duckduckgo: ['duckduckgo.com'],
}

/**
 * Whether an address is on a domain.
 * @param url - a parsed address.
 * @param domain - a registrable domain or exact host.
 * @returns whether the address's host is the domain or one of its subdomains.
 */
export function onDomain(url: URL, domain: string): boolean {
  return url.hostname === domain || url.hostname.endsWith(`.${domain}`)
}

/**
 * Whether an address belongs to one of the engines, so a loader may load it or follow a redirect to it.
 * @param url - the address.
 * @returns true for an HTTPS URL without credentials on an engine host.
 */
export function isSearchEngineUrl(url: string): boolean {
  let parsed: URL
  try { parsed = new URL(url) }
  catch (_invalid) { return false /* An unparsable address belongs to no engine. */ }
  if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '') return false
  return Object.values(SEARCH_ENGINE_DOMAINS).some(domains => domains.some(domain => onDomain(parsed, domain)))
}
