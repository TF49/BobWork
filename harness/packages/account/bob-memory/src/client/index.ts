/** Browser half: the Memory section of the Session panel and its Remote calls. */
import type { Context } from '@deepseek-ai/cordis'
import remote from '@deepseek-ai/dsh-bob-memory/remote'
import { mountMemory } from './mount.ts'

export { inject } from './mount.ts'
export type { MemoryChangeFailure, MemoryChangeResult, MemoryDialogProps, MemoryDialogValue } from './MemoryDialog.tsx'
export type { MemoryCountProps, MemorySectionInjected, MemorySectionProps } from './MemorySection.tsx'
export type { MemoryView, MemoryViews } from './source.ts'
export type { BobMemoryKey } from './locales.ts'

/**
 * Mount the Memory section and its Remote methods.
 * @param ctx - browser plugin context.
 * @returns disposer joining UI and Remote withdrawal.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  return await mountMemory(ctx, remote)
}
