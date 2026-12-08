// Bob Work 标志（简化版，线条）。24px 及以下自动换成 16 格小尺寸版，颜色跟随 currentColor。

const MASTER = { outline: 'M5.95 11.75V3.5H12.85A4.125 4.125 0 0 1 12.85 11.75H5.95M5.95 11.75V20.5H13.65A4.375 4.375 0 0 0 13.65 11.75H5.95', chevron: 'M9.45,6.1L11.45,7.625L9.45,9.15', cursor: 'M9.45,16.125H13.95', sw: 1.75, inner: 1.75 }
const MICRO = { outline: 'M3.5 7.75V2.25H9A2.75 2.75 0 0 1 9 7.75H3.5M3.5 7.75V13.75H9.5A3 3 0 0 0 9.5 7.75H3.5', chevron: 'M6.2,4.3L7.35,5L6.2,5.7', cursor: 'M6.2,10.75H8.8', sw: 1.5, inner: 1.25 }

export function BobWorkMark({ size = 24, title }: { size?: number; title?: string }) {
  const g = size <= 24 ? MICRO : MASTER
  const grid = size <= 24 ? 16 : 24
  return (
    <svg width={size} height={size} viewBox={`0 0 ${grid} ${grid}`} fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" role={title ? 'img' : undefined} aria-hidden={title ? undefined : true} aria-label={title}>
      <path d={g.outline} strokeWidth={g.sw} />
      <path d={g.chevron + g.cursor} strokeWidth={g.inner} />
    </svg>
  )
}
