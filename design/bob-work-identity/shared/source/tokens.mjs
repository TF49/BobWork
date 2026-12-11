// 研发用设计变量：tokens.json / tokens.css / Tailwind 预设 / React 标志组件。
import { C, contrast } from './brand.mjs'
import { SOLID, SOLID_MICRO, LINE, LINE_MICRO } from './geometry.mjs'

export const THEMES = {
  light: { bg: C.white, 'bg-subtle': C.neutral[50], 'bg-muted': C.neutral[100], border: C.neutral[200], text: C.ink, 'text-muted': C.neutral[700], brand: C.blue[600], 'on-brand': C.white, link: C.blue[600], focus: C.blue[600] },
  dark: { bg: C.neutral[1000], 'bg-subtle': C.neutral[900], 'bg-muted': C.neutral[850] ?? '#2C2C2E', border: C.neutral[800], text: C.neutral[50], 'text-muted': C.neutral[400], brand: C.blue[600], 'on-brand': C.white, link: C.blue[400], focus: C.blue[400] },
}

export const TYPE = [
  { name: 'display-xl', family: 'brand', size: 56, line: 64, weight: 500, tracking: '-0.02em', use: '发布会、主视觉标题' },
  { name: 'display', family: 'brand', size: 40, line: 52, weight: 400, tracking: '-0.02em', use: '官网首屏标题' },
  { name: 'title-1', family: 'ui', size: 28, line: 36, weight: 600, tracking: '0', use: '页面标题' },
  { name: 'title-2', family: 'ui', size: 20, line: 28, weight: 600, tracking: '0', use: '区块标题' },
  { name: 'title-3', family: 'ui', size: 16, line: 24, weight: 600, tracking: '0', use: '卡片标题' },
  { name: 'body', family: 'ui', size: 14, line: 22, weight: 400, tracking: '0', use: '正文' },
  { name: 'body-sm', family: 'ui', size: 13, line: 20, weight: 400, tracking: '0', use: '说明文字' },
  { name: 'caption', family: 'ui', size: 12, line: 16, weight: 500, tracking: '0', use: '标签、注释' },
  { name: 'code', family: 'mono', size: 13, line: 20, weight: 400, tracking: '0', use: '代码、命令' },
]
export const FONTS = {
  brand: `Montserrat, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif`,
  ui: `-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Helvetica Neue", Arial, sans-serif`,
  mono: `"SF Mono", "JetBrains Mono", "Fira Code", Consolas, Menlo, "PingFang SC", "Microsoft YaHei", monospace`,
}
export const RADIUS = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, panel: 28, pill: 999 }
export const SPACE = [4, 8, 12, 16, 20, 24, 32, 40, 48, 64, 80, 96]

export function tokensJson(kit) {
  const t = {
    $schema: 'Bob Work 设计变量 v2.0', kit,
    color: {
      blue: C.blue, cyan: C.cyan, neutral: C.neutral,
      semantic: { success: C.success, warn: C.warn, error: C.error, 'error-dark': C.errorDark, done: C.done, 'done-dark': C.doneDark },
      theme: THEMES,
    },
    font: FONTS,
    type: TYPE.map(({ use, ...s }) => s),
    radius: Object.fromEntries(Object.entries(RADIUS).map(([k, v]) => [k, `${v}px`])),
    space: Object.fromEntries(SPACE.map(v => [String(v / 4), `${v}px`])),
    icon: { grid: 24, stroke: 1.75, 'stroke-small': 1.5, linecap: 'round', linejoin: 'round' },
    motion: { ease: 'cubic-bezier(0.4, 0, 0.2, 1)', fast: '100ms', base: '200ms', slow: '300ms', 'cursor-blink': '1060ms steps(1, end) infinite', 'prompt-in': '240ms' },
  }
  if (kit === 'standard') {
    t.color.gradient = { tile: `linear-gradient(135deg, ${C.tile[0]} 0%, ${C.tile[1]} 50%, ${C.tile[2]} 100%)`, hero: 'radial-gradient(at 89% 46%, #777F89 0%, #204A7E 35%, #000000 75%)', cursor: `linear-gradient(90deg, ${C.cyan[400]}, ${C.cyan[500]})` }
    t.shadow = { sm: '0 1px 2px rgba(15,17,21,.08)', md: '0 8px 24px rgba(15,17,21,.12)', lg: '0 16px 40px rgba(0,0,0,.45)', icon: '0 12px 28px rgba(6,22,74,.32)' }
  } else {
    t.shadow = { none: 'none' }
    t.border = { hairline: `1px solid ${C.neutral[200]}`, 'hairline-dark': `1px solid ${C.neutral[800]}` }
  }
  return JSON.stringify(t, null, 2) + '\n'
}

