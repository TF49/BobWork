---
description: "已登录 Bob API 账号的用量：用量面板中的请求记录、每日用量、CSV 导出和花费上限，Session 面板中每个任务的花费，以及 Bob API 路由每个模型步骤前的上限检查。"
kind: "package-reference"
---

# @deepseek-ai/dsh-bob-usage

[English](README.md) | 中文

## 概述

显示 Bob API 账号花了多少钱，并让花费不超过用户设定的上限。用量面板从站点读取账号的请求记录和每日用量，两者都可以保存为 CSV 文件。Bob API 路由的每个模型请求按其 Bob API 请求 ID 记在所属任务下，任务指一个对话及其子任务；Session 面板的花费分区列出这些请求，在站点日志确认之前按 token 数和单价估算。在每个这样的步骤之前，花费一旦达到单任务或每日上限，服务就询问是否继续。

## 目录

- [使用此包](#use-this-package)
- [站点读取](#site-reads)
- [用量面板](#the-usage-panel)
- [任务花费](#task-costs)
- [花费上限](#spending-caps)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用此包

base bundle 以 `bob-usage` 挂载本服务；headless bundle 将其与 `bob-account` 一起禁用：

```yaml
- id: bob-usage
  name: '@deepseek-ai/dsh-bob-usage'
  config:
    root: !!js dshPath('data', 'bob-usage')
```

| 配置字段 | 默认值 | 含义 |
|---|---|---|
| `root` | 必填 | 存放任务请求文件和花费上限的绝对路径目录。 |
| `taskRetentionDays` | `90` | 任务请求文件在最后一次请求之后保留的天数。 |
| `maxExportRows` | `50000` | 一个 CSV 文件最多包含的行数。 |
| `todayMaxAgeMs` | `60000` | 每日上限复用站点当天花费合计的毫秒数，超过后重新读取。 |
| `matchDelayMs` | `5000` | 任务花费显示后，过多少毫秒再把其请求与站点日志对账。 |
| `matchRetryMs` | `30000` | 最近十分钟内的请求仍未对上时，两次对账之间的毫秒数。 |
| `dailyEndpointRetryMs` | `600000` | 站点没有每日用量接口时，多少毫秒内不再请求该接口。 |

服务依赖 `bobAccount`，并在 `sessions` 和 `userQuestions` 已挂载时读取它们。`root` 为相对路径时挂载失败。服务为 `ctx.bobUsage`，Remote 命名空间为 `bobUsage`。所有 Remote 方法对非所有者调用方返回 `bobUsage/owner-only`，对格式不正确的查询、列名或上限返回 `bobUsage/invalid`。

<a id="site-reads"></a>
## 站点读取

`ctx.bobAccount.usageContext()` 提供站点 origin、模型请求所用 Key 的名称、币种、每美元的额度单位、人民币汇率和每个模型的单价；`ctx.bobAccount.readUsage()` 用登录会话读取五个账号路径之一：`/api/log/self`、`/api/log/self/stat`、`/api/log/self/export`、`/api/data/self` 和 `/api/data/self/daily`。两者都不返回凭据。没有账号时读取结果为 `signed-out`，站点没有应答时为 `unavailable`；各方法原样返回这两种结果，站点拒绝时返回 `refused` 并附带站点自己的消息。

| 方法 | 结果 |
|---|---|
| `logs(query)` | 从 `/api/log/self` 读取的一页 100 条计费请求，最新的在前：时间、模型、Key 名称、输入和输出 token、金额、耗时和请求 ID。查询指定页码、不超过 31 天的时间段、模型，以及是否只计 Bob Work 的 Key。 |
| `daily(query)` | 最近 1 到 30 天中每个本地日期的请求数、token、金额和各模型金额，最早的在前，以及该时间段各模型的合计。 |
| `exportLogs(query, columns)` | 按请求记录查询生成的 CSV 文件，最新的在前，最多 `maxExportRows` 行。站点的 NDJSON 导出有应答且最后一行报告成功时使用它；否则服务逐页读取日志。 |
| `exportDaily(query, columns)` | 每日用量的 CSV 文件，每个日期和模型一行。 |

`daily` 以用户的 UTC 偏移读取 `/api/data/self/daily`，只计 Bob Work 的 Key 时附带其名称。站点对该路径返回 HTTP 404 时，服务在 `dailyEndpointRetryMs` 内不再请求它，改为把 `/api/data/self` 的按小时数据汇总成本地日期，范围是整个账号，并返回 `onlyBobWork: false`。调用方以用户的语言传入 CSV 列名；花费列名后附加币种。CSV 文件以字节顺序标记开头，电子表格程序可以正确读取中文。

<a id="the-usage-panel"></a>
## 用量面板

client bundle 挂载 `bobUsage` Remote 命名空间，并在侧边栏 order 20 处、任务面板之后加入用量面板。面板有三个页签：请求记录、每日用量和花费上限。请求记录可按时间段（今天、7 天、30 天）和模型筛选，并可翻页。每日用量覆盖 7 天或 30 天，每天画一根柱，并列出该时间段的模型。两个页签都有「只看 Bob Work」开关，默认打开；站点数据只能按整个账号统计时，每日用量会注明。两个页签都通过 `ctx.fileActions` 导出 CSV 文件，平台支持时使用「另存为」。未登录、连不上站点和站点拒绝各自显示对应的提示；后两种附带「重试」按钮。

<a id="task-costs"></a>
## 任务花费

`llm-pi-ai` 对每次有应答的推理调用发出 `llm-pi-ai/response`。对于 Session 中 Bob API 路由 provider 的 2xx 应答，服务读取 `X-Oneapi-Request-Id` 响应头，把请求 ID、时间、模型和 token 用量记在任务下：任务是该 Session 本身，子任务则沿父 Session 向上找到发起它的 Session，最多 16 层。每个任务在 `root` 下对应一个文件 `tasks/<task>.json`，以原子方式写入，权限为 `0600`；超过 `taskRetentionDays` 没有写入的文件在启动时删除。

`watchTask(sessionId)` 以流的形式提供任务花费，先给出当前花费，之后每次变化再给出一次。请求对上账单后，金额为站点计费的额度换算成站点币种的金额；否则按其 token 数和模型单价估算，并标为估算；输入超过模型第一档的请求整次按第二档的价格估算，没有单价的模型没有金额。流打开期间如有估算的请求，服务在花费显示 `matchDelayMs` 后按这些请求的时间读取日志，最多 20 页；最近十分钟内的请求仍未对上时，每隔 `matchRetryMs` 再读一次。

Session 面板的花费分区位于 order 410、记忆分区之后，最新的在前列出任务的请求及其模型和金额；悬停卡片显示时间、token、请求 ID 以及金额为何是估算。超过六条请求时，五条之后折叠。分区标题显示请求数和合计。未登录时显示登录提示；第一条请求之前分区不显示任何内容。

<a id="spending-caps"></a>
## 花费上限

`limits()` 和 `setLimits(limits)` 读取和保存 `root` 下 `limits.json` 中以站点币种表示的单任务上限和每日上限；null 表示不限，上限必须是不超过一百万的正数。在 provider 为 Bob API 路由的每个模型步骤之前，服务把任务的花费与单任务上限比较，把 Bob Work 当天的花费与每日上限比较。当天花费为 `/api/log/self/stat` 中 Bob Work 的 Key 自本地零点起的站点合计，在 `todayMaxAgeMs` 内复用，再加上读取之后记录的请求。两种金额都包含估算。

花费达到上限时，服务通过 `ctx.userQuestions` 询问用户：「继续」表示该任务或当天不再询问，「提高上限」把上限设为上限两倍与已花费一倍半中较大的一个，向上取两位有效数字，输入金额则把上限设为该金额，「停止」让本轮以失败 `SPENDING_LIMIT` 结束，代替这一步的模型请求。这一步的消息留在对话中，点击「继续生成」会重新检查并再次询问。两个上限都达到时，先询问单任务上限，再询问每日上限。子任务的步骤或没有提问服务的步骤不询问，直接停止；发起子任务的对话会在它自己的下一步询问。没有登录账号时，检查放行这一步；决策已携带失败的步骤不发送请求，因此不做检查。

`allowsSpending(sessionId, provider)` 为智能体循环之外的请求（例如交付验收）做同样的检查，但不询问用户：Bob API 路由的上限已达到、且用户没有为该任务或当天选择继续时，返回 false。

<a id="model-experience"></a>
## 模型体验

无。服务在每次请求之后读取响应头和 token 用量，不添加任何消息、工具或系统提示词文本；因上限停止的步骤不发送模型请求，它的消息会包含在下一次请求中。

#### KV Cache 影响

模型请求前缀不变。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 站点没有 `/api/data/self/daily` 时，每日用量只能按整个账号统计，「只看 Bob Work」对每日用量页签不起作用。
- 上限计入站点日志尚未确认的请求的估算金额；没有单价的模型在请求对上账单之前按零计算。
- 以非 2xx 状态被拒绝的请求不会记录，因为 pi-ai 不为其报告应答。
- 子任务无法询问上限，因此直接停止，由父对话在下一步询问。
- 上限询问使用中文，即 Bob API 站点的语言。
- 日志只保留 30 天；更早的任务中从未对上的请求保留估算金额。

<a id="dev-note"></a>
### 开发备注

`tests/money.host.spec.ts`、`tests/site.host.spec.ts`、`tests/ledger.host.spec.ts` 和 `tests/limits.host.spec.ts` 覆盖金额、站点列表、任务文件和上限询问。`tests/service.host.spec.ts` 在真实 agent loop 上用脚本化模型和桩账号运行 Remote 方法、任务花费、对账和上限。`tests/task-cost.client.spec.tsx`、`tests/usage-page.client.spec.tsx` 和 `tests/mount.client.spec.tsx` 覆盖花费分区、用量面板和 Remote 挂载。`tests/bob-usage.e2e.ts` 通过 Loader 启动 headless profile，让 `bob-account` 登录 `@deepseek-ai/dsh-bob-account` 的模拟 Bob API 站点，运行一轮，并检查其请求与站点日志、每日用量和 CSV 文件对得上。
