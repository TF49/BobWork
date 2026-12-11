// 生成两套方案的全部标志、应用图标、托盘图标、站点图标、高清图和缩略图。
// 运行：.tooling/node/bin/node design/bob-work-identity/shared/source/build.mjs
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { ROOT, C, dep, wordmark } from './brand.mjs'
import { markShapes, MARK_BOX, squircle, roundRect, f } from './geometry.mjs'

const sharp = dep('sharp')
export const KITS = { standard: '01-standard', simplified: '02-simplified' }
const WM = wordmark()
const CAP = WM.cap // 字号 100 时的大写高度 70

function out(kit, rel) {
  const p = path.join(ROOT, KITS[kit], rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  return p
}
export function svgDoc(w, h, body, defs = '', vb = `0 0 ${f(w)} ${f(h)}`) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${f(w)}" height="${f(h)}" viewBox="${vb}" fill="none">${defs ? `<defs>${defs}</defs>` : ''}${body}</svg>\n`
}
const sized = (svg, w, h) => svg.replace(/<svg([^>]*?) width="[^"]*" height="[^"]*"/, `<svg$1 width="${w}" height="${h}"`)
async function png(svg, w, h, file, { flatten } = {}) {
  let img = sharp(Buffer.from(sized(svg, w, h)))
  if (flatten) img = img.flatten({ background: flatten })
  await img.png({ compressionLevel: 9 }).toFile(file)
}
function write(file, text) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text) }

/** 把 PNG 打包成 ICO（PNG 压缩条目，Windows Vista 及以后都支持）。 */
function ico(entries) {
  const head = Buffer.alloc(6 + 16 * entries.length)
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(entries.length, 4)
  let offset = head.length
  entries.forEach(({ size, buf }, i) => {
    const o = 6 + 16 * i
    head.writeUInt8(size >= 256 ? 0 : size, o); head.writeUInt8(size >= 256 ? 0 : size, o + 1)
    head.writeUInt8(0, o + 2); head.writeUInt8(0, o + 3)
    head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6)
    head.writeUInt32LE(buf.length, o + 8); head.writeUInt32LE(offset, o + 12)
    offset += buf.length
  })
  return Buffer.concat([head, ...entries.map(e => e.buf)])
}

// ---------- 标志 ----------
export const MARK_VARIANTS = {
  standard: { color: { ink: C.blue[600], cursor: C.cyan[500] }, reverse: { ink: C.white, cursor: C.cyan[500] }, black: { ink: C.black }, white: { ink: C.white } },
  simplified: { color: { ink: C.blue[600] }, reverse: { ink: C.white }, black: { ink: C.black }, white: { ink: C.white } },
}
const WORD_INK = { color: C.ink, reverse: C.white, black: C.black, white: C.white }

/** 标志放进一个可见高度为 G、左上角在 (x, y) 的框里。 */
function placeMark(kit, micro, colors, x, y, G) {
  const b = MARK_BOX[kit + (micro ? '-micro' : '')]
  const k = G / b.h
  return { body: `<g transform="translate(${f(x - b.x * k)} ${f(y - b.y * k)}) scale(${f(k)})">${markShapes({ kit, micro, ...colors })}</g>`, w: b.w * k, h: G }
}