export function tokensCss(kit) {
  const v = []
  for (const [k, val] of Object.entries(C.blue)) v.push(`  --bw-blue-${k}: ${val};`)
  for (const [k, val] of Object.entries(C.cyan)) v.push(`  --bw-cyan-${k}: ${val};`)
  for (const [k, val] of Object.entries(C.neutral)) v.push(`  --bw-neutral-${k}: ${val};`)
  v.push(`  --bw-success: ${C.success};`, `  --bw-warn: ${C.warn};`)
  v.push(`  --bw-font-brand: ${FONTS.brand};`, `  --bw-font-ui: ${FONTS.ui};`, `  --bw-font-mono: ${FONTS.mono};`)
  for (const [k, val] of Object.entries(RADIUS)) v.push(`  --bw-radius-${k}: ${val}px;`)
  for (const s of SPACE) v.push(`  --bw-space-${s / 4}: ${s}px;`)
  v.push('  --bw-ease: cubic-bezier(0.4, 0, 0.2, 1);', '  --bw-icon-stroke: 1.75;')
  if (kit === 'standard') {
    v.push(`  --bw-gradient-tile: linear-gradient(135deg, ${C.tile[0]} 0%, ${C.tile[1]} 50%, ${C.tile[2]} 100%);`)
    v.push('  --bw-gradient-hero: radial-gradient(at 89% 46%, #777f89 0%, #204a7e 35%, #000 75%);')
    v.push('  --bw-shadow-md: 0 8px 24px rgba(15, 17, 21, .12);', '  --bw-shadow-lg: 0 16px 40px rgba(0, 0, 0, .45);')
  } else {
    v.push('  --bw-shadow-md: none;', '  --bw-shadow-lg: none;')
  }
  const theme = (name) => Object.entries(THEMES[name]).map(([k, val]) => `  --bw-${k}: ${val};`).join('\n')
  return `/* Bob Work 设计变量 v2.0（${kit === 'standard' ? '标准版' : '简化版'}）。由 shared/source/build-pages.mjs 生成，不要手改。 */
:root {
${v.join('\n')}
${theme('light')}
  --bw-error: ${C.error};
  --bw-done: ${C.done};
}

[data-theme="dark"] {
${theme('dark')}
  --bw-error: ${C.errorDark};
  --bw-done: ${C.doneDark};
}

@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
${theme('dark').replaceAll('  --', '    --')}
    --bw-error: ${C.errorDark};
    --bw-done: ${C.doneDark};
  }
}
`
}

export function tailwindPreset(kit) {
  return `// Bob Work Tailwind 预设（${kit === 'standard' ? '标准版' : '简化版'}）。用法：presets: [require('./tailwind.preset.cjs')]
module.exports = {
  theme: {
    extend: {
      colors: {
        bob: ${JSON.stringify(C.blue)},
        cursor: ${JSON.stringify(C.cyan)},
        ink: '${C.ink}',
      },
      fontFamily: {
        brand: ${JSON.stringify(FONTS.brand.split(', ').map(s => s.replaceAll('"', '')))},
        mono: ${JSON.stringify(FONTS.mono.split(', ').map(s => s.replaceAll('"', '')))},
      },
      borderRadius: ${JSON.stringify(Object.fromEntries(Object.entries(RADIUS).map(([k, v]) => ['bw-' + k, v + 'px'])))},${kit === 'standard' ? `
      backgroundImage: { 'bw-tile': 'linear-gradient(135deg, ${C.tile[0]} 0%, ${C.tile[1]} 50%, ${C.tile[2]} 100%)' },` : ''}
    },
  },
}
`
}

