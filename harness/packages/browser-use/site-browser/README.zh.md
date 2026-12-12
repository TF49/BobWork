---
description: "ctx.siteBrowser 的 Service Definition：供插件在 Bob Work 桌面端用用户自己已登录的浏览器会话读取网站的类型。"
kind: "package-library"
---

# @deepseek-ai/dsh-site-browser

[English](README.md) | 中文

## 概述

需要读取用户自己登录后才能看到的网站内容的插件，例如抖音创作者监控，使用 `ctx.siteBrowser`。本包声明这个服务及其请求与结果类型，不含运行时代码。Bob Work 桌面端通过 Desktop Host 插件 `desktop-site-browser` 提供该服务，每个请求都由桌面端主进程在它自己的窗口中执行。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 何时使用

当插件需要只有已登录浏览器才能拿到的页面或接口响应时使用本包。插件发布的声明文件引用这些类型时，把本包列入 `dependencies`，否则列入 `devDependencies`；用 `import type` 导入，并把 `siteBrowser` 作为可选依赖注入，因为只有 Bob Work 桌面端提供它。

### 入口

```ts
import type { Context } from '@deepseek-ai/cordis'
import type { SitePage } from '@deepseek-ai/dsh-site-browser'

export const inject = { optional: ['siteBrowser'] }

export async function readCreatorPage(ctx: Context): Promise<SitePage | undefined> {
  const browser = ctx.get('siteBrowser')
  if (browser === undefined) return undefined
  const target = { profile: 'douyin', url: 'https://creator.douyin.com/', allowedHosts: ['douyin.com'] }
  const cookies = await browser.cookies(target)
  if (!cookies.some(cookie => cookie.name === 'sessionid')) await browser.show(target)
  return await browser.load({ ...target, readySelector: '.creator-home, .login-panel', timeoutMs: 30_000 })
}
```

一个 profile 对应一个相互隔离的持久浏览器会话。`show` 打开可见窗口，由用户自己登录或完成人机验证；`load` 和 `capture` 在同一 profile 的隐藏窗口中读取页面，`capture` 还会返回 URL 包含任一匹配串的网络响应正文；`cookies` 列出不含值的 Cookie 元数据；`clear` 让该 profile 退出登录。请求被拒绝或页面失败时，Promise 以说明原因的 `Error` 拒绝。[`src/types.ts`](src/types.ts) 写明每个字段、限制与结果。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

| 源码 | 内容 |
|---|---|
| [`src/types.ts`](src/types.ts) | `SiteBrowser`、它的请求与结果类型，以及 `ctx.siteBrowser` 声明 |
| [`src/index.ts`](src/index.ts) | 对 `src/types.ts` 的纯类型再导出 |

提供方是 [`apps/desktop-host/src/site-browser.ts`](../../../apps/desktop-host/src/site-browser.ts)；它把每个请求发给桌面端主进程，主进程校验后在 [`apps/desktop/src/site-browser/`](../../../apps/desktop/src/site-browser/windows.ts) 中执行。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [Desktop Host 浏览器服务](../../../apps/desktop/README.zh.md#host-browser-services) — 执行请求的窗口及其隔离措施。
- [浏览器操作](../../../docs/subsystems/browser-use.zh.md) — 替模型操作网页的浏览器提供方。

<a id="model-experience"></a>
## 模型体验

无，因为本包仅导出类型。

#### KV Cache 影响

类型声明不增加模型输入，因此不影响提供方的缓存复用。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **仅限 Bob Work 桌面端。** 其他应用不提供 `ctx.siteBrowser`；插件需处理它不存在的情况。
- **不做网站自动化。** 服务只加载、滚动和读取页面，从不填写表单、点击、登录或完成人机验证。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
