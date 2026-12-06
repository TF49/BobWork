<img src="./harness/apps/desktop/renderer/assets/bob-work-logo.svg" width="72" height="72" alt="BobWork">

# BobWork

[English](./README.en.md) · [问题反馈](https://github.com/d100000/BobWork/issues) · [版本发布](https://github.com/d100000/BobWork/releases)

BobWork 是连接 Bob API 的桌面智能体。选一个本地项目目录、一枚令牌和一个模型，就可以让它读代码、梳理文档或协助修改文件。对话里能看到它调用了什么工具，也能在它请求权限时决定是否继续。工具在本机运行，模型请求发往 Bob API。

第一次打开一个陌生的仓库时，可以这样问。

> 帮我找到这个项目的启动入口，沿着一次用户请求列出经过的文件。先把路径和判断依据给我，暂时别修改代码。

## 在桌面应用里工作

| 入口 | 可以做什么 |
| --- | --- |
| 对话 | 登录 Bob API，选择令牌和可用模型，填写工作目录。留空时使用 `~/BobWork`。回答会逐步显示。遇到工具权限请求时，可以选择「允许这一次」或「拒绝」。 |
| 接入与设备管理 | 查看本机开发工具与客户端的状态，为 Cursor、Claude Code、Codex 等客户端配置 Bob API 的连接。 |
| 技能广场 | 为 BobWork 或兼容客户端安装代码审查、提交说明、会议纪要和周报四种技能。 |

仓库还包含定制的 **Harness 桌面工作区**。它有独立的 Electron 入口和 Bob API 登录流程。账号下有可用的图像模型时，可以在会话中根据文字生成图片，也可以给出参考图进行编辑。结果默认写到会话工作目录里的 `generated-images/`。[账号接入](./harness/packages/account/bob-account/README.zh.md) · [图像生成与编辑](./harness/packages/account/bob-image/README.zh.md)

## 从源码运行

根桌面应用当前标记为 **0.1.0**。本仓库尚未发布可下载的 BobWork 安装包。克隆后，按想使用的界面选择下面的入口。

```sh
git clone https://github.com/d100000/BobWork.git
cd BobWork
```

### 运行 BobWork 桌面应用

在仓库根目录使用 Node.js 22.12.0、pnpm 10.12.3 和 Rust 1.95，并安装当前平台所需的 [Tauri 2 开发依赖](https://v2.tauri.app/start/prerequisites/)。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

**启用对话需要 Harness 运行时。** 源码仓库不含预编译的运行时。若使用随仓库提供的源码，先在 `harness/` 按下一节的工具版本安装依赖，并执行 `pnpm run build:artifacts`。打开「对话 → 运行时设置」，填入 `harness/` 和兼容 Node 可执行文件的绝对路径。已有打包运行时的开发者可以直接填入其可执行文件路径。[运行时文件说明](./src-tauri/resources/runtime/README.md) · [打包脚本](./scripts/build-runtime.sh)

### 运行 Harness 桌面工作区

从仓库根目录进入 `harness/`。该工作区使用 pnpm 11.28.5，Node.js 版本范围为 `^24.22.3 || >=26.13.1`。桌面开发脚本支持 macOS（Apple Silicon、Intel）和 Windows x64。macOS 需要 Xcode Command Line Tools 和带开发头文件的 Node。首次启动会下载运行组件并构建 Electron 桌面界面、Web 界面和本地主机进程。

```sh
cd harness
pnpm install --frozen-lockfile
pnpm run dev:desktop
```

[桌面开发指南](./harness/apps/desktop/README.zh.md) · [Harness 工作区](./harness/README.zh.md)

## 源码导航

| 想了解什么 | 从这里开始 |
| --- | --- |
| 一条消息如何变成一次工具调用 | [React 对话视图](./src/components/views/WorkView.tsx) → [前端事件处理](./src/lib/agentRuntime.ts) → [Rust 运行时管理](./src-tauri/src/agent_runtime.rs) |
| 四种内置技能具体做什么 | [技能指令](./src-tauri/skills) |
| Harness 如何接入 Bob 账号和图像工具 | [账号插件](./harness/packages/account/bob-account) · [图像插件](./harness/packages/account/bob-image) |

## 来源与许可

根桌面应用沿用了 Bob AI Helper 的客户端配置功能，智能体运行时基于 DeepSeek Harness。两部分均有各自的 MIT 许可，第三方依赖的许可见对应声明。[根项目许可](./LICENSE) · [第三方声明](./THIRD_PARTY_NOTICES.md) · [Harness 许可](./harness/LICENSE) · [Harness 第三方声明](./harness/THIRD_PARTY_NOTICES.md)
