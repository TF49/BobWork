/**
 * Desktop Host half of the desktop shell exchange: the `fsTrash` and `systemNotifier` services. Each request travels
 * over the Electron child-process channel to Main, which moves the file into the platform trash or shows the
 * notification with Electron.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { SystemNotifier } from '@deepseek-ai/dsh-bob-notify/types'
import type { FsTrash } from '@deepseek-ai/dsh-fs'
import { MainRequester } from './main-request.ts'
import type { DesktopShellHostMessage, DesktopShellHostRequest } from './types.ts'

const DESKTOP_SHELL_MESSAGE = 'desktop-shell' satisfies DesktopShellHostMessage['type']

/** Milliseconds Main may take to move one file into the trash; a fixed lifecycle bound. */
const TRASH_TIMEOUT_MS = 30_000

/** Milliseconds Main may take to show one notification; a fixed lifecycle bound. */
const NOTIFY_TIMEOUT_MS = 10_000

/** Loader identity of the Desktop Host shell services. */
export const name = 'desktop-shell'

/**
 * Provide the platform trash as `ctx.fsTrash` and system notifications as `ctx.systemNotifier`.
 * @param ctx - Desktop Host scope.
 */
export function apply(ctx: Context): void {
  const main = new MainRequester<DesktopShellHostRequest>(ctx, DESKTOP_SHELL_MESSAGE, 'Desktop shell', 'desktop-shell: channel')
  const trash: FsTrash = {
    async trash(path) {
      await main.request({ op: 'trash', path }, TRASH_TIMEOUT_MS)
    },
  }
  const notifier: SystemNotifier = {
    async notify({ title, body }) {
      return await main.request({ op: 'notify', title, body }, NOTIFY_TIMEOUT_MS) === true
    },
  }
  ctx.provide('fsTrash', trash)
  ctx.provide('systemNotifier', notifier)
}
