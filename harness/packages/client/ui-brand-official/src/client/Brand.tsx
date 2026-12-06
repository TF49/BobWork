import { BobWorkMark } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SidebarBrandMarkOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import css from './Brand.module.css'

/** The product name is a proper noun: every language shows it unchanged. */
const PRODUCT_NAME = 'Bob Work'

/**
 * Render the official mark with the presentation requested by its host surface.
 * @param props - Host-supplied mark presentation.
 * @returns the Bob Work mark.
 */
export function OfficialBrandMark({ size }: SidebarBrandMarkOwnerProps) {
  return <BobWorkMark size={size} />
}

/**
 * Render the official product name beside its independently slotted mark.
 * @returns the product name.
 */
export function OfficialBrandName() {
  return <span className={css.name}>{PRODUCT_NAME}</span>
}
