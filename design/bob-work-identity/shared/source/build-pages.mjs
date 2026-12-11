// 生成研发变量、分享图、主视觉、矢量 PDF 和品牌视觉规范（HTML + PDF + 每页 PNG）。
// 先运行 build.mjs，再运行本脚本。需要本机装有 Google Chrome（或设置 CHROME）。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { ROOT, C, wordmark } from './brand.mjs'
import { KITS, lockupSvg } from './build.mjs'
import { SOLID, SOLID_MICRO, LINE, LINE_MICRO, MARK_BOX, markShapes, f } from './geometry.mjs'
import { tokensJson, tokensCss, tailwindPreset, reactMark, contrastTable, TYPE, FONTS, RADIUS, SPACE } from './tokens.mjs'

const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'bob-work-identity-'))
const RENDER = path.join(ROOT, '.render')
fs.mkdirSync(RENDER, { recursive: true })
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text) }
const NAME = { standard: '标准版', simplified: '简化版' }
const WM = wordmark()
const CAP = WM.cap

function chrome(args) {
  execFileSync(CHROME, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
    `--user-data-dir=${TMP}`, '--virtual-time-budget=5000', ...args], { stdio: 'pipe' })
}
const shot = (html, W, H, out, scale = 1) => { fs.mkdirSync(path.dirname(out), { recursive: true }); chrome([`--force-device-scale-factor=${scale}`, `--window-size=${W},${H}`, `--screenshot=${out}`, html]) }
const printPdf = (html, out) => { fs.mkdirSync(path.dirname(out), { recursive: true }); chrome(['--no-pdf-header-footer', `--print-to-pdf=${out}`, html]) }

const FONT_FACE = (base) => [300, 400, 500].map(w => `@font-face{font-family:Montserrat;font-weight:${w};src:url(${base}shared/fonts/montserrat-${{ 300: 'light', 400: 'regular', 500: 'medium' }[w]}.woff2) format("woff2")}`).join('')

// ---------- 1. 研发变量 ----------
for (const kit of Object.keys(KITS)) {
  const d = path.join(ROOT, KITS[kit], 'dev')
  write(path.join(d, 'tokens/tokens.json'), tokensJson(kit))
  write(path.join(d, 'tokens/tokens.css'), tokensCss(kit))
  write(path.join(d, 'tokens/tailwind.preset.cjs'), tailwindPreset(kit))
  write(path.join(d, 'react/BobWorkMark.tsx'), reactMark(kit))
}

// ---------- 2. 分享图与主视觉 ----------
const TAGLINE = '登录即用的桌面智能体'
const SUB = 'Bob API 官方桌面智能体 · 基于开源的 DeepSeek Harness 构建'
function socialHtml(kit, W, H, layout) {
  const k = KITS[kit], std = kit === 'standard'
  const icon = std ? `../${k}/app-icon/svg/app-icon-macos.svg` : `../${k}/logo/svg/mark-white.svg`
  const word = `../${k}/logo/svg/wordmark-white.svg`
  const bg = std
    ? `background:radial-gradient(ellipse 70% 90% at 82% 45%,rgba(53,107,190,.55) 0%,rgba(32,74,126,.28) 38%,rgba(10,10,10,0) 72%),${C.page}`
    : `background:${C.blue[600]}`
  const deco = std || layout === 'wide' ? '' : `<img class="deco" src="../${k}/logo/svg/mark-white.svg">`
  const iconCls = std ? 'icon tile' : 'icon line'
  const L = {
    wide: { icon: H * 0.5, word: H * 0.12, tag: H * 0.056, sub: H * 0.03 },
    banner: { icon: H * 0.34, word: H * 0.13, tag: H * 0.06, sub: H * 0.032 },
    center: { icon: H * 0.3, word: H * 0.1, tag: H * 0.042, sub: H * 0.022 },
  }[layout]
  const lineScale = std ? 1 : 0.78
  return `<!doctype html><meta charset="utf-8"><style>${FONT_FACE('../')}
*{box-sizing:border-box;margin:0}html,body{width:${W}px;height:${H}px;overflow:hidden}
body{${bg};color:#fff;font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased;position:relative}
.wrap{position:absolute;inset:0;display:flex;align-items:center;${layout === 'center' ? 'flex-direction:column;justify-content:center;text-align:center' : `padding:0 ${W * 0.08}px;gap:${W * 0.05}px`}}
.icon{flex:none;height:${L.icon * (std ? 1.18 : lineScale)}px;${layout === 'center' ? `margin-bottom:${H * 0.05}px` : ''}}
.text{display:flex;flex-direction:column;${layout === 'center' ? 'align-items:center' : ''}}
.word{height:${L.word}px;width:auto;align-self:${layout === 'center' ? 'center' : 'flex-start'}}
.tag{margin-top:${L.word * 0.42}px;font-size:${L.tag}px;font-weight:500;letter-spacing:.04em}
.sub{margin-top:${L.tag * 0.55}px;font-size:${L.sub}px;color:rgba(255,255,255,${std ? 0.55 : 0.78});letter-spacing:.02em}
.deco{position:absolute;right:${-W * 0.06}px;bottom:${-H * 0.18}px;height:${H * 1.25}px;opacity:.09}
${layout === 'wide' ? '.wrap{flex-direction:row-reverse;justify-content:space-between}' : ''}
${layout === 'banner' ? '.wrap{justify-content:center}' : ''}
</style>${deco}<div class="wrap"><img class="${iconCls}" src="${icon}"><div class="text"><img class="word" src="${word}"><div class="tag">${TAGLINE}</div><div class="sub">${SUB}</div></div></div>`
}
const SOCIAL = [
  ['og-image-1200x630', 1200, 630, 'wide'],
  ['github-social-1280x640', 1280, 640, 'wide'],
  ['x-header-1500x500', 1500, 500, 'banner'],
  ['wechat-cover-900x383', 900, 383, 'banner'],
  ['keyvisual-1920x1080', 1920, 1080, 'center'],
]
for (const kit of Object.keys(KITS)) {
  for (const [name, W, H, layout] of SOCIAL) {
    const html = path.join(RENDER, `${kit}-${name}.html`)
    write(html, socialHtml(kit, W, H, layout))
    shot(pathToFileURL(html).href, W, H, path.join(ROOT, KITS[kit], `social/${name}.png`))
  }
  const kv = path.join(RENDER, `${kit}-keyvisual-1920x1080.html`)
  shot(pathToFileURL(kv).href, 1920, 1080, path.join(ROOT, KITS[kit], 'hires/keyvisual-3840x2160.png'), 2)
  fs.copyFileSync(path.join(ROOT, KITS[kit], 'social/og-image-1200x630.png'), path.join(ROOT, KITS[kit], 'web/og-image.png'))
}

// ---------- 3. 矢量 PDF 标志（印刷、发给设计供应商） ----------
for (const kit of Object.keys(KITS)) {
  const k = KITS[kit]
  const items = [
    ['lockup-horizontal-color', '#FFFFFF'], ['lockup-horizontal-reverse', C.page], ['lockup-horizontal-black', '#FFFFFF'], ['lockup-horizontal-white', '#000000'],
    ['lockup-stacked-color', '#FFFFFF'], ['lockup-stacked-reverse', C.page], ['lockup-stacked-black', '#FFFFFF'], ['lockup-stacked-white', '#000000'],
    ['lockup-horizontal-tile-color', '#FFFFFF'], ['lockup-horizontal-tile-reverse', C.page],
    ['mark-color', '#FFFFFF'], ['mark-reverse', C.page], ['mark-black', '#FFFFFF'], ['mark-white', '#000000'],
    ['wordmark-ink', '#FFFFFF'], ['wordmark-black', '#FFFFFF'], ['wordmark-white', '#000000'],
  ]
  const pages = items.map(([n, bg]) => `<section style="background:${bg}"><img src="../${k}/logo/svg/${n}.svg"></section>`).join('')
  const html = path.join(RENDER, `${kit}-logos.html`)
  write(html, `<!doctype html><meta charset="utf-8"><style>@page{size:1600px 1000px;margin:0}*{margin:0}section{width:1600px;height:1000px;display:flex;align-items:center;justify-content:center;break-after:page;-webkit-print-color-adjust:exact;print-color-adjust:exact}img{max-width:1000px;max-height:560px}</style>${pages}`)
  printPdf(pathToFileURL(html).href, path.join(ROOT, k, `logo/pdf/bob-work-logos-${kit}.pdf`))
  const app = path.join(RENDER, `${kit}-appicon.html`)
  write(app, `<!doctype html><meta charset="utf-8"><style>@page{size:1024px 1024px;margin:0}*{margin:0}img{width:1024px;height:1024px;display:block;break-after:page}</style><img src="../${k}/app-icon/svg/app-icon-master.svg"><img src="../${k}/app-icon/svg/app-icon-round.svg"><img src="../${k}/app-icon/svg/app-icon-macos.svg">`)
  printPdf(pathToFileURL(app).href, path.join(ROOT, k, 'app-icon/pdf/bob-work-app-icon.pdf'))
}

