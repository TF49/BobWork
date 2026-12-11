/** Browser half: the Usage panel, the Cost section of the Session panel, and their Remote calls. */
import type { Context } from '@deepseek-ai/cordis'
import remote from '@deepseek-ai/dsh-bob-usage/remote'
import { mountUsage } from './mount.ts'

export { inject, PANEL_ID } from './mount.ts'
export type { TaskCostInjected, TaskCostProps, TaskCostTotalProps } from './TaskCost.tsx'
export type { UsagePageInjected, UsagePageProps, UsageResult } from './UsagePage.tsx'
export type { TaskCostView, TaskCostViews } from './task-source.ts'
export type { BobUsageKey } from './locales.ts'

/**
 * Mount the Usage panel, the Cost section, and their Remote methods.
 * @param ctx - browser plugin context.
 * @returns disposer joining UI and Remote withdrawal.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  return await mountUsage(ctx, remote)
}
