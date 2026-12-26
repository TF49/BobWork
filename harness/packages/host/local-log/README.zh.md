---
description: "把 Host 的日志记录写入详细日志和关键日志两类本地文件，保留 14 天，便于事后查看应用在本机做过的事。"
kind: "package-reference"
---

# @deepseek-ai/dsh-local-log

[English](README.md) | 中文

## 概述

记录应用在本机做过的事。每个插件本来就通过 `ctx.logger` 上报；产品 profile 没有挂载控制台输出，这些记录因此丢失。本插件把它们追加到 Harness 主目录下 `state/local-log` 中按天划分的文件，分为两类：详细日志包含所有记录，关键日志只包含登录、退出登录和会话丢失等事件。两类都保留 14 天，且不会离开本机。桌面外壳写入相同的文件。

## 目录

- [使用此包](#use-this-package)
- [记录的内容](#what-is-recorded)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用此包

base bundle 以 `local-log` 挂载本插件；headless bundle 将其关闭。

```yaml
- id: local-log
  name: '@deepseek-ai/dsh-local-log'
```

| 配置字段 | 默认值 | 含义 |
|---|---|---|
| `directory` | `$DSH_HOME/state/local-log` | 日志文件所在目录。创建时仅所有者可访问。 |
| `retentionDays` | `14` | 文件保留的天数，包含当天。每天写入第一行时删除更早的文件。 |
| `maxBytes` | `20971520` | 一个类别当天的文件达到该大小后不再增长，最后一行会注明；第二天开始新文件。 |
| `level` | `info` | 详细日志记录的最低级别：`error`、`warn`、`info` 或 `debug`。关键事件在任何设置下都会记录。 |

一行包含带 UTC 偏移的本地时间、级别、上报的插件和消息：

```text
2026-12-05T11:31:07.412+07:00 INFO  [bob-account] sign-in: puzzle answer accepted (pointer mouse, 128 samples over 1830 ms, answered in 412 ms)
```

插件用自己的具名 logger 记录操作：`ctx.logger('my-plugin').info('…')`。用 `/key-event` 入口的 `keyEventLogger(ctx, 'my-plugin')` 得到的 logger 所写的记录是关键事件，会同时写入两类日志。`/file` 入口的 `LocalLog` 可在没有 Host 上下文的进程中写入相同的文件，桌面外壳即如此使用。

<a id="what-is-recorded"></a>
## 记录的内容

| 文件 | 类别 | 内容 |
|---|---|---|
| `detail-<日期>.log` | 详细日志 | 所有不低于 `level` 的 `ctx.logger` 记录：所有插件的警告和错误，以及插件以 `info` 上报的操作；还有桌面外壳的每一行。 |
| `key-<日期>.log` | 关键日志 | 关键事件，以及所有插件的错误。每一行在详细日志中也有。 |

日期是记录产生时的本地日期。[`bob-account`](../../account/bob-account/README.zh.md#local-log) 把登录、登录失败、退出登录和会话丢失作为关键事件上报，把每个登录步骤、会话续期和模型访问准备写入详细日志；`level: debug` 时还会上报每次站点请求的路径、状态码和耗时。

桌面外壳把启动、登录窗口和工作区的打开、退出应用的请求、无法读取的凭证密钥和致命错误作为关键事件上报，把 Host 状态变化和账号状态变化写入详细日志。

早期版本写入 `host.log` 和 `desktop.log`，各带一个 `.1` 旧文件。这些文件不再写入，并在最后一行写入 14 天后删除。

文件以仅所有者可读写的权限写入。写入方必须让消息中不出现密码、cookie、token 和模型 Key；本插件不做过滤。

<a id="model-experience"></a>
## 模型体验

无，因为本插件只把日志记录写入文件，不注册任何面向模型的内容。

#### KV Cache effect

不改变模型请求前缀。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 插件挂载之前产生的记录不会写入。
- 写入失败后停止记录，直到下次启动；原因只向标准错误输出一次。
- 过期文件只在应用运行时删除；应用停用更久后，由下次启动删除。
- 桌面外壳始终使用默认的目录、保留天数和大小上限。如果 Host 在同一目录设置了更长的 `retentionDays`，更早的文件仍会被桌面外壳删除。
- 应用内没有查看或导出这些文件的页面。

<a id="dev-note"></a>
### 开发备注

行格式、按天分文件和保留逻辑位于 `LocalLog`（`src/file.ts`），Host 插件和桌面外壳因此无需共用进程即可写入相同的文件。文件只追加、从不改名，因为另一个进程可能正在写入。
