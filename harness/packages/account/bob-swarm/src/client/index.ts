/** Browser half of Bob Work Swarm Rooms: sidebar hub page, Session kanban panel, and @role autocomplete. */
import type { Context } from '@deepseek-ai/cordis'
import remote from '@deepseek-ai/dsh-bob-swarm/remote'
import { mountSwarm } from './mount.ts'

export { inject, PANEL_ID } from './mount.ts'
export type { BobSwarmKey } from './locales.ts'
export type { SwarmHubPageInjected, SwarmHubPageProps } from './SwarmHubPage.tsx'
export type { SwarmRoomPanelInjected, SwarmRoomPanelProps } from './SwarmRoomPanel.tsx'

/**
 * Mount the Swarm Rooms UI and its Remote namespace.
 * @param ctx - browser plugin context.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  return await mountSwarm(ctx, remote)
}
