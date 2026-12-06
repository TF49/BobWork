<img src="./harness/apps/desktop/renderer/assets/bob-work-logo.svg" width="72" height="72" alt="BobWork">

# BobWork

[简体中文](./README.md) · [Issues](https://github.com/d100000/BobWork/issues) · [Releases](https://github.com/d100000/BobWork/releases)

BobWork is a desktop agent for working on a local project with Bob API. Choose a folder, an account token and a model, then ask the agent to trace some code, review a document or help edit a file. The conversation shows the tools it calls and lets you respond when an operation asks for permission. Tools run locally and model requests go to Bob API.

A good first task in an unfamiliar repository is to ask for a map you can check against the code.

> Find the application entry point and trace one user request through the source. List the files in order and explain what connects them. Leave the code unchanged.

## Working in the desktop app

| Where to go | What you can do |
| --- | --- |
| Chat (对话) | Sign in to Bob API, select a token and an available model, and enter a working directory. An empty path uses `~/BobWork`. Read replies as they arrive, and allow a tool request once or deny it. |
| Connections and device management (接入 / 设备管理) | Check local tools and clients and configure Bob API connections for clients such as Cursor, Claude Code and Codex. |
| Skills (技能广场) | Install four bundled skills for BobWork or a compatible client. They cover code review, commit messages, meeting minutes and weekly reports. |

The repository also contains a customized **Harness desktop workspace** with its own Electron entry point and Bob API sign-in. If the account has access to an image model, a session can generate images from text or edit a reference image. By default, results are written to `generated-images/` inside the session’s working directory. [Account integration](./harness/packages/account/bob-account/README.md) · [Image generation and editing](./harness/packages/account/bob-image/README.md)

## Run from source

The root desktop application is versioned **0.1.0**. This repository has not published a BobWork installer yet. Clone it, then choose the interface you want to run.

```sh
git clone https://github.com/d100000/BobWork.git
cd BobWork
```

### BobWork desktop app

At the repository root, use Node.js 22.12.0, pnpm 10.12.3 and Rust 1.95. Install the [Tauri 2 system prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

**Chat requires a Harness runtime.** The repository ships its source. To use it, install the dependencies in `harness/` with the tool versions in the next section and run `pnpm run build:artifacts` there. In Chat, open Runtime settings (运行时设置) and enter the absolute paths to the `harness/` directory and the compatible Node executable. If you already have a packaged runtime, you can enter its executable path directly. [Runtime files](./src-tauri/resources/runtime/README.md) · [Packaging script](./scripts/build-runtime.sh)

### Harness desktop workspace

Start at the repository root and switch to the Harness toolchain. It uses pnpm 11.28.5 and accepts Node.js versions matching `^24.22.3 || >=26.13.1`. The desktop development script targets macOS on Apple Silicon and Intel, and Windows x64. On macOS, install the Xcode Command Line Tools and use a Node distribution that includes its development headers. The first start downloads runtime components and builds Electron’s desktop shell, the web interface and the local host process.

```sh
cd harness
pnpm install --frozen-lockfile
pnpm run dev:desktop
```

[Desktop development guide](./harness/apps/desktop/README.md) · [Harness workspace](./harness/README.md)

## Explore the code

| Question | Starting point |
| --- | --- |
| How does a chat message become a tool call? | [React chat view](./src/components/views/WorkView.tsx) → [Frontend event handling](./src/lib/agentRuntime.ts) → [Rust runtime manager](./src-tauri/src/agent_runtime.rs) |
| What instructions do the four built-in skills use? | [Skill definitions](./src-tauri/skills) |
| How does Harness connect a Bob account and image tools? | [Account plugin](./harness/packages/account/bob-account) · [Image plugin](./harness/packages/account/bob-image) |

## Origins and licenses

The root desktop app carries forward client configuration from Bob AI Helper. Its agent runtime is based on DeepSeek Harness. Each component includes its own MIT license and third-party notices. [Root license](./LICENSE) · [Third-party notices](./THIRD_PARTY_NOTICES.md) · [Harness license](./harness/LICENSE) · [Harness third-party notices](./harness/THIRD_PARTY_NOTICES.md)
