/** Browser half: the Skills panel, the Save as skill button of the Session header, and their Remote calls. */
import type { Context } from '@deepseek-ai/cordis'
import remote from '@deepseek-ai/dsh-bob-skills/remote'
import { mountSkills } from './mount.ts'

export { inject, PANEL_ID } from './mount.ts'
export { SAVE_SKILL_COMMAND } from './command.ts'
export type { SaveSkillButtonProps, SaveSkillInjected } from './SaveSkillButton.tsx'
export type { SkillsPageInjected, SkillsPageProps, SkillsResult } from './SkillsPage.tsx'
export type { BobSkillsKey } from './locales.ts'

/**
 * Mount the Skills panel, the Save as skill button, and their Remote methods.
 * @param ctx - browser plugin context.
 * @returns disposer joining UI and Remote withdrawal.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  return await mountSkills(ctx, remote)
}
