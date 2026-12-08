# Bob Work 图标与品牌视觉物料

两套方案保留原应用图标的 B、右箭头和光标。每套均可独立交给设计、研发或品牌发布同事。

[下载完整视觉物料 ZIP](./downloads/Bob-Work-完整品牌物料.zip?raw=1) · [仅下载实心版](./downloads/Bob-Work-Solid-Brand-Kit.zip?raw=1) · [仅下载线条版](./downloads/Bob-Work-Line-Brand-Kit.zip?raw=1)

![实心版与简化线条版视觉对照](./guide/Bob-Work-双方案总览.png)

| 方案 | 视觉特征 | 从这里开始 |
| --- | --- | --- |
| 实心版 / Solid | 钴蓝色块、镂空箭头、青色光标。桌面与品牌入口辨识度高。 | [实心版物料索引](./01-solid/README.md) |
| 简化线条版 / Line | 墨蓝轮廓、开放箭头、钴蓝短横。适合浅色界面和轻量版式。 | [简化线条版物料索引](./02-line/README.md) |

[双方案总览 PNG](./guide/Bob-Work-双方案总览.png) · [合订视觉识别手册 PDF](./guide/Bob-Work-视觉识别手册.pdf)

每套依用途分为标志、字标、图标、高清与缩略图、网站与系统资源、发布物料和设计规范。各自的 assets.csv 提供尺寸与文件校验值。

## 让 AI 使用这套物料

支持 `SKILL.md` 的 AI 工具可安装 `skills/bob-work-brand` 整个目录。Skill 根据使用场景选择现成文件，从本仓库下载，并按物料清单核对 SHA-256。[查看 Skill](./skills/bob-work-brand/SKILL.md) · [下载 Skill ZIP](./downloads/bob-work-brand-skill.zip?raw=1)

在 Codex 中可以这样调用：

> 使用 $bob-work-brand，为网站接入线条版 favicon、Apple Touch Icon 和 PWA 图标。沿用站点已有的 manifest 和路径，并验证页面引用。
