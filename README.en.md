<div align="center">

<img src="./harness/apps/desktop/renderer/assets/bob-work-logo.svg" width="88" height="88" alt="Bob Work">

<h1>Bob Work</h1>

<p><strong>A desktop agent that connects Bob API to the code and files in your project folder.</strong></p>

<p>
  <a href="./package.json"><img src="https://img.shields.io/badge/source-v0.1.0-2563eb?style=flat-square" alt="Source version 0.1.0"></a>
  <a href="./src-tauri/tauri.conf.json"><img src="https://img.shields.io/badge/desktop-Tauri_2-087e8b?style=flat-square" alt="Tauri 2"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-3d8154?style=flat-square" alt="MIT license"></a>
</p>

<p><a href="https://d100000.github.io/BobWork/">Website</a> · <a href="#use-cases">Use cases</a> · <a href="#first-task">First task</a> · <a href="#download">Download</a> · <a href="#from-source">Run from source</a> · <a href="./README.md">简体中文</a></p>

</div>

## About the project

Bob Work starts with a folder. Point it at a repository and it can read the actual diff and its callers before reviewing a change. Give it meeting notes and it can write a handoff document back to the same folder. Model requests go to Bob API and tools run on your machine. The conversation shows tool arguments and results. When an operation asks for permission, you can allow it once or decline.

The repository has two desktop entry points. The **Bob Work desktop app** brings project chat, skills and coding-client configuration together. The **Harness desktop workspace** runs in Electron, has its own Bob API sign-in, and supports image generation and reference-image editing.

<a name="use-cases"></a>

## What can Bob Work do?

| Task | Try this | What you get |
| --- | --- | --- |
| Find your way around a repository | “Trace one request from the application entry point. List the files it passes through.” | A call path you can follow in the source. |
| Review a change and prepare a commit | “Review the current diff for risks. Then draft a message in the style of recent commits.” | The review skill groups findings by severity and location. The commit-message skill uses staged changes and Git history to draft a message for your review. |
| Turn notes into a handoff | “Extract the decisions, action items and owners from this meeting transcript.” | The meeting-minutes and weekly-report skills turn existing notes into documents you can share. |
| Connect your existing coding tools | Open device management (设备管理) to check local tools, then choose Cursor, Claude Code or Codex in connections (接入). | Check client status and configure the selected client to use Bob API. |
| Generate or edit an image | In the **Harness workspace**, ask it to make a dark-background cover from a reference image. | With access to a compatible image model, the tool writes results to `generated-images/` in the session folder by default. |

Install any of the four bundled skills from the skills catalog (技能广场). Select Bob Work or a compatible client, add the skill, then start a new conversation in that application. [Skill definitions](./src-tauri/skills) · [Supported image inputs](./harness/packages/account/bob-image/README.md)

<a name="first-task"></a>

## First task: write a handoff file

1. Start the Bob Work desktop app with a configured runtime, as described below. In Chat (对话), sign in to Bob API and select an available token and model.
2. Enter an existing project directory, or leave it blank to use `~/BobWork`. Send the request below.
3. Follow the file operation in the conversation. When it finishes, open `handoff.md` in your working directory and check the owner and open question.

> Save these handoff notes as handoff.md in the current directory. The Chinese copy is due Thursday, Lin will review it on Friday, and the budget is unconfirmed. Separate agreed actions from open questions.

<a name="download"></a>

## Download

