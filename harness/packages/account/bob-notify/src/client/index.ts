/** Browser half: the notification switches, the group robot settings, and DingTalk remote stop. */
import type { Context } from '@deepseek-ai/cordis'
import remote from '@deepseek-ai/dsh-bob-notify/remote'
import { mountNotify } from './mount.ts'

export { inject } from './mount.ts'
export type { BobNotifyKey } from './locales.ts'
export type { NotifySettings, NotifySwitchesInjected, NotifySwitchesProps } from './NotifySwitches.tsx'
export type { RobotSettingsInjected, RobotSettingsProps } from './RobotSettings.tsx'

/**
 * Mount the settings and their Remote methods.
 * @param ctx - browser plugin context.
 * @returns disposer joining UI and Remote withdrawal.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  return await mountNotify(ctx, remote)
}
