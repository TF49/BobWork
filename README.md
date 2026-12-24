<p align="center">
  <img src="./harness/apps/desktop/renderer/assets/bob-work-logo.svg" alt="Bob Work logo" width="112" height="112" />
</p>

<h1 align="center">Bob Work — 登录即用的桌面智能体</h1>

<p align="center">
  连接 Bob API · 在本地项目里读代码、写文件、编排图像、管理记忆与定时任务 · Windows / macOS
</p>

<p align="center">
  <a href="https://github.com/TF49/BobWork/releases/latest"><img src="https://img.shields.io/github/v/release/TF49/BobWork?style=flat-square&label=release" alt="Bob Work latest release"></a>
  <a href="https://github.com/TF49/BobWork/releases"><img src="https://img.shields.io/github/downloads/TF49/BobWork/total?style=flat-square&label=downloads" alt="Bob Work GitHub downloads"></a>
  <a href="./harness/apps/desktop/package.json"><img src="https://img.shields.io/badge/desktop-v0.0.5-2563eb?style=flat-square" alt="Desktop v0.0.5"></a>
  <img src="https://img.shields.io/badge/Electron-44-47848F?style=flat-square&logo=electron&logoColor=white" alt="Built with Electron">
  <img src="https://img.shields.io/badge/Windows-10%20%2F%2011-0078D4?style=flat-square&logo=windows11&logoColor=white" alt="Windows 10 and Windows 11">
  <img src="https://img.shields.io/badge/macOS-ARM64%20%7C%20Intel-000000?style=flat-square&logo=apple&logoColor=white" alt="macOS Apple Silicon and Intel">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-22c55e?style=flat-square" alt="MIT license"></a>
</p>

<p align="center">
  <a href="https://bob-api.com">🌐 Bob API 官网</a> ·
  <a href="https://github.com/TF49/BobWork/releases/latest">📥 下载最新版</a> ·
  <a href="./skills-library/README.md">🧩 技能库</a> ·
  <a href="./docs/releases/">📋 更新日志</a> ·
  <a href="https://github.com/TF49/BobWork/issues">🐞 问题反馈</a>
</p>

**Bob Work 是 Bob API 的官方桌面智能体，基于开源的 DeepSeek Harness（Electron 桌面端）构建。** 登录 Bob API 账号即可直接调用账号下的模型，无需手动配置 API 地址与 Key；它能够在本地工作区中理解代码与文档、修改文件并支持回合级快照还原、批量生成与修改成套图像、按项目沉淀长期记忆、执行定时任务并推送到 IM 群机器人，同时提供完整的用量统计、成本上限保护与可扩展的签名技能生态。