// ---------- 4. 品牌视觉规范 ----------
const A = (kit, rel) => `${KITS[kit]}/${rel}`
const V1_PATH = 'M6.5 3H13.25A4.5 4.5 0 0 1 15.68 11.29A5 5 0 0 1 14 21H6.5A2 2 0 0 1 4.5 19V5A2 2 0 0 1 6.5 3ZM8 5.1H10.9L14 7.5L10.9 9.9H8L11.1 7.5ZM8.45 15H14.75A.45 .45 0 0 1 15.2 15.45V16.55A.45 .45 0 0 1 14.75 17H8.45A.45 .45 0 0 1 8 16.55V15.45A.45 .45 0 0 1 8.45 15Z'
const TOTAL = 20
let pageNo = 0
const page = (cls, kicker, body) => {
  pageNo += 1
  return `<section class="page ${cls}" id="p${pageNo}">${kicker ? `<div class="kicker">${kicker}</div>` : ''}${body}<div class="foot"><span>Bob Work 品牌视觉规范 v2.0</span><span>${String(pageNo).padStart(2, '0')} / ${TOTAL}</span></div></section>`
}
const grid = (n, step = 1, color = '#E1E5EE', w = 0.03) => {
  let s = ''
  for (let i = 0; i <= n; i += step) s += `<path d="M${i} 0V${n}M0 ${i}H${n}" stroke="${color}" stroke-width="${w}"/>`
  return s
}
const dimV = (x, y1, y2, label, c = C.blue[700]) => `<path d="M${x} ${y1}V${y2}M${x - 0.25} ${y1}H${x + 0.25}M${x - 0.25} ${y2}H${x + 0.25}" stroke="${c}" stroke-width=".06"/><text x="${x + 0.35}" y="${(y1 + y2) / 2 + 0.2}" font-size=".55" fill="${c}" font-family="Montserrat" font-weight="500">${label}</text>`
const dimH = (y, x1, x2, label, c = C.blue[700]) => `<path d="M${x1} ${y}H${x2}M${x1} ${y - 0.25}V${y + 0.25}M${x2} ${y - 0.25}V${y + 0.25}" stroke="${c}" stroke-width=".06"/><text x="${(x1 + x2) / 2}" y="${y - 0.35}" font-size=".55" text-anchor="middle" fill="${c}" font-family="Montserrat" font-weight="500">${label}</text>`
const circ = (cx, cy, r) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${C.blue[500]}" stroke-width=".05" stroke-dasharray=".25 .18"/><circle cx="${cx}" cy="${cy}" r=".12" fill="${C.blue[500]}"/>`

function constructionStandard() {
  return `<svg viewBox="0 0 24 24" class="cons">${grid(24)}${grid(24, 4, '#CFD3D6', 0.04)}
<path d="M0 3H24M0 21H24M4.75 0V24M19.25 0V24" stroke="${C.cyan[600]}" stroke-width=".05"/>
<path d="${SOLID.body}" fill="${C.blue[600]}" fill-opacity=".14" fill-rule="evenodd"/><path d="${SOLID.body}" stroke="${C.blue[600]}" stroke-width=".07" fill="none"/>
${circ(13.5, 7.5, 4.5)}${circ(14.25, 16, 5)}${circ(7.15, 5.4, 2.4)}
${dimV(10.4, 3, 5.6, '2.6')}${dimH(13, 4.75, 8.25, '3.5')}${dimV(12, 17.6, 21, '3.4')}${dimH(14.5, 8.25, 15.85, '7.6')}${dimV(16.9, 5.6, 10.6, '5.0')}</svg>`
}
function constructionMicro(kit) {
  const body = kit === 'standard'
    ? `<path d="${SOLID_MICRO.body}" fill="${C.ink}" fill-rule="evenodd"/>`
    : markShapes({ kit, micro: true, ink: C.ink })
  return `<svg viewBox="0 0 16 16" class="cons-micro">${grid(16, 1, '#CFD3D6', 0.035)}${body}</svg>`
}
function constructionLine() {
  const g = LINE
  return `<svg viewBox="0 0 24 24" class="cons">${grid(24)}${grid(24, 4, '#CFD3D6', 0.04)}
<path d="M0 3.5H24M0 20.5H24M0 11.75H24M5.95 0V24" stroke="${C.cyan[600]}" stroke-width=".05"/>
<g stroke="${C.blue[600]}" stroke-opacity=".18" stroke-linecap="round" stroke-linejoin="round" fill="none"><path d="${g.outline}" stroke-width="${g.sw}"/><path d="${g.chevron}${g.cursor}" stroke-width="${g.innerSw}"/></g>
<g stroke="${C.blue[600]}" stroke-width=".07" fill="none"><path d="${g.outline}"/><path d="${g.chevron}${g.cursor}"/></g>
${circ(12.85, 7.625, 4.125)}${circ(13.65, 16.125, 4.375)}
${dimH(1.6, 5.075, 6.825, '1.75')}${dimV(21.3, 3.5, 11.75, '8.25')}${dimV(21.3, 11.75, 20.5, '8.75')}${dimH(17.6, 9.45, 13.95, '4.5')}</svg>`
}

const contrasts = contrastTable()
const swatch = (hex, label, big = false, dark = null) => {
  const isDark = dark ?? (parseInt(hex.slice(1, 3), 16) * 0.299 + parseInt(hex.slice(3, 5), 16) * 0.587 + parseInt(hex.slice(5, 7), 16) * 0.114) < 150
  return `<div class="sw${big ? ' big' : ''}" style="background:${hex};color:${isDark ? '#fff' : C.ink}${hex.toUpperCase() === '#FFFFFF' ? ';box-shadow:inset 0 0 0 1px #E1E5EE' : ''}"><b>${label}</b><span>${hex.toUpperCase()}</span></div>`
}
const ICONS = [
  ['提示符', '<rect x="3" y="4.5" width="18" height="15" rx="3"/><path d="M7.5 9.5L10 12L7.5 14.5M12.5 15H16.5"/>'],
  ['文件夹', '<path d="M3.5 7.5a2 2 0 0 1 2-2h3.8l2 2h7.2a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>'],
  ['定时任务', '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>'],
  ['对话', '<path d="M5 5.5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-7l-4.5 3.5v-3.5H5a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2z"/>'],
  ['生图', '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><circle cx="9" cy="10" r="1.75"/><path d="M20.5 16l-5-5L6 19.5"/>'],
  ['长期记忆', '<path d="M7 3.5h10a1.5 1.5 0 0 1 1.5 1.5v15.5L12 16l-6.5 4.5V5A1.5 1.5 0 0 1 7 3.5z"/>'],
]
const icon = d => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`

function variantsPage(kit) {
  const s = kit === 'standard'
  const cells = [
    ['color', '#FFFFFF', '彩色', s ? '浅色底首选。B 用 Bob 蓝，光标用光标青。' : '浅色底首选。整枚标志只用 Bob 蓝。'],
    ['reverse', C.page, '反白', s ? '深色底。B 用白色，光标保留光标青。' : '深色底与 Bob 蓝底，全部白色。'],
    ['black', '#FFFFFF', '纯黑', '单色印刷、盖章、激光雕刻。光标处镂空。'],
    ['white', '#000000', '纯白', '深色照片、烫印、丝印。光标处镂空。'],
  ]
  return page('', `${NAME[kit]} · 标志变体`, `<h1>四种颜色，一个形状</h1><p class="lead">只用这四种颜色版本，不另外调色。底色决定用哪一版：浅色底用彩色或纯黑，深色底用反白或纯白。</p>
