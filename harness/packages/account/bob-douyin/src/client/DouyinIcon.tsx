/** Decorative occupant for the Douyin sidebar entry. */
import { IconPlayOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

/**
 * Render the play glyph at the size the sidebar asks for; the sidebar owns the row's accessible label.
 * @param props - the sidebar's icon share: the requested size.
 * @returns the decorative play icon.
 */
export function DouyinIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <IconPlayOutlineRegular size={size} />
}
