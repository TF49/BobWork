/** Time, duration and count display shared by the Douyin page. */

/**
 * Show a moment in the user's time zone, to the minute.
 * @param milliseconds - Unix milliseconds.
 * @returns the local short date and time.
 */
export function formatTime(milliseconds: number): string {
  return new Date(milliseconds).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })
}

/**
 * Show a position or length of a video as minutes and seconds.
 * @param milliseconds - the position or length.
 * @returns e.g. `03:07`; an hour or longer reads `1:02:03`.
 */
export function formatClock(milliseconds: number): string {
  const total = Math.max(0, Math.floor(milliseconds / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor(total / 60) % 60
  const seconds = String(total % 60).padStart(2, '0')
  return hours > 0 ? `${String(hours)}:${String(minutes).padStart(2, '0')}:${seconds}` : `${String(minutes).padStart(2, '0')}:${seconds}`
}

/**
 * Show a count with the user's digit grouping.
 * @param value - the count.
 * @returns the grouped count.
 */
export function formatCount(value: number): string {
  return value.toLocaleString()
}