The current version is **0.4.0-alpha.1**. The [Releases page](https://github.com/d100000/BobWork/releases) lists every version.

| System | Installer |
| --- | --- |
| macOS 13 or later, Apple silicon (M1 and later) | [BobWork-0.4.0-alpha.1-macos-arm64.dmg](https://github.com/d100000/BobWork/releases/download/v0.4.0-alpha.1/BobWork-0.4.0-alpha.1-macos-arm64.dmg) |
| macOS 13 or later, Intel | [BobWork-0.4.0-alpha.1-macos-x64.dmg](https://github.com/d100000/BobWork/releases/download/v0.4.0-alpha.1/BobWork-0.4.0-alpha.1-macos-x64.dmg) |
| Windows 10/11, 64-bit | [BobWork-0.4.0-alpha.1-windows-x64.exe](https://github.com/d100000/BobWork/releases/download/v0.4.0-alpha.1/BobWork-0.4.0-alpha.1-windows-x64.exe) |
| Checksums | [SHA256SUMS.txt](https://github.com/d100000/BobWork/releases/download/v0.4.0-alpha.1/SHA256SUMS.txt) |

**macOS**

1. Open the DMG, drag **Bob Work** into Applications, and open it from there.
2. The app is not yet signed or notarized by Apple, so macOS blocks the first launch. Open System Settings → Privacy & Security, find the message about Bob Work near the bottom, and click **Open Anyway**.
3. If macOS asks for access to “Bob Work Safe Storage”, enter your login password and choose **Always Allow**. Bob Work uses it to encrypt your sign-in.
4. Sign in with your Bob API account.

**Windows**

1. Run the `.exe`. It is not code-signed yet; if Windows shows “Windows protected your PC”, click **More info**, then **Run anyway**.
2. Sign in with your Bob API account.

**Automatic updates**: from 0.4.0-alpha.1 on, the app downloads new versions in the background and then offers **Install and Restart**. If you choose **Update Later**, it installs the new version the next time you quit. macOS asks for the keychain permission again after each update. Version 0.2.3-alpha.3 does not update itself, so install the new version by hand once.

To check a download, put `SHA256SUMS.txt` next to the DMG and run `shasum -a 256 -c SHA256SUMS.txt --ignore-missing`.

To publish a release, rewrite the first section of `.github/release-notes/bob-work.md`, then push the version in `harness/apps/desktop/package.json` as a tag (for example `v0.4.0-alpha.1`), or run the Release workflow on `main` from GitHub Actions. [Workflow](./.github/workflows/release.yml)

<a name="from-source"></a>

## Run from source

The Bob Work desktop app (Tauri) is versioned **0.1.0** and has no installer yet, so it runs from source.

```sh
git clone https://github.com/d100000/BobWork.git
cd BobWork
```

### Bob Work desktop app

At the repository root, use Node.js **22.12.0**, pnpm **10.12.3** and Rust **1.95**. Install the [Tauri 2 system prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

**Chat also needs a Harness runtime.** If you have a packaged runtime, select its executable in Chat → Runtime settings (运行时设置). To use the source in this checkout, follow the steps below.

<details>
<summary><strong>Use the Harness source as the chat runtime</strong></summary>

In `harness/`, use pnpm **11.28.5** and a Node.js version matching `^24.22.3 || >=26.13.1`. On macOS, install the Xcode Command Line Tools and use a Node distribution with development headers.

```sh
cd harness
pnpm install --frozen-lockfile
pnpm run build:artifacts
```

In the desktop app’s runtime settings, enter the **absolute paths** to the `harness/` directory and that Node executable. To produce a runtime for bundling, see the [runtime files](./src-tauri/resources/runtime/README.md) and the [packaging script](./scripts/build-runtime.sh).

</details>

### Harness desktop workspace

For the standalone Electron interface and image tools, open a terminal at the repository root and use the Harness tool versions above. The desktop development script targets macOS on Apple Silicon and Intel, and Windows x64. The first start downloads runtime components and builds the desktop shell, web interface and local host process.

```sh
cd harness
pnpm install --frozen-lockfile
pnpm run dev:desktop
```

[Desktop development guide](./harness/apps/desktop/README.md) · [Bob API account integration](./harness/packages/account/bob-account/README.md)

## Source and licenses

Follow a desktop conversation from the [React chat view](./src/components/views/WorkView.tsx) through [frontend event handling](./src/lib/agentRuntime.ts) to the [Rust runtime manager](./src-tauri/src/agent_runtime.rs). The [Bob account plugin](./harness/packages/account/bob-account) and [image plugin](./harness/packages/account/bob-image) implement the corresponding Harness integrations. [Report an issue](https://github.com/d100000/BobWork/issues)

The root desktop app carries forward client configuration from Bob AI Helper. Its agent runtime is based on DeepSeek Harness. Each component includes its own MIT license and third-party notices. [Root license](./LICENSE) · [Third-party notices](./THIRD_PARTY_NOTICES.md) · [Harness license](./harness/LICENSE) · [Harness third-party notices](./harness/THIRD_PARTY_NOTICES.md)
