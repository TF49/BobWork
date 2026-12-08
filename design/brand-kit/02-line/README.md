# Bob Work · 简化线条版

墨蓝圆端描边构成 B 的轮廓和开放箭头，钴蓝短横保留光标含义。浅色工作区与纸白发布版式共享这组笔画。

[打开本套视觉识别手册](./guide/Bob-Work-Line-视觉识别手册.pdf) · [研发接入](./platforms/README.md) · [发布文案与替代文字](./applications/press-copy.md) · [文件清单](./assets.csv)

## 按用途取用

| 要做的事 | 取用文件 | 规格与用法 |
| --- | --- | --- |
| 在设计稿中置入 logo | [主标 SVG](./marks/mark-primary.svg)、[黑色](./marks/mark-black.svg)、[白色](./marks/mark-white.svg) | 透明画板。白色版放在深色背景。 |
| 在页眉中同时展示名称和标志 | [横向组合 SVG](./lockups/lockup-primary.svg) | 字标已转为路径，文件中的图文间距固定。目录内含纯黑、反白与对应 PNG。 |
| 制作高清发布图 | [高清图目录](./exports/hd/) | 三种颜色的独立标志为 3511 × 4096 px，横排为 4096 × 811 px。均为透明 PNG。 |
| 更新头像或列表缩略图 | [头像矢量母版](./applications/avatar.svg)、[缩略图](./exports/thumbnails/) | avatar 文件为实底方图，mark 文件为透明方图。两类各含 16、24、32、48、64、96、128、256 px。高清头像另有 512、1024、2048 px。 |
| 为网站设置 favicon 与触屏图标 | [网站文件夹](./platforms/web/) · [HTML 示例](./platforms/web/head.html) | 包含 SVG、ICO、PNG、Apple Touch Icon，以及 PWA 通用和可裁切图标。 |
| 导入 Windows、macOS、iOS、Android | [平台接入说明](./platforms/README.md) | 包含 ICO、ICNS、Xcode AppIcon 图标目录、Android 自适应前景和主题单色资源。 |
| 发布链接、方形封面和横幅 | [发布资料](./applications/press-copy.md) | 分享卡 1200 × 630 px、方图 1080 × 1080 px、横幅 1500 × 500 px。每项均有 SVG 和 PNG。 |
| 展示产品工作流程 | [桌面工作区概念图](./applications/desktop-workspace.png) | 1440 × 900 px，演示从会议记录生成交接文件。可编辑 SVG 在同一目录。 |
| 印制单面品牌卡 | [印刷 PDF](./applications/print-card.pdf) · [SVG 原稿](./applications/print-card.svg) | 成品 90 × 54 mm，白底，CMYK 单黑矢量 PDF，按 100% 尺寸输出。 |
| 将颜色和字体接入前端 | [品牌 CSS](./system/brand.css) | 颜色、字体、字号与间距变量。网页字体和相应许可位于 system/fonts/。 |

## 标志使用

独立展示建议 B 高至少 48 px。横排组合在常规版面建议宽 288 px，紧凑页头可用 160 px。方形图标与透明缩略图在 16–32 px 使用加粗的微型稿，40 px 起方形图标使用标准稿。 图形或组合四周至少留出四分之一字母 B 的高度。画板自带的透明边距可以计入这段留白。深色背景使用反白版。

数字资产以 sRGB 色值绘制。白色文字与钴蓝底的对比度约为 5.97∶1，墨蓝与白色约为 17.27∶1。印刷交接以单黑 PDF 原稿和实际承印纸张打样。

## 文件说明

assets.csv 按相对路径列出交付文件、规格、字节数和 SHA-256 校验值，清单自身除外。品牌标志、字标和纸卡文字保留矢量路径。带中文的发布 SVG 保留可编辑文字，配套 PNG 固定该版式的显示效果。

两套方案均使用现有项目名称 **Bob Work**。桌面工作区是产品视觉概念稿。纸面效果图由内置图像生成工具根据本套单黑标志制作，实际印刷使用上表中的矢量 PDF。平台资源经过格式、尺寸和清单引用检查，正式集成时由项目构建和设备预览确认最终表现。

<details>
<summary>纸品效果图生成提示词</summary>

Create a photorealistic premium 3:2 landscape stationery application photograph for the minimalist Line edition of Bob Work. Supplied image is the exact monoline symbol to be printed, preserving the outside contour, open chevron, horizontal cursor, even round-ended line weight, and relative positions. One little stack of off-white cotton stationery cards, in landscape orientation, sits diagonally on smooth light cool-gray paper with soft morning side light entering from the top left. A narrow edge of cobalt blue card stock beneath the top four ivory sheets provides the only accent. Camera looks at the entire stack from slightly above at an oblique angle. On the top card the exact supplied outlined B is printed in a single dark ink, centered at a natural stationery scale, with generous margins on all sides. Both the interior and exterior of the outlined B remain paper white, only the strokes are ink. Fine paper fibres, clean edges, a natural contact shadow. No text, words, watermarks, other objects, background patterns, extra marks or solid-filled logos. This image demonstrates a delicate printed brand mark on a real material.

</details>
