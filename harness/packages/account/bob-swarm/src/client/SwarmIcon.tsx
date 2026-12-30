/** Decorative occupant for the Swarm sidebar entry. */
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

/**
 * Render a minimal multi-agent cluster glyph matching sidebar icon sizing.
 * @param props - sidebar icon props carrying the requested pixel size.
 */
export function SwarmIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="8" cy="4" r="2" />
      <circle cx="3.8" cy="11.5" r="1.9" />
      <circle cx="12.2" cy="11.5" r="1.9" />
      <path d="M6.8 5.7 4.9 9.7M9.2 5.7l1.9 4M5.7 11.5h4.6" />
    </svg>
  )
}