/** 应用图标（瓷砖 + 标志）。 */
export function tileParts({ kit, style = 'color', shape = 'round', size: S, micro = false, id = 't', glyph = 0.56, effects = true }) {
  let bx = 0, by = 0, bs = S, clip
  if (shape === 'macos') { bs = S * 0.8046875; bx = by = S * 0.09765625; clip = squircle(bx, by, bs) }
  else if (shape === 'windows') { bs = S * 0.9375; bx = by = S * 0.03125; clip = roundRect(bx, by, bs, bs, f(bs * 0.1875)) }
  else if (shape === 'legacy') { bs = S * 1024 / 1104; bx = S * 40 / 1104; by = S * 32 / 1104; clip = `M${f(bx)} ${f(by)}h${f(bs)}v${f(bs)}h${f(-bs)}Z` }
  else if (shape === 'round') clip = roundRect(0, 0, S, S, f(S * 0.225))
  else if (shape === 'circle') clip = `M${S / 2} 0A${S / 2} ${S / 2} 0 1 1 ${S / 2} ${S}A${S / 2} ${S / 2} 0 1 1 ${S / 2} 0Z`
  else clip = `M0 0H${S}V${S}H0Z`
  const defs = [], body = []
  const rich = kit === 'standard' && style === 'color'
  const shadowed = shape === 'macos' || shape === 'legacy'
  if (shadowed) defs.push(`<filter id="${id}-ts" x="0" y="0" width="${S}" height="${S}" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feDropShadow dx="0" dy="${f(bs * 0.012)}" stdDeviation="${f(bs * 0.0137)}" flood-color="${rich ? '#06164A' : '#000000'}" flood-opacity="${rich ? 0.32 : 0.22}"/></filter>`)
  let fills
  if (rich) {
    defs.push(`<linearGradient id="${id}-g" x1="${f(bx)}" y1="${f(by)}" x2="${f(bx + bs)}" y2="${f(by + bs)}" gradientUnits="userSpaceOnUse"><stop stop-color="${C.tile[0]}"/><stop offset=".5" stop-color="${C.tile[1]}"/><stop offset="1" stop-color="${C.tile[2]}"/></linearGradient>`)
    defs.push(`<radialGradient id="${id}-glow" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(${f(bx + bs * 0.22)} ${f(by + bs * 0.12)}) scale(${f(bs * 0.85)})"><stop stop-color="#FFFFFF" stop-opacity=".28"/><stop offset="1" stop-color="#FFFFFF" stop-opacity="0"/></radialGradient>`)
    fills = [`url(#${id}-g)`, `url(#${id}-glow)`]
  } else fills = [{ color: C.blue[600], 'mono-black': C.black, 'mono-white': C.white }[style]]
  const tile = fills.map(fl => `<path d="${clip}" fill="${fl}"/>`).join('')
    + (style === 'mono-white' ? `<path d="${clip}" stroke="#000000" stroke-opacity=".1" stroke-width="${f(Math.max(1, S / 256))}"/>` : '')
  body.push(shadowed ? `<g filter="url(#${id}-ts)">${tile}</g>` : tile)
  // 标志
  const b = MARK_BOX[kit + (micro ? '-micro' : '')]
  const G = bs * (micro ? 0.7 : glyph), k = G / b.h
  const tx = bx + bs / 2 - (b.x + b.w / 2) * k, ty = by + bs / 2 - (b.y + b.h / 2) * k
  let colors
  if (style === 'mono-white') colors = { ink: C.black }
  else if (rich && !micro) {
    const slotX = MARK_BOX.standard.x + 3.5
    defs.push(`<linearGradient id="${id}-gl" x1="0" y1="${b.y}" x2="0" y2="${b.y + b.h}" gradientUnits="userSpaceOnUse"><stop stop-color="#FFFFFF"/><stop offset="1" stop-color="#E6EEFF"/></linearGradient>`)
    defs.push(`<linearGradient id="${id}-cur" x1="${slotX}" y1="0" x2="${slotX + 7.6}" y2="0" gradientUnits="userSpaceOnUse"><stop stop-color="${C.cyan[400]}"/><stop offset="1" stop-color="${C.cyan[500]}"/></linearGradient>`)
    colors = { ink: `url(#${id}-gl)`, cursor: `url(#${id}-cur)` }
  } else if (rich) colors = { ink: C.white, cursor: C.cyan[500] }
  else colors = { ink: C.white }
  const glyphG = `<g transform="translate(${f(tx)} ${f(ty)}) scale(${f(k)})">${markShapes({ kit, micro, ...colors })}</g>`
  if (rich && !micro && S >= 64 && effects) {
    defs.push(`<filter id="${id}-gs" x="0" y="0" width="${S}" height="${S}" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feDropShadow dx="0" dy="${f(bs * 0.0098)}" stdDeviation="${f(bs * 0.0117)}" flood-color="#052070" flood-opacity=".35"/></filter>`)
    body.push(`<g filter="url(#${id}-gs)">${glyphG}</g>`)
  } else body.push(glyphG)
  return { defs: defs.join(''), body: body.join('') }
}
export const tileSvg = o => { const p = tileParts(o); return svgDoc(o.size, o.size, p.body, p.defs) }

