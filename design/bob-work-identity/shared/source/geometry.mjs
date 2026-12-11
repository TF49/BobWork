// Bob Work 标志几何：所有 SVG 都从这里生成。
// 标准版是实心 B：上部的空心是命令行提示符「>」，下部的空心是光标「_」。
// 简化版是同一个 B 的线条画法。两者都有 24 格母版和 16 格小尺寸版。

const f = n => +(+n).toFixed(3)

/** 两圆的右侧交点（B 腰部的切口）。 */
function meet(c1, r1, c2, r2) {
  const dx = c2[0] - c1[0], dy = c2[1] - c1[1], d = Math.hypot(dx, dy)
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d), h = Math.sqrt(r1 * r1 - a * a)
  const mx = c1[0] + a * dx / d, my = c1[1] + a * dy / d
  const p1 = [mx + h * dy / d, my - h * dx / d], p2 = [mx - h * dy / d, my + h * dx / d]
  return p1[0] > p2[0] ? p1 : p2
}

function roundRect(x, y, w, h, r) {
  return `M${f(x + r)} ${f(y)}H${f(x + w - r)}A${r} ${r} 0 0 1 ${f(x + w)} ${f(y + r)}V${f(y + h - r)}A${r} ${r} 0 0 1 ${f(x + w - r)} ${f(y + h)}H${f(x + r)}A${r} ${r} 0 0 1 ${f(x)} ${f(y + h - r)}V${f(y + r)}A${r} ${r} 0 0 1 ${f(x + r)} ${f(y)}Z`
}

function solid(p) {
  const { x0, top, bot, rc, c1, r1, c2, r2, cl, cw, ct, cb, cx, sl, sr, st, sb, srr } = p
  const m = meet(c1, r1, c2, r2)
  const outer = `M${f(x0 + rc)} ${top}H${c1[0]}A${r1} ${r1} 0 0 1 ${f(m[0])} ${f(m[1])}A${r2} ${r2} 0 0 1 ${c2[0]} ${bot}H${f(x0 + rc)}A${rc} ${rc} 0 0 1 ${x0} ${f(bot - rc)}V${f(top + rc)}A${rc} ${rc} 0 0 1 ${f(x0 + rc)} ${top}Z`
  const cm = (ct + cb) / 2
  const chevron = `M${cl} ${ct}H${f(cl + cw)}L${cx} ${f(cm)}L${f(cl + cw)} ${cb}H${cl}L${f(cx - cw)} ${f(cm)}Z`
  const slot = roundRect(sl, st, sr - sl, sb - st, srr)
  return { body: outer + chevron + slot, slot }
}

/** 标准版母版（24 格）：已做光学居中。 */
export const SOLID = solid({
  x0: 4.75, top: 3, bot: 21, rc: 2.4, c1: [13.5, 7.5], r1: 4.5, c2: [14.25, 16], r2: 5,
  cl: 8.25, cw: 3.1, ct: 5.6, cb: 10.6, cx: 14.55,
  sl: 8.25, sr: 15.85, st: 15, sb: 17.6, srr: 0.7,
})

/** 标准版小尺寸（16 格，按像素对齐，用于 16–24px）。 */
export const SOLID_MICRO = solid({
  x0: 3, top: 2, bot: 14, rc: 1.5, c1: [9.25, 5.25], r1: 3.25, c2: [9.75, 10.5], r2: 3.5,
  cl: 5.5, cw: 2, ct: 4, cb: 7.5, cx: 9.6,
  sl: 5.5, sr: 10.1, st: 10, sb: 12, srr: 0.5,
})

function line(p) {
  const { x, top, mid, bot, tw, bw, chev, cur } = p
  const tr = (mid - top) / 2, br = (bot - mid) / 2
  return {
    outline: `M${x} ${mid}V${top}H${tw}A${tr} ${tr} 0 0 1 ${tw} ${mid}H${x}M${x} ${mid}V${bot}H${bw}A${br} ${br} 0 0 0 ${bw} ${mid}H${x}`,
    chevron: `M${chev[0]}L${chev[1]}L${chev[2]}`,
    cursor: `M${cur[0]}H${cur[1]}`,
  }
}

/** 简化版母版（24 格，线宽 1.75）。 */
export const LINE = { ...line({
  x: 5.95, top: 3.5, mid: 11.75, bot: 20.5, tw: 12.85, bw: 13.65,
  chev: [[9.45, 6.1], [11.45, 7.625], [9.45, 9.15]], cur: [[9.45, 16.125], 13.95],
}), sw: 1.75, innerSw: 1.75 }

/** 简化版小尺寸（16 格，外框 1.5、内部 1.25）。 */
export const LINE_MICRO = { ...line({
  x: 3.5, top: 2.25, mid: 7.75, bot: 13.75, tw: 9, bw: 9.5,
  chev: [[6.2, 4.3], [7.35, 5], [6.2, 5.7]], cur: [[6.2, 10.75], 8.8],
}), sw: 1.5, innerSw: 1.25 }

/**
 * 标志的 SVG 片段（不含外层 svg）。
 * @param {object} o
 * @param {'standard'|'simplified'} o.kit
 * @param {boolean} [o.micro] 小尺寸版
 * @param {string} o.ink B 的颜色（可以是 url(#id)）
 * @param {string|null} [o.cursor] 光标的颜色；null 表示镂空
 * @param {string} [o.id] 渐变 id 前缀
 */
export function markShapes({ kit, micro = false, ink, cursor = null }) {
  if (kit === 'standard') {
    const g = micro ? SOLID_MICRO : SOLID
    return `<path fill="${ink}" fill-rule="evenodd" clip-rule="evenodd" d="${g.body}"/>` + (cursor ? `<path fill="${cursor}" d="${g.slot}"/>` : '')
  }
  const g = micro ? LINE_MICRO : LINE
  const c = cursor ?? ink
  return `<path d="${g.outline}" fill="none" stroke="${ink}" stroke-width="${g.sw}" stroke-linejoin="round" stroke-linecap="round"/>`
    + `<path d="${g.chevron}" fill="none" stroke="${ink}" stroke-width="${g.innerSw}" stroke-linejoin="round" stroke-linecap="round"/>`
    + `<path d="${g.cursor}" fill="none" stroke="${c}" stroke-width="${g.innerSw}" stroke-linecap="round"/>`
}

/** 标志在各自网格里的可见范围（含线宽），用于紧裁。 */
export const MARK_BOX = {
  standard: { grid: 24, x: 4.75, y: 3, w: 14.5, h: 18 },
  'standard-micro': { grid: 16, x: 3, y: 2, w: 10.25, h: 12 },
  simplified: { grid: 24, x: 5.075, y: 2.625, w: 13.825, h: 18.75 },
  'simplified-micro': { grid: 16, x: 2.75, y: 1.5, w: 10.5, h: 13 },
}

/** macOS 风格的连续曲率圆角矩形（超椭圆近似，n=5）。 */
export function squircle(x, y, s, n = 5, steps = 240) {
  const a = s / 2, cx = x + a, cy = y + a, pts = []
  for (let i = 0; i < steps; i++) {
    const t = (i / steps) * Math.PI * 2
    const c = Math.cos(t), si = Math.sin(t)
    pts.push([cx + a * Math.sign(c) * Math.abs(c) ** (2 / n), cy + a * Math.sign(si) * Math.abs(si) ** (2 / n)])
  }
  return 'M' + pts.map(p => `${f(p[0])} ${f(p[1])}`).join('L') + 'Z'
}

export { roundRect, f }
