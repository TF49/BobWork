<div align="center">

<img src="./harness/apps/desktop/renderer/assets/bob-work-logo.svg" width="88" height="88" alt="Bob Work">

<h1>Bob Work</h1>

<p><strong>一个连接 Bob API、能在本地项目里读代码、写文件与编排图像的桌面智能体。</strong></p>

<p>
  <a href="./harness/apps/desktop/package.json"><img src="https://img.shields.io/badge/desktop-v0.0.5-2563eb?style=flat-square" alt="Desktop v0.0.5"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-3d8154?style=flat-square" alt="MIT license"></a>
</p>

<p>
  当前版本：<strong><!--ver-->v0.0.5<!--/ver--></strong>（<!--date-->2026-12-12<!--/date-->） ·
  <a href="./docs/releases/">更新日志</a> ·
  <a href="https://github.com/TF49/BobWork/releases">GitHub Releases</a>
</p>

</div>

## 仓库结构

- [`harness/`](./harness)：核心项目（Bob Work Electron 桌面端、Web 前端与本地运行时）。
- [`website/`](./website)：Bob Work 项目首页静态站点源码。
- [`design/`](./design)：Bob Work 品牌视觉识别与图标物料包。
- [`docs/releases/`](./docs/releases)：版本更新日志。
- [`.github/workflows/ci.yml`](./.github/workflows/ci.yml)：推送或 PR 至 `main` 时自动执行打包回归、工作流契约校验与桌面端构建/更新单元测试。
- [`.github/workflows/release.yml`](./.github/workflows/release.yml) & [`.github/workflows/update-release.yml`](./.github/workflows/update-release.yml)：推送 `package.json` 版本变更至 `main`（或推送 `v*.*.*` 标签）自动触发 Windows x64、macOS Apple Silicon (ARM64) 与 macOS Intel (x64) 三端构建并发布 GitHub Release。

GitHub Release 包含 Windows x64 安装包（`BobWork-<版本>-windows-x64.exe`）和免安装 ZIP（`BobWork-<版本>-windows-x64-standalone.zip`）、macOS ARM64/Intel DMG（`BobWork-<版本>-macos-arm64.dmg` / `BobWork-<版本>-macos-x64.dmg`）、自动更新清单 `latest.json` 以及 `SHA256SUMS.txt`。将 Windows ZIP 完整解压后，运行其中的 `Bob Work.exe`；已安装的客户端支持通过内置「检查更新」自动拉取最新版并校验安装。

## 近期更新

| 版本 | 日期 | 重点 |
| --- | --- | --- |
| [v0.0.5](./docs/releases/v0.0.5.md) | 2026-12-12 | 🔄 打通桌面端 GitHub 自动更新与国内镜像容灾，上线全套 CI/CD 与 Win + Mac (ARM64/Intel) 三端自动发版流水线 |
| [v0.0.4](./docs/releases/v0.0.4.md) | 2026-12-12 | 🎬 抖音内容监控与视频库、🧩 组件级技能安装与回滚、✍️ 文案写作技能、🌐 内置站点浏览器 |
| [v0.0.1](./docs/releases/v0.0.1.md) | 2026-12-10 | 切换为纯正 Harness Electron 桌面端，全面更名 Bob Work，新增 Win + Mac 双端自动发版流水线 |

## 常用开发与发版命令

在仓库根目录直接执行：

```powershell
# 1. 升级版本号（自动递增，或传入指定版本号如 pnpm run bump 0.2.5）
pnpm run bump

# 2. 本地打包 Windows x64 安装包（输出到 release/v<版本>/）
pnpm run build

# 3. 运行本地 CI/发版门禁检查后提交并推送至 main，触发 GitHub Actions 自动三端发版
pnpm run release
```

如需在 `harness/` 目录手动执行底层构建，需使用 Node.js `^24.22.3 || >=26.13.1` 与 pnpm `11.28.5`：

```powershell
cd harness
pnpm install --frozen-lockfile
pnpm --filter @deepseek-ai/dsh-desktop run package:win:x64:unsigned
```
