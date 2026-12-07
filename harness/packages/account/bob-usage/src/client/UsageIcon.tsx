/** Decorative occupant for the Usage sidebar entry. */
import { IconGaugeOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

/**
 * Render the gauge glyph at the size the sidebar asks for; the sidebar owns the row's accessible label.
 * @param props - the sidebar's icon share: the requested size.
 * @returns the decorative gauge icon.
 */
export function UsageIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <IconGaugeOutlineRegular size={size} />
}
