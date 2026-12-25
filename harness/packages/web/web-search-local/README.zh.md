---
description: "ctx.web 的免凭据本地搜索后端：它如何在应用浏览器中或通过 HTTP 读取百度、必应、搜狗和 DuckDuckGo 的结果页，以及如何处理人机验证。"
kind: "package-reference"
---

# @deepseek-ai/dsh-web-search-local

[English](README.md) | 中文

## 概述

有了 `dsh-web-search-local`，harness 无需搜索 API 或凭据即可通过 web 服务（`ctx.web`）联网搜索。`local` 提供方从这台电脑读取搜索引擎的结果页，并返回每条结果的地址、标题和摘要。当应用以 `ctx.webSearchBrowser` 提供浏览器时（Bob Work 桌面端即如此），页面在隐藏窗口中加载；否则通过 HTTP 请求页面。当账户或模型路由没有可用的搜索 API 时选择它。搜索内容会发送给这些搜索引擎。面向模型的 `web_search` 工具位于 `dsh-tool-web`。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在已加载 web 服务的组合中挂载本提供方，并用 `searchProvider: local` 选中它。没有这项固定时，`dsh-web` 在 DeepSeek 路由上优先选择 DeepSeek 搜索提供方，并在该提供方未就绪时隐藏 `web_search`。

### 何时选择

当部署必须在没有搜索 API 密钥或提供方账户的情况下搜索时选择本后端，例如通过其他网关路由模型的桌面产品。它始终就绪：不发送凭据，也无需配置。

### 最小配置

```yaml
- name: '@deepseek-ai/dsh-web'
  config:
    searchProvider: local
- name: '@deepseek-ai/dsh-web-search-local'
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `browserEngines` | `[baidu, bing, sogou]` | 应用提供浏览器时依次尝试的引擎；保存后对下一次搜索生效 |
| `httpEngines` | `[bing, duckduckgo]` | 通过 HTTP 依次尝试的引擎 |
| `minResults` | `5` | 收集到这么多来源后不再尝试下一个引擎；请求的上限更小时以请求为准 |
| `pageTimeoutMs` | `15,000` | 单个页面加载的截止时间 |
| `engineIntervalMs` | `1,000` | 同一引擎两次页面加载之间的最短间隔 |
| `verificationPauseMs` | `1,800,000` | 出现人机验证的引擎被跳过的时长 |
| `userAgent` | `deepseek-harness/…` | HTTP 页面请求的 `User-Agent` 头 |
| `acceptLanguage` | `zh-CN,zh;q=0.9,en;q=0.8` | HTTP 页面请求的 `Accept-Language` 头 |
| `maxPageBytes` | `3,000,000` | HTTP 页面正文最多读取的字节数 |
| `maxRedirects` | `3` | HTTP 页面请求最多跟随的重定向次数，每次都必须指向引擎地址 |

引擎列表为空时加载即失败，也不能保存为空列表。生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-web-search-local)是全部可接受字段的完整来源。

### 搜索返回什么

一次搜索按配置顺序尝试各引擎，直到按地址去重后收集到的来源达到 `minResults`。每个来源包含结果地址、标题，以及页面显示摘要时的摘要。必应和 DuckDuckGo 的跳转链接会被解码为目标地址；百度和搜狗的结果使用页面列出的目标地址，未列出时使用引擎的跳转链接。当某个引擎答复没有找到结果、且没有任何引擎找到来源时，结果为空。

### 人机验证

显示人机验证而非结果的引擎会被跳过 `verificationPauseMs`。当没有引擎答复且其中一个显示了验证时，搜索以 `WEB_SEARCH_VERIFICATION_REQUIRED` 失败，应用的浏览器在每次暂停期间询问用户一次，是否在可见窗口中打开验证页。提供方从不完成验证。用户关闭该窗口后，下一次搜索会带着验证设置的 Cookie 再次尝试该引擎。通过 HTTP 时，错误会告诉模型应用无法显示验证。

### 失败

失败时抛出 `WebError`：如上所述的 `WEB_SEARCH_VERIFICATION_REQUIRED`；没有引擎答复时附带各引擎失败原因的 `WEB_PROVIDER_ERROR`；调用方中止后的 `WEB_ABORTED`。HTTP 页面加载还会因地址不在引擎主机上而以 `WEB_BLOCKED_URL` 失败，超过 `maxRedirects` 时以 `WEB_REDIRECT_BLOCKED` 失败，超过 `pageTimeoutMs` 时以 `WEB_FETCH_TIMEOUT` 失败；提供方按引擎记录这些失败并尝试下一个引擎。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节——点击展开</summary>

### 设计理念

- **窗口归应用所有。** 本包只解析页面，从不打开窗口。拥有浏览器的应用实现 `WebSearchBrowser` 并以 `ctx.webSearchBrowser` 提供；Bob Work 桌面端的主进程在 `persist:bob-search` 会话上的隐藏沙箱窗口中加载每个页面，并返回渲染后的文档。
- **一份引擎主机清单。** `src/domains.ts` 列出每个引擎提供结果页、验证页和跳转的主机。HTTP 加载器只跟随这些 HTTPS 地址，桌面主进程导入同一份清单来限制其窗口的导航。该模块没有依赖，因此主进程导入它时不会带入页面解析器。
- **不运行脚本的解析。** 页面用 `@mixmark-io/domino` 解析，不运行任何页面脚本；桌面主进程在隔离环境中读取文档。

### 源码地图

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口：配置 schema、引擎列表校验、提供方注册 |
| [`src/provider.ts`](src/provider.ts) | `LocalSearchProvider`：引擎顺序、节流、去重、验证暂停、失败 |
| [`src/engines.ts`](src/engines.ts) | 每个引擎的结果页地址与读取器 |
| [`src/domains.ts`](src/domains.ts) | 引擎主机与 HTTPS 地址检查 |
| [`src/http-loader.ts`](src/http-loader.ts) | `HttpSearchPageLoader`：有界的 HTTP 页面加载与受检重定向 |
| [`src/types.ts`](src/types.ts) | `WebSearchBrowser`、页面请求与页面类型，以及 `ctx.webSearchBrowser` 声明 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [Web 子系统](../../../docs/subsystems/web.zh.md)——搜索请求与结果的词汇及错误码。
- [Web 包地图](../README.zh.md)——web 包家族及各自角色。
- [dsh-web](../web/README.zh.md)——本提供方注册到的 web 服务及其提供方选择。
- [dsh-tool-web](../tool-web/README.zh.md)——渲染本提供方来源的面向模型的 `web_search` 工具。
- [生成的配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-web-search-local)——全部可接受的配置字段。

-----

<a id="model-experience"></a>
## 模型体验

间接通过 `dsh-tool-web`，它在搜索结果包装中渲染本提供方的来源。搜索失败时，模型看到其错误消息；验证错误会说明哪些引擎要求验证、是否已请用户完成验证，以便模型告知用户并稍后再次搜索。

#### KV 缓存影响

无直接失效；选择本提供方会让 `web_search` 在原本隐藏它的路由上可用，从而改变 `dsh-tool-web` 注册的工具列表。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **结果页标记会无预告地变化**——每个引擎读取器依赖引擎当前的元素名。引擎更改它们时，其读取器找不到结果，提供方转而尝试下一个引擎。
- **引擎会限制自动化搜索**——百度和搜狗对大多数 HTTP 请求返回验证，因此 HTTP 引擎列表默认使用必应和 DuckDuckGo。频繁搜索时浏览器会话也会遇到验证。
- **不支持选择地区或语言**——结果页地址是固定的；必应结果以简体中文请求。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景——点击展开</summary>

无。

</details>
