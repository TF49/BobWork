<!-- 发布模板：{{VERSION}}、{{TAG}}、{{DOWNLOAD}} 由 release.yml 替换。每次发版前改写“更新内容”，应用里的更新提示显示的就是这一节。 -->
Bob Work 桌面版 {{VERSION}}，支持 macOS（Apple 芯片和 Intel）与 Windows（64 位）。

## 更新内容

- 自动更新：发现新版本后在后台下载，装好只需点一次「安装并重启」
- 内核升级到 DeepSeek Harness 0.4.0-alpha.1
- 所有模式默认用中文回答
- 登录页可以记住用户名，登录状态改为加密保存
- 本机记录登录、退出和掉线日志，保留 14 天
- 提高了模型选择菜单的文字对比度

## 下载

| 系统 | 安装包 |
| --- | --- |
| macOS，Apple 芯片（M1 及以后） | [BobWork-{{VERSION}}-macos-arm64.dmg]({{DOWNLOAD}}/BobWork-{{VERSION}}-macos-arm64.dmg) |
| macOS，Intel 芯片 | [BobWork-{{VERSION}}-macos-x64.dmg]({{DOWNLOAD}}/BobWork-{{VERSION}}-macos-x64.dmg) |
| Windows 10/11，64 位 | [BobWork-{{VERSION}}-windows-x64.exe]({{DOWNLOAD}}/BobWork-{{VERSION}}-windows-x64.exe) |
| 校验值 | [SHA256SUMS.txt]({{DOWNLOAD}}/SHA256SUMS.txt) |

不确定 Mac 是哪种芯片：点屏幕左上角的苹果菜单 →「关于本机」，写着 M1、M2 等的是 Apple 芯片，写着 Intel 的选 Intel 版。需要 macOS 13 或更新的系统。

## 安装教程

### macOS

1. 下载对应芯片的 `.dmg` 并打开，把 **Bob Work** 拖进「应用程序」文件夹。请从「应用程序」里打开，不要直接在 DMG 窗口里运行，否则无法自动更新。
2. 安装包还没有 Apple 签名，第一次打开会被 macOS 拦下。先点「完成」关掉提示，再打开「系统设置 → 隐私与安全性」，拉到页面下方，在 Bob Work 那一行点「仍要打开」，输入开机密码确认。
3. 如果弹出钥匙串提示「Bob Work 想要使用…Bob Work Safe Storage」，输入开机密码并点「始终允许」。Bob Work 用它加密保存登录状态；点「拒绝」只会需要重新登录。
4. 用 Bob API 账号登录。

### Windows

1. 下载 `.exe` 并运行。
2. 安装包还没有代码签名，Windows 可能提示「Windows 已保护你的电脑」。点「更多信息」，再点「仍要运行」，按提示完成安装。
3. 用 Bob API 账号登录。

## 从旧版本升级

0.2.3-alpha.3 不会自动更新，需要按上面的步骤手动安装这一版，之后就能自动更新了。

- 旧版在 macOS 上的应用名是 DeepSeek Harness，新版叫 Bob Work，两者会同时存在。确认新版正常后，可以删除旧版；如果你另外安装过 DeepSeek 官方的 Harness，请不要误删。
- 第一次打开新版时，会自动复制旧版的会话、工作区、附件、技能和项目记忆，旧版的数据不会被改动。登录状态不会复制，需要重新登录一次。

## 自动更新

从这一版开始，应用在启动时和之后每六小时检查一次。发现新版本后在后台下载并核对 SHA-256，准备好后提示「安装并重启」；选「稍后更新」，会在下次退出应用时自动装好。有任务在运行时不会弹出提示。也可以随时在菜单里点「检查更新」。

macOS 上每次更新后第一次打开，系统会再问一次钥匙串权限，点「始终允许」即可。

## 核对下载的文件（可选）

把 `SHA256SUMS.txt` 和安装包放在同一个文件夹，在该文件夹里执行：

- macOS：`shasum -a 256 -c SHA256SUMS.txt --ignore-missing`
- Windows（PowerShell）：`Get-FileHash BobWork-{{VERSION}}-windows-x64.exe`，结果应与 `SHA256SUMS.txt` 里对应的一行相同

## Install (English)

**macOS 13 or later.** Download the DMG for [Apple silicon]({{DOWNLOAD}}/BobWork-{{VERSION}}-macos-arm64.dmg) or [Intel]({{DOWNLOAD}}/BobWork-{{VERSION}}-macos-x64.dmg), open it, and drag **Bob Work** into Applications. The app is not signed by Apple yet, so macOS blocks the first launch: open System Settings → Privacy & Security, find Bob Work near the bottom, and click **Open Anyway**. If macOS asks for access to “Bob Work Safe Storage”, enter your login password and choose **Always Allow**; it asks again after each update.

**Windows 10/11 (x64).** Download and run the [installer]({{DOWNLOAD}}/BobWork-{{VERSION}}-windows-x64.exe). If Windows shows “Windows protected your PC”, click **More info**, then **Run anyway**.

Sign in with your Bob API account. From this version on, the app downloads new releases in the background and installs them when you choose **Install and Restart** or quit. Version 0.2.3-alpha.3 does not update itself: install this version by hand once. On macOS the old app is named DeepSeek Harness and stays next to Bob Work until you delete it; its sessions are copied on first launch, and you sign in again.
