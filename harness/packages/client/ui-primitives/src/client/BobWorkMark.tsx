import type { IconProps } from './icons/props.ts'

/** Edge of the square viewBox of {@link BOB_WORK_MARK_PATH}, in user units. */
export const BOB_WORK_MARK_EDGE = 24

/**
 * The Bob Work mark: a letter B whose upper counter is a prompt chevron and whose lower counter is a cursor bar.
 * The counters are subpaths of the same path, so the path must be filled with the `evenodd` rule.
 */
export const BOB_WORK_MARK_PATH = 'M6.5 3H13.25A4.5 4.5 0 0 1 15.68 11.29A5 5 0 0 1 14 21H6.5A2 2 0 0 1 4.5 19V5A2 2 0 0 1 6.5 3Z'
  + 'M8 5.1H10.9L14 7.5L10.9 9.9H8L11.1 7.5Z'
  + 'M8.45 15H14.75A.45 .45 0 0 1 15.2 15.45V16.55A.45 .45 0 0 1 14.75 17H8.45A.45 .45 0 0 1 8 16.55V15.45A.45 .45 0 0 1 8.45 15Z'

/**
 * Render the single-color Bob Work mark.
 * @param props.size - width and height in px (default 24).
 * @param props.className - extra class for layout placement.
 * @returns the mark svg in `currentColor` (aria-hidden; pair with the product name for accessibility).
 */
export function BobWorkMark({ size = 24, className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      className={className}
      viewBox={`0 0 ${BOB_WORK_MARK_EDGE} ${BOB_WORK_MARK_EDGE}`}
      fill="none"
      aria-hidden="true"
    >
      <path d={BOB_WORK_MARK_PATH} fill="currentColor" fillRule="evenodd" clipRule="evenodd" />
    </svg>
  )
}
