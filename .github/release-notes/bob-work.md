Bob Work {{VERSION}}：Harness 桌面工作区的安装包，提供 macOS（Apple 芯片）和 Windows（x64）两个版本。

## 下载与安装

**macOS（M1 及以后的 Apple 芯片）**

1. 下载 `BobWork-{{VERSION}}-macos-arm64.dmg`，打开后把 **DeepSeek Harness** 拖进「应用程序」文件夹。
2. 这个安装包还没有 Apple 签名和公证，第一次打开时 macOS 会提示无法验证开发者。打开「系统设置 → 隐私与安全性」，在页面下方找到这款应用的提示，点「仍要打开」。
3. 启动后用 Bob API 账号登录。

**Windows（64 位）**

1. 下载 `BobWork-{{VERSION}}-windows-x64.exe` 并运行。
2. 这个安装包还没有代码签名，Windows 可能提示「Windows 已保护你的电脑」。点「更多信息」，再点「仍要运行」，按提示完成安装。
3. 启动后用 Bob API 账号登录。

应用会在启动时和之后每六小时检查一次 GitHub 上的新版本。发现新版本时会提示下载新的安装包，下载完成后退出并打开安装包：macOS 上把 **DeepSeek Harness** 拖进「应用程序」并选择「替换」，Windows 上按安装程序的提示完成即可。

核对文件：把 `SHA256SUMS.txt` 和安装包放在同一目录。macOS 执行 `shasum -a 256 -c SHA256SUMS.txt --ignore-missing`；Windows 在 PowerShell 里执行 `Get-FileHash BobWork-{{VERSION}}-windows-x64.exe`，把结果和 `SHA256SUMS.txt` 里的对应行比对。

## Install (English)

**macOS (Apple silicon)**

1. Download `BobWork-{{VERSION}}-macos-arm64.dmg`, open it, and drag **DeepSeek Harness** into Applications.
2. The app is not yet signed or notarized by Apple, so macOS blocks the first launch. Open System Settings → Privacy & Security, find the message about this app near the bottom, and click **Open Anyway**.
3. Sign in with your Bob API account.

**Windows (x64)**

1. Download and run `BobWork-{{VERSION}}-windows-x64.exe`.
2. The installer is not yet code-signed, so Windows may show "Windows protected your PC". Click **More info**, then **Run anyway**, and follow the installer.
3. Sign in with your Bob API account.

The app checks GitHub for a newer release at startup and every six hours. When one is out, it offers to download the new installer, then quits and opens it: on macOS, drag **DeepSeek Harness** into Applications and choose Replace; on Windows, follow the installer.
