/** Browser half: the Douyin panel and its Remote calls. */
import type { Context } from '@deepseek-ai/cordis'
import remote from '@deepseek-ai/dsh-bob-douyin/remote'
import { mountDouyin } from './mount.ts'

export { inject, PANEL_ID } from './mount.ts'
export type { CallFailed, DouyinPageInjected, DouyinPageProps, DouyinResult } from './DouyinPage.tsx'
export type { OverviewView } from './overview-source.ts'
export type { BobDouyinKey } from './locales.ts'

/**
 * Mount the Douyin panel and its Remote methods.
 * @param ctx - browser plugin context.
 * @returns disposer joining UI and Remote withdrawal.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  return await mountDouyin(ctx, remote)
}
