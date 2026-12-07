/**
 * Main's endpoint of the `web-search` exchange on each Desktop Host child-process channel. Host messages are untrusted:
 * this module validates the envelope and the request, including that every address is an HTTPS search engine page,
 * before Main's search windows see them.
 */
import { z } from 'zod'
import { isSearchEngineUrl } from '@deepseek-ai/dsh-web-search-local/domains'
import type { WebSearchHostMessage, WebSearchHostRequest, WebSearchMainReply } from '@deepseek-ai/dsh-desktop-host/types'
import type { DesktopHostChannel } from '../host-process.ts'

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
  return {
    attach(child, host) {
      const reply = (message: WebSearchMainReply): void => {
        if (child.connected) child.send(message, (error) => { if (error !== null) host.fail(error) })
      }
      const run = async (requestId: number, request: unknown): Promise<void> => {
        try {
          if (host.stopping()) throw new Error('Desktop web search is unavailable while the Host stops')
          reply({ type: WEB_SEARCH_MESSAGE, requestId, value: await handle(parseWebSearchHostRequest(request)) })
        } catch (error) {
          reply({ type: WEB_SEARCH_MESSAGE, requestId, error: error instanceof Error ? error.message : String(error) })
        }
      }
      return (message) => {
        if (typeof message !== 'object' || message === null || !('type' in message) || message.type !== WEB_SEARCH_MESSAGE) return false
        const requestId = 'requestId' in message ? message.requestId : undefined
        if (typeof requestId !== 'number' || !Number.isSafeInteger(requestId) || requestId < 1 || !('request' in message)) {
          host.fail(new Error('dsh desktop host sent an invalid web-search request'))
          child.kill('SIGTERM')
          return true
        }
        void run(requestId, message.request)
        return true
      }
    },
  }
}
