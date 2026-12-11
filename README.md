<div align="center">

<img src="./harness/apps/desktop/renderer/assets/bob-work-logo.svg" width="88" height="88" alt="Bob Work">

<h1>Bob Work</h1>

<p><strong>一个连接 Bob API、能在本地项目里读代码、写文件与编排图像的桌面智能体。</strong></p>

<p>
  <a href="./harness/apps/desktop/package.json"><img src="https://img.shields.io/badge/desktop-v0.0.2-2563eb?style=flat-square" alt="Desktop v0.0.2"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-3d8154?style=flat-square" alt="MIT license"></a>
</p>

<p>
  当前版本：<strong><!--ver-->v0.0.2<!--/ver--></strong>（<!--date-->2026-12-11<!--/date-->） ·
  <a href="./docs/releases/">更新日志</a> ·
  <a href="https://github.com/TF49/BobWork/releases">GitHub Releases</a>
</p>

</div>

## 仓库结构

- [`harness/`](./harness)：核心项目（Bob Work Electron 桌面端、Web 前端与本地运行时）。
- [`website/`](./website)：Bob Work 项目首页静态站点源码。
- [`design/`](./design)：Bob Work 品牌视觉识别与图标物料包。
- [`docs/releases/`](./docs/releases)：版本更新日志。
- [`.github/workflows/desktop-release.yml`](./.github/workflows/desktop-release.yml)：Windows x64 与 macOS Intel 桌面端自动构建与发布工作流。

GitHub Release 包含 Windows x64 安装 EXE 和独立运行 ZIP、macOS Intel DMG，以及 `SHA256SUMS.txt`。将 Windows ZIP 完整解压后，运行其中的 `Bob Work.exe`。

M 系列 Mac 的原生 ARM64 DMG 由 [Apple Silicon 工作流](./.github/workflows/desktop-macos.yml) 独立打包。推送版本标签会启动构建，也可从 Actions 手动运行。构建完成后可在该运行的 Artifacts 下载 DMG。工作流默认使用 `macos-26`，也可通过仓库变量 `BOBWORK_MAC_ARM64_RUNNER` 指定可用的 Apple Silicon runner。

## 近期更新

| 版本 | 日期 | 重点 |
| --- | --- | --- |
| [v0.0.1](./docs/releases/v0.0.1.md) | 2026-12-10 | 切换为纯正 Harness Electron 桌面端，全面更名 Bob Work，新增 Win + Mac 双端自动发版流水线 |

## 常用开发与发版命令

在仓库根目录直接执行：

```powershell
# 1. 升级版本号（自动递增，或传入指定版本号如 pnpm run bump 0.2.5）
pnpm run bump

# 2. 本地打包 Windows x64 安装包（输出到 release/desktop-win-x64/）
pnpm run build

# 3. 一键提交、打 tag（v<版本>）并推送 GitHub 自动构建发布
pnpm run release
```

如需在 `harness/` 目录手动执行底层构建，需使用 Node.js `^24.22.3 || >=26.13.1` 与 pnpm `11.28.5`：

```powershell
cd harness
pnpm install --frozen-lockfile
pnpm --filter @deepseek-ai/dsh-desktop run package:win:x64:unsigned
```
