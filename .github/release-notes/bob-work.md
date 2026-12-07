Bob Work {{VERSION}}：Harness 桌面工作区的 macOS 安装包，适用于 Apple 芯片（M1 及以后）的 Mac。

## 下载与安装

1. 下载 `BobWork-{{VERSION}}-macos-arm64.dmg`，打开后把 **DeepSeek Harness** 拖进「应用程序」文件夹。
2. 这个安装包还没有 Apple 签名和公证，第一次打开时 macOS 会提示无法验证开发者。打开「系统设置 → 隐私与安全性」，在页面下方找到这款应用的提示，点「仍要打开」。
3. 启动后用 Bob API 账号登录。

应用会在启动时和之后每六小时检查一次 GitHub 上的新版本。发现新版本时会提示下载新的 DMG，下载完成后退出并打开安装包；把 **DeepSeek Harness** 拖进「应用程序」并选择「替换」即可。

核对文件：把 `SHA256SUMS.txt` 和 DMG 放在同一目录，执行 `shasum -a 256 -c SHA256SUMS.txt`。

## Install (English)

1. Download `BobWork-{{VERSION}}-macos-arm64.dmg` (Apple silicon Macs only), open it, and drag **DeepSeek Harness** into Applications.
2. The app is not yet signed or notarized by Apple, so macOS blocks the first launch. Open System Settings → Privacy & Security, find the message about this app near the bottom, and click **Open Anyway**.
3. Sign in with your Bob API account.

The app checks GitHub for a newer release at startup and every six hours. When one is out, it offers to download the new DMG, then quits and opens it; drag **DeepSeek Harness** into Applications and choose Replace.
