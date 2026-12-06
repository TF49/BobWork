---
description: "把 Host 的日志记录写入一个限定大小的本地文件，便于事后查看应用在本机做过的关键操作。"
kind: "package-reference"
---

# @deepseek-ai/dsh-local-log

[English](README.md) | 中文

## 概述

记录应用在本机做过的事。每个插件本来就通过 `ctx.logger` 上报；产品 profile 没有挂载控制台输出，这些记录因此丢失。本插件把它们追加到 Harness 主目录下的 `state/local-log/host.log`。桌面外壳以相同的文件类在旁边写入自己的 `desktop.log`。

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
| `maxBytes` | `5242880` | `host.log` 达到该大小后改名为 `host.log.1` 并开始新文件。只保留一个旧文件。 |
| `level` | `info` | 记录的最低级别：`error`、`warn`、`info` 或 `debug`。 |

一行包含带 UTC 偏移的本地时间、级别、上报的插件和消息：

```text
2026-12-05T11:31:07.412+07:00 INFO  [bob-account] sign-in: puzzle answer accepted (pointer mouse, 128 samples over 1830 ms, answered in 412 ms)
```

插件用自己的具名 logger 记录关键操作：`ctx.logger('my-plugin').info('…')`。`/file` 入口的 `LocalLogFile` 可在没有 Host 上下文的进程中写出相同格式的行，桌面外壳即如此使用。

<a id="what-is-recorded"></a>
## 记录的内容

`host.log` 保存所有不低于 `level` 的 `ctx.logger` 记录：所有插件的警告和错误，以及插件以 `info` 上报的操作。[`bob-account`](../../account/bob-account/README.zh.md) 在其中上报每个登录步骤、会话续期、退出登录和模型访问准备；`level: debug` 时还会上报每次站点请求的路径、状态码和耗时。

`desktop.log` 保存桌面外壳的启动、Host 状态变化、登录窗口与工作区切换、账号退出与过期、退出请求和致命错误。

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
- 应用内没有查看或导出这些文件的页面。

<a id="dev-note"></a>
### 开发备注

行格式和轮转逻辑位于 `LocalLogFile`（`src/file.ts`），Host 插件和桌面外壳因此无需共用进程即可写出相同的文件。
