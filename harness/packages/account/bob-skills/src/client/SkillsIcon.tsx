/** Decorative occupant for the Skills sidebar entry. */
import { IconSkillOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

/**
 * Render the skill glyph at the size the sidebar asks for; the sidebar owns the row's accessible label.
 * @param props - the sidebar's icon share: the requested size.
 * @returns the decorative skill icon.
 */
export function SkillsIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <IconSkillOutlineRegular size={size} />
}
