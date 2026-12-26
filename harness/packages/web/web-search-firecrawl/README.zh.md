---
description: "ctx.web 的 Firecrawl 搜索后端：配置、凭据引用、搜索返回的内容，以及失败如何到达模型。"
kind: "package-reference"
---

# @deepseek-ai/dsh-web-search-firecrawl

[English](README.md) | 中文

## 概述

有了 `dsh-web-search-firecrawl`，harness 可以用 Firecrawl API Key 通过 web 服务（`ctx.web`）联网搜索。`firecrawl` 提供方每次搜索向 Firecrawl 搜索端点发送一个请求，并返回每条结果的地址、标题和描述。需要由 Firecrawl 账户支付联网搜索时选择它。每次搜索会消耗 Firecrawl 额度，搜索内容会发送给 Firecrawl。面向模型的 `web_search` 工具位于 `dsh-tool-web`。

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

随附的基础组合会挂载本提供方，但不选中它。在 Web 客户端或桌面应用中打开**插件**，选择**网页搜索与获取**，在**网页搜索提供方**下选中 **Firecrawl**，填写 API Key 并保存。密钥写入凭据存储，不会写入配置文件。

### 最小配置

没有该页面的组合在 YAML 中选中本提供方，并通过凭据存储或启动环境提供 `FIRECRAWL_API_KEY`。

```yaml
- name: '@deepseek-ai/dsh-web'
  config:
    searchProvider: firecrawl
- name: '@deepseek-ai/dsh-web-search-firecrawl'
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `apiKeyEnv` | `FIRECRAWL_API_KEY` | API Key 的凭据引用，每次搜索时读取 |
| `baseURL` | `https://api.firecrawl.dev/v2` | 含版本前缀的 API 地址；程序追加 `/search` |

使用自行部署的 Firecrawl 时设置 `baseURL`。不是 HTTP(S) URL 或内嵌凭据的地址会在加载时失败。此处指定的端点会收到 API Key 和每次搜索的内容。生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-web-search-firecrawl)是全部可接受字段的完整来源。

### 搜索返回什么

搜索只请求网页结果，不抓取结果页面。请求的来源上限作为端点的 `limit`，最大 100；没有上限时使用 Firecrawl 自己的默认值。Firecrawl 对一条结果的描述可能是包含页面多个段落的 Markdown。提供方去掉其中的图片，并把每个链接简化为其文字；其余内容作为面向模型的摘要，由 `dsh-tool-web` 限制长度，合并为一行后的前 300 个字符用作界面显示的摘录。

### 失败

失败时抛出 `WebError`。缺少密钥为 `WEB_PROVIDER_CREDENTIAL_MISSING`，已存密钥含有 HTTP 头无法携带的字符为 `WEB_PROVIDER_MISCONFIGURED`；两者都不发送请求。HTTP 失败为 `WEB_PROVIDER_ERROR`，附带 Firecrawl 的错误文本；密钥被拒绝（401）、额度用尽（402）或达到速率限制（429）时，其后说明用户可以怎么做。重定向、网络故障和格式错误的响应同样为 `WEB_PROVIDER_ERROR`。取消的搜索为 `WEB_ABORTED`。搜索失败后不会改用其他提供方。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

### 设计理念

- **每次搜索读取密钥。** 提供方不保留密钥，因此在设置页保存的密钥无需重启即可用于下一次搜索。`ready()` 只询问是否已配置密钥，所以选中 Firecrawl 而没有密钥时不会提供 `web_search`。
- **发送请求前检查密钥。** `fetch` 会在错误中引用非法的头部值，因此含非法字符的密钥会先被拒绝，不会出现在错误消息中。
- **拒绝重定向。** 请求携带凭据，因此 HTTP 客户端在联系重定向目标之前就会失败。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口：配置 schema、基础地址检查、提供方注册 |
| [`src/provider.ts`](src/provider.ts) | `FirecrawlSearchProvider`：请求、响应校验、失败 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [Web 子系统](../../../docs/subsystems/web.zh.md)——搜索请求与结果的词汇以及错误代码。
- [Web 包映射](../README.zh.md)——web 包家族及各自职责。
- [dsh-web](../web/README.zh.md)——本提供方注册到的 web 服务及其提供方选择。
- [dsh-client-ui-settings-web-search](../../client/ui-settings-web-search/README.zh.md)——选择本提供方并保存其密钥的设置页。
- [生成的配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-web-search-firecrawl)——全部可接受的配置字段。

-----

<a id="model-experience"></a>
## 模型体验

间接影响，经由 `dsh-tool-web`：它在搜索结果包装中渲染本提供方的来源。失败的搜索以错误消息到达模型；需要用户更换密钥时，消息会指明设置页。

#### KV 缓存影响

不直接使缓存失效；选中本提供方时，保存或移除密钥会改变是否提供 `web_search`，从而改变 `dsh-tool-web` 注册的工具列表。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **只提供搜索**——本包不注册抓取提供方，`web_fetch` 不使用 Firecrawl 的抓取能力。
- **没有地区、时间或来源筛选**——每次搜索都使用 Firecrawl 对这些参数的默认值，包括其默认国家，并且只请求网页结果。
- **不显示额度**——设置页和搜索结果都不显示一次搜索消耗的额度或剩余额度。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

`tests/firecrawl.e2e.ts` 调用真实端点；未设置 `FIRECRAWL_API_KEY` 时跳过。

</details>