<div class="var-grid">${cells.map(([v, bg, t, d]) => `<figure><div class="var-box" style="background:${bg}${bg === '#FFFFFF' ? ';box-shadow:inset 0 0 0 1px #E1E5EE' : ''}"><img src="${A(kit, `logo/svg/mark-${v}.svg`)}"></div><figcaption><b>${t}</b>${d}</figcaption></figure>`).join('')}</div>
<div class="micro-col"><div class="mini-title">小尺寸版 · 16 格</div><p class="small">24px 及以下自动换用。笔画按像素对齐，${s ? '竖笔 2.5、横笔 2' : '外框 1.5、内部 1.25'}。</p>
<div class="micro-row">${[16, 24, 32].map(n => `<div><img src="${A(kit, `logo/png/mark-micro-color-${n}.png`)}" style="height:${n}px"><span>${n}px</span></div>`).join('')}</div>
<div class="pix"><img src="${A(kit, 'logo/png/mark-micro-black-16.png')}"><span>16px 放大 10 倍</span></div></div>`)
}

function lockupPage(kit) {
  const b = MARK_BOX[kit], G = 1.5 * CAP, mw = b.w * G / b.h, gap = 0.6 * CAP
  const vbW = mw + gap + WM.box.w, scale = 112 / G
  const px = v => (v * scale).toFixed(1) + 'px'
  const capTop = (-CAP + 87.5), base = 87.5
  const overlay = `<div class="ov" style="width:${px(vbW)};height:${px(G)}"><img src="${A(kit, 'logo/svg/lockup-horizontal-color.svg')}">
<i class="hl" style="top:${px(capTop)}"></i><i class="hl" style="top:${px(base)}"></i><i class="hl soft" style="top:0"></i><i class="hl soft" style="top:${px(G)}"></i>
<i class="gap" style="left:${px(mw)};width:${px(gap)}"><em>0.6C</em></i><b class="cap" style="top:${px(capTop)};height:${px(CAP)}">C</b><b class="gh" style="height:${px(G)}">1.5C</b></div>`
  return page('', `${NAME[kit]} · 字标与组合`, `<h1>字标与组合</h1><p class="lead">字标是 Montserrat Medium 转曲后的「Bob Work」，词间距收紧 30 单位。不要用字体直接打字，一律用文件。以字标大写高度 C 为单位：</p>
${overlay}
<div class="lk-grid">
<figure><div class="lk" style="background:#fff;box-shadow:inset 0 0 0 1px #E1E5EE"><img src="${A(kit, 'logo/svg/lockup-horizontal-color.svg')}"></div><figcaption><b>横版</b>首选。标志高 1.5C，间距 0.6C。</figcaption></figure>
<figure><div class="lk" style="background:${C.page}"><img src="${A(kit, 'logo/svg/lockup-horizontal-reverse.svg')}"></div><figcaption><b>横版 · 反白</b>深色底。</figcaption></figure>
<figure><div class="lk" style="background:${C.neutral[50]}"><img src="${A(kit, 'logo/svg/lockup-horizontal-tile-color.svg')}"></div><figcaption><b>横版 · 带图标</b>应用商店、下载页、合作方列表。图标 2.1C，间距 0.5C。</figcaption></figure>
<figure class="tall"><div class="lk" style="background:${C.neutral[50]}"><img src="${A(kit, 'logo/svg/lockup-stacked-color.svg')}"></div><figcaption><b>竖版</b>方形版位、启动页、海报。图标 3.4C，与字标间隔 0.8C。</figcaption></figure>
<figure class="tall"><div class="lk" style="background:${C.page}"><img src="${A(kit, 'logo/svg/lockup-stacked-reverse.svg')}"></div><figcaption><b>竖版 · 反白</b></figcaption></figure>
</div>`)
}

function appIconPage(kit) {
  const k = kit
  const ladder = [[512, 96], [256, 72], [128, 56], [64, 40], [32, 32], [16, 16]]
  return page('soft', `${NAME[kit]} · 应用图标`, `<h1>应用图标</h1><p class="lead">${kit === 'standard' ? '渐变瓷砖 + 白色 B + 青色光标，带柔和阴影。macOS 用连续曲率圆角并留出系统规定的边距；Windows 几乎铺满。' : '纯 Bob 蓝瓷砖 + 白色线条 B，不用渐变、高光和投影（macOS 按系统要求保留瓷砖阴影）。'}32px 及以下换用 16 格小尺寸版。</p>