- **当前版本**：<!--ver-->v0.0.5<!--/ver-->（<!--date-->2026-12-12<!--/date-->）
- **支持平台**：Windows 10 / 11 x64（安装版与免安装版）；macOS Apple Silicon（ARM64）与 Intel（x64）分别构建
- **许可与费用**：MIT 开源，桌面客户端免费；模型调用按 Bob API 账号用量计费
- **技术栈**：Electron 44、React 19、TypeScript、Vite、Node.js 24+、Cordis 插件体系
- **源码仓库**：[github.com/TF49/BobWork](https://github.com/TF49/BobWork) · **服务平台**：[bob-api.com](https://bob-api.com)

<p align="center">
  <img src="./website/assets/task-result-full.webp" alt="Bob Work 桌面端工作区：在本地对话中直接生成并保存水彩插画，底部展示模型、用量与耗时" width="1040" />
</p>

<p align="center"><sub>Bob Work 桌面工作台：对话式任务执行、生图编排与工作区交付</sub></p>

## 目录

- [适用场景](#适用场景)
- [核心能力一览](#核心能力一览)
- [下载与安装](#下载与安装)
- [快速开始](#快速开始)
- [核心功能详解](#核心功能详解)
- [安全与数据隔离](#安全与数据隔离)
- [技能生态](#技能生态)
- [近期更新](#近期更新)
- [常见问题](#常见问题)
- [本地开发与发版](#本地开发与发版)
- [仓库结构、文档与许可](#仓库结构文档与许可)

## 适用场景

- 💼 **日常办公与交付**：整理资料、分析表格、撰写 Word / PDF 文档、做内容拆解与文案润色，完成后自动对照需求逐项验收。
- 💻 **本地项目与代码开发**：打开本地仓库即可读代码、改文件、跑命令与测试，每一轮改动均保留快照，随时一键恢复。
- 🎨 **视觉创作与生图编排**：一句话生成成套海报或风格一致的系列图，先定基准图再并行生成，并支持按参考图连续修改。
- 🧠 **长期协作与项目记忆**：偏好、约定与关键决定按项目以 Markdown 保存在本机，跨会话自动检索，无需反复交代。
- ⏰ **自动化与远程通知**：配置定时任务周期性执行，结果自动推送至企业微信、飞书或钉钉群，还支持钉钉远程停止任务。
- 💰 **成本透明可控**：实时查看余额、请求明细、任务级花费与模型单价，设置单任务/每日预算上限防止意外超支。

## 核心能力一览

| 模块 | 插件 / 组件 | 提供的能力 |
| --- | --- | --- |
| 🔐 账号与模型路由 | `bob-account` | 登录 Bob API 账号、会话持久化、绑定 Key、动态发布模型路由与实时分组单价，支持 HTTPS 备用节点 |
| 🎨 生图编排 | `bob-image` | 内置 `generate_images` 工具与 `image-generation` 技能，支持批量出图、参考图改图与自动重试 |
| 🧠 长期记忆 | `bob-memory` | 按项目隔离的 Markdown 记忆库，SQLite FTS5 中文二字切分与 trigram 检索，敏感信息写入拦截 |
| 🧩 技能商店 | `bob-skills` | 直连 GitHub Ed25519 签名技能库，支持组件级安装/回滚、`/save-skill` 一键沉淀与在线投稿 |
| ✅ 自动验收 | `bob-acceptance` | 交付文件后由独立视角对照原始要求逐项核验，输出附带行号依据的验收卡片 |
| 💰 用量与预算 | `bob-usage` | 侧边栏用量面板、按任务/子代理核算成本、UTF-8 BOM CSV 导出、单任务与每日消费上限拦截 |
| 🔔 通知与 IM | `bob-notify` | 系统原生通知、定时任务推送至企业微信 / 飞书 / 钉钉群机器人，钉钉 Stream 远程停任务 |
| 🔍 本地网页搜索 | `web-search-local` | 免额外 API Key，沙盒引擎检索百度、Bing、搜狗与 DuckDuckGo，支持多引擎自由勾选 |
| ⏪ 回合快照还原 | `workspace-changes` | 持久化保存修改前快照，支持一键恢复到本回合之前；删除文件优先移入系统回收站 |
| 🎬 抖音监控与视频库 | `bob-douyin` + `site-browser` | 配合独立登录态浏览器通道跟踪博主、下载视频、本地 SenseVoice 转写并建立可搜索视频库（限 macOS） |

## 下载与安装

当前稳定版本：**<!--ver-->v0.0.5<!--/ver-->**

| 平台 | 安装包 | GitHub 直链 | 国内镜像（gh-proxy） |
| --- | --- | --- | --- |
| 🪟 Windows 10 / 11 x64 | 安装版 `EXE` | [下载](https://github.com/TF49/BobWork/releases/download/v0.0.5/BobWork-0.0.5-windows-x64.exe) | [镜像下载](https://gh-proxy.com/https://github.com/TF49/BobWork/releases/download/v0.0.5/BobWork-0.0.5-windows-x64.exe) |
| 🪟 Windows 10 / 11 x64 | 免安装 `ZIP` | [下载](https://github.com/TF49/BobWork/releases/download/v0.0.5/BobWork-0.0.5-windows-x64-standalone.zip) | [镜像下载](https://gh-proxy.com/https://github.com/TF49/BobWork/releases/download/v0.0.5/BobWork-0.0.5-windows-x64-standalone.zip) |
| 🍎 macOS Apple Silicon | `arm64.dmg` | [下载](https://github.com/TF49/BobWork/releases/download/v0.0.5/BobWork-0.0.5-macos-arm64.dmg) | [镜像下载](https://gh-proxy.com/https://github.com/TF49/BobWork/releases/download/v0.0.5/BobWork-0.0.5-macos-arm64.dmg) |
| 🍎 macOS Intel | `x64.dmg` | [下载](https://github.com/TF49/BobWork/releases/download/v0.0.5/BobWork-0.0.5-macos-x64.dmg) | [镜像下载](https://gh-proxy.com/https://github.com/TF49/BobWork/releases/download/v0.0.5/BobWork-0.0.5-macos-x64.dmg) |

全部历史版本及校验文件见 [GitHub Releases](https://github.com/TF49/BobWork/releases)（每次发布均附带自动更新清单 `latest.json` 与 `SHA256SUMS.txt`）。

- **Windows 免安装版**：请将 `BobWork-<版本>-windows-x64-standalone.zip` 完整解压后，运行其中的 `Bob Work.exe`。
- **macOS 首次打开**：如系统提示“已损坏，无法打开”，在终端执行 `xattr -cr /Applications/Bob\ Work.app`，或在访达中右键应用选择“打开”。
- **客户端自动更新**：已安装 `v0.0.5` 及后续版本的桌面端支持在应用内「检查更新」，直连 GitHub Releases；受限网络下自动回退 `latest.json` 并切换 `ghfast.top` / `gh-proxy.com` 镜像加速，全程执行 `SHA-256` 校验。
- 请只从本仓库 [GitHub Releases](https://github.com/TF49/BobWork/releases) 下载，不要运行来源不明的二次打包版本。

## 快速开始

1. 📥 下载并安装适合当前系统与芯片架构的 Bob Work 客户端。
2. 🔑 启动应用，使用 Bob API 账号登录（无需手动填写 Base URL 或 API Key）。
3. 📂 选择一个本地工作区文件夹，或在默认工作区中直接新建会话。
4. 💬 输入你的任务需求、使用 `/` 调用已安装技能，或使用 `@` 引用本地文件与历史对话。
5. ✅ 在会话右侧面板中查看改动文件、交付验收结果、项目记忆与本次任务成本。

## 核心功能详解

### 登录即用与模型路由 🔑

- 通过 Bob API 账号（默认 `https://bob-api.com`）一键登录并绑定账号下的模型 Key，自动将可用模型发布为本地模型路由。
- 模型菜单直接显示分组单价、上下文窗口与图像支持能力；支持手动刷新模型列表（高亮新增/移除）、切换 HTTPS 备用节点与固定默认模型。
- 侧边栏实时展示账户余额、更新时间、分组与低余额一次性提醒；登录过期或额度不足时自动暂停并引导重新登录或充值。

### 一切皆技能与 `/save-skill` 🧩

- 侧边栏「技能」页聚合内置技能与 GitHub 在线签名技能库（`skills-library/catalog.json`），支持按需安装 `official-bundle`、`plugin-tgz`、`helper-zip` 与本地语音模型等组件，安装失败自动回滚。
- 支持 `/save-skill` 指令或界面上的 **Save as skill** 按钮，将已完成的任务工作流打包为可复用的技能，后续一句话即可调用。
- 托管技能通过 `.bobwork-skill.json` 标识，**绝不覆盖**你自建或手动修改过的同名技能，卸载时自动备份。

### 生图编排与参考图连续修改 🎨

- 内置 `generate_images` 工具，每个智能体开箱即可调用；默认优先匹配 `gpt-image-2.5` / `gpt-image-2` 系列模型，失败自动指数退避重试。
- 支持文字批量生图与基于参考图的连续改图，先生成基准图再并行产出整套海报或系列插画，产物自动保存至工作区 `generated-images/` 目录。

### 项目级长期记忆与交付验收 🧠

- **长期记忆（`bob-memory`）**：按项目真实路径隔离，以 Markdown 文件保存在数据目录中，过期内容自动归档；结合中文二字切分与 SQLite FTS5 trigram 混合检索，支持在 Session 面板可视化增删改查。
- **交付物自动验收（`bob-acceptance`）**：当回合新建、修改或呈现交付文件后，自动发起独立视角的逐项核验并附带带行号的证据卡片，点击文件路径即可定位核对（消耗计入任务成本，可在通用设置中随时开关）。

### 本地网页搜索、定时任务与 IM 联动 🔍

- **免 Key 搜索（`web-search-local`）**：内置百度、Bing、搜狗与 DuckDuckGo 解析，桌面端在独立沙盒会话 `persist:bob-search` 中抓取结果；遇到验证码时主动询问并交由用户处理，不擅自绕过。
- **定时任务与群推送（`schedule` + `bob-notify`）**：支持周期性计划执行、离线错过状态标记与投递失败追踪；执行结果可推送至企业微信、飞书或钉钉群机器人，并支持钉钉 Stream 远程查询与停止运行中任务。

### 用量统计、成本核算与消费上限 💰

- 侧边栏 **Usage** 面板支持按时间段、模型、仅看 Bob Work 筛选及分页浏览请求记录，提供按日汇总与 UTF-8 BOM CSV 导出。
- 基于请求 ID 自动关联主会话与全部子代理消耗，在 Session 面板的 **Cost** 区块精准展示明细。
- 每次模型请求前检查单任务与每日消费上限，触发阈值时弹窗由你决定「继续执行 / 提高上限 / 停止任务」。

<details>
<summary>任务执行与安全交付流程图</summary>

```mermaid
flowchart LR
    A[登录 Bob API 账号] --> B[选择本地工作区]
    B --> C[输入任务 / 调用技能]
    C --> D[自动检索项目记忆]
    D --> E{预算与权限检查}
    E -->|超预算| F[弹窗确认继续或停止]
    E -->|通过| G[调用模型 / 生图 / 本地搜索]
    G --> H[写入文件并保存回合快照]
    H --> I[独立视角交付物验收]
    I --> J[展示成果 / 推送 IM / 记录成本]
```

</details>

## 安全与数据隔离

- 🔐 **钥匙串级凭证加密**：桌面端使用 Electron `safeStorage` 配合 AES-256-GCM 加密本地登录凭证，不以明文方式存储账号密码或会话令牌。
- 📂 **独立数据目录**：安装版使用独立的数据目录 `~/.bob-work/harness` 与独立 `userData`（`com.bobapi.bobwork.harness`）；首次启动可从历史 `~/.dsh` 单次迁移会话、设置、技能与记忆。
- 🛡️ **技能签名校验与本地保护**：在线技能库目录采用 Ed25519 公钥签名 + 包体 SHA-256 双重校验，拒绝篡改或版本回退；安装器支持按步骤记录回滚，绝不覆盖用户自改技能。
- ⏪ **回合级快照与回收站**：修改前自动持久化快照至 `data/workspace-changes`，支持一键「恢复到本回合之前」；删除文件优先移入系统回收站。
- 🚫 **敏感记忆拦截**：长期记忆自动拦截密钥、Token、密码样式的文本，避免机密信息误写入项目记忆文件。
- ✅ **可信更新与发版防线**：自动更新与发版工作流均锁定第三方 Action Commit SHA，先创建 Draft Release 核验三端产物、`latest.json` 与 `SHA256SUMS.txt` 后再发布；客户端下载更新后强制校验 `SHA-256` 才启动安装器。

## 技能生态

仓库内置的 [`skills-library/`](./skills-library/) 存放 Bob Work 在线技能库的源码与 Ed25519 签名清单 `catalog.json`：

| 技能 | 版本 | 平台 | 说明 |
| --- | --- | --- | --- |
| ✍️ 文案写作（`wenan`） | `1.0.0` | 全平台 | 提炼自东东枪《文案的基本修养》，内置方法论、常见问题与四关自检三大指南 |
| 📹 抖音视频获取（`douyin-fetch`） | `0.1.0` | macOS | 分享链接/博主主页视频下载与本地 SenseVoice 口播文案提取，存入可搜索视频库 |
| 📡 抖音内容监控（`douyin-monitor`） | `0.1.1` | macOS | 定时追踪关注博主新作品、自动转写文案并支持 AI 内容拆解 |

> 说明：语音输入与抖音相关本地组件已移出默认安装包，改为安装对应技能时按需下载，以保持客户端体积轻快。想贡献或提交自定义技能，请查阅 [skills-library/README.md](./skills-library/README.md)。

## 近期更新

| 版本 | 日期 | 重点 |
| --- | --- | --- |
| [v0.0.5](./docs/releases/v0.0.5.md) | 2026-12-12 | 🔄 打通桌面端 GitHub 自动更新与 `ghfast.top` / `gh-proxy.com` 多源容灾，上线全套 CI/CD 与 Win + Mac（ARM64/Intel）三端自动发版流水线 |
| [v0.0.4](./docs/releases/v0.0.4.md) | 2026-12-12 | 🎬 抖音内容监控与视频库、🧩 组件级技能安装与回滚、✍️ 文案写作技能、🌐 内置站点浏览器、🪶 语音包按需下载瘦身 |
| [v0.0.3](./docs/releases/v0.0.3.md) | 2026-12-11 | 🧠 项目长期记忆、💰 用量与消费上限、🧩 签名技能商店、✅ 交付自动验收、🔍 免 Key 本地搜索、🔔 IM 群推送、⏪ 回合快照还原 |

<details>
<summary>更早的版本</summary>

| 版本 | 日期 | 重点 |
| --- | --- | --- |
| [v0.0.1](./docs/releases/v0.0.1.md) | 2026-12-10 | 切换为纯正 Harness Electron 桌面端，全面更名 Bob Work，新增 Win + Mac 双端自动发版流水线 |

</details>

完整更新记录见 [docs/releases](./docs/releases/) 与 [GitHub Releases](https://github.com/TF49/BobWork/releases)。

## 常见问题

### Bob Work 是免费的吗？

是的。Bob Work 桌面端以 MIT 协议开源并免费使用；调用模型产生的费用按 Bob API 账号的用量计费。

### 使用前需要手动配置 API 地址或 Key 吗？

不需要。登录 Bob API 账号后，Bob Work 会自动绑定账号下的模型 Key 并同步可用模型与实时分组单价。

### 从 v0.0.4 或更早版本升级，为什么应用内检查不到更新？

由于 `v0.0.4` 及更早版本内置的更新检查仓库仍指向旧地址，请先从 [GitHub Releases](https://github.com/TF49/BobWork/releases/latest) 手动下载安装 `v0.0.5` 作为新基线；之后的版本即可在桌面端直接「检查更新」自动升级。

<details>
<summary>更多问题：macOS 提示“已损坏”、抖音技能平台限制、文件误删恢复、技能投稿</summary>

### macOS 打开提示“已损坏，无法打开”怎么办？

这是 Gatekeeper 的隔离标记导致的。在终端执行 `xattr -cr /Applications/Bob\ Work.app`，或在访达中右键应用选择“打开”。

### 抖音监控和视频获取技能为什么仅限 macOS？

当前技能库中的 `bob-douyin` 插件组件及本地语音识别辅助链路主要面向 macOS（`darwin-arm64` / `darwin-x64`）打包发布，安装时按需拉取语音识别模型与相关依赖；**文案写作（`wenan`）** 等纯文档技能在 Windows 与 macOS 上均可直接安装使用。

### Bob Work 改坏或误删了我的项目文件怎么办？

修改文件前 `workspace-changes` 会保存快照，可在对应回合的变更卡片中点击「恢复到本回合之前」；删除操作优先将文件移入系统回收站，而不是直接永久删除。

### 如何把自己的技能分享给其他用户？

你可以在 Bob Work 的「技能」→「我的技能」中直接发起投稿提交审核；或者 Fork 本仓库，参照 [skills-library/README.md](./skills-library/README.md) 在 `skills-library/skills/` 下添加 `skill.json` 与 `SKILL.md` 后提交 Pull Request。

</details>

## 本地开发与发版

<details>
<summary>环境要求、常用开发与发版命令、手动底层构建</summary>

### 环境要求

- Node.js `^24.22.3 || >=26.13.1`
- pnpm `11.28.5`
- Windows 打包需要 PowerShell；macOS 打包与签名校验需要 Xcode Command Line Tools

### 根目录常用命令

```powershell
# 1. 升级版本号（自动递增，或传入指定版本号如 pnpm run bump 0.0.6）
pnpm run bump

# 2. 本地打包 Windows x64 安装包（输出到 release/）
pnpm run build

# 3. 执行本地 CI / 工作流安全契约与产物回归测试
pnpm run test:workflows
pnpm run test:release-artifacts

# 4. 运行本地发版门禁检查后提交并推送至 main，触发 GitHub Actions 三端自动发版
pnpm run release
```

### 在 `harness/` 下开发与底层构建

```powershell
cd harness
pnpm install --frozen-lockfile

# 启动桌面端开发模式
pnpm --filter @deepseek-ai/dsh-desktop run dev

# 编译 Host 库与桌面壳
pnpm run build:lib:host
pnpm --filter @deepseek-ai/dsh-desktop run build

# 手动打未签名 Windows x64 安装包
pnpm --filter @deepseek-ai/dsh-desktop run package:win:x64:unsigned
```

### CI/CD 流水线

- [`.github/workflows/ci.yml`](./.github/workflows/ci.yml)：推送或 PR 至 `main` 时自动执行打包回归、工作流安全契约校验、桌面壳构建与更新/签名单元测试。
- [`.github/workflows/release.yml`](./.github/workflows/release.yml) & [`.github/workflows/update-release.yml`](./.github/workflows/update-release.yml)：推送 `package.json` 版本变更至 `main`（或推送 `v*.*.*` 标签）自动并行构建 Windows x64、macOS ARM64 与 macOS Intel 三端产物，生成 `latest.json` 与 `SHA256SUMS.txt` 并发布 Draft → 正式 GitHub Release。
- [`.github/workflows/deploy-pages.yml`](./.github/workflows/deploy-pages.yml)：`website/` 变更推送至 `main` 时自动部署项目官网。

</details>

## 仓库结构、文档与许可

```text
BobWork/
├─ harness/              核心项目（Electron 桌面端、Web 前端、本地运行时与 bob-* 插件）
├─ skills-library/       在线签名技能库源文件与 catalog.json 清单
├─ website/              Bob Work 项目首页静态站点源码与预览资源
├─ design/               Bob Work 品牌视觉识别与图标物料包
├─ docs/releases/        版本更新日志
├─ scripts/              版本同步、打包、发版门禁与技能发布脚本
└─ .github/workflows/    CI、三端自动发版与官网部署工作流
```

- [更新日志](./docs/releases/) · [技能库说明](./skills-library/README.md) · [Bob API 官网](https://bob-api.com)
- [问题与功能建议](https://github.com/TF49/BobWork/issues) · [版本发布页](https://github.com/TF49/BobWork/releases)

欢迎提交 Issue 或 Pull Request。涉及自动更新、发版工作流、技能签名校验与本地文件写入的改动，请同时补充对应回归测试与更新说明。

Bob Work 使用 [MIT License](./LICENSE) 发布。
