// Bob Work 品牌常量：颜色、字标、拼合规则。两套方案共用。
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'

export const ROOT = path.resolve(import.meta.dirname, '../..')
const HARNESS = process.env.BOB_HARNESS ?? path.resolve(ROOT, '../../harness')
const PNPM = path.join(HARNESS, 'node_modules/.pnpm')

/** 从 harness 的依赖里加载 sharp 和 fontkit（仓库里已有，不需要另装）。 */
export function dep(name) {
  const dir = fs.readdirSync(PNPM).find(d => d.startsWith(name + '@'))
  if (!dir) throw new Error(`找不到 ${name}：请先在 harness 里 pnpm install，或设置 BOB_HARNESS`)
  return createRequire(path.join(PNPM, dir, 'node_modules/'))(name)
}

export const C = {
  blue: { 50: '#EEF4FF', 100: '#DCE7FF', 200: '#BCD2FF', 300: '#8DB4FF', 400: '#5A92FF', 500: '#3478F6', 600: '#1D63F0', 700: '#154FCC', 800: '#1340A3', 900: '#12357F', 950: '#0B1F4D' },
  cyan: { 100: '#D9F7FF', 300: '#8EEBFF', 400: '#63DDFF', 500: '#34C4FF', 600: '#0EA5E0', 700: '#0A7FB0' },
  neutral: { 0: '#FFFFFF', 50: '#F9FAFB', 100: '#EBEEF2', 200: '#E1E5EE', 300: '#CFD3D6', 400: '#ADB2B8', 500: '#979DA6', 600: '#81858C', 700: '#61666B', 800: '#353638', 900: '#1B1B1C', 950: '#151517', 1000: '#0F1115' },
  success: '#22C55E', warn: '#F59E0B', error: '#EC1313', errorDark: '#F25A5A', done: '#7C3AED', doneDark: '#A78BFA',
  ink: '#0F1115', black: '#000000', white: '#FFFFFF', page: '#0A0A0A',
  tile: ['#4FA0FF', '#1D63F0', '#0B34B4'],
}

/** 字标：Montserrat Medium 转曲后的「Bob Work」，字号 100 时的路径和范围（基线 y=0）。 */
export function wordmark() {
  const fontkit = dep('fontkit')
  const font = fontkit.create(fs.readFileSync(path.join(ROOT, 'shared/fonts/montserrat-medium.woff2')))
  const run = font.layout('Bob Work')
  const s = 100 / font.unitsPerEm
  let pen = 0, d = '', minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  run.glyphs.forEach((g, i) => {
    const p = g.path.scale(s, -s).translate(pen * s, 0)
    d += p.toSVG()
    const b = p.bbox
    if (isFinite(b.minX)) { minX = Math.min(minX, b.minX); maxX = Math.max(maxX, b.maxX); minY = Math.min(minY, b.minY); maxY = Math.max(maxY, b.maxY) }
    // 字间空格比默认收紧 30 个单位，两个词读起来是一个名字。
    pen += run.positions[i].xAdvance + (g.codePoints[0] === 32 ? -30 : 0)
  })
  return { d, box: { x: minX, y: minY, w: maxX - minX, h: maxY - minY }, cap: font.capHeight * s }
}

/** 对比度（WCAG 2）。 */
export function contrast(a, b) {
  const L = hex => {
    const v = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
    return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]
  }
  const [x, y] = [L(a), L(b)].sort((p, q) => q - p)
  return +((x + 0.05) / (y + 0.05)).toFixed(2)
}