<div class="ai-row"><figure><img src="${A(k, 'app-icon/svg/app-icon-macos.svg')}" style="width:240px"><figcaption>macOS</figcaption></figure><figure><img src="${A(k, 'app-icon/svg/app-icon-windows.svg')}" style="width:200px"><figcaption>Windows</figcaption></figure><figure><img src="${A(k, 'app-icon/svg/app-icon-round.svg')}" style="width:150px"><figcaption>通用 / Linux</figcaption></figure><figure><img src="${A(k, 'app-icon/svg/app-icon-black.svg')}" style="width:96px"><figcaption>黑</figcaption></figure><figure><img src="${A(k, 'app-icon/svg/app-icon-white.svg')}" style="width:96px"><figcaption>白</figcaption></figure></div>
<div class="ai-bottom"><div class="ladder">${ladder.map(([s, show]) => `<div><img src="${A(k, `app-icon/macos/AppIcon.iconset/${s === 64 ? 'icon_32x32@2x' : `icon_${s}x${s}`}.png`)}" style="width:${show}px;height:${show}px"><span>${s}</span></div>`).join('')}</div>
<table class="spec"><tr><th>平台</th><th>文件</th><th>尺寸</th></tr>
<tr><td>macOS</td><td>app-icon/macos/AppIcon.icns、AppIcon.iconset/</td><td>16–1024（含 @2x）</td></tr>
<tr><td>Windows</td><td>app-icon/windows/app.ico</td><td>16、24、32、48、64、128、256</td></tr>
<tr><td>Linux / 通用</td><td>app-icon/png/app-icon-*.png</td><td>16–1024</td></tr>
<tr><td>菜单栏 / 托盘</td><td>tray/macos/trayTemplate*.png、tray/windows/tray.ico</td><td>16、32、48 / 16–64</td></tr>
<tr><td>桌面端替换包</td><td>dev/desktop-resources/</td><td>与 harness/apps/desktop/resources 同名</td></tr></table></div>`)
}

const pagesHtml = []
pagesHtml.push(page('dark cover', '', `<div class="glow"></div><img class="cover-icon" src="${A('standard', 'app-icon/svg/app-icon-macos.svg')}"><img class="cover-icon2" src="${A('simplified', 'app-icon/svg/app-icon-round.svg')}">
<div class="cover-text"><img src="${A('standard', 'logo/svg/wordmark-white.svg')}" class="cover-word"><div class="cover-title">品牌视觉规范</div><div class="cover-meta">v2.0 · 2026 年 12 月 · 标准版与简化版</div></div>`))
const TOC = ['封面', '两套方案', '标志理念', '标准版 · 标志结构', '简化版 · 标志结构', '标准版 · 标志变体', '简化版 · 标志变体', '标准版 · 字标与组合', '简化版 · 字标与组合', '安全区与最小尺寸', '错误用法', '色彩', '字体', '图形语言', '标准版 · 应用图标', '简化版 · 应用图标', '站点图标与分享图', '物料清单', '研发接入', '封底']
pagesHtml.push(page('', '目录', `<div class="toc-wrap"><ol class="toc">${TOC.map((t, i) => `<li><span>${String(i + 1).padStart(2, '0')}</span>${t}</li>`).join('')}</ol>
<div class="kits"><div class="kitcard"><img src="${A('standard', 'app-icon/svg/app-icon-round.svg')}"><h2>标准版</h2><p>实心 B，渐变瓷砖，青色光标。品牌的主形象。</p><ul><li>应用图标（macOS / Windows / Linux）</li><li>官网、下载页、应用商店</li><li>发布会、主视觉、分享图、社交头像</li></ul></div>
<div class="kitcard"><img src="${A('simplified', 'app-icon/svg/app-icon-round.svg')}"><h2>简化版</h2><p>线条 B，纯色，无渐变、无投影。和标准版同一套比例。</p><ul><li>产品界面内（侧边栏、空状态、加载）</li><li>文档、帮助中心、合作方联合标识</li><li>单色印刷、烫印、刺绣、激光雕刻</li></ul></div>
<div class="kit-lk"><img src="${A('standard', 'logo/svg/lockup-horizontal-color.svg')}"></div><div class="kit-lk"><img src="${A('simplified', 'logo/svg/lockup-horizontal-color.svg')}"></div>
<p class="note">同一个画面只用一套。拿不准时用标准版；印刷只有一种颜色、或者尺寸太小放不下渐变时，用简化版。</p></div></div>`))
pagesHtml.push(page('', '标志理念', `<div class="idea"><svg viewBox="0 0 40 24" class="idea-svg"><g>${markShapes({ kit: 'standard', ink: C.blue[600], cursor: C.cyan[500] })}</g>
<path d="M17.6 4.3L22 2.6H24M14.3 8.1H24M15.6 16.3H24" stroke="${C.ink}" stroke-width=".05" fill="none"/><g fill="${C.ink}" stroke="#fff" stroke-width=".06"><circle cx="17.6" cy="4.3" r=".2"/><circle cx="14.3" cy="8.1" r=".2"/><circle cx="15.6" cy="16.3" r=".2"/></g>
<g font-family="-apple-system, PingFang SC" fill="${C.ink}"><text x="24.4" y="2.85" font-size=".85" font-weight="600">B · Bob</text><text x="24.4" y="3.95" font-size=".55" fill="${C.neutral[700]}">Bob API 的 B，产品的名字</text>
<text x="24.4" y="8.35" font-size=".85" font-weight="600">「&gt;」提示符</text><text x="24.4" y="9.45" font-size=".55" fill="${C.neutral[700]}">你交代的事</text>
<text x="24.4" y="16.55" font-size=".85" font-weight="600">「_」光标</text><text x="24.4" y="17.65" font-size=".55" fill="${C.neutral[700]}">Bob 正在动手</text></g></svg>
<div class="idea-side"><h1>B 里藏着一行命令</h1><p class="lead">标志是字母 B。上面的空心是命令行提示符「&gt;」，下面的空心是光标「_」，连起来就是终端里那行「&gt;_」：你交代一件事，Bob 接着往下做。</p>
<div class="v12"><figure><svg viewBox="4 3 16 18"><path d="${V1_PATH}" fill="${C.neutral[500]}" fill-rule="evenodd"/></svg><figcaption>1.0</figcaption></figure><figure><svg viewBox="4 3 16 18"><path d="${SOLID.body}" fill="${C.ink}" fill-rule="evenodd"/></svg><figcaption>2.0</figcaption></figure></div>
<ul class="changes"><li>上横从 2.1 加到 2.6，和竖笔、下横的粗细更接近</li><li>提示符高 4.8 → 5.0，光标 7.2×2.0 → 7.6×2.6，小尺寸下更清楚</li><li>左侧圆角 2.0 → 2.4，和应用图标的圆角呼应</li><li>整体右移 0.25 做光学居中</li><li>新增 16 格小尺寸版和线条版（简化版）</li></ul></div></div>`))
pagesHtml.push(page('', '标准版 · 标志结构', `<div class="cons-wrap">${constructionStandard()}<div class="cons-side"><h1>标志结构</h1><table class="spec">
<tr><td>网格</td><td>24 × 24，标志占 14.5 × 18</td></tr><tr><td>上碗 / 下碗</td><td>半径 4.5 / 5，两圆交点为腰部切口</td></tr><tr><td>竖笔</td><td>3.5</td></tr><tr><td>上横 / 下横</td><td>2.6 / 3.4</td></tr>
<tr><td>提示符「&gt;」</td><td>高 5.0，臂厚 1.9，两端平切</td></tr><tr><td>光标「_」</td><td>7.6 × 2.6，圆角 0.7</td></tr><tr><td>左侧圆角</td><td>2.4</td></tr><tr><td>填充</td><td>evenodd，提示符和光标都是镂空</td></tr></table>
<div class="micro-cons">${constructionMicro('standard')}<p><b>16 格小尺寸版</b>竖笔 2.5、上下横 2、提示符臂厚 1.3，全部落在整像素上。</p></div></div></div>`))
pagesHtml.push(page('', '简化版 · 标志结构', `<div class="cons-wrap">${constructionLine()}<div class="cons-side"><h1>线条结构</h1><table class="spec">
<tr><td>网格</td><td>24 × 24，与标准版同一中心</td></tr><tr><td>线宽</td><td>1.75，圆头、圆角连接</td></tr><tr><td>上碗 / 下碗</td><td>半径 4.125 / 4.375，下碗略宽</td></tr><tr><td>提示符「&gt;」</td><td>宽 2，高 3.05</td></tr><tr><td>光标「_」</td><td>长 4.5，落在下碗中线</td></tr><tr><td>颜色</td><td>只用一种颜色，光标与 B 同色</td></tr><tr><td>缩放</td><td>线宽随尺寸等比缩放，不要改成固定 1px</td></tr></table>
<div class="micro-cons">${constructionMicro('simplified')}<p><b>16 格小尺寸版</b>外框线宽 1.5，内部 1.25，提示符缩小，给 16px 留出空隙。</p></div></div></div>`))
pagesHtml.push(variantsPage('standard'), variantsPage('simplified'), lockupPage('standard'), lockupPage('simplified'))
{
  const C2 = 0.26 // 规范图里 1 单位的像素
  pagesHtml.push(page('', '安全区与最小尺寸', `<h1>安全区与最小尺寸</h1><p class="lead">标志四周至少留出一个 C（字标大写高度）的空白，文字、图片和版面边缘都不要进来。单独用标志时，空白至少是标志高度的四分之一。</p>
