/** Number and amount display shared by the usage UI. */
import type { BobUsageCurrency } from '../types.ts'

/**
 * Show an amount the way the site does.
 * @param value - the amount.
 * @param currency - its currency.
 * @returns e.g. `¥0.52`; a non-zero amount under a cent keeps four decimals.
 */
export function formatMoney(value: number, currency: BobUsageCurrency): string {
  return `${currency === 'CNY' ? '¥' : '$'}${value > 0 && value < 0.01 ? value.toFixed(4) : value.toFixed(2)}`
}

/**
 * Show a count with the user's digit grouping.
 * @param value - the count.
 * @returns the grouped count.
 */
export function formatCount(value: number): string {
  return value.toLocaleString()
}

/**
 * Show a moment in the user's time zone.
 * @param milliseconds - Unix milliseconds.
 * @returns the local date and time.
 */
export function formatTime(milliseconds: number): string {
  return new Date(milliseconds).toLocaleString()
}

/**
 * Minutes the user's local time is ahead of UTC now.
 * @returns the offset.
 */
export function utcOffsetMinutes(): number {
  return -new Date().getTimezoneOffset()
}
