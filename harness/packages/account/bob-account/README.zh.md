---
description: "用用户名和密码登录 Bob API，保持会话，绑定账号的一个模型 Key，并把账号可用的模型发布为模型路由。"
kind: "package-reference"
---

# @deepseek-ai/dsh-bob-account

[English](README.md) | 中文

## 概述

用用户名和密码登录 Bob API 站点（默认 `https://bob-api.com`），跨重启保持会话，绑定账号的一个模型 Key，并把该 Key 可调用的模型发布为模型路由。用户不需要配置地址，也不需要配置 Key。

本服务拥有桌面欢迎窗口和主窗口读取的 `account` Remote 命名空间，因此在 base bundle 中替换 [`deepseek-account`](../deepseek-account/README.zh.md)；一个 Host 程序中只能有一个服务拥有该命名空间。

## 目录

- [使用此包](#use-this-package)
- [登录](#sign-in)
- [会话](#session)
- [模型 Key 与模型路由](#model-key-and-model-routes)
- [长上下文](#long-context)
- [选择其他 Key](#choosing-another-key)
- [失败的请求](#failed-requests)
- [本地日志](#local-log)
- [对接本地站点测试](#testing-against-a-local-site)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用此包

base bundle 以 `bob-account` 挂载本服务，并读取两个环境变量：

```yaml
- id: bob-account
  name: '@deepseek-ai/dsh-bob-account'
  config:
    siteOrigin: !!js "process.env.BOB_WORK_SITE_ORIGIN ?? 'https://bob-api.com'"
    allowLoopbackHttp: !!js "process.env.BOB_WORK_ALLOW_LOOPBACK_HTTP === '1'"
```

| 配置字段 | 默认值 | 含义 |
|---|---|---|
| `siteOrigin` | `https://bob-api.com` | 唯一会收到密码、会话 cookie 和模型 Key 的 origin。必须是 HTTPS。 |
| `allowLoopbackHttp` | `false` | 允许 `http://127.0.0.1`、`http://localhost` 和 `http://[::1]` 作为 `siteOrigin`，用于测试。 |
| `requestTimeoutMs` | `30000` | 单次站点请求的超时。 |
| `refreshTimeoutMs` | `10000` | 单次会话续期的超时。 |
| `keyNamePrefix` | `BobWork` | 本安装在站点上的 Key 的名称前缀。 |
| `keyGroup` | `auto` | 默认使用的 Key 所在的分组。账号已有该分组的可用 Key 时原样使用；没有时本安装在该分组中创建自己的 Key，并为没有分组的本安装 Key 设置该分组。站点按分组开放模型，没有分组的 Key 列不出模型。留空则只使用本安装的 Key，并保持站点创建时的状态。 |
| `apiKeyEnv` | `BOB_API_KEY` | 模型路由读取 Key 所用的凭证引用。 |
| `clientName`、`clientVersion` | `BobWork-Desktop`、`0.1.0` | 在站点请求的 `User-Agent` 中上报。 |
| `captchaProofMaxBits` | `26` | 本客户端愿意计算的拼图工作量证明的最多前导零位数。每多一位，处理器时间翻倍；拼图要求更多时以 `unsupported` 失败。 |
| `sessionCheckIntervalMs` | `300000` | 后台会话检查的间隔。检查时续期到期的会话，这样没有任务运行时也能发现会话过期。范围 10 秒到 1 小时。 |
| `failureCheckTimeoutMs` | `10000` | 一次失败的模型请求最多等待 Key 与分组检查多久。最大 1 分钟。 |
| `failureCheckReuseMs` | `60000` | 一次这样的检查在多久内用于后续失败，之后才重新读取站点。最大 1 小时。 |
| `longMessageKeepTokens` | `12500` | 对模型第一档价格来说过长的消息，在对话中保留的 token 数；见[长上下文](#long-context)。 |
| `longInputCompactionAttempts` | `3` | 把请求降到第一档以内的压缩最多尝试几次。 |
| `longInputCompactionRetryDelayMs` | `2000` | 第二次尝试之前的等待时间，之后每次翻倍。 |

客户端通过 `ctx.remote.account` 调用本服务。跨越 Remote 命名空间的每个值都在 `/types` 入口中声明；密码、cookie、登录 token 和模型 Key 不会出现在其中。

Host 插件通过 `ctx.bobAccount` 使用本服务。`listedModelIds()` 返回当前 Key 列出的全部模型 ID，包括图片模型等没有对话路由的模型。`requestModelApi(path, body, { timeoutMs, signal, sessionId })` 用该 Key 向站点发送一个 `/v1/` 下的请求，`FormData` 请求体以 `multipart/form-data` 发送，其他请求体以 JSON 发送；返回响应、`no-answer` 或 `unavailable`；Key 本身不会返回。[`bob-image`](../bob-image/README.zh.md) 通过这两个方法创建和修改图片。

<a id="sign-in"></a>
## 登录

欢迎窗口按顺序驱动以下操作：

1. `getLoginOptions()` 读取 `GET /api/status`，报告是否开启密码登录，以及站点要求哪种人机验证：`none`、`slide` 或 `unsupported`（本客户端无法展示的验证，例如 Turnstile）。
2. `createCaptcha()` 读取 `GET /api/captcha/generate?action=login`。拼图图片以 `data:` URL 跨越 Remote 命名空间。响应带有 `pow_salt` 和 `pow_bits` 时，服务在用户拖动期间开始计算工作量证明（`src/pow.ts`）：使 `<拼图 ID>:<salt>:<计数器>` 的 SHA-256 以相应数量的零位开头的最小计数器。
3. `verifyCaptcha(answer)` 把滑块位置、记录的移动轨迹、滑块的移动方式和工作量证明（`pow_nonce`）提交到 `POST /api/captcha/verify`。用键盘移动滑块时，证明要多 4 位。站点对每个拼图只接受一次回答，其证明 cookie 有效期为 90 秒。拼图、证明 cookie 和登录请求共用一个 cookie 容器，因为站点靠 cookie 把它们关联起来。
4. `signInWithPassword(username, password, remember)` 提交 `POST /api/user/login`。站点报告 `password_login_encryption_enabled` 时，密码用 `GET /api/user/login/encryption-key` 返回的公钥加密（RSA-OAEP，SHA-256），公钥不是至少 2048 位的 RSA 时在发送密码之前以 `protocol` 失败；否则按站点自己的页面那样通过 HTTPS 发送。
5. 第 4 步的响应要求二次验证时，`submitTwoFactor(code)` 提交 `POST /api/user/login/2fa`。

每个操作返回其结果，或返回一个 `BobFailure`，其 `code` 为 `network`、`rate-limited`、`rejected`、`protocol`、`storage`、`busy`、`expired`、`unsupported` 之一。`rejected` 带有站点自己的消息。`abandonSignIn()` 丢弃拼图证明和待完成的二次验证。

带 `remember` 完成的登录把输入的账号名连同站点 origin 保存在 `bob-account/login-name` 凭证记录中；不带 `remember` 时移除已保存的账号名。该记录在退出登录和会话过期后仍然保留，因此欢迎窗口会填好账号名，用户只需输入密码。`getRememberedLogin()` 返回 `{ username, remember }`：为本站点保存的账号名或 null，以及是否默认保存下一次的账号名（用户拒绝过之后为 false）。`forgetLogin()` 立即移除账号名。在此功能之前保存的会话，会在下次启动时留下它的账号名。密码从不保存。

如果站点已经签发会话 cookie 而登录请求的响应丢失，服务会续期一次以找回会话，而不是再次索要密码。

<a id="session"></a>
## 会话

会话保存在 `bob-account/session` 凭证记录中：access token、其过期时间、会话 ID 和站点的 cookie。access token 在过期前 60 秒以及启动时通过 `POST /api/user/auth/refresh` 续期。续期是单飞的。续期 cookie 每次使用都会轮换，站点在 30 秒内收到刚换下的 cookie 时会返回同一次续期，因此没有收到响应或收到 HTTP 5xx 的续期会立即再发一次。只有站点拒绝才会结束会话：续期接口返回 HTTP 401 时在本地退出账号并发出 `deepseek-account/session-expired`，桌面应用随之回到欢迎窗口。再发一次仍没有响应时，会话和保存的 cookie 保持不变，下一次会话检查或需要 access token 的请求会再次续期。使用 Bob 路由的 Agent 不会被取消：它们的下一个模型步骤在 `agent/pre-step` 等待。同一用户重新登录后，被暂停的步骤继续；换了用户登录、退出登录或服务停止时，这些步骤以 `ACCOUNT_SIGN_IN_REQUIRED` 结束；等待期间取消的轮次立即结束。

`getState()` 把用量链接到 `/usage-logs`、把充值链接到 `/wallet`，并设置 `openInBrowser`：站点网页会自行续期另一个会话，这会让本服务持有的会话失效，所以 Desktop 在系统浏览器中打开它们。

`usageContext()` 和 `readUsage(path, query, signal)` 供 [`bob-usage`](../bob-usage/README.zh.md) 使用。前者提供站点 origin、模型 Key 的名称和 ID、币种、每美元的额度单位、人民币汇率和每个模型的单价，或者 `signed-out`、`unavailable`。后者用会话的 access token 向 `/api/log/self`、`/api/log/self/stat`、`/api/log/self/export`、`/api/data/self` 或 `/api/data/self/daily` 发送一个 GET 请求，返回 HTTP 状态、JSON 正文，对 `application/x-ndjson` 应答还返回其 JSON 行，并跳过无法解析的行；没有会话时返回 `signed-out`，站点没有应答时返回 `unavailable`。两者都不返回 token 或 cookie。

`skillRequest(request, signal)` 用会话的 access token 为 [`bob-skills`](../bob-skills/README.zh.md) 发送请求。它读取 `/api/skills/catalog` 的技能库、`/api/skills/submissions/self` 的用户投稿或 `/api/skills/packages/<id>/<version>` 下的技能包，或者向 `/api/skills/submissions` 提交投稿表单。它返回 HTTP 状态和 JSON 正文。技能包按字节读取，最多读到调用方给出的上限；更长的包会被取消并返回 `too-large`。没有会话时返回 `signed-out`，站点没有应答时返回 `unavailable`。不符合上述格式的包路径在发出请求前就会抛错，本方法从不返回 token 或 cookie。

`signOut()` 先通知站点（`POST /api/user/auth/logout`，超时 5 秒），然后无论站点是否应答，都移除本地会话、保存的 Key 和模型路由。它发布 `deepseek-account/signed-out`，并取消正在使用 Bob 路由的 Agent。Key 保留在站点上，本安装下次登录时复用。

<a id="model-key-and-model-routes"></a>
## 模型 Key 与模型路由

登录之后，以及每次带着已保存会话启动时，服务准备模型访问：

1. 用户选择的 Key 按保存的 ID 读取（`GET /api/token/:id`）并就此使用。默认采用的账号已有 Key 同样按 ID 读取，只在仍然可用且仍属于 `keyGroup` 分组时继续使用。
2. 用户没有选择、也没有可继续使用的已采用 Key，且 `keyGroup` 非空时，读取账号的 Key 列表（`GET /api/token/`，最多 10 页），采用其中属于 `keyGroup` 分组、已启用、未过期且有额度的 Key：站点顺序中第一个不是本安装创建的 Key 优先，没有时才用本安装自己的 Key。`src/keys.ts` 中的 `defaultKey()` 实现这条规则。采用的 Key 原样使用，不改名，不设置分组。
3. 账号没有其他这样的 Key 时使用本安装的 Key：已保存 ID 时按 ID 读取，否则按精确名称 `<keyNamePrefix>-<mac|win|linux>-<32 位十六进制>` 查找本安装的 Key（`GET /api/token/search`），不存在则在 `keyGroup` 分组中创建（`POST /api/token/`）。这 32 位来自 `bob-account/device` 记录，因此每个安装有自己的 Key 名称。请求前写入的标记可防止响应丢失时重复创建；此时状态为 `needs-attention`，原因为 `key-creation-pending`。本安装对每个账号只发出一次创建请求。
4. 本安装的 Key 没有分组且 `keyGroup` 非空时，用 `PATCH /api/token/:id/group` 设置分组。没有该接口的站点返回 404 或 405；服务随后通过 `PUT /api/token/` 回写整个 Key，只改分组。
5. 读取 Key（`POST /api/token/:id/key`），并保存在 `apiKeyEnv` 凭证引用下。
6. 列出该 Key 的模型（`GET /v1/models`），并向 `ctx.piAiProviders` 注册最多三个路由：

| 路由键 | 显示名称 | 协议 | Base URL |
|---|---|---|---|
| `bob-claude` | Bob API · Claude | Anthropic Messages | `<siteOrigin>` |
| `bob-gpt` | Bob API · GPT | OpenAI Responses | `<siteOrigin>/v1` |
| `bob` | Bob API | OpenAI Chat Completions | `<siteOrigin>/v1` |

每个模型请求都标明所属的对话，站点因此可以让同一对话一直使用保存着其提示词缓存的上游。所有请求都在 `session-id` 和 `thread-id` 请求头中携带对话 id；请求体则使用站点按协议读取的字段：

| 请求 | 请求体字段 | 提示词缓存标记 |
|---|---|---|
| `bob-claude` | `metadata.user_id` | `cache_control`，位于系统提示词、最后一个工具和最后一条消息 |
| `bob-gpt` | `prompt_cache_key`，`x-client-request-id` 请求头也携带该 id | 无；OpenAI 自行缓存前缀 |
| `bob` | `prompt_cache_key` | 无；背后的厂商自行缓存前缀 |
| `requestModelApi()` | 无 | 无 |

不属于任何对话的请求（例如后台分析）在这两个请求头中携带本次启动的 id `launch-<uuid>`，请求体不携带。发往站点的每个请求（包括账号请求）还携带 `x-request-source: bob-work`。缓存保留时长使用提供方的默认值；没有路由请求更长的时长，因为在 Claude 上写入更贵。

每个路由都标记 `billing: 'account'`，因此 pi-ai 把这些路由上的余额不足报告为 `ACCOUNT_QUOTA`，从而弹出账号的充值提示。`src/models.ts` 中的 `routeOf()` 根据站点的 `supported_endpoint_types` 和模型系列为每个模型选择路由。图片、音频、视频、embedding 和 rerank 模型不列入。上下文窗口取站点为该模型列出的 `context_length`，没有时取已安装的 pi-ai 中同 ID 的模型条目，再没有时取路由默认值：Claude 为 200,000 token，其他为 128,000。Claude 模型请求的回答长度取站点的 `max_output_tokens`，没有时取 pi-ai 条目的值，再没有时按 Claude 的代际取上限；其他路由请求 16,384 token，站点的 `max_output_tokens` 更小时取它。输入模态和推理档位取自 pi-ai 条目（如果存在）。Bob API 服务端从 models.dev 目录取这两个上限，目录中没有的模型不带这两个字段。

保存的默认模型不在列出的模型中时，`preferredModel()` 选择最新的 Claude Sonnet，其后按固定顺序选择其他系列。这一选择同时取消对已消失模型的固定。

`setDefaultModel(choice)` 设置新对话开始时使用的模型。路由提供的 `{ provider, model }` 会在 [`agent-default-model`](../../core/agent-default-model/README.zh.md) 中固定为默认模型，此后在对话中选择其他模型不再替换它；模型不变时保留推理等级。传 `null` 取消固定，默认模型重新跟随上次在对话中选的模型。路由不提供的模型，或模型尚未就绪时调用，返回 `rejected`。修改后服务发出 `llm/models-updated`，让模型选择器读取新的默认模型。就绪时 `getModelAccess()` 以 `defaultModel: { provider, model, pinned }` 报告默认模型。

`getModelAccess()` 报告 `signed-out`、`preparing`、`ready`，或带有 `BobModelAccessReason` 原因的 `needs-attention`。就绪时还带有 Key 的 ID 和每个路由的模型 ID（`catalog`）。`retryModelAccess()` 重新执行准备：从站点读取 Key 及其分组，重新列出该分组的模型，并重新读取价格而不使用缓存。站点拒绝 Key 且不再列出它的分组时，原因是 `group-unavailable`，保存的 Key 和路由保留；原因是 `key-unusable` 时两者都会移除。网络失败在 30 秒后重试，间隔翻倍直到 10 分钟。最近一次的模型列表缓存在 `bob-account/keys` 记录中，下次启动时路由立即可用。

每个列出的模型带有站点对该 Key 分组的价格：用会话读取，缓存 10 分钟。账号模型列表（`GET /api/user/self/models`）给出每个模型在每个可用分组里的美元价格；`auto` 分组的 Key 按模型的 `auto_group` 计价，没有分组的 Key 按列表的 `user_group` 计价，其他 Key 按自己的分组计价。站点不提供这个列表时改读 `GET /api/pricing`。此时分组取 Key 自己的分组；`auto` 分组的 Key 按站点 `auto_groups` 中第一个可调用该模型的分组计价，没有分组的 Key 按用户自己的分组计价。每百万 token 的输入价为 `model_ratio × 2 × group_ratio` 美元，输出价为输入价乘以 `completion_ratio`（为 0 时按 1 计）；按次计费的模型每次请求为 `model_price × group_ratio`。站点以人民币显示金额时，按站点自己的汇率换算，与余额相同。对按表达式计费（`billing_mode: 'tiered_expr'`）的模型，该列表不给出价格，因此服务还会读取 `GET /api/pricing`；只有一档，或按输入长度 `len` 分两档的表达式，给出价格，并在 `longInput` 中给出第二档的价格。表达式按其他条件计价的模型不带价格。价格读取失败时不带价格，其他不受影响。

站点可以在 `GET /api/status` 的 `bob_work_api_nodes: [{ id, name, url }]` 中列出模型 API 的其他源。`src/nodes.ts` 的 `parseSiteNodes()` 最多保留 16 个节点，URL 必须是不含路径、查询、片段和用户信息的 HTTPS 源；重复的 id 和站点自己的源不保留。`listApiNodes()` 返回站点本身（id 为 `''`）和这些节点，并标出正在使用的一个。`selectApiNode(id)` 把选择保存到 `bob-account/api-node` 记录，并用该源重新注册路由；站点未列出的 id 会被拒绝。模型请求以及随之发送的 Key 只发往所选的源，登录和账号请求始终发往站点自己的源。站点不再列出所选节点时，模型请求回到站点。

Bob 路由的请求以 `TRANSPORT`、`TIMEOUT` 或 `STREAM_CLOSED` 失败时计为一次连接失败。站点列出其他节点时，10 分钟内失败 3 次会在 `getModelAccess()` 中设置 `connectionTrouble`；选择节点会清零计数。`getModelAccess()` 还在 `providers` 中报告每个路由的提供方 id。

<a id="long-context"></a>
## 长上下文

分段计费的模型在输入（含缓存的 token）超过第一档后，整次请求按第二档价格计费。在用户为某个对话开启长上下文之前，服务让这个对话保持在第一档以内。Claude 和 GPT 模型的上限取自 `GET /api/pricing` 中的计费表达式，并保存在 `bob-account/keys` 记录中；站点尚未给出时，由 `src/tiers.ts` 的 `knownInputLimit()` 提供：GPT-5.4 及之后为 272,000 token，Claude Haiku 5.5 为 100,000 token。只有一个价格的 Claude 或 GPT 模型，以及其他厂商的模型，没有上限。

`src/long-context.ts` 的 `LongContext` 在两处应用上限。它应答 `agent/input-limit`，因此自动压缩在上限的 90% 开始，上下文圆环也按上限计算。每个步骤之前它还会估算请求长度；`src/input-estimate.ts` 把每个中文、日文、韩文或泰文字符计为一个 token，而 token meter 按四分之一个计。超过上限的请求会自动降到上限以内，不询问用户：

1. 压缩对话；失败时重试，最多 `longInputCompactionAttempts` 次。
2. 新消息的文本仍然过长时，通过 `ctx.spillStore` 保存全文。消息保留共 `longMessageKeepTokens` 的开头和结尾各一半，并写明全文的位置，由智能体分段读取。新消息本身就超过上限时，先执行这一步。
3. 两者都不够时，该步骤记录消息后不发送请求并结束：以最后一次压缩的模型失败结束，或以 `LONG_CONTEXT_REQUIRED` 结束。

`setLongContext(agent, enabled)` 为一个对话及其子智能体开启或关闭长上下文。它在对话的日志中追加 `bob-account/long-context`，因此重启后仍然有效；从下一次请求开始生效。在超过上限时关闭，会先压缩一次对话，这次请求仍以第二档价格读取长对话。`longContext` 投影携带这一选择，以及最近 20 轮中长上下文关闭时超过上限的最长请求。`getModelAccess()` 在 `tiers` 中报告每个有上限的模型的上限和价格。

<a id="choosing-another-key"></a>
## 选择其他 Key

设置中的“模型”页（[`ui-settings-account`](../../client/ui-settings-account/README.zh.md)）让用户使用账号下的任意 Key，而不是默认的 Key。

- `listKeys()` 读取 `GET /api/token/?p=<页码>&page_size=100`，最多 10 页，返回每个 Key 的 ID、名称、分组、站点是否报告其为启用、是否为当前使用的 Key，以及是否为本安装自己的 Key。不读取 Key 的值。
- `selectKey(id)` 读取该 Key 的名称（`GET /api/token/:id`），把选择保存到 `bob-account/keys` 记录，并用该 Key 准备模型访问。路由和默认模型随所选 Key 的模型变化。

用户选择的 Key 始终按 ID 读取，绝不会被创建、重命名或设置分组，也不会被默认 Key 取代。因此所选 Key 没有分组时报告 `no-models`。

<a id="failed-requests"></a>
## 失败的请求

不能使用的 Key 和分组已消失的 Key，站点都回答 HTTP 403，所以仅凭认证失败不能说明 Key 无效。Bob 路由的请求以 `AUTH`、`RATE_LIMIT` 或 `SERVER` 失败并带有 HTTP 状态，或以 HTTP 404 失败后，服务读取 Key（`GET /api/token/:id`）、账号的分组（`GET /api/user/self/groups`）、Key 的模型（`GET /v1/models`）和账号模型列表，由 `src/groups.ts` 中的 `judgeFailure()` 据此判断原因，从不依据失败的文字：

| 站点列出的内容 | 这一轮如何结束 |
|---|---|
| Key 已禁用、过期、额度用尽，或不被接受 | 保留观察到的失败 |
| Key 被拒绝，且它的分组不在账号的分组中 | `MODEL_GROUP_UNAVAILABLE` |
| Key 的模型不包含请求的模型 | `MODEL_NOT_IN_GROUP` |
| Key 的模型包含请求的模型 | 保留观察到的失败，并指明分组 |
| 信息不足，或在 `failureCheckTimeoutMs` 内没有回答 | 保留观察到的失败 |

指明分组的三种结果把分组写在这一轮所记录失败的 `modelGroup` 中。分组是 `auto` 且提供该模型时，失败中还带有站点为该模型选择的分组。连接中断、余额用尽、请求无效或过长，以及被取消的轮次不会触发检查。

检查从第一次失败开始，在重试策略等待期间进行。查明分组不可用或模型不在其中时，这一轮不再进行剩余的重试，直接结束。`failureCheckReuseMs` 内的失败共用一次检查，不论来自哪个对话；选择 Key、`retryModelAccess()` 和重新登录会结束这段时间。

检查只读取。它不创建、不修改也不选择 Key，不设置分组，也不改动默认模型。它按读到的结果提供模型及其价格，因此模型选择器无需重启即可跟上分组的变化；Key 或其分组的问题记为 `needs-attention`，路由和保存的 Key 保留。之后有请求成功时，服务重新准备模型访问，问题随之消除。

所选模型已不在 Key 的列表中时，该步骤在发送请求之前以 `MODEL_NOT_IN_GROUP` 结束。结束前总会重新读取站点，因此站点恢复提供的模型可以立即运行。

因账号未登录、Key 或其分组不可用，或 Key 的列表中没有该模型，而在发送请求之前结束的步骤仍会记录消息：监听器把失败添加到 `agent/pre-step` 决策上，而不是抛出错误。对话把消息保留在失败提示上方，原因消除后，「继续生成」或下一条消息会把它发送出去。这样的步骤中若另一个 `agent/pre-step` 监听器也失败，轮次以账号的失败结束，消息放回队列。

<a id="local-log"></a>
## 本地日志

服务通过 `ctx.logger('bob-account')` 把登录、会话、Key 和模型访问的各个步骤写入 Host 日志；[`local-log`](../../host/local-log/README.zh.md) 将其保存在详细日志 `$DSH_HOME/state/local-log/detail-<日期>.log` 中。站点请求以 debug 级别记录方法、路径、HTTP 状态码和耗时。密码、cookie、token、Key 的值和拼图图片绝不写入日志；账号以用户 ID 表示。

以下关键事件还会写入同一目录的 `key-<日期>.log`：

| 行首文字 | 含义 |
|---|---|
| `start: signed in as`、`start: not signed in` | 应用启动时是否有已保存的会话，以及该会话何时到期。 |
| `signed in` | 登录完成。 |
| `sign-in failed at the password`、`sign-in failed at the second step` | 登录失败，附失败代码和站点的消息。 |
| `signed out: user #… signed out in the application` | 用户主动退出登录，附站点的 HTTP 状态码，或注明未能连接站点。 |
| `signed out: the session of user #… ended without a sign-out` | 账号被动掉线：站点拒绝续期（附 HTTP 状态码、代码和消息）、会话到期，或站点把会话续期给了另一个账号。该行还注明此前的续期从何时开始失败。 |
| `signed out: the credential store no longer has the session`、`signed out: the stored session could not be read` | 已保存的会话消失或无法使用。 |
| `signed out: the session of user #… is replaced`、`signed out: the stored session … belongs to another site` | 会话被另一次登录或另一个站点 origin 取代。 |
| `session not renewed`、`session renewed` | 续期失败但账号保持登录；以及之后第一次成功的续期。连续失败的后续几次只写入详细日志。 |

<a id="testing-against-a-local-site"></a>
## 对接本地站点测试

`tests/fixtures/mock-bob-site.mjs` 是站点的本机回环替身：登录设置、带站点轨迹规则和工作量证明的滑块拼图、密码加密、二次验证、带 cookie 轮换的续期、带分组的 Key 管理、每个分组的模型列表（其中三个模型带上下文窗口和回答上限）、三种模型协议的流式响应，以及图片生成与修改。每个模型应答都带 `X-Oneapi-Request-Id` 响应头，并按模型倍率和 Key 分组倍率记一条计费日志，请求日志、其合计、其 NDJSON 导出以及按小时和按天的用量接口读取这些日志。它还提供用 `tests/fixtures/mock-skill-key.json` 中的测试密钥签名、含三个技能的技能库，这些技能的技能包，以及保存在内存中的投稿。最新一条用户文本要求作图的 chat-completions 请求会得到一段按脚本进行的对话：调用 `generate_images`，然后把保存的文件显示为 Markdown 图片。包含“生图”的文本请求一张图片，包含“批量”或“3张”这类数量的文本请求最多四张的一批，包含“改图”“修改”或“换成”的文本请求修改该消息附上的图片，没有附图时修改对话中最近保存的一张图片。

```sh
node packages/account/bob-account/tests/fixtures/mock-bob-site.mjs 8799
BOB_WORK_SITE_ORIGIN=http://127.0.0.1:8799 BOB_WORK_ALLOW_LOOPBACK_HTTP=1 pnpm run start:desktop
```

测试账号及其密码是该文件顶部的常量。请使用单独的 `DSH_HOME` 和 `DSH_DESKTOP_USER_DATA_DIR`，避免运行时触及真实状态。

| 变量 | 作用 |
|---|---|
| `MOCK_POW_BITS` | 拼图要求的工作量证明零位数。 |
| `MOCK_UNGROUPED_KEYS=1` | 新 Key 创建时没有分组，与生产站点一致。 |
| `MOCK_NO_GROUP_ROUTE=1` | `PATCH /api/token/:id/group` 返回 404，与生产站点一致。 |
| `MOCK_SEED_KEYS=1` | 第一个测试账号起始就有若干不同分组的 Key、一个没有分组的 Key 和一个已停用的 Key。 |
| `MOCK_SEED_AUTO_KEY=1` | 第一个测试账号起始就有一个 `auto` 分组的可用 Key，默认 Key 的选择会采用它。 |
| `MOCK_IMAGE_FAILS=<n>` | 前 `n` 个图片生成请求返回 HTTP 503。 |
| `MOCK_SEED_SESSION=<refresh>:<sid>[:<user>]` | 接受之前某次运行签发的会话，站点重启后已保存的桌面端登录仍然可用。用户默认为 `demo`。 |
| `MOCK_NODE=1` | 在高一位的端口上同时提供模型接口，并在状态里列为节点 `Mock node B`。 |
| `MOCK_CURRENCY=CNY` | 站点以人民币显示金额，汇率为 1 美元兑 7.3 元。 |
| `MOCK_SEED_LOGS=<n>` | 第一个测试账号起始就有最近十天内的 `n` 条计费请求，其中一半使用 Bob Work 创建的 Key。 |
| `MOCK_NO_EXPORT=1` | `GET /api/log/self/export` 返回 403，与管理员关闭导出的站点一致。 |
| `MOCK_NO_DAILY=1` | `GET /api/data/self/daily` 返回 404，与没有该接口的站点一致。 |
| `MOCK_NO_SELF_MODELS=1` | `GET /api/user/self/models` 返回 404，与没有账号模型列表的站点一致，价格改从 `GET /api/pricing` 计算。 |
| `MOCK_TIER_LIMIT=<tokens>` | `gpt-6-sol` 按第一档计费的最长输入，默认 272000。它的回答把请求字符数的四分之一报告为输入长度，因此设成较小的值后，很短的对话就能超过。 |
| `MOCK_SKILLS=off` | `GET /api/skills/catalog` 返回 404，模拟没有技能库的站点。 |

`PUT /mock/groups` 在站点运行时改变分组的应答。`gone` 中的分组以 HTTP 403 拒绝它的 Key，`without` 从分组中去掉模型，`failing` 让该分组的模型请求返回指定的 HTTP 状态；省略的字段会被清空。

```sh
curl -X PUT http://127.0.0.1:8799/mock/groups -d '{"gone":["claude"],"without":{"gpt":["gpt-5"]},"failing":{"domestic":503}}'
```

<a id="model-experience"></a>
## 模型体验

### 对第一档价格来说过长的消息

#### 模型看到什么

会使请求超过模型输入上限的新用户消息，只保留开头和结尾。中间部分换成一段中文说明，给出省略的字符数、全文的位置，以及存储后端给出的读取方法。Session 日志按模型收到的样子记录这条消息。账号会话和 Key 不进入模型提示、Session 日志或工具结果。

#### Token 影响

每段缩短的文本按本包的估算保留约 `longMessageKeepTokens`，另加说明文字。

#### KV Cache 影响

缩短只改变尚未被任何请求携带的消息。超过上限的请求之前的压缩会替换对话的前缀，与其他压缩相同。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 会话和模型 Key 保存在 Harness 凭证文件（`$DSH_HOME/.credentials.yaml`）中。Bob Work 桌面版用一把由操作系统钥匙串保护的密钥加密这个文件；以其他方式启动的 Harness 会以明文写入。
- 站点请求不发送 `Accept-Language`，因此 `rejected` 消息以站点的默认语言返回。
- `getBalance()` 从 `GET /api/user/self` 报告账号额度；请求日志和每日用量由 [`bob-usage`](../bob-usage/README.zh.md) 读取。
- `getNotifications()` 始终返回 null；Bob API 不发布账号通知。
- 站点已经续期但响应丢失，而立即再发的一次也没有收到响应时，保存的 cookie 已被站点换下；站点 30 秒的重放窗口过后，下一次续期会被拒绝并退出账号。只有站点放宽重放窗口才能消除这种情况。
- HTTP 403 之后读不到站点，或站点拒绝整个账号时，这一轮保留 `AUTH` 失败，对话中显示为 Key 无效。
- 轮次运行期间在队列中等待的消息，以及被放回队列的消息，会在关闭应用时取消。
- 站点在已经以 HTTP 200 开始的应答中报告的失败没有状态，不会触发检查。
- 针对服务本身，会话续期、保存的账号名和请求失败后的检查有单元测试：`tests/session-renewal.spec.ts` 用一个具备站点 cookie 轮换、重放窗口和吊销规则的本地站点验证续期，`tests/failure-check.spec.ts` 用真实的 agent 循环对接一个 Key、分组和模型会变化的本地站点运行轮次。`tests/groups.spec.ts` 覆盖判断本身。`tests/remembered-login.spec.ts` 覆盖保存的账号名和加密密码所用的公钥，`tests/models.spec.ts` 覆盖路由选择，`tests/pow.spec.ts` 覆盖工作量证明，`tests/expiry-hold.spec.ts` 覆盖会话过期期间暂停的步骤，`tests/pricing.spec.ts` 和 `tests/tiers.spec.ts` 覆盖每个模型的价格，`tests/long-context.spec.ts` 用真实的 agent 循环和压缩覆盖上限，`tests/nodes.spec.ts` 覆盖站点列出的节点，`tests/http.spec.ts` 覆盖站点应答、NDJSON 行、`Retry-After` 和有字节上限的正文的读取；`bob-skills` 的 `tests/bob-skills.e2e.ts` 对接模拟站点验证技能请求。登录、续期、Key 和 Key 选择流程通过桌面应用对接模拟站点验证过，价格通过桌面应用对接正式站点验证过。
- `listKeys()` 读到 1000 个 Key 后停止，并报告 `truncated`。
- 在提供方报告之前，请求长度是估算值。估算刚好低于上限的请求仍可能超过它，并按第二档价格计费；对话会在这一轮下方注明。
- 对话中显示的是缩短后的消息。全文是 spill 存储中的一个文件，[`spill-local`](../../spill/spill-local/README.zh.md) 默认在系统临时目录中保留 30 天。
- 之前失败的步骤已经记录的长消息不会缩短，例如切换模型之前发给无上限模型的消息；在模型回答它之前，压缩也无法移除它，因此该步骤以 `LONG_CONTEXT_REQUIRED` 结束。
- 工具结果的文本和图片由 [`spill-policy`](../../spill/spill-policy/README.zh.md) 限制，不在这里处理。

<a id="dev-note"></a>
### 开发备注

生产站点运行的服务端比其公开源码新：它要求工作量证明，创建的 Key 没有分组，也没有 `PATCH /api/token/:id/group`。模拟站点通过上面的变量分别复现这些行为；修改登录或 Key 处理时请在两种设置下都检查。