<div class="cs-row"><div class="cs"><div class="cs-pad" style="padding:${CAP * C2 * 4}px"><img src="${A('standard', 'logo/svg/lockup-horizontal-color.svg')}" style="height:${105 * C2 * 4}px"></div><span class="cs-c" style="width:${CAP * C2 * 4}px">C</span></div>
<div class="cs"><div class="cs-pad" style="padding:${18 * 0.25 * 9}px"><img src="${A('simplified', 'logo/svg/mark-color.svg')}" style="height:${18 * 9}px"></div><span class="cs-c" style="width:${18 * 0.25 * 9}px">¼H</span></div></div>
<table class="spec min"><tr><th>形式</th><th>屏幕最小</th><th>印刷最小</th><th>更小时</th></tr>
<tr><td>横版组合</td><td>宽 96px</td><td>宽 24mm</td><td>改用标志</td></tr><tr><td>竖版组合</td><td>高 64px</td><td>高 18mm</td><td>改用横版或标志</td></tr>
<tr><td>标志（标准 / 简化）</td><td>16px</td><td>5mm</td><td>24px 及以下用 16 格小尺寸版</td></tr><tr><td>应用图标</td><td>16px</td><td>8mm</td><td>32px 及以下用小尺寸版</td></tr></table>
<div class="min-demo"><img src="${A('standard', 'logo/svg/lockup-horizontal-color.svg')}" style="width:96px"><span>96px</span><img src="${A('standard', 'logo/png/mark-micro-color-16.png')}" style="height:16px"><span>16px</span><img src="${A('simplified', 'logo/png/mark-micro-color-16.png')}" style="height:16px"><span>16px</span></div>`))
}
{
  const lk = A('standard', 'logo/svg/lockup-horizontal-color.svg')
  const cells = [
    ['拉伸或压扁', `<img src="${lk}" style="transform:scaleX(1.4)">`],
    ['旋转或倾斜', `<img src="${lk}" style="transform:rotate(-12deg)">`],
    ['改成别的颜色', `<img src="${lk}" style="filter:hue-rotate(150deg) saturate(1.4)">`],
    ['加描边、投影或发光', `<img src="${lk}" style="filter:drop-shadow(3px 3px 0 ${C.warn}) drop-shadow(0 0 8px ${C.warn})">`],
    ['调换位置或比例', `<div class="mis-row"><img src="${A('standard', 'logo/svg/wordmark-ink.svg')}" style="height:22px"><img src="${A('standard', 'logo/svg/mark-color.svg')}" style="height:70px"></div>`],
    ['用别的字体重打字标', `<div class="mis-row"><img src="${A('standard', 'logo/svg/mark-color.svg')}" style="height:48px"><span style="font:italic 700 40px Georgia,serif;color:${C.ink}">Bob Work</span></div>`],
    ['放在杂乱的背景上', `<img src="${lk}">`, 'background:repeating-linear-gradient(45deg,#F59E0B 0 14px,#22C55E 14px 28px,#7C3AED 28px 42px)'],
    ['对比不够', `<img src="${lk}">`, `background:${C.blue[500]}`],
  ]
  pagesHtml.push(page('', '错误用法', `<h1>不要这样用</h1><p class="lead">标志只能等比缩放，只用规定的四种颜色，只放在干净、对比足够的底色上。两套方案的元素不要混在一起用。</p>
<div class="mis">${cells.map(([t, inner, bg]) => `<figure><div class="mis-box" style="${bg ?? ''}">${inner}<i class="x"></i></div><figcaption>✕ ${t}</figcaption></figure>`).join('')}</div>`))
}
pagesHtml.push(page('', '色彩', `<h1>色彩</h1><div class="col-wrap"><div class="col-main">
<div class="sw-big">${swatch(C.blue[600], 'Bob 蓝 600', true)}${swatch(C.cyan[500], '光标青 500', true, false)}${swatch(C.ink, '墨色', true)}${swatch(C.page, '深色底', true)}${swatch(C.white, '白', true)}</div>
<div class="scale-title">Bob 蓝</div><div class="scale">${Object.entries(C.blue).map(([k, v]) => swatch(v, k)).join('')}</div>
<div class="scale-title">光标青</div><div class="scale">${Object.entries(C.cyan).map(([k, v]) => swatch(v, k, false, +k >= 700)).join('')}</div>
<div class="scale-title">中性灰（沿用产品界面）</div><div class="scale">${Object.entries(C.neutral).map(([k, v]) => swatch(v, k)).join('')}</div>
<div class="scale-title">状态色（沿用产品界面）</div><div class="scale">${swatch(C.success, '成功')}${swatch(C.warn, '提醒', false, false)}${swatch(C.error, '错误')}${swatch(C.done, '完成')}</div>
<div class="grad"><div style="background:linear-gradient(135deg,${C.tile.join(',')})"></div><span><b>标准版瓷砖渐变</b>${C.tile.join(' → ')}，135°。只用在应用图标瓷砖和主视觉，不用在界面控件上。<b>简化版不用任何渐变。</b></span></div></div>
<div class="col-side"><p class="small">界面以黑白灰为主，Bob 蓝只用在品牌、链接、焦点和主要按钮上；光标青只出现在标志的光标里，以及深色底上的少量强调。</p>
<table class="spec ct"><tr><th>组合</th><th>对比度</th></tr>${contrasts.map(r => `<tr><td><i style="background:${r.b}"><em style="color:${r.a}">Aa</em></i>${r.name}</td><td class="${r.ratio >= 4.5 ? 'ok' : r.ratio >= 3 ? 'mid' : 'bad'}">${r.ratio}</td></tr>`).join('')}</table>
<p class="small">4.5 以上可做正文；3 以上只做 24px 以上标题或图形；光标青 500 在白底上只能做装饰，浅色底上的青色文字用 700。</p></div></div>`))
pagesHtml.push(page('', '字体', `<h1>字体</h1><div class="type-wrap">
<div class="tcard"><div class="t-aa" style="font-family:Montserrat;font-weight:500">Aa</div><b>Montserrat</b><p>品牌字体。用于字标（已转曲）、主视觉和官网的英文、数字标题。产品已内置 300 / 400 / 500 三个字重（SIL OFL 授权）。</p><div class="t-weights"><span style="font-weight:300">Light 300</span><span style="font-weight:400">Regular 400</span><span style="font-weight:500">Medium 500</span></div></div>
<div class="tcard"><div class="t-aa" style="font-family:${FONTS.ui.replaceAll('"', "'")};font-weight:600">登录即用</div><b>系统界面字体</b><p>中文和界面文字跟随系统：苹方（macOS）、微软雅黑（Windows）、Segoe UI。不额外打包中文字体，安装包更小。</p></div>
<div class="tcard"><div class="t-aa mono" style="font-family:${FONTS.mono.replaceAll('"', "'")}">&gt;_</div><b>等宽字体</b><p>命令、代码和日志：SF Mono、JetBrains Mono、Consolas。</p></div></div>
<table class="spec ts"><tr><th>样式</th><th>字体</th><th>字号 / 行高</th><th>字重</th><th>示例</th><th>用途</th></tr>${TYPE.map(t => `<tr><td>${t.name}</td><td>${{ brand: 'Montserrat', ui: '系统', mono: '等宽' }[t.family]}</td><td>${t.size} / ${t.line}</td><td>${t.weight}</td><td><span style="font-family:${FONTS[t.family].replaceAll('"', "'")};font-size:${Math.min(t.size, 28)}px;font-weight:${t.weight};letter-spacing:${t.tracking}">${t.family === 'mono' ? '> bob run' : t.family === 'brand' ? 'Bob Work' : '登录即用的桌面智能体'}</span></td><td>${t.use}</td></tr>`).join('')}</table>`))
pagesHtml.push(page('', '图形语言', `<h1>图形语言</h1><div class="gl-wrap">
<div><div class="mini-title">圆角（沿用产品界面）</div><div class="radii">${Object.entries(RADIUS).filter(([k]) => k !== 'pill').map(([k, v]) => `<div><i style="border-radius:${v}px"></i><span>${k} · ${v}</span></div>`).join('')}<div><i style="border-radius:999px;width:96px"></i><span>pill</span></div></div>
<div class="mini-title">间距 · 4px 基数</div><div class="spaces">${SPACE.map(s => `<div><i style="width:${s}px"></i><span>${s}</span></div>`).join('')}</div></div>
<div><div class="mini-title">线条图标 · 和简化版标志同一套规则</div><p class="small">24 格，线宽 1.75，圆头圆角，四周留 2–3 的空白。界面里已有的产品图标照常使用；营销页、文档和新功能插图按这套规则画。</p>
<div class="icons">${ICONS.map(([t, d]) => `<figure>${icon(d)}<figcaption>${t}</figcaption></figure>`).join('')}<figure><img src="${A('simplified', 'logo/svg/mark-black.svg')}" style="height:30px"><figcaption>标志</figcaption></figure></div>
<div class="mini-title">动效</div><div class="motion"><div class="blink"><img src="${A('standard', 'logo/svg/mark-color.svg')}"><span class="cur"></span></div><ul><li><b>光标闪烁</b>1.06 秒一个周期，亮暗各半，硬切，不做渐隐。只在「正在工作」时出现。</li><li><b>提示符进入</b>240ms，从左 1 单位滑入并淡入，缓动 cubic-bezier(0.4, 0, 0.2, 1)。</li><li><b>启动顺序</b>先出 B，再出「&gt;」，最后光标开始闪。总时长不超过 800ms。</li></ul></div></div></div>`))
pagesHtml.push(appIconPage('standard'), appIconPage('simplified'))
pagesHtml.push(page('soft', '站点图标与分享图', `<h1>站点图标与分享图</h1><div class="web-wrap">
<div class="web-left"><div class="tabbar">${['standard', 'simplified'].map(k => `<div class="tab"><img src="${A(k, 'web/favicon-32x32.png')}"><span>Bob Work｜登录即用的桌面智能体</span><i>×</i></div>`).join('')}</div>
<div class="devices">${['standard', 'simplified'].map(k => `<figure><img class="ios" src="${A(k, 'web/apple-touch-icon.png')}"><figcaption>iOS 主屏</figcaption></figure><figure><img class="mask" src="${A(k, 'web/maskable-icon-512x512.png')}"><figcaption>Android 自适应</figcaption></figure>`).join('')}</div>
<table class="spec"><tr><th>文件</th><th>用途</th></tr><tr><td>favicon.ico / favicon.svg</td><td>浏览器标签（16、32、48）</td></tr><tr><td>apple-touch-icon.png</td><td>iOS 主屏 180</td></tr><tr><td>android-chrome-*.png、maskable-icon-*.png</td><td>PWA 192 / 512</td></tr><tr><td>safari-pinned-tab.svg、mstile-150x150.png</td><td>Safari 固定标签、Windows 磁贴</td></tr><tr><td>site.webmanifest、head-snippet.html</td><td>直接拷进站点根目录和 &lt;head&gt;</td></tr></table></div>
<div class="web-right">${['standard', 'simplified'].map(k => `<figure><img src="${A(k, 'social/og-image-1200x630.png')}"><figcaption>${NAME[k]} · 分享图 1200×630</figcaption></figure>`).join('')}<p class="small">另有 GitHub 预览图 1280×640、X 头图 1500×500、公众号封面 900×383、主视觉 1920×1080 和 3840×2160。</p></div></div>`))
const TREE_AT = pagesHtml.length
pageNo += 1
pagesHtml.push('') // 物料清单在文件全部生成后填
pagesHtml.push(page('', '研发接入', `<h1>研发接入</h1><div class="code-wrap">
<div><div class="mini-title">站点 &lt;head&gt;</div><pre>${fs.readFileSync(path.join(ROOT, KITS.standard, 'web/head-snippet.html'), 'utf8').replaceAll('<', '&lt;').split('\n').slice(1, 9).join('\n')}</pre>
<div class="mini-title">桌面端图标</div><pre>把 dev/desktop-resources/ 里的文件覆盖到
harness/apps/desktop/resources/（文件名一致）。
macOS 打包用 app-icon/macos/AppIcon.icns，
Windows 用 app-icon/windows/app.ico。</pre>
<div class="mini-title">macOS 菜单栏（Electron）</div><pre>// 文件名以 Template 结尾，系统自动适配深浅色
const tray = new Tray(path.join(res, 'trayTemplate.png'))</pre></div>
<div><div class="mini-title">设计变量（CSS）</div><pre>@import './tokens.css';
.button-primary {
  background: var(--bw-brand);
  color: var(--bw-on-brand);
  border-radius: var(--bw-radius-pill);
}
a { color: var(--bw-link); }
:focus-visible { outline: 2px solid var(--bw-focus); }</pre>
<div class="mini-title">React 标志组件</div><pre>import { BobWorkMark } from './BobWorkMark'
// 24px 及以下自动换小尺寸版，颜色跟随 currentColor
&lt;BobWorkMark size={20} /&gt;
&lt;BobWorkMark size={48} cursorColor="#34C4FF" /&gt;</pre>
<div class="mini-title">Tailwind</div><pre>presets: [require('./tailwind.preset.cjs')]
// bg-bob-600  text-cursor-500  font-brand  rounded-bw-lg</pre></div></div>`))
pagesHtml.push(page('dark back', '', `<div class="glow"></div><div class="back-in"><img src="${A('standard', 'logo/svg/lockup-stacked-reverse.svg')}"><p>Bob Work 品牌视觉规范 v2.0</p><p class="small">文件由 shared/source 下的脚本生成，改动请改脚本后重新生成。</p></div>`))

