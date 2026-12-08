---
name: bob-work-brand
description: Retrieve and apply Bob Work brand assets from GitHub when a design, website, desktop or mobile app, publication, or print job calls for the Bob Work logo, icons, colors, or branded artwork. 适用于 Bob Work 品牌物料、站点图标、高清标志和发布素材。
---

# Bob Work 品牌物料

从用户指定的方案取材。未指定时，品牌入口和应用启动图标优先用实心版；使用细线图形的浅色界面优先用线条版。同一份设计沿用所选方案的颜色、字标和辅助图形。[在线物料库](https://github.com/d100000/BobWork/tree/main/design/brand-kit)

## 找到并下载原件

从本技能目录运行以下 Python 3 命令。脚本只用标准库。先按用途搜索实际文件名，再按清单路径取文件或整个子目录。

    python3 scripts/fetch_assets.py --kit solid --list marks/
    python3 scripts/fetch_assets.py --kit solid marks/mark-white.svg --out ./brand/reverse.svg
    python3 scripts/fetch_assets.py --kit line platforms/web --out ./brand/line-web

单次调用将 Git 引用解析为一个提交，从该提交取清单和原件，核对字节数与 SHA-256。多次取材时，从首次输出复制完整提交 SHA，在后续命令使用同一个 `--ref SHA`。下载一个文件时给出目标文件名，下载一组文件时给出新的专用目录；目录中的相对引用会保留。

无法运行脚本时，可读取所选方案的清单，按相同提交的原始文件地址获取素材。原始地址格式为 `https://raw.githubusercontent.com/d100000/BobWork/<commit>/design/brand-kit/<kit>/<path>`，其中 kit 为 `01-solid` 或 `02-line`，路径按 URL 编码。对照清单中的字节数与 SHA-256。[实心版清单](https://raw.githubusercontent.com/d100000/BobWork/main/design/brand-kit/01-solid/assets.csv) · [线条版清单](https://raw.githubusercontent.com/d100000/BobWork/main/design/brand-kit/02-line/assets.csv)

## 按交付用途选材

| 用途 | 选用与应用 |
| --- | --- |
| 标志或产品名称 | 独立图形选 `marks/`，带名称选已转曲的 `lockups/`。浅色底用 primary，深色底用 white，单黑印刷用 black。保持宽高比，四周留出至少四分之一 B 的可见高度。 |
| 高清图、头像、缩略图 | `exports/hd/` 提供长边 4096 px 的透明标志和最高 2048 px 的方形头像。`exports/thumbnails/mark-*` 有透明底，`avatar-*` 有实色底。16–24 px 的实心版、16–32 px 的线条版选对应尺寸的微型稿。 |
| 网站与 PWA | 下载 `platforms/web`，按其中的 head.html 引用文件并保持清单和图标的相对位置。已有 PWA 只合并所需图标与颜色。在真实页面检查标签页、图标 URL 和 manifest 内资源。 |
| 桌面与移动端 | 搜索 `platforms/desktop/` 取得 Windows ICO 或 macOS ICNS。iOS 和 Android 分别取 `platforms/ios` 或 `platforms/android` 整个目录，依同套 platforms/README.md 接入。 |
| 配色与字体 | 取 `system` 目录，一起引入 brand.css 和相邻 fonts/ 内的字体与许可。 |
| 品牌发布与印刷 | 在 `applications/` 选择 1200 × 630 分享卡、1080 × 1080 方图、1500 × 500 横幅或 90 × 54 mm 单黑 print-card.pdf。发布图用 PNG 可固定排版，用 SVG 可编辑；配文和替代文字见 press-copy.md。 |

按用户请求把选中的原件应用到交付物或项目入口，并在目标尺寸和实际背景上检查。交接时给出使用的方案、文件路径和来源提交。两套方案的完整规范见[视觉识别手册](https://github.com/d100000/BobWork/blob/main/design/brand-kit/guide/Bob-Work-%E8%A7%86%E8%A7%89%E8%AF%86%E5%88%AB%E6%89%8B%E5%86%8C.pdf)。
