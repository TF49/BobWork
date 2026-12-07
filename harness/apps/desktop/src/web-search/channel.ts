/**
 * Main's endpoint of the `web-search` exchange on each Desktop Host child-process channel. Host messages are untrusted:
 * this module validates the envelope and the request, including that every address is an HTTPS search engine page,
 * before Main's search windows see them.
 */
import { z } from 'zod'
import { isSearchEngineUrl } from '@deepseek-ai/dsh-web-search-local/domains'
import type { WebSearchHostMessage, WebSearchHostRequest } from '@deepseek-ai/dsh-desktop-host/types'
import type { DesktopHostChannel } from '../host-process.ts'
import { createHostRequestChannel } from '../host-request-channel.ts'

const WEB_SEARCH_MESSAGE = 'web-search' satisfies WebSearchHostMessage['type']

const searchUrl = z.string().max(4096).refine(isSearchEngineUrl, { message: 'not a search engine address' })

const hostRequest = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('load'),
    url: searchUrl,
    readySelector: z.string().min(1).max(1024),
    timeoutMs: z.number().int().min(1).max(120_000),
  }),
  z.object({ op: z.literal('verify'), url: searchUrl }),
])

/**
 * Parse a Host web search request received over the child-process channel.
 * @param value - Untrusted request payload.
 * @returns The validated request; throws for any other value.
 */
export function parseWebSearchHostRequest(value: unknown): WebSearchHostRequest {
  return hostRequest.parse(value)
}

/**
 * Route `web-search` messages from each Host process to Main's search windows.
 * @param handle - Runs a validated request and returns its reply value.
 * @returns A Host channel that claims `web-search` messages and replies to each by `requestId`. A malformed envelope
 *   fails and terminates the Host; an invalid request, a failed one, or any request while the Host is stopping gets an
 *   error reply.
 */
export function createWebSearchChannel(handle: (request: WebSearchHostRequest) => Promise<unknown>): DesktopHostChannel {
  return createHostRequestChannel({ type: WEB_SEARCH_MESSAGE, label: 'Desktop web search', parse: parseWebSearchHostRequest, handle })
}