/** 组合：横版（标志 + 字标）、横版瓷砖、竖版。返回整份 SVG。 */
export function lockupSvg(kit, kind, variant) {
  const word = `<path fill="${WORD_INK[variant]}" d="${WM.d}"/>`
  const colors = MARK_VARIANTS[kit][variant] ?? MARK_VARIANTS[kit].white
  const tileStyle = { color: 'color', reverse: 'color', black: 'mono-black', white: 'mono-white' }[variant]
  let parts, wx, box, defs = ''
  if (kind === 'horizontal') {
    const G = 1.5 * CAP, my = -CAP / 2 - G / 2
    const m = placeMark(kit, false, colors, 0, my, G)
    wx = m.w + 0.6 * CAP - WM.box.x
    parts = m.body + `<g transform="translate(${f(wx)} 0)">${word}</g>`
    box = [0, my, wx + WM.box.x + WM.box.w, G]
  } else if (kind === 'horizontal-tile') {
    const T = 2.1 * CAP, ty = -CAP / 2 - T / 2
    const t = tileParts({ kit, style: tileStyle, shape: 'round', size: T, id: `${kind}-${variant}`, effects: false })
    defs = t.defs
    wx = T + 0.5 * CAP - WM.box.x
    parts = `<g transform="translate(0 ${f(ty)})">${t.body}</g><g transform="translate(${f(wx)} 0)">${word}</g>`
    box = [0, ty, wx + WM.box.x + WM.box.w, T]
  } else {
    const T = 3.4 * CAP, W = Math.max(T, WM.box.w)
    const t = tileParts({ kit, style: tileStyle, shape: 'round', size: T, id: `${kind}-${variant}`, effects: false })
    defs = t.defs
    const base = T + 0.8 * CAP + CAP
    parts = `<g transform="translate(${f((W - T) / 2)} 0)">${t.body}</g><g transform="translate(${f((W - WM.box.w) / 2 - WM.box.x)} ${f(base)})">${word}</g>`
    box = [0, 0, W, base + WM.box.y + WM.box.h]
  }
  const pad = 0
  return svgDoc(box[2], box[3], parts, defs, `${f(box[0] - pad)} ${f(box[1] - pad)} ${f(box[2])} ${f(box[3])}`)
}

export function markSvg(kit, variant, micro = false, H = 256) {
  const b = MARK_BOX[kit + (micro ? '-micro' : '')]
  const colors = MARK_VARIANTS[kit][variant]
  return svgDoc(H * b.w / b.h, H, markShapes({ kit, micro, ...colors }), '', `${b.x} ${b.y} ${b.w} ${b.h}`)
}
export function wordmarkSvg(variant) {
  return svgDoc(WM.box.w, WM.box.h, `<path fill="${WORD_INK[variant]}" d="${WM.d}"/>`, '', `${f(WM.box.x)} ${f(WM.box.y)} ${f(WM.box.w)} ${f(WM.box.h)}`)
}
const aspect = svg => { const m = /viewBox="([^"]+)"/.exec(svg)[1].split(' ').map(Number); return m[2] / m[3] }

