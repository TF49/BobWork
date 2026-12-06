/** Decorative Bob Work mark for the running Chat status; the style sheet pulses it unless motion is reduced. */
import { BobWorkMark } from '@deepseek-ai/dsh-client-ui-primitives/client'
import css from './ChatView.module.css'

/**
 * Render the decorative running icon.
 * @returns the mark in the fixed icon footprint, hidden from assistive technology.
 */
export function RunningMark() {
  return (
    <span className={css.runningIcon} aria-hidden="true">
      <BobWorkMark size={14} className={css.runningMark} />
    </span>
  )
}
