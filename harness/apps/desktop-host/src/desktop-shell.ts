/**
 * Desktop Host half of the desktop shell exchange: the `fsTrash` service. Each request travels over the Electron
 * child-process channel to Main, which moves the file into the platform trash with Electron's shell.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { FsTrash } from '@deepseek-ai/dsh-fs'
import { MainRequester } from './main-request.ts'
import type { DesktopShellHostMessage, DesktopShellHostRequest } from './types.ts'

const DESKTOP_SHELL_MESSAGE = 'desktop-shell' satisfies DesktopShellHostMessage['type']

/** Milliseconds Main may take to move one file into the trash; a fixed lifecycle bound. */
const TRASH_TIMEOUT_MS = 30_000

/** Loader identity of the Desktop Host shell services. */
export const name = 'desktop-shell'

/**
 * Provide the platform trash as `ctx.fsTrash`.
 * @param ctx - Desktop Host scope.
 */
export function apply(ctx: Context): void {
  const main = new MainRequester<DesktopShellHostRequest>(ctx, DESKTOP_SHELL_MESSAGE, 'Desktop shell', 'desktop-shell: channel')
  const trash: FsTrash = {
    async trash(path) {
      await main.request({ op: 'trash', path }, TRASH_TIMEOUT_MS)
    },
  }
  ctx.provide('fsTrash', trash)
}