async function buildKit(kit) {
  const V = Object.keys(MARK_VARIANTS[kit])
  const L = ['color', 'reverse', 'black', 'white']
  // 1. logo/svg + logo/png
  for (const v of V) {
    for (const micro of [false, true]) {
      const name = `mark${micro ? '-micro' : ''}-${v}`
      const svg = markSvg(kit, v, micro)
      write(out(kit, `logo/svg/${name}.svg`), svg)
      for (const h of micro ? [16, 24, 32, 48] : [64, 128, 256, 512, 1024]) await png(svg, Math.round(h * aspect(svg)), h, out(kit, `logo/png/${name}-${h}.png`))
    }
  }
  for (const v of L) {
    const name = `wordmark-${v === 'color' ? 'ink' : v}`
    const svg = wordmarkSvg(v)
    write(out(kit, `logo/svg/${name}.svg`), svg)
    for (const h of [48, 96, 192]) await png(svg, Math.round(h * aspect(svg)), h, out(kit, `logo/png/${name}-${h}.png`))
    for (const kind of ['horizontal', 'horizontal-tile', 'stacked']) {
      const lname = `lockup-${kind}-${v}`
      const lsvg = lockupSvg(kit, kind, v)
      write(out(kit, `logo/svg/${lname}.svg`), lsvg)
      for (const h of kind === 'stacked' ? [128, 256, 512] : [64, 128, 256]) await png(lsvg, Math.round(h * aspect(lsvg)), h, out(kit, `logo/png/${lname}-${h}.png`))
    }
  }

  // 2. app-icon
  const shapes = { master: 'square', round: 'round', macos: 'macos', windows: 'windows' }
  for (const [name, shape] of Object.entries(shapes)) write(out(kit, `app-icon/svg/app-icon-${name}.svg`), tileSvg({ kit, shape, size: 1024 }))
  for (const style of ['mono-black', 'mono-white']) write(out(kit, `app-icon/svg/app-icon-${style.replace('mono-', '')}.svg`), tileSvg({ kit, style, shape: 'round', size: 1024 }))
  write(out(kit, 'app-icon/svg/app-icon-micro.svg'), tileSvg({ kit, shape: 'round', size: 32, micro: true }))
  const tileAt = (shape, s, style = 'color') => tileSvg({ kit, style, shape, size: s, micro: s <= 32 })
  // macOS
  const iconset = out(kit, 'app-icon/macos/AppIcon.iconset/x')
  const setDir = path.dirname(iconset)
  for (const [n, s] of [[16, 16], [16, 32], [32, 32], [32, 64], [128, 128], [128, 256], [256, 256], [256, 512], [512, 512], [512, 1024]]) {
    await png(tileAt('macos', s), s, s, path.join(setDir, `icon_${n}x${n}${s !== n ? '@2x' : ''}.png`))
  }
  execFileSync('iconutil', ['-c', 'icns', setDir, '-o', out(kit, 'app-icon/macos/AppIcon.icns')])
  await png(tileAt('macos', 1024), 1024, 1024, out(kit, 'app-icon/macos/app-icon-macos-1024.png'))
  // Windows
  const winSizes = [16, 24, 32, 48, 64, 128, 256]
  const winEntries = []
  for (const s of winSizes) {
    const file = out(kit, `app-icon/windows/app-icon-windows-${s}.png`)
    await png(tileAt(s <= 48 ? 'round' : 'windows', s), s, s, file)
    winEntries.push({ size: s, buf: fs.readFileSync(file) })
  }
  fs.writeFileSync(out(kit, 'app-icon/windows/app.ico'), ico(winEntries))
  await png(tileAt('windows', 1024), 1024, 1024, out(kit, 'app-icon/windows/app-icon-windows-1024.png'))
  // Linux / 通用
  for (const s of [16, 24, 32, 48, 64, 128, 256, 512, 1024]) await png(tileAt('round', s), s, s, out(kit, `app-icon/png/app-icon-${s}.png`))
  for (const style of ['mono-black', 'mono-white']) for (const s of [256, 1024]) await png(tileAt('round', s, style), s, s, out(kit, `app-icon/png/app-icon-${style.replace('mono-', '')}-${s}.png`))

  // 3. tray
  const trayMicro = s => {
    const b = MARK_BOX[kit + '-micro']
    return svgDoc(16, 16, `<g transform="translate(${f(8 - (b.x + b.w / 2))} ${f(8 - (b.y + b.h / 2))})">${markShapes({ kit, micro: true, ink: C.black })}</g>`, '', '0 0 16 16')
  }
  write(out(kit, 'tray/macos/trayTemplate.svg'), trayMicro())
  for (const [suffix, s] of [['', 16], ['@2x', 32], ['@3x', 48]]) await png(trayMicro(), s, s, out(kit, `tray/macos/trayTemplate${suffix}.png`))
  const trayEntries = []
  for (const s of [16, 20, 24, 32, 40, 48, 64]) {
    const file = out(kit, `tray/windows/tray-${s}.png`)
    await png(tileAt('round', s), s, s, file)
    trayEntries.push({ size: s, buf: fs.readFileSync(file) })
  }
  fs.writeFileSync(out(kit, 'tray/windows/tray.ico'), ico(trayEntries))

  // 4. web
  const fav = tileSvg({ kit, shape: 'round', size: 32, micro: true })
  write(out(kit, 'web/favicon.svg'), fav)
  const favEntries = []
  for (const s of [16, 32, 48]) {
    const file = out(kit, `web/favicon-${s}x${s}.png`)
    await png(s <= 32 ? fav : tileAt('round', s), s, s, file)
    favEntries.push({ size: s, buf: fs.readFileSync(file) })
  }
  fs.writeFileSync(out(kit, 'web/favicon.ico'), ico(favEntries))
  await png(tileAt('round', 96), 96, 96, out(kit, 'web/favicon-96x96.png'))
  await png(tileSvg({ kit, shape: 'square', size: 180 }), 180, 180, out(kit, 'web/apple-touch-icon.png'), { flatten: C.blue[600] })
  for (const s of [192, 512]) {
    await png(tileAt('round', s), s, s, out(kit, `web/android-chrome-${s}x${s}.png`))
    await png(tileSvg({ kit, shape: 'square', size: s, glyph: 0.42 }), s, s, out(kit, `web/maskable-icon-${s}x${s}.png`))
  }
  write(out(kit, 'web/safari-pinned-tab.svg'), markSvg(kit, 'black', false, 16).replace(/ width="[^"]*" height="[^"]*"/, ''))
  {
    const b = MARK_BOX[kit]
    const k = 70 / b.h
    const msSvg = svgDoc(150, 150, `<g transform="translate(${f(75 - (b.x + b.w / 2) * k)} ${f(70 - (b.y + b.h / 2) * k)}) scale(${f(k)})">${markShapes({ kit, ink: C.white })}</g>`)
    await png(msSvg, 150, 150, out(kit, 'web/mstile-150x150.png'))
  }
  write(out(kit, 'web/site.webmanifest'), JSON.stringify({
    name: 'Bob Work', short_name: 'Bob Work', description: '登录即用的桌面智能体',
    icons: [
      { src: '/android-chrome-192x192.png', sizes: '192x192', type: 'image/png' },
      { src: '/android-chrome-512x512.png', sizes: '512x512', type: 'image/png' },
      { src: '/maskable-icon-192x192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
      { src: '/maskable-icon-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
    theme_color: kit === 'standard' ? C.page : C.blue[600], background_color: kit === 'standard' ? C.page : C.white, display: 'standalone',
  }, null, 2) + '\n')
  write(out(kit, 'web/browserconfig.xml'), `<?xml version="1.0" encoding="utf-8"?>\n<browserconfig><msapplication><tile><square150x150logo src="/mstile-150x150.png"/><TileColor>${C.blue[600]}</TileColor></tile></msapplication></browserconfig>\n`)
  write(out(kit, 'web/head-snippet.html'), [
    '<!-- 把 web/ 里的文件放到站点根目录，再把下面几行放进 <head> -->',
    '<link rel="icon" href="/favicon.ico" sizes="48x48">',
    '<link rel="icon" href="/favicon.svg" type="image/svg+xml">',
    '<link rel="icon" href="/favicon-96x96.png" type="image/png" sizes="96x96">',
    '<link rel="apple-touch-icon" href="/apple-touch-icon.png">',
    `<link rel="mask-icon" href="/safari-pinned-tab.svg" color="${C.blue[600]}">`,
    '<link rel="manifest" href="/site.webmanifest">',
    '<meta name="msapplication-config" content="/browserconfig.xml">',
    `<meta name="theme-color" content="${kit === 'standard' ? C.page : C.blue[600]}">`,
    '<meta property="og:image" content="/og-image.png">',
    '<meta property="og:image:width" content="1200">',
    '<meta property="og:image:height" content="630">',
    '<meta name="twitter:card" content="summary_large_image">',
    '',
  ].join('\n'))

  // 5. social：头像（无文字）在这里做，带文字的分享图在 build-pages.mjs 里用浏览器渲染
  for (const s of [400, 1024]) {
    await png(tileSvg({ kit, shape: 'square', size: s, glyph: 0.5 }), s, s, out(kit, `social/avatar-square-${s}.png`))
    await png(tileSvg({ kit, shape: 'circle', size: s, glyph: 0.5 }), s, s, out(kit, `social/avatar-circle-${s}.png`))
  }

  // 6. hires
  await png(tileAt('round', 4096), 4096, 4096, out(kit, 'hires/app-icon-4096.png'))
  await png(tileAt('macos', 4096), 4096, 4096, out(kit, 'hires/app-icon-macos-4096.png'))
  for (const v of ['color', 'black', 'white']) {
    const m = markSvg(kit, v)
    await png(m, Math.round(4096 * aspect(m)), 4096, out(kit, `hires/mark-${v}-4096h.png`))
  }
  for (const v of ['color', 'reverse', 'black', 'white']) {
    const h = lockupSvg(kit, 'horizontal', v)
    await png(h, 4096, Math.round(4096 / aspect(h)), out(kit, `hires/lockup-horizontal-${v}-4096w.png`))
    const st = lockupSvg(kit, 'stacked', v)
    await png(st, Math.round(4096 * aspect(st)), 4096, out(kit, `hires/lockup-stacked-${v}-4096h.png`))
  }
  const ws = wordmarkSvg('color')
  await png(ws, 4096, Math.round(4096 / aspect(ws)), out(kit, 'hires/wordmark-ink-4096w.png'))

  // 7. thumbs：带底色的小预览
  const card = async (name, svgStr, bg, W, H, fit = 0.6) => {
    const a = aspect(svgStr)
    let w = W * fit, h = w / a
    if (h > H * fit) { h = H * fit; w = h * a }
    const inner = Buffer.from(sized(svgStr, Math.round(w), Math.round(h)))
    await sharp({ create: { width: W, height: H, channels: 4, background: bg } })
      .composite([{ input: await sharp(inner).png().toBuffer(), gravity: 'center' }])
      .png().toFile(out(kit, `thumbs/${name}.png`))
  }
  for (const s of [64, 128, 256]) await png(tileAt('round', s), s, s, out(kit, `thumbs/app-icon-${s}.png`))
  await card('mark-on-light-256', markSvg(kit, 'color'), C.white, 256, 256)
  await card('mark-on-dark-256', markSvg(kit, kit === 'standard' ? 'reverse' : 'white'), C.page, 256, 256)
  await card('lockup-horizontal-on-light-480x270', lockupSvg(kit, 'horizontal', 'color'), C.white, 480, 270, 0.7)
  await card('lockup-horizontal-on-dark-480x270', lockupSvg(kit, 'horizontal', 'reverse'), C.page, 480, 270, 0.7)
  await card('lockup-stacked-on-light-320', lockupSvg(kit, 'stacked', 'color'), C.neutral[50], 320, 320, 0.62)
  await card('lockup-stacked-on-dark-320', lockupSvg(kit, 'stacked', 'reverse'), C.page, 320, 320, 0.62)

  // 8. dev：替换桌面端 resources/ 用的同名文件
  const legacy = tileSvg({ kit, shape: 'legacy', size: 1104 })
  write(out(kit, 'dev/desktop-resources/icon.svg'), legacy)
  await png(legacy, 1104, 1104, out(kit, 'dev/desktop-resources/icon.png'))
  for (const [n, shape] of [['icon-macos', 'macos'], ['icon-windows', 'windows']]) {
    const s = tileSvg({ kit, shape, size: 1024 })
    write(out(kit, `dev/desktop-resources/${n}.svg`), s)
    await png(s, 1024, 1024, out(kit, `dev/desktop-resources/${n}.png`))
  }
  fs.copyFileSync(out(kit, 'tray/windows/tray.ico'), out(kit, 'dev/desktop-resources/tray-windows.ico'))
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  for (const kit of Object.keys(KITS)) {
    await buildKit(kit)
    console.log('built', kit)
  }
}