export function reactMark(kit) {
  if (kit === 'standard') return `// Bob Work 标志（标准版，实心）。可直接替换 harness/packages/client/ui-primitives/src/client/BobWorkMark.tsx 里的路径。
// 24px 及以下自动换成 16 格小尺寸版。颜色跟随 currentColor；cursorColor 给光标单独上色（例如 #34C4FF）。

/** 24 格母版：外形、提示符「>」、光标「_」，按 evenodd 镂空。 */
export const BOB_WORK_MARK_PATH = '${SOLID.body}'
/** 24 格母版的光标，单独上色时叠在镂空处。 */
export const BOB_WORK_MARK_CURSOR = '${SOLID.slot}'
/** 16 格小尺寸版。 */
export const BOB_WORK_MARK_MICRO_PATH = '${SOLID_MICRO.body}'
export const BOB_WORK_MARK_MICRO_CURSOR = '${SOLID_MICRO.slot}'

export function BobWorkMark({ size = 24, cursorColor, title }: { size?: number; cursorColor?: string; title?: string }) {
  const micro = size <= 24
  const grid = micro ? 16 : 24
  return (
    <svg width={size} height={size} viewBox={\`0 0 \${grid} \${grid}\`} role={title ? 'img' : undefined} aria-hidden={title ? undefined : true} aria-label={title}>
      <path fill="currentColor" fillRule="evenodd" clipRule="evenodd" d={micro ? BOB_WORK_MARK_MICRO_PATH : BOB_WORK_MARK_PATH} />
      {cursorColor && <path fill={cursorColor} d={micro ? BOB_WORK_MARK_MICRO_CURSOR : BOB_WORK_MARK_CURSOR} />}
    </svg>
  )
}
`
  return `// Bob Work 标志（简化版，线条）。24px 及以下自动换成 16 格小尺寸版，颜色跟随 currentColor。

const MASTER = { outline: '${LINE.outline}', chevron: '${LINE.chevron}', cursor: '${LINE.cursor}', sw: ${LINE.sw}, inner: ${LINE.innerSw} }
const MICRO = { outline: '${LINE_MICRO.outline}', chevron: '${LINE_MICRO.chevron}', cursor: '${LINE_MICRO.cursor}', sw: ${LINE_MICRO.sw}, inner: ${LINE_MICRO.innerSw} }

export function BobWorkMark({ size = 24, title }: { size?: number; title?: string }) {
  const g = size <= 24 ? MICRO : MASTER
  const grid = size <= 24 ? 16 : 24
  return (
    <svg width={size} height={size} viewBox={\`0 0 \${grid} \${grid}\`} fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" role={title ? 'img' : undefined} aria-hidden={title ? undefined : true} aria-label={title}>
      <path d={g.outline} strokeWidth={g.sw} />
      <path d={g.chevron + g.cursor} strokeWidth={g.inner} />
    </svg>
  )
}
`
}

/** 规范里列出的对比度。 */
export function contrastTable() {
  const rows = [
    ['白字 / Bob 蓝 600', C.white, C.blue[600]],
    ['Bob 蓝 600 / 白底', C.blue[600], C.white],
    ['墨色 / 白底', C.ink, C.white],
    ['次要文字 neutral-700 / 白底', C.neutral[700], C.white],
    ['Bob 蓝 400 / 深色底 1000', C.blue[400], C.neutral[1000]],
    ['次要文字 neutral-400 / 深色底', C.neutral[400], C.neutral[1000]],
    ['光标青 500 / 深色底', C.cyan[500], C.neutral[1000]],
    ['光标青 700 / 白底', C.cyan[700], C.white],
    ['光标青 500 / 白底（仅装饰）', C.cyan[500], C.white],
  ]
  return rows.map(([name, a, b]) => ({ name, a, b, ratio: contrast(a, b) }))
}
