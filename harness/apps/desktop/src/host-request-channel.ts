/**
 * Main's endpoint of one Host-initiated request exchange on each Desktop Host child-process channel. Host messages
 * are untrusted: the envelope is checked here and the request by the exchange's parser before its handler sees it.
 */
import type { DesktopHostChannel } from './host-process.ts'

/** One request exchange: its message type, the name its failures carry, its request parser, and its handler. */
export interface HostRequestExchange<Request> {
  /** The message `type` the exchange claims. */
  type: string
  /** Names the exchange in error replies, such as `Desktop web search`. */
  label: string
  /** Validates an untrusted request payload; throws for any other value. */
  parse(value: unknown): Request
  /** Runs a validated request and returns its reply value. */
  handle(request: Request): Promise<unknown>
}

/**
 * Route one exchange's messages from each Host process to its handler.
 * @param exchange - the message type, label, parser, and handler.
 * @returns A Host channel that claims the exchange's messages and replies to each by `requestId`. A malformed envelope
 *   fails and terminates the Host; an invalid request, a failed one, or any request while the Host is stopping gets an
 *   error reply.
 */
export function createHostRequestChannel<Request>(exchange: HostRequestExchange<Request>): DesktopHostChannel {
  const { type, label } = exchange
  return {
    attach(child, host) {
      const reply = (message: { type: string; requestId: number; value?: unknown; error?: string }): void => {
        if (child.connected) child.send(message, (error) => { if (error !== null) host.fail(error) })
      }
      const run = async (requestId: number, request: unknown): Promise<void> => {
        try {
          if (host.stopping()) throw new Error(`${label} is unavailable while the Host stops`)
          reply({ type, requestId, value: await exchange.handle(exchange.parse(request)) })
        } catch (error) {
          reply({ type, requestId, error: error instanceof Error ? error.message : String(error) })
        }
      }
      return (message) => {
        if (typeof message !== 'object' || message === null || !('type' in message) || message.type !== type) return false
        const requestId = 'requestId' in message ? message.requestId : undefined
        if (typeof requestId !== 'number' || !Number.isSafeInteger(requestId) || requestId < 1 || !('request' in message)) {
          host.fail(new Error(`dsh desktop host sent an invalid ${type} request`))
          child.kill('SIGTERM')
          return true
        }
        void run(requestId, message.request)
        return true
      }
    },
  }
}
