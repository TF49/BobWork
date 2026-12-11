/**
 * Main's endpoint of the `desktop-shell` exchange: moving a file into the platform trash and showing a system
 * notification for the Host. Host messages are untrusted: this module validates each request before Main acts on it.
 */
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import type { DesktopShellHostMessage, DesktopShellHostRequest } from '@deepseek-ai/dsh-desktop-host/types'
import type { DesktopHostChannel } from '../host-process.ts'
import { createHostRequestChannel } from '../host-request-channel.ts'

const DESKTOP_SHELL_MESSAGE = 'desktop-shell' satisfies DesktopShellHostMessage['type']

const hostRequest = z.discriminatedUnion('op', [
  z.object({ op: z.literal('trash'), path: z.string().min(1).max(4096).refine(isAbsolute, { message: 'not an absolute path' }) }),
  z.object({ op: z.literal('notify'), title: z.string().min(1).max(256), body: z.string().max(2048) }),
])

/**
 * Parse a Host desktop shell request received over the child-process channel.
 * @param value - Untrusted request payload.
 * @returns The validated request; throws for any other value.
 */
export function parseDesktopShellHostRequest(value: unknown): DesktopShellHostRequest {
  return hostRequest.parse(value)
}

/** What Main does for each request. */
export interface DesktopShellActions {
  /** Move one file into the platform trash; rejects when the platform refuses. */
  trash(path: string): Promise<void>
  /** Show one system notification; resolves to whether it was shown. */
  notify(notification: { title: string; body: string }): Promise<boolean>
}

/**
 * Route `desktop-shell` messages from each Host process to Main's shell actions.
 * @param actions - the trash and notification actions.
 * @returns A Host channel that claims `desktop-shell` messages and replies to each by `requestId`.
 */
export function createDesktopShellChannel(actions: DesktopShellActions): DesktopHostChannel {
  return createHostRequestChannel({
    type: DESKTOP_SHELL_MESSAGE,
    label: 'Desktop shell',
    parse: parseDesktopShellHostRequest,
    handle: async (request) => {
      switch (request.op) {
        case 'trash': return actions.trash(request.path)
        case 'notify': return actions.notify({ title: request.title, body: request.body })
      }
    },
  })
}