const CSS = `${FONT_FACE('')}
@page{size:1600px 900px;margin:0}
*{box-sizing:border-box}html{background:#D9DDE3}
body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;color:${C.ink};-webkit-font-smoothing:antialiased;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.page{position:relative;width:1600px;height:900px;margin:32px auto;background:#fff;overflow:hidden;padding:80px 96px 96px;break-after:page;box-shadow:0 12px 40px rgba(15,17,21,.12)}
@media screen{.page{zoom:var(--z,1)}}
@media print{html{background:none}.page{margin:0;box-shadow:none}}
body.shot .page{display:none;margin:0;box-shadow:none;zoom:1}body.shot .page.on{display:block}
.page.dark{background:${C.page};color:#fff}.page.soft{background:#F5F6F8}
.kicker{font:500 13px/1 Montserrat,"PingFang SC";letter-spacing:.16em;color:${C.blue[600]};margin-bottom:18px}
.dark .kicker{color:${C.blue[400]}}
h1{font:600 40px/1.25 Montserrat,-apple-system,"PingFang SC";letter-spacing:-.01em;margin:0 0 14px}
h2{font:600 24px/1.3 Montserrat,-apple-system,"PingFang SC";margin:14px 0 8px}
.lead{font-size:17px;line-height:1.75;color:${C.neutral[700]};max-width:880px;margin:0 0 28px}
.small{font-size:13px;line-height:1.7;color:${C.neutral[700]};margin:0 0 14px}
.mini-title{font-weight:600;font-size:14px;margin:0 0 10px}
.foot{position:absolute;left:96px;right:96px;bottom:34px;display:flex;justify-content:space-between;font:500 12px/1 Montserrat,"PingFang SC";color:${C.neutral[500]};letter-spacing:.04em}
figure{margin:0}figcaption{font-size:13px;line-height:1.6;color:${C.neutral[700]};margin-top:10px}figcaption b{display:block;color:${C.ink};font-size:15px;margin-bottom:2px}
.dark figcaption{color:${C.neutral[400]}}
table.spec{border-collapse:collapse;font-size:14px;width:100%}
.spec td,.spec th{padding:9px 12px 9px 0;border-bottom:1px solid ${C.neutral[200]};text-align:left;vertical-align:top}
.spec th{font-weight:600;font-size:12px;color:${C.neutral[600]};letter-spacing:.04em}
.spec td:first-child{color:${C.neutral[700]};white-space:nowrap}
/* cover */
.glow{position:absolute;inset:0;background:radial-gradient(ellipse 60% 80% at 76% 44%,rgba(53,107,190,.55) 0%,rgba(32,74,126,.25) 40%,rgba(10,10,10,0) 72%)}
.cover-icon{position:absolute;right:150px;top:150px;width:520px}
.cover-icon2{position:absolute;right:110px;top:560px;width:150px;opacity:.95}
.cover-text{position:absolute;left:96px;bottom:150px}.cover-word{height:92px;display:block}
.cover-title{font-size:52px;font-weight:600;margin-top:34px;letter-spacing:.06em}.cover-meta{margin-top:16px;font:400 18px Montserrat,"PingFang SC";color:${C.neutral[400]}}
/* toc */
.toc-wrap{display:grid;grid-template-columns:420px 1fr;gap:80px;height:100%}
.toc{list-style:none;margin:6px 0 0;padding:0;font-size:16px;line-height:1.95}.toc span{display:inline-block;width:44px;font:500 14px Montserrat;color:${C.blue[600]}}
.kits{display:grid;grid-template-columns:1fr 1fr;gap:28px;align-content:start}
.kitcard{background:${C.neutral[50]};border-radius:20px;padding:32px;box-shadow:inset 0 0 0 1px ${C.neutral[200]}}.kitcard img{width:88px}
.kitcard p{font-size:15px;line-height:1.7;color:${C.neutral[700]};margin:0 0 12px}.kitcard ul{margin:0;padding-left:18px;font-size:14px;line-height:1.9}
.kit-lk{height:150px;border-radius:20px;display:flex;align-items:center;justify-content:center;box-shadow:inset 0 0 0 1px ${C.neutral[200]}}.kit-lk img{height:44px}
.note{grid-column:1/-1;font-size:15px;line-height:1.7;color:${C.neutral[700]};border-top:1px solid ${C.neutral[200]};padding-top:18px;margin:0}
/* idea */
.idea{display:grid;grid-template-columns:860px 1fr;gap:40px;align-items:center;height:640px}.idea-svg{width:860px}
.v12{display:flex;gap:28px;margin:4px 0 18px}.v12 svg{width:96px;height:108px}.v12 figcaption{text-align:center;font:500 13px Montserrat}
.changes{margin:0;padding-left:18px;font-size:14px;line-height:1.9;color:${C.neutral[700]}}
/* construction */
.cons-wrap{display:grid;grid-template-columns:660px 1fr;gap:72px;align-items:start}.cons{width:660px;height:660px;margin-top:-10px}
.micro-cons{display:flex;gap:24px;align-items:center;margin-top:28px}.cons-micro{width:176px;height:176px;flex:none}.micro-cons p{font-size:14px;line-height:1.7;color:${C.neutral[700]}}.micro-cons b{display:block;color:${C.ink}}
/* variants */
.var-grid{display:grid;grid-template-columns:repeat(4,250px);gap:24px}.var-box{height:250px;border-radius:16px;display:flex;align-items:center;justify-content:center}.var-box img{height:132px}
.micro-col{position:absolute;right:96px;top:250px;width:260px}.micro-row{display:flex;gap:22px;align-items:flex-end;margin:16px 0 22px}.micro-row div{display:flex;flex-direction:column;align-items:center;gap:8px;font:500 12px Montserrat;color:${C.neutral[600]}}
.pix img{width:160px;height:160px;image-rendering:pixelated;background:#fff;box-shadow:inset 0 0 0 1px ${C.neutral[200]};border-radius:8px}.pix span{display:block;font-size:12px;color:${C.neutral[600]};margin-top:8px}
/* lockups */
.ov{position:relative;margin:4px 0 34px}.ov img{width:100%;height:100%;display:block}
.ov .hl{position:absolute;left:-24px;right:-24px;height:0;border-top:1px dashed ${C.blue[500]}}.ov .hl.soft{border-color:${C.neutral[300]}}
.ov .gap{position:absolute;top:-12px;bottom:-12px;background:rgba(52,196,255,.18)}.ov .gap em{position:absolute;bottom:-26px;left:0;right:0;text-align:center;font:500 12px Montserrat;color:${C.blue[700]};font-style:normal}
.ov .cap,.ov .gh{position:absolute;font:500 12px Montserrat;color:${C.blue[700]};display:flex;align-items:center}.ov .cap{right:-62px;border-left:1px solid ${C.blue[500]};padding-left:6px}.ov .gh{left:-64px;top:0;border-right:1px solid ${C.neutral[400]};padding-right:6px}
.lk-grid{display:grid;grid-template-columns:repeat(3,1fr) 220px 220px;gap:20px}.lk{height:150px;border-radius:14px;display:flex;align-items:center;justify-content:center}.lk img{width:72%}
.lk-grid .tall .lk{height:150px}.lk-grid .tall .lk img{width:auto;height:110px}
/* clearspace */
.cs-row{display:flex;gap:48px;align-items:flex-start;margin-bottom:28px}.cs{position:relative}.cs-pad{outline:1.5px dashed ${C.blue[500]};background:repeating-linear-gradient(45deg,rgba(29,99,240,.06) 0 6px,transparent 6px 12px);display:inline-block}.cs-pad img{display:block;background:#fff}
.cs-c{position:absolute;left:0;top:-22px;text-align:center;font:500 12px Montserrat;color:${C.blue[700]};border-bottom:1px solid ${C.blue[500]}}
.spec.min{width:860px}.min-demo{position:absolute;right:96px;bottom:110px;display:flex;align-items:center;gap:14px;font:500 12px Montserrat;color:${C.neutral[600]};padding:18px 22px;border-radius:14px;box-shadow:inset 0 0 0 1px ${C.neutral[200]}}
/* misuse */
.mis{display:grid;grid-template-columns:repeat(4,1fr);gap:22px}.mis-box{position:relative;height:200px;border-radius:14px;background:${C.neutral[50]};display:flex;align-items:center;justify-content:center;overflow:hidden}.mis-box>img{width:62%}
.mis-row{display:flex;align-items:center;gap:14px}.mis figcaption{color:${C.error};font-weight:600}
.x{position:absolute;inset:0;background:linear-gradient(to top right,transparent calc(50% - 1.5px),rgba(236,19,19,.75) calc(50% - 1.5px),rgba(236,19,19,.75) calc(50% + 1.5px),transparent calc(50% + 1.5px))}
/* color */
.col-wrap{display:grid;grid-template-columns:1fr 400px;gap:48px}
.sw{border-radius:10px;padding:10px 12px;display:flex;flex-direction:column;justify-content:flex-end;height:64px;font-size:11px;line-height:1.35}.sw b{font-weight:600}.sw span{font-family:Montserrat;opacity:.85}
.sw.big{height:126px;font-size:14px;padding:14px 16px}
.sw-big{display:grid;grid-template-columns:2fr 1.2fr 1fr 1fr 1fr;gap:12px;margin-bottom:18px}
.scale-title{font-size:12px;font-weight:600;color:${C.neutral[600]};margin:10px 0 6px}.scale{display:flex;gap:6px}.scale .sw{flex:1;height:52px;padding:6px 8px;font-size:10px}
.grad{display:flex;gap:16px;align-items:center;margin-top:16px}.grad div{width:200px;height:44px;border-radius:10px;flex:none}.grad span{font-size:13px;line-height:1.6;color:${C.neutral[700]}}.grad b{color:${C.ink}}
.ct td i{display:inline-flex;width:34px;height:22px;border-radius:5px;margin-right:10px;align-items:center;justify-content:center;vertical-align:middle;box-shadow:inset 0 0 0 1px ${C.neutral[200]}}.ct em{font-style:normal;font:600 12px Montserrat}
.ct td{font-size:12.5px;padding:6px 8px 6px 0}.ct .ok{color:#15803D;font-weight:600}.ct .mid{color:#B45309;font-weight:600}.ct .bad{color:${C.error};font-weight:600}
/* type */
.type-wrap{display:grid;grid-template-columns:1.25fr 1fr 1fr;gap:24px;margin-bottom:24px}.tcard{border-radius:16px;background:${C.neutral[50]};padding:24px 26px;box-shadow:inset 0 0 0 1px ${C.neutral[200]}}
.t-aa{font-size:52px;line-height:1.1;margin-bottom:10px}.t-aa.mono{color:${C.blue[600]}}.tcard p{font-size:13px;line-height:1.7;color:${C.neutral[700]};margin:6px 0 0}.t-weights{display:flex;gap:18px;margin-top:10px;font:15px Montserrat}
.ts td{padding:5px 10px 5px 0;font-size:13px}.ts td:nth-child(5){white-space:nowrap}
/* graphic */
.gl-wrap{display:grid;grid-template-columns:1fr 1fr;gap:64px}.radii{display:flex;gap:16px;align-items:flex-end;margin-bottom:30px;flex-wrap:wrap}.radii div{display:flex;flex-direction:column;gap:8px;font:500 11px Montserrat;color:${C.neutral[600]}}.radii i{display:block;width:72px;height:72px;background:${C.blue[50]};box-shadow:inset 0 0 0 1.5px ${C.blue[300]}}
.spaces{display:flex;flex-direction:column;gap:5px}.spaces div{display:flex;align-items:center;gap:12px;font:500 11px Montserrat;color:${C.neutral[600]}}.spaces i{display:block;height:10px;background:${C.blue[600]};border-radius:2px}
.icons{display:flex;gap:16px;margin:6px 0 26px;flex-wrap:wrap}.icons figure{width:84px;height:92px;border-radius:14px;background:${C.neutral[50]};box-shadow:inset 0 0 0 1px ${C.neutral[200]};display:flex;flex-direction:column;align-items:center;justify-content:center}.icons svg{width:30px;height:30px;color:${C.ink}}.icons figcaption{font-size:11px;margin-top:8px}
.motion{display:flex;gap:24px;align-items:flex-start}.motion ul{margin:0;padding-left:18px;font-size:13px;line-height:1.75;color:${C.neutral[700]}}.motion b{color:${C.ink};margin-right:6px}
.blink{position:relative;width:120px;height:140px;flex:none;border-radius:14px;background:${C.neutral[50]};display:flex;align-items:center;justify-content:center;box-shadow:inset 0 0 0 1px ${C.neutral[200]}}.blink img{height:96px}
.cur{position:absolute;width:40.5px;height:13.9px;left:40px;top:86px;background:${C.cyan[500]};border-radius:3px;animation:bl 1.06s steps(1,end) infinite}
@keyframes bl{0%{opacity:1}50%{opacity:0}}@media print{.cur{animation:none}}
/* app icon */
.ai-row{display:flex;gap:40px;align-items:flex-end;margin-bottom:26px}.ai-row figcaption{text-align:center}
.ai-bottom{display:grid;grid-template-columns:auto 1fr;gap:56px;align-items:end}.ladder{display:flex;gap:22px;align-items:flex-end}.ladder div{display:flex;flex-direction:column;align-items:center;gap:6px;font:500 11px Montserrat;color:${C.neutral[600]}}
.soft .spec{background:transparent}.page .spec{max-width:1100px}
/* web */
.web-wrap{display:grid;grid-template-columns:620px 1fr;gap:56px}
.tabbar{display:flex;flex-direction:column;gap:10px;margin-bottom:22px}.tab{display:flex;align-items:center;gap:10px;background:#fff;border-radius:12px 12px 0 0;padding:10px 14px;width:400px;font-size:13px;box-shadow:0 1px 0 ${C.neutral[200]},inset 0 0 0 1px ${C.neutral[200]}}.tab img{width:16px;height:16px}.tab span{flex:1}.tab i{font-style:normal;color:${C.neutral[500]}}
.devices{display:flex;gap:26px;margin-bottom:20px}.devices img{width:96px;height:96px;display:block}.devices .ios{border-radius:22px}.devices .mask{border-radius:50%}.devices figcaption{font-size:11px}
.web-right{display:flex;flex-direction:column;gap:16px}.web-right img{width:460px;border-radius:12px;display:block;box-shadow:0 4px 18px rgba(15,17,21,.12)}.web-right figcaption{margin-top:6px}
/* tree */
.tree-wrap{display:grid;grid-template-columns:1fr 1fr 1fr;gap:36px;font:12.5px/1.75 ui-monospace,"SF Mono",Menlo,monospace}.tree-wrap pre{margin:0;white-space:pre}.tree-wrap b{font-family:-apple-system,"PingFang SC";font-size:14px;display:block;margin-bottom:6px}
/* code */
.code-wrap{display:grid;grid-template-columns:1fr 1fr;gap:40px}.code-wrap pre{background:${C.neutral[1000]};color:#E6EBF2;border-radius:12px;padding:14px 18px;font:12.5px/1.65 ui-monospace,"SF Mono",Menlo,monospace;margin:0 0 18px;white-space:pre-wrap}
/* back */
.back-in{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;text-align:center}.back-in img{height:260px;margin-bottom:36px}.back-in p{margin:0;font-size:16px;color:${C.neutral[300]}}.back-in .small{color:${C.neutral[500]}}
`
const SCRIPT = `<script>
const fit=()=>document.documentElement.style.setProperty('--z',Math.min(1,(innerWidth-48)/1600));fit();addEventListener('resize',fit);
const m=/^#shot-p(\\d+)$/.exec(location.hash);if(m){document.body.classList.add('shot');document.getElementById('p'+m[1]).classList.add('on')}
</script>`

