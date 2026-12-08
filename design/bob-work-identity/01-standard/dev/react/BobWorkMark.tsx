// Bob Work 标志（标准版，实心）。可直接替换 harness/packages/client/ui-primitives/src/client/BobWorkMark.tsx 里的路径。
// 24px 及以下自动换成 16 格小尺寸版。颜色跟随 currentColor；cursorColor 给光标单独上色（例如 #34C4FF）。

/** 24 格母版：外形、提示符「>」、光标「_」，按 evenodd 镂空。 */
export const BOB_WORK_MARK_PATH = 'M7.15 3H13.5A4.5 4.5 0 0 1 15.927 11.29A5 5 0 0 1 14.25 21H7.15A2.4 2.4 0 0 1 4.75 18.6V5.4A2.4 2.4 0 0 1 7.15 3ZM8.25 5.6H11.35L14.55 8.1L11.35 10.6H8.25L11.45 8.1ZM8.95 15H15.15A0.7 0.7 0 0 1 15.85 15.7V16.9A0.7 0.7 0 0 1 15.15 17.6H8.95A0.7 0.7 0 0 1 8.25 16.9V15.7A0.7 0.7 0 0 1 8.95 15Z'
/** 24 格母版的光标，单独上色时叠在镂空处。 */
export const BOB_WORK_MARK_CURSOR = 'M8.95 15H15.15A0.7 0.7 0 0 1 15.85 15.7V16.9A0.7 0.7 0 0 1 15.15 17.6H8.95A0.7 0.7 0 0 1 8.25 16.9V15.7A0.7 0.7 0 0 1 8.95 15Z'
/** 16 格小尺寸版。 */
export const BOB_WORK_MARK_MICRO_PATH = 'M4.5 2H9.25A3.25 3.25 0 0 1 11.58 7.516A3.5 3.5 0 0 1 9.75 14H4.5A1.5 1.5 0 0 1 3 12.5V3.5A1.5 1.5 0 0 1 4.5 2ZM5.5 4H7.5L9.6 5.75L7.5 7.5H5.5L7.6 5.75ZM6 10H9.6A0.5 0.5 0 0 1 10.1 10.5V11.5A0.5 0.5 0 0 1 9.6 12H6A0.5 0.5 0 0 1 5.5 11.5V10.5A0.5 0.5 0 0 1 6 10Z'
export const BOB_WORK_MARK_MICRO_CURSOR = 'M6 10H9.6A0.5 0.5 0 0 1 10.1 10.5V11.5A0.5 0.5 0 0 1 9.6 12H6A0.5 0.5 0 0 1 5.5 11.5V10.5A0.5 0.5 0 0 1 6 10Z'

export function BobWorkMark({ size = 24, cursorColor, title }: { size?: number; cursorColor?: string; title?: string }) {
  const micro = size <= 24
  const grid = micro ? 16 : 24
  return (
    <svg width={size} height={size} viewBox={`0 0 ${grid} ${grid}`} role={title ? 'img' : undefined} aria-hidden={title ? undefined : true} aria-label={title}>
      <path fill="currentColor" fillRule="evenodd" clipRule="evenodd" d={micro ? BOB_WORK_MARK_MICRO_PATH : BOB_WORK_MARK_PATH} />
      {cursorColor && <path fill={cursorColor} d={micro ? BOB_WORK_MARK_MICRO_CURSOR : BOB_WORK_MARK_CURSOR} />}
    </svg>
  )
}
