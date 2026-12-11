# Bob Work 品牌视觉方案 v2.0

先看这三个文件：

- `Bob-Work-品牌视觉规范.html`：完整规范，共 20 页，用浏览器打开
- `guidelines/Bob-Work-品牌视觉规范.pdf`：同一份规范的 PDF，可以直接发给别人；每一页的图片在 `guidelines/pages/`
- `overview.png`：20 页的总览缩略图

## 两套方案

| | 标准版 `01-standard` | 简化版 `02-simplified` |
|---|---|---|
| 标志 | 实心 B，上面的空心是提示符「>」，下面的空心是光标「_」 | 同一个 B 的线条画法，线宽 1.75 |
| 颜色 | 渐变瓷砖，白色 B，青色光标 | 只用纯色（Bob 蓝、黑、白），不用渐变和投影 |
| 用在 | 应用图标、官网、下载页、应用商店、发布会、分享图 | 产品界面内、文档、合作方联合标识、单色印刷、周边、很小的尺寸 |

同一个画面只用其中一套。拿不准时用标准版。

两套的文件夹结构完全一样，各有 224 个文件：

| 文件夹 | 内容 |
|---|---|
| `logo/` | 标志、16 格小尺寸版、字标、横版组合、带图标的横版组合、竖版组合。每种都有彩色、反白、纯黑、纯白四版，格式包括 SVG、PNG，另有一份矢量 PDF |
| `app-icon/` | macOS 的 `AppIcon.icns` 和 `AppIcon.iconset`；Windows 的 `app.ico`（16–256）；Linux 和通用的 PNG（16–1024）；黑白版；SVG 母版；PDF |
| `tray/` | macOS 菜单栏模板图（`trayTemplate.png` 和 @2x、@3x）、Windows 托盘图标 `tray.ico` |
| `web/` | `favicon.ico`、`favicon.svg`、16 到 96 的 PNG、`apple-touch-icon`、Android 图标和自适应图标、Safari 固定标签图标、Windows 磁贴图标、`site.webmanifest`、`browserconfig.xml`、分享图，以及可以直接粘贴的 `head-snippet.html` |
| `social/` | 分享图 1200×630、GitHub 预览 1280×640、X 头图 1500×500、公众号封面 900×383、主视觉 1920×1080，以及方形和圆形头像（400、1024） |
| `hires/` | 高清图：4096px 的应用图标、标志、横版和竖版组合、字标，3840×2160 的主视觉 |
| `thumbs/` | 缩略图：64/128/256 的应用图标，以及标志和组合放在浅色底、深色底上的小预览 |
| `dev/` | `tokens.css`、`tokens.json`、Tailwind 预设、React 组件 `BobWorkMark.tsx`、桌面端替换包 `desktop-resources/` |

`shared/fonts/` 里是 Montserrat 字体（SIL OFL 授权，授权文件在同一目录）。`shared/source/` 里是生成全部文件的脚本。

## 常见用法

- **官网**：把 `web/` 里的文件放到站点根目录，再把 `web/head-snippet.html` 的内容放进 `<head>`。
- **桌面端换图标**：把 `dev/desktop-resources/` 里的文件覆盖到 `harness/apps/desktop/resources/`，文件名都对得上。macOS 打包用 `app-icon/macos/AppIcon.icns`，Windows 用 `app-icon/windows/app.ico`。
- **产品界面里的标志**：用 `dev/react/BobWorkMark.tsx`。24px 及以下会自动换成小尺寸版。标准版的这个组件可以直接替换 `harness/packages/client/ui-primitives/src/client/BobWorkMark.tsx` 里的路径。
- **印刷，或者发给设计供应商**：用 `logo/pdf/` 里的矢量 PDF，或者 `logo/svg/`。
- **发布会和社交媒体**：用 `social/` 和 `hires/`。

## 重新生成

改颜色、形状或文案，都要改 `shared/source/` 里的脚本，再在仓库根目录运行下面两条命令：

```bash
.tooling/node/bin/node design/bob-work-identity/shared/source/build.mjs
```

```bash
.tooling/node/bin/node design/bob-work-identity/shared/source/build-pages.mjs
```

需要满足三个条件：

- `harness` 里已经执行过 `pnpm install`，脚本要用其中的 sharp 和 fontkit。
- macOS 自带的 `iconutil`。
- 本机装有 Google Chrome，用来渲染规范页、分享图和 PDF。

## 还没有做的

- 产品里现有的图标没有替换：`harness/apps/desktop/resources/` 和 `BobWorkMark.tsx` 都还是 1.0 版。
- 这套方案还没有经过设计师审核。harness 的规则要求新图形落地前先经过设计师批准。
