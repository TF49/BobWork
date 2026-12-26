---
description: "Notifications of Bob Work: a system notification when a long task finishes or fails and when a scheduled task fails or does not run, scheduled-task results sent to WeCom, Feishu, and DingTalk group robots, and a DingTalk robot that stops running tasks."
kind: "package-reference"
---

# @deepseek-ai/dsh-bob-notify

English | [中文](README.zh.md)

## Summary

Tell the user when work ends without the app in front of them. A long task that finishes or fails, and a scheduled task that fails or does not run, show a system notification through the `systemNotifier` service the Desktop Host provides. The result or failure of each scheduled run goes to the WeCom, Feishu, and DingTalk group robots saved in the Notifications settings, and a DingTalk robot connected in Stream mode lists the running tasks and stops them on command.

## Table of Contents

- [Use this package](#use-this-package)
- [System notifications](#system-notifications)
- [Group robots](#group-robots)
- [Stop from DingTalk](#stop-from-dingtalk)
- [The settings](#the-settings)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

The base bundle mounts the service as `bob-notify`; the headless bundle disables it:

```yaml
- id: bob-notify
  name: '@deepseek-ai/dsh-bob-notify'
```

| Config field | Default | Meaning |
|---|---|---|
| `taskDone` | `true` | Whether a long task that finished or failed shows a system notification. The Notifications switch edits it. |
| `scheduleFailures` | `true` | Whether a scheduled task that failed or did not run shows a system notification. The Notifications switch edits it. |
| `longTaskMs` | `60000` | Milliseconds a turn must last before its end shows a system notification. |
| `language` | `zh` | Language of notifications, robot messages, and stop-command replies: `zh` or `en`. |
| `maxReportChars` | `600` | Most characters of the agent's last text in the message of a finished scheduled task. |
| `requestTimeoutMs` | `10000` | Time limit of each robot request. |
| `dingtalkGateway` | DingTalk's open API | Address of DingTalk's Stream mode connection-open API. |
| `reconnectMs` | `10000` | Delay before a closed or failed DingTalk connection is opened again. |

The service needs `credentials`, which holds the saved robots and the DingTalk application's credentials in one record, `bob-notify/im`. It reads `systemNotifier`, `schedule`, and `agents` when they are mounted. `@deepseek-ai/dsh-bob-notify/types` declares the `systemNotifier` service: `notify({ title, body })` resolves to whether the notification was shown.

<a id="system-notifications"></a>
## System notifications

The service follows the committed events of each top-level Session; subagent Sessions are ignored. A turn that lasts at least `longTaskMs` and ends with reason `completed` shows Task finished with the latest request and the duration; one that ends with `error` shows Task failed with the error. A stopped or blocked turn, and one that ended at a spending cap (`SPENDING_LIMIT`), shows nothing. A scheduled run that ends with `error` shows Scheduled task failed, and a `schedule/delivery-failed` event, emitted when a due delivery could not be queued, shows Scheduled task did not run; both follow `scheduleFailures` instead of `taskDone`. A scheduled run is named by the title of the task whose latest delivery started it, otherwise by the latest request.

The Desktop Host provides `systemNotifier` through Main, which shows nothing while the app's window has focus. Without a provider, as in the Web app, no system notification appears.

<a id="group-robots"></a>
## Group robots

Every scheduled run, whatever its length, sends one text message to each saved robot: the task and duration with the agent's last text up to `maxReportChars` when it finished, the error when it failed, and a line when it was stopped or paused. A delivery that could not be queued sends one too. A robot is saved with its platform, its webhook address, and an optional signing secret:

| Platform | Accepted address | Signing |
|---|---|---|
| WeCom | `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…` | None |
| Feishu | `https://open.feishu.cn/open-apis/bot/v2/hook/…` or the same path on `open.larksuite.com` | `timestamp` and `sign` in the body |
| DingTalk | `https://oapi.dingtalk.com/robot/send?access_token=…` | `timestamp` and `sign` in the query |

An address on another host, with credentials or a port, without the token, or over HTTP is refused. Requests do not follow redirects. A robot API that answers with a non-zero `errcode` or `code` counts as a failure; a failed message is logged and is not sent again.

<a id="stop-from-dingtalk"></a>
## Stop from DingTalk

With a DingTalk internal application's Client ID and Client Secret saved, the service opens a Stream mode connection: it asks `dingtalkGateway` for an endpoint and ticket, opens the WebSocket, answers the gateway's pings, and opens a new connection `reconnectMs` after a close or failure. Each message to the robot is acknowledged and answered through its session webhook, which must be on `oapi.dingtalk.com`. `tasks` or `任务` lists the running top-level Agents, numbered; `stop` or `停止` stops all of them, and `stop 2` stops the second. Stopping cancels the Agent as a user stop and keeps its queued messages. Any other text gets the list of commands.

<a id="the-settings"></a>
## The settings

The browser half adds two items to the Notifications group of the general settings. While the Host serves the `bob-notify` configuration, two switches write `taskDone` and `scheduleFailures`, show the value the Host accepted, and say so when a save does not land. The robot settings list the saved robots by platform, host, and the last four characters of their token, with Send test message and Remove; a form adds one. The DingTalk section shows the connection state, a form for the application's credentials, and Refresh status and Disconnect and remove. Every Remote method refuses a caller that is not the owner with `bobNotify/owner-only`, and a malformed input with `bobNotify/invalid`; no method returns an address, token, or secret.

<a id="model-experience"></a>
## Model Experience

None, as the service reads committed Session events after they are written and adds no message, tool, or system prompt text; stopping a task cancels its Agent as the Stop button does.

#### KV Cache effect

No model request prefix changes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Remote stop works only through a DingTalk robot. Feishu's long connection sends protobuf frames, and WeCom's intelligent robot callback needs a public address; neither is implemented.
- Robots receive scheduled runs only; a long conversation turn notifies the system only.
- Turns are followed while the app runs. A scheduled task that came due while the app was closed runs once when it starts again, marked in the task's delivery history; the missed times are not notified one by one.
- The Host has no signal of the interface language, so `language` sets it, and the default is Chinese.
- A message that a robot API refuses or that times out is not sent again.

<a id="dev-note"></a>
### Dev Note

`tests/text.host.spec.ts`, `tests/im.host.spec.ts`, `tests/store.host.spec.ts`, and `tests/watcher.host.spec.ts` cover the text, the webhooks and signing, the credential record, and the turn tracking. `tests/remote-stop.host.spec.ts` runs the Stream client against a local WebSocket server. `tests/service.host.spec.ts` covers the notifications, the robot messages, the owner-only Remote methods, and the stop commands with stand-in services. The client specs cover the switches, the robot settings, and the Remote mounting. `tests/bob-notify.e2e.ts` boots the service through the Loader on the headless profile with a recording `systemNotifier` and checks the notification of a finished turn.
