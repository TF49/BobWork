---
description: "Bob Work 的交付验收：一个轮次交付文件后，由一次独立的模型请求对照用户的请求检查这些文件，列出依据和来源，二者都记入 Session 日志，并在轮次下方显示卡片。"
kind: "package-reference"
---

# @deepseek-ai/dsh-bob-acceptance

[English](README.md) | 中文

## 概述

检查一个已完成的轮次是否交付了用户要求的内容。顶层轮次完成、并且写入、修改或展示了文件之后，插件另发一次请求，让一个只看得到请求、智能体的结束报告和交付文件的模型列出各项要求，并逐项根据文件给出判断、依据和来源。请求和结论都是 Session 日志记录，轮次下方的卡片显示结论。这次请求计入任务花费，达到花费上限后跳过。常规设置里的开关可以关闭验收。

## 目录

- [使用此包](#use-this-package)
- [检查哪些轮次](#what-is-checked)
- [验收请求](#the-check-request)
- [Session 记录](#session-records)
- [卡片和开关](#the-card-and-the-switch)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用此包

base bundle 以 `bob-acceptance` 挂载本插件；headless bundle 将其禁用：

```yaml
- id: bob-acceptance
  name: '@deepseek-ai/dsh-bob-acceptance'
```

| 配置字段 | 默认值 | 含义 |
|---|---|---|
| `enabled` | `true` | 是否检查交付了文件的已完成轮次。常规设置中的开关修改此字段，每次检查开始时读取。 |
| `delayMs` | `3000` | 轮次完成后等待多少毫秒再检查，使该轮的改动文件记录先写入。 |
| `maxFiles` | `20` | 一次检查最多列出的交付文件数。 |
| `maxFileBytes` | `16384` | 每个交付文件最多读取的字节数。 |
| `maxTotalBytes` | `98304` | 一次检查所有交付文件合计最多读取的字节数。 |
| `maxMessageChars` | `8000` | 请求、每条之前的请求和结束报告各自最多保留的字符数。 |
| `maxEarlierRequests` | `3` | 作为上下文显示的之前用户消息的最大条数。 |
| `maxChecks` | `12` | 一个回答最多列出的要求数。 |
| `maxTextChars` | `1000` | 总结和每项要求中每段文本最多保留的字符数。 |
| `maxOutputTokens` | `4096` | 验收请求的输出 token 上限。 |
| `timeoutMs` | `180000` | 一次验收请求的时间限制。 |
| `provider`、`model` | 无 | 验收请求的模型路由，须同时设置。不设置时使用 Session 最近一次请求的路由。 |

本插件需要 `llm` 和 `workingDirectory`。`workspaceChanges` 和 `bobUsage` 挂载时，插件分别从中读取轮次的改动文件和花费上限。只设置 `provider` 和 `model` 之一会在挂载时失败。

<a id="what-is-checked"></a>
## 检查哪些轮次

插件跟随每个顶层 Session 已提交的事件；子智能体的 Session 不检查。一个轮次满足以下条件时会被检查：以 `completed` 原因结束，该轮或之前的轮次有用户消息，并且至少交付了一个文件。交付文件按以下顺序去重：`deliverables/presented` 事件中的文件，成功的 `write`、`edit` 和 `str_replace_editor` 调用指定的文件（结果元数据中的路径是绝对路径时使用该路径），以及该轮 `workspace/changes` 记录中的文件。相对路径按 Session 的工作目录解析。没有回应新用户消息的轮次（例如继续执行）按之前最近的一条用户消息检查。

所有 Session 的检查依次执行。延迟结束前开始的新轮次会取消上一轮尚未开始的检查，已关闭的 Session 不再写入任何记录。

<a id="the-check-request"></a>
## 验收请求

请求发往配置的路由，或 Session 最近一次请求的路由，用途为 `bob-acceptance`，并带上 Session 的 id，因此 `bob-usage` 等请求计费会把它计入该任务。发送前会询问 `bobUsage.allowsSpending` 该路由是否可以花费；达到上限时，该轮记为已跳过，不发请求，也不询问用户。

请求包含固定的系统提示词和一条来源为 `bob-acceptance` 的用户消息。消息中，`<request>` 放该轮的用户消息，`<earlier_requests>` 放之前的用户消息，`<agent_report>` 放智能体最后一段文本，`<deliverables>` 中每个交付文件是一个带行号的 `<file>`。每个文件最多读取 `maxFileBytes`，所有文件合计最多 `maxTotalBytes`；被截断的文件在最后一个完整行处结束，并注明省略了后面的行。二进制、不存在或无法读取的文件、目录，以及超出合计限制的文件只列出路径和原因，不含内容。会提前闭合这些标签的文本会被转义。

回答必须包含一个 JSON 对象，含 `verdict`（`pass`、`partial` 或 `fail`）、`summary` 和 `checks`；每项 check 含 `requirement`、`result`（`met`、`partial`、`unmet` 或 `unknown`）、`evidence` 和 `sources`。对象外的文本（例如代码围栏）会被忽略。空白的要求会被丢弃，最多保留 `maxChecks` 项、每项最多八个来源，每段文本截断到 `maxTextChars`。

<a id="session-records"></a>
## Session 记录

| 事件 | 时机 | 数据 |
|---|---|---|
| `bob-acceptance/request` | 请求发送前 | `turn`、`files`、`route`、`system`、`messages`、`maxTokens`、`timeoutMs`：发给模型的全部内容。 |
| `bob-acceptance/result` | 检查结束时 | `turn` 和 `outcome`：`checked` 带结论；`failed` 带 `invalid-answer`、`request-failed` 或 `timeout`；`skipped` 带 `spending-cap`。 |

两种记录都只写入日志，不会进入 Session 自己的模型上下文。因关闭而停止的检查不写入结果。

<a id="the-card-and-the-switch"></a>
## 卡片和开关

客户端通过一个轮次 Definition 读取这两种记录，并在 `conversation.chat.turnTail` 的 order 30 位置加入卡片，排在改动文件卡片之后。卡片显示结论和总结；“查看依据”列出每项要求及其结果、依据和来源，指向绝对路径或主目录相对路径的来源可以打开对应文件。请求还没有结果时，卡片显示正在检查；超过 `timeoutMs` 再加五秒仍没有结果时（例如重启之后），卡片显示检查已中断。失败或跳过的检查会说明原因。卡片上的说明指出结论由另一个模型给出，可能出错。

Host 提供 `bob-acceptance` 配置时，常规设置页在 order 80 位置显示一个写入 `enabled` 的开关。开关显示 Host 接受的值，保存没有生效时会提示。

<a id="model-experience"></a>
## 模型体验

### 交付验收

#### 模型看到什么

验收请求是用途为 `bob-acceptance` 的独立请求：固定的系统提示词，加一条包含请求、之前的请求、结束报告和交付文件的用户消息。Session 自己的请求看不到它的任何内容。

#### Token 影响

每个被检查的轮次发送一次请求，输入为最多 `maxTotalBytes` 的文件文本（默认值下约 25,000 到 35,000 个 token）加上各条消息，输出最多 `maxOutputTokens`，计入验收路由的账号。

#### KV Cache 影响

验收请求与 Session 的请求没有共同前缀，Session 的上下文不变。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 只跟随应用运行期间的轮次；应用启动前完成的轮次，以及关闭时延迟仍未结束的轮次，不会被检查。
- 智能体通过 shell 命令改动的文件，只有在该轮的改动文件记录包含它时才计入，这需要 `workspace-changes` 和 Git 工作树。
- 验收模型最多看到 `maxTotalBytes` 的文件内容，看不到项目的其他部分；依赖其他文件或需要运行结果才能判断的要求，会被判为无法判断，或只根据文本判断。
- 结论来自模型，可能出错；它供用户参考，不会据此自动采取行动。
- 检查在轮次结束后运行，智能体看不到结果；要修正发现的问题，需要用户再发一条消息。

<a id="dev-note"></a>
### 开发备注

`tests/prompt.host.spec.ts` 固定系统提示词，并覆盖请求文本和回答解析。`tests/files.host.spec.ts` 覆盖字节限制和不含内容的文件。`tests/checker.host.spec.ts` 覆盖哪些轮次会被检查、交付文件、失败、超时、花费上限和关闭，`tests/plugin.host.spec.ts` 覆盖配置和可选服务。客户端测试覆盖 Definition、卡片、开关和撤下。`tests/bob-acceptance.e2e.ts` 通过 Loader 在 headless profile 上启动本插件，并检查一个写入文件的轮次。
