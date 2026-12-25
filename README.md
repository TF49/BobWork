<div align="center">

<img src="./harness/apps/desktop/renderer/assets/bob-work-logo.svg" width="88" height="88" alt="Bob Work">

<h1>Bob Work</h1>

<p><strong>一个连接 Bob API、能在本地项目里读代码和写文件的桌面智能体。</strong></p>

<p>
  <a href="./package.json"><img src="https://img.shields.io/badge/source-v0.1.0-2563eb?style=flat-square" alt="源码版本 0.1.0"></a>
  <a href="./src-tauri/tauri.conf.json"><img src="https://img.shields.io/badge/desktop-Tauri_2-087e8b?style=flat-square" alt="Tauri 2"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-3d8154?style=flat-square" alt="MIT license"></a>
</p>

<p><a href="https://d100000.github.io/BobWork/">项目首页</a> · <a href="#use-cases">能做什么</a> · <a href="#first-task">第一次对话</a> · <a href="#download">下载安装</a> · <a href="#from-source">从源码运行</a> · <a href="./README.en.md">English</a></p>

</div>

## 项目介绍

Bob Work 的工作起点是一个文件夹。做代码审查时，可以直接选本地仓库，让它读取实际改动和相关调用方。做项目交接时，可以把会议记录交给它，让它把纪要写回同一个目录。模型请求发往 Bob API，工具在本机运行。你可以在对话中查看工具调用的参数和结果，遇到权限请求时选择「允许这一次」或「拒绝」。

仓库提供两个桌面入口。**Bob Work 桌面应用**把项目对话、技能和编程客户端配置放在一起。**Harness 桌面工作区**使用 Electron，有独立的 Bob API 登录流程，并提供文字生图和参考图编辑。

<a name="use-cases"></a>

## Bob Work 能做什么

| 想完成的事 | 可以这样交代 | 可以得到什么 |
| --- | --- | --- |
| 接手一个代码库 | “从应用入口追踪一次请求，列出经过的文件。” | 一条带文件路径的调用链，可以对照源码逐步阅读。 |
| 审查改动、准备提交 | “检查当前 diff 的风险，再按最近的提交风格拟一条提交说明。” | 代码审查技能按严重程度给出位置和建议。提交说明技能读取暂存改动与 Git 历史，产出待确认的文案。 |
| 整理会议与周报 | “把这段会议转写整理成决策、待办和负责人。” | 用会议纪要或周报技能，把已有文字整理成可交接的文档。 |
| 接入已有编程工具 | 在「设备管理」查看本机工具，在「接入」里选择 Cursor、Claude Code 或 Codex。 | 检查客户端状态，为选中的客户端配置 Bob API 连接。 |
| 生成或编辑图片 | 在 **Harness 工作区**里说：“用这张参考图做一张深色背景的封面。” | 使用有图像模型权限的账号，默认把结果保存到会话目录的 `generated-images/`。 |

四种内置技能可在「技能广场」选择，添加到 Bob Work 或兼容客户端后，在目标应用新开对话即可使用。[查看技能指令](./src-tauri/skills) · [查看图像工具支持的输入](./harness/packages/account/bob-image/README.zh.md)

<a name="first-task"></a>

## 第一次对话：把交接事项写成文件

1. 启动下方的 Bob Work 桌面应用并准备好运行时。在「对话」里登录 Bob API，选择一枚可用令牌和一个模型。
2. 填入已有项目目录，或留空使用默认的 `~/BobWork`。发送下面的任务。
3. 在对话里查看文件写入操作。完成后打开工作目录下的 `handoff.md`，核对负责人和待确认事项。

> 请把以下交接记录整理成 handoff.md，保存到当前目录。周四完成中文文案，周五由小林核对，预算还没确认。把已有安排和待确认事项分开。

<a name="download"></a>

## 下载安装

