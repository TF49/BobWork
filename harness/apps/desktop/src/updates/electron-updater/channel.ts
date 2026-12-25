/** Channel policy applied after electron-updater's channel setter. */
import type { DesktopUpdater } from '../updater.ts'

/**
 * Select the operator-managed feed, accepting prereleases while preventing downgrades.
 * @param updater - Updater whose prior operations have settled.
 * @param channel - Selected distribution channel.
 */
export function selectUpdateChannel(updater: Pick<DesktopUpdater, 'channel' | 'allowDowngrade' | 'allowPrerelease'>, channel: 'nightly' | 'stable' | 'develop'): void {
  updater.channel = channel
  // The library channel setter enables downgrades.
  updater.allowDowngrade = false
  updater.allowPrerelease = true
}