function treeOf(dir, depth = 0, maxDepth = 2) {
  const entries = fs.readdirSync(dir, { withFileTypes: true }).filter(e => !e.name.startsWith('.')).sort((a, b) => a.name.localeCompare(b.name))
  let s = ''
  for (const e of entries) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) {
      const n = fs.readdirSync(p, { recursive: true }).filter(x => !fs.statSync(path.join(p, x)).isDirectory()).length
      s += `${'  '.repeat(depth)}${e.name}/  <span style="color:${C.neutral[500]}">${n}</span>\n`
      if (depth + 1 < maxDepth) s += treeOf(p, depth + 1, maxDepth)
    } else if (depth === 0) s += `${'  '.repeat(depth)}${e.name}\n`
  }
  return s
}
function renderGuide() {
  pageNo = TREE_AT
  pagesHtml[TREE_AT] = page('', '物料清单', `<h1>物料清单</h1><p class="lead">两套方案的文件夹结构完全一样，数字是文件数。SVG 是母版，PNG、ICO、ICNS、PDF 都由脚本从 SVG 导出。</p><div class="tree-wrap">
<div><b>01-standard 标准版</b><pre>${treeOf(path.join(ROOT, KITS.standard))}</pre></div><div><b>02-simplified 简化版</b><pre>${treeOf(path.join(ROOT, KITS.simplified))}</pre></div>
<div><b>各文件夹放什么</b><pre style="font-family:-apple-system,'PingFang SC';font-size:13px;line-height:1.9;white-space:pre-wrap">logo/       标志、字标、组合（SVG、PNG、PDF）
app-icon/   macOS、Windows、Linux 应用图标
tray/       菜单栏和托盘图标
web/        站点图标、manifest、&lt;head&gt; 片段
social/     分享图、头像、头图、公众号封面
hires/      4096px 高清图、4K 主视觉
thumbs/     缩略图（带底色的小预览）
dev/        设计变量、Tailwind、React 组件、
            桌面端 resources 替换包
shared/     字体（含授权）和生成脚本</pre></div></div>`)
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Bob Work 品牌视觉规范 v2.0</title><link rel="icon" href="${A('standard', 'web/favicon.svg')}"><style>${CSS}</style></head><body>${pagesHtml.join('\n')}${SCRIPT}</body></html>\n`
}
const guideFile = path.join(ROOT, 'Bob-Work-品牌视觉规范.html')
write(guideFile, renderGuide())
for (let i = 1; i <= TOTAL; i++) shot(pathToFileURL(guideFile).href + `#shot-p${i}`, 1600, 900, path.join(ROOT, `guidelines/pages/page-${String(i).padStart(2, '0')}.png`))
printPdf(pathToFileURL(guideFile).href, path.join(ROOT, 'guidelines/Bob-Work-品牌视觉规范.pdf'))
// 总览缩略图：20 页拼成一张
{
  const sharp = (await import('./brand.mjs')).dep('sharp')
  const comps = []
  for (let i = 0; i < TOTAL; i++) {
    const buf = await sharp(path.join(ROOT, `guidelines/pages/page-${String(i + 1).padStart(2, '0')}.png`)).resize(480, 270).toBuffer()
    comps.push({ input: buf, left: 24 + (i % 4) * 504, top: 24 + Math.floor(i / 4) * 294 })
  }
  await sharp({ create: { width: 24 + 4 * 504, height: 24 + 5 * 294, channels: 4, background: '#D9DDE3' } }).composite(comps).png().toFile(path.join(ROOT, 'overview.png'))
}
fs.rmSync(RENDER, { recursive: true, force: true })
fs.rmSync(TMP, { recursive: true, force: true })
console.log('pages done')