当前版本 **0.4.0-alpha.1**，全部版本见 [Releases 页面](https://github.com/d100000/BobWork/releases)。

| 系统 | 安装包 |
| --- | --- |
| macOS 13 及以上，Apple 芯片（M1 及以后） | [BobWork-0.4.0-alpha.1-macos-arm64.dmg](https://github.com/d100000/BobWork/releases/download/v0.4.0-alpha.1/BobWork-0.4.0-alpha.1-macos-arm64.dmg) |
| macOS 13 及以上，Intel 芯片 | [BobWork-0.4.0-alpha.1-macos-x64.dmg](https://github.com/d100000/BobWork/releases/download/v0.4.0-alpha.1/BobWork-0.4.0-alpha.1-macos-x64.dmg) |
| Windows 10/11，64 位 | [BobWork-0.4.0-alpha.1-windows-x64.exe](https://github.com/d100000/BobWork/releases/download/v0.4.0-alpha.1/BobWork-0.4.0-alpha.1-windows-x64.exe) |
| 校验值 | [SHA256SUMS.txt](https://github.com/d100000/BobWork/releases/download/v0.4.0-alpha.1/SHA256SUMS.txt) |

**macOS**

1. 打开 DMG，把 **Bob Work** 拖进「应用程序」文件夹，再从「应用程序」里打开。
2. 安装包还没有 Apple 签名和公证，第一次打开时 macOS 会拦截。打开「系统设置 → 隐私与安全性」，在页面下方找到 Bob Work 的提示，点「仍要打开」。
3. 如果弹出钥匙串提示「Bob Work Safe Storage」，输入开机密码并点「始终允许」。Bob Work 用它加密保存登录状态。
4. 用 Bob API 账号登录。

**Windows**

1. 运行 `.exe`。安装包还没有代码签名，如果提示「Windows 已保护你的电脑」，点「更多信息 → 仍要运行」。
2. 用 Bob API 账号登录。

**自动更新**：从 0.4.0-alpha.1 开始，应用会在后台下载新版本，准备好后提示「安装并重启」；选「稍后更新」，会在下次退出时自动装好。macOS 上每次更新后会再问一次钥匙串权限。0.2.3-alpha.3 不会自动更新，需要手动安装一次新版。

核对下载文件：把 `SHA256SUMS.txt` 和 DMG 放在同一目录，执行 `shasum -a 256 -c SHA256SUMS.txt --ignore-missing`。

发布新版本：先改写 `.github/release-notes/bob-work.md` 的“更新内容”，再把 `harness/apps/desktop/package.json` 的版本号推送成标签（例如 `v0.4.0-alpha.1`），或在 GitHub Actions 里对 `main` 手动运行 Release 工作流。[查看工作流](./.github/workflows/release.yml)

<a name="from-source"></a>

## 从源码运行

Bob Work 桌面应用（Tauri）的源码版本为 **0.1.0**，目前没有安装包，需要从源码运行。

```sh
git clone https://github.com/d100000/BobWork.git
cd BobWork
```

### Bob Work 桌面应用

根目录使用 Node.js **22.12.0**、pnpm **10.12.3**、Rust **1.95**，并需要当前平台的 [Tauri 2 开发依赖](https://v2.tauri.app/start/prerequisites/)。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

**启用对话还需要 Harness 运行时。** 在「对话 → 运行时设置」中可以指定已有的运行时可执行文件。若从本仓库构建，按下方步骤准备。

<details>
<summary><strong>用仓库里的 Harness 源码启用对话</strong></summary>

在 `harness/` 使用 pnpm **11.28.5** 和符合 `^24.22.3 || >=26.13.1` 的 Node.js。macOS 需要 Xcode Command Line Tools 和带开发头文件的 Node。

```sh
cd harness
pnpm install --frozen-lockfile
pnpm run build:artifacts
```

回到桌面应用的「运行时设置」，填写 `harness/` 目录和上述 Node 可执行文件的**绝对路径**。如需生成可随应用打包的运行时，可参考[运行时文件说明](./src-tauri/resources/runtime/README.md)和[打包脚本](./scripts/build-runtime.sh)。

</details>

### Harness 桌面工作区

如要使用独立的 Electron 界面和图像工具，在仓库根目录另开终端，使用上一节的 Harness 工具版本执行以下命令。桌面开发脚本支持 macOS（Apple Silicon、Intel）和 Windows x64。首次启动会下载运行组件并构建桌面界面、Web 界面和本地主机进程。

```sh
cd harness
pnpm install --frozen-lockfile
pnpm run dev:desktop
```

[桌面开发指南](./harness/apps/desktop/README.zh.md) · [Bob API 账号接入](./harness/packages/account/bob-account/README.zh.md)

## 源码与许可

要追踪一条桌面对话，可以从 [React 对话视图](./src/components/views/WorkView.tsx)读到[前端事件处理](./src/lib/agentRuntime.ts)，再到 [Rust 运行时管理](./src-tauri/src/agent_runtime.rs)。账号与图像能力分别在 [Bob 账号插件](./harness/packages/account/bob-account)和[图像插件](./harness/packages/account/bob-image)中实现。[反馈问题](https://github.com/d100000/BobWork/issues)

根桌面应用沿用了 Bob AI Helper 的客户端配置功能，智能体运行时基于 DeepSeek Harness。两部分分别提供 MIT 许可与第三方声明。[根项目许可](./LICENSE) · [第三方声明](./THIRD_PARTY_NOTICES.md) · [Harness 许可](./harness/LICENSE) · [Harness 第三方声明](./harness/THIRD_PARTY_NOTICES.md)
