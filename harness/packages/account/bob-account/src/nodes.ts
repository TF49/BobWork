/**
 * Other origins of the site's model API. The site lists them in `GET /api/status` as `bob_work_api_nodes`; model
 * requests, and with them the model key, go to the chosen one, while sign-in and account requests stay on the
 * site's own origin.
 *
 * @module dsh-bob-account/nodes
 */
import { isRecord } from './http.ts'

/** One origin of the site's model API, as the site lists it. */
export interface BobSiteNode {
  /** The site's id of the node. */
  readonly id: string
  /** The name the site shows for the node. */
  readonly name: string
  /** Origin that model requests through the node go to. */
  readonly origin: string
}

/** Most nodes read from one listing; the rest are ignored. */
const MAX_NODES = 16

/**
 * Read the nodes the site lists. A node whose URL is not an HTTPS origin (or, with `allowLoopbackHttp`, a loopback
 * HTTP origin), whose id repeats an earlier one, or that names the site's own origin is left out, so the model key
 * goes only to origins the site names.
 * @param value - the status field `bob_work_api_nodes`.
 * @param siteOrigin - the site's own origin.
 * @param allowLoopbackHttp - whether a loopback HTTP origin is accepted, for local test sites.
 * @returns the usable nodes in the site's order.
 */
export function parseSiteNodes(value: unknown, siteOrigin: string, allowLoopbackHttp: boolean): BobSiteNode[] {
  if (!Array.isArray(value)) return []
  const nodes: BobSiteNode[] = []
  for (const item of value as unknown[]) {
    if (nodes.length === MAX_NODES) break
    if (!isRecord(item) || typeof item.id !== 'string' || typeof item.name !== 'string' || typeof item.url !== 'string') continue
    const id = item.id.trim()
    const name = item.name.trim()
    if (id === '' || name === '' || id.length > 64 || name.length > 64 || nodes.some(node => node.id === id)) continue
    const origin = originOf(item.url, allowLoopbackHttp)
    if (origin === undefined || origin === siteOrigin) continue
    nodes.push({ id, name, origin })
  }
  return nodes
}

function originOf(url: string, allowLoopbackHttp: boolean): string | undefined {
  let parsed: URL
  try { parsed = new URL(url) }
  catch (_invalid) {
    // Not a URL; the node is left out.
    return undefined
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)
  if (parsed.username !== '' || parsed.password !== '' || (parsed.pathname !== '/' && parsed.pathname !== '') || parsed.search !== '' || parsed.hash !== '') return undefined
  if (!(parsed.protocol === 'https:' || (allowLoopbackHttp && loopback && parsed.protocol === 'http:'))) return undefined
  return parsed.origin
}
