---
description: "Bob Work 的通知：较长任务完成或失败、定时任务失败或没有运行时显示系统通知，定时任务结果发送到企业微信、飞书和钉钉群机器人，以及能停止运行中任务的钉钉机器人。"
kind: "package-reference"
---

# @deepseek-ai/dsh-bob-notify

[English](README.md) | 中文

## 概述

在用户不看着应用时告诉他工作结束了。较长的任务完成或失败，以及定时任务失败或没有运行时，通过 Desktop Host 提供的 `systemNotifier` 服务显示系统通知。每次定时运行的结果或失败发送到「通知」设置中保存的企业微信、飞书和钉钉群机器人，以 Stream 模式连接的钉钉机器人按命令列出并停止正在运行的任务。

## 目录

- [使用此包](#use-this-package)
- [系统通知](#system-notifications)
- [群机器人](#group-robots)
- [从钉钉停止](#stop-from-dingtalk)
- [设置](#the-settings)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用此包

base bundle 以 `bob-notify` 挂载本服务；headless bundle 将其禁用：

```yaml
- id: bob-notify
  name: '@deepseek-ai/dsh-bob-notify'
```

| 配置字段 | 默认值 | 含义 |
|---|---|---|
| `taskDone` | `true` | 较长的任务完成或失败时是否显示系统通知。「通知」中的开关编辑它。 |
| `scheduleFailures` | `true` | 定时任务失败或没有运行时是否显示系统通知。「通知」中的开关编辑它。 |
| `longTaskMs` | `60000` | 一轮至少持续多少毫秒，其结束才显示系统通知。 |
| `language` | `zh` | 通知、机器人消息和停止命令回复的语言：`zh` 或 `en`。 |
| `maxReportChars` | `600` | 定时任务完成消息中智能体最后一段文字的最多字符数。 |
| `requestTimeoutMs` | `10000` | 每个机器人请求的时限。 |
| `dingtalkGateway` | 钉钉开放 API | 钉钉 Stream 模式建立连接 API 的地址。 |
| `reconnectMs` | `10000` | 钉钉连接关闭或失败后重新建立前的等待时间。 |

服务需要 `credentials`，它把保存的机器人和钉钉应用的凭据放在一条记录 `bob-notify/im` 中。挂载了 `systemNotifier`、`schedule` 和 `agents` 时服务会读取它们。`@deepseek-ai/dsh-bob-notify/types` 声明 `systemNotifier` 服务：`notify({ title, body })` 解析为通知是否已显示。

<a id="system-notifications"></a>
## 系统通知

服务跟随每个顶层 Session 已提交的事件；子智能体 Session 被忽略。持续至少 `longTaskMs` 并以原因 `completed` 结束的一轮显示「任务完成」，带最近的请求和用时；以 `error` 结束的显示「任务失败」，带错误。被停止或阻塞的一轮，以及在花费上限处结束（`SPENDING_LIMIT`）的一轮，不显示任何内容。以 `error` 结束的定时运行显示「定时任务失败」，到期投递无法排队时发出的 `schedule/delivery-failed` 事件显示「定时任务没有运行」；两者遵循 `scheduleFailures` 而不是 `taskDone`。定时运行以其最近一次投递启动它的任务标题命名，否则以最近的请求命名。

Desktop Host 通过 Main 提供 `systemNotifier`，应用窗口有焦点时不显示任何内容。没有提供者时（例如 Web 应用）不会出现系统通知。

<a id="group-robots"></a>
## 群机器人

每次定时运行，无论长短，都给每个保存的机器人发送一条文本消息：完成时为任务和用时，并带最多 `maxReportChars` 字的智能体最后一段文字；失败时为错误；被停止或暂停时为一行说明。无法排队的投递也发送一条。保存机器人时填写平台、Webhook 地址和可选的签名密钥：

| 平台 | 接受的地址 | 签名 |
|---|---|---|
| 企业微信 | `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…` | 无 |
| 飞书 | `https://open.feishu.cn/open-apis/bot/v2/hook/…`，或 `open.larksuite.com` 上的相同路径 | 请求体中的 `timestamp` 和 `sign` |
| 钉钉 | `https://oapi.dingtalk.com/robot/send?access_token=…` | 查询参数中的 `timestamp` 和 `sign` |

其他主机上的地址、带凭据或端口的地址、没有令牌的地址或 HTTP 地址都会被拒绝。请求不跟随重定向。机器人 API 以非零 `errcode` 或 `code` 应答时算作失败；失败的消息会记入日志，不会重发。

<a id="stop-from-dingtalk"></a>
## 从钉钉停止

保存钉钉企业内部应用的 Client ID 和 Client Secret 后，服务建立 Stream 模式连接：向 `dingtalkGateway` 请求端点和票据，打开 WebSocket，应答网关的 ping，并在连接关闭或失败 `reconnectMs` 后建立新连接。发给机器人的每条消息都会被确认，并通过其会话 Webhook 回复，该地址必须在 `oapi.dingtalk.com` 上。`tasks` 或 `任务` 列出正在运行的顶层 Agent 并编号；`stop` 或 `停止` 停止全部，`stop 2` 停止第二个。停止以用户停止的方式取消 Agent，并保留其排队的消息。其他文字会收到命令列表。

<a id="the-settings"></a>
## 设置

浏览器部分在通用设置的「通知」分组中添加两项。Host 提供 `bob-notify` 配置时，两个开关写入 `taskDone` 和 `scheduleFailures`，显示 Host 接受的值，保存没有生效时会说明。机器人设置按平台、主机和令牌的后四位列出保存的机器人，带「发送测试消息」和「移除」；一个表单用于添加。钉钉部分显示连接状态、应用凭据表单，以及「刷新状态」和「断开并移除」。每个 Remote 方法都以 `bobNotify/owner-only` 拒绝非所有者调用方，以 `bobNotify/invalid` 拒绝格式错误的输入；没有方法返回地址、令牌或密钥。

<a id="model-experience"></a>
## 模型体验

无。服务在 Session 事件提交之后读取它们，不添加任何消息、工具或系统提示词文本；停止任务与「停止」按钮一样取消其 Agent。

#### KV Cache 影响

模型请求前缀不变。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 远程停止只能通过钉钉机器人进行。飞书长连接发送 protobuf 帧，企业微信智能机器人回调需要公网地址；两者都没有实现。
- 机器人只接收定时运行；较长的对话轮只发送系统通知。
- 只在应用运行时跟随各轮。应用关闭期间到期的定时任务在应用再次启动时运行一次，并在任务的投递记录中标出；错过的各个时间不逐一通知。
- Host 没有界面语言的信号，因此由 `language` 设置，默认为中文。
- 被机器人 API 拒绝或超时的消息不会重发。

<a id="dev-note"></a>
### 开发备注

`tests/text.host.spec.ts`、`tests/im.host.spec.ts`、`tests/store.host.spec.ts` 和 `tests/watcher.host.spec.ts` 覆盖文本、Webhook 与签名、凭据记录和各轮跟踪。`tests/remote-stop.host.spec.ts` 让 Stream 客户端连接本地 WebSocket 服务器运行。`tests/service.host.spec.ts` 用替身服务覆盖通知、机器人消息、仅限所有者的 Remote 方法和停止命令。客户端测试覆盖开关、机器人设置和 Remote 挂载。`tests/bob-notify.e2e.ts` 通过 Loader 在 headless profile 上启动服务，使用记录用的 `systemNotifier`，并检查一轮完成后的通知。
