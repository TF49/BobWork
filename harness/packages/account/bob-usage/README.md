---
description: "Bob API usage of the signed-in account: the Usage panel with the request log, daily usage, CSV export and spending caps, the cost of each task in the Session panel, and the cap check before each model step of a Bob API route."
kind: "package-reference"
---

# @deepseek-ai/dsh-bob-usage

English | [中文](README.zh.md)

## Summary

Show what the Bob API account spends and keep it within caps the user sets. The Usage panel reads the account's request log and daily usage from the site and saves either as a CSV file. Each model request of a Bob API route is recorded under its task, a conversation with its subagents, by its Bob API request id; the Session panel's Cost section lists them, estimated from tokens and prices until the site's log confirms them. Before each such step, the service asks whether to go on once spending reached the task or daily cap.

## Table of Contents

- [Use this package](#use-this-package)
- [Site reads](#site-reads)
- [The Usage panel](#the-usage-panel)
- [Task costs](#task-costs)
- [Spending caps](#spending-caps)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

The base bundle mounts the service as `bob-usage`; the headless bundle disables it together with `bob-account`:

```yaml
- id: bob-usage
  name: '@deepseek-ai/dsh-bob-usage'
  config:
    root: !!js dshPath('data', 'bob-usage')
```

| Config field | Default | Meaning |
|---|---|---|
| `root` | required | Absolute directory of the task request files and the spending caps. |
| `taskRetentionDays` | `90` | Days a task's request file is kept after its last request. |
| `maxExportRows` | `50000` | Most rows one CSV file holds. |
| `todayMaxAgeMs` | `60000` | Milliseconds today's spending total from the site is reused by the daily cap before it is read again. |
| `matchDelayMs` | `5000` | Milliseconds after a task's cost is shown before its requests are matched with the site's log. |
| `matchRetryMs` | `30000` | Milliseconds between further matches while requests of the last ten minutes stay unmatched. |
| `dailyEndpointRetryMs` | `600000` | Milliseconds a site without the daily-usage endpoint is not asked for it again. |

The service needs `bobAccount` and reads `sessions` and `userQuestions` when they are mounted. A relative `root` fails at mount. The service is `ctx.bobUsage`, and its Remote namespace is `bobUsage`. Every Remote method refuses a caller that is not the owner with `bobUsage/owner-only` and a malformed query, column list or cap with `bobUsage/invalid`.

<a id="site-reads"></a>
## Site reads

`ctx.bobAccount.usageContext()` gives the site origin, the name of the key model requests use, the currency, the quota units per US dollar, the yuan rate, and the price of each model, and `ctx.bobAccount.readUsage()` reads one of five account paths with the sign-in session: `/api/log/self`, `/api/log/self/stat`, `/api/log/self/export`, `/api/data/self`, and `/api/data/self/daily`. Neither returns a credential. A read without an account answers `signed-out`, and a read the site does not answer answers `unavailable`; the methods pass both on, and a site refusal becomes `refused` with the site's own message.

| Method | Result |
|---|---|
| `logs(query)` | One page of 100 billed requests, newest first, from `/api/log/self`: time, model, key name, input and output tokens, amount, seconds, and request id. The query sets the page, the period of at most 31 days, a model, and whether only Bob Work's key counts. |
| `daily(query)` | Every local day of the last 1 to 30 days with its requests, tokens, amount, and the amount of each model, oldest first, and the period's total of each model. |
| `exportLogs(query, columns)` | A CSV file of the log query's requests, newest first, with at most `maxExportRows` rows. The site's NDJSON export serves when it answers and its last line reports success; otherwise the service reads the log pages. |
| `exportDaily(query, columns)` | A CSV file of the daily listing with one row per day and model. |

`daily` reads `/api/data/self/daily` with the user's UTC offset and, when only Bob Work's key counts, its name. A site that answers that path with HTTP 404 is not asked again for `dailyEndpointRetryMs`; the service then sums the hourly `/api/data/self` slices into local days for the whole account and reports `onlyBobWork: false`. The caller passes the CSV column names in the user's language; the cost column gets the currency appended. A CSV file starts with a byte-order mark, so spreadsheet programs read Chinese text correctly.

<a id="the-usage-panel"></a>
## The Usage panel

The client bundle mounts the `bobUsage` Remote namespace and adds the Usage panel to the sidebar at order 20, after the Tasks panel. Its three tabs are Request log, Daily usage, and Spending caps. Request log filters by period (today, 7 days, 30 days) and model and pages through the listing. Daily usage covers 7 or 30 days, draws one bar per day, and lists the period's models. Both tabs have an Only Bob Work switch, on by default; Daily usage notes when the site's data covers the whole account rather than Bob Work's key. Both tabs export a CSV file through `ctx.fileActions`, with Save As where the platform offers it. A signed-out account, an unreachable site, and a refusal each show their own message; the last two add a Retry button.

<a id="task-costs"></a>
## Task costs

`llm-pi-ai` emits `llm-pi-ai/response` for each answered inference call. For a 2xx answer of a Bob API route provider in a Session, the service reads the `X-Oneapi-Request-Id` header and records the request id, time, model, and token usage under the task: the Session itself, or for a subagent the Session that started it, followed up to 16 levels. Each task is one file `tasks/<task>.json` under `root`, written atomically with mode `0600`; files not written for `taskRetentionDays` are removed at start.

`watchTask(sessionId)` streams the task's cost, the current one first and again after each change. A request's amount is the site's billed quota converted to the site's currency once the request was matched, and otherwise an estimate from its tokens and the model's price, marked estimated; a request longer than the model's first tier is estimated whole at the second tier's price, and a model without a price has no amount. While a stream is open and requests are estimated, the service reads the log around the requests' times, up to 20 pages, `matchDelayMs` after the cost was shown, and again every `matchRetryMs` while requests of the last ten minutes stay unmatched.

The Session panel's Cost section, at order 410 after the Memory section, lists the task's requests newest first with their model and amount, and the hover card shows time, tokens, request id, and why an amount is estimated. More than six requests fold after five. The section title shows the number of requests and the total. A signed-out account shows a sign-in hint; the section renders nothing before the first request.

<a id="spending-caps"></a>
## Spending caps

`limits()` and `setLimits(limits)` read and save a task cap and a daily cap in the site's currency in `limits.json` under `root`; null turns a cap off, and a cap is a positive amount of at most a million. Before each model step whose provider is a Bob API route, the service compares the task's spending with the task cap, and Bob Work's spending today with the daily cap. Today's spending is the site's total for Bob Work's key since local midnight from `/api/log/self/stat`, reused for `todayMaxAgeMs`, plus the requests recorded after it was read. Both amounts include estimates.

When spending reached a cap, the service asks the user through `ctx.userQuestions`: Continue stops asking for that task or that day, Raise the cap sets it to the larger of twice the cap and one and a half times what was spent, rounded up to two significant digits, a typed amount sets the cap to it, and Stop ends the turn with the failure `SPENDING_LIMIT` in place of the step's model request. The step's messages stay in the conversation, and Continue generating runs the check, and the question, again. When both caps are reached, the task cap is asked about first and the daily cap after it. A subagent's step, or a step with no question service, stops without asking; the conversation that started the subagent asks at its own next step. Without a signed-in account, the check lets the step go on, and a step whose decision already carries a failure is not checked, because it sends no request.

`allowsSpending(sessionId, provider)` runs the same check for a request outside the agent loop, such as a delivery check, without asking: it returns false while a cap of a Bob API route is reached and the user has not continued past it for that task or today.

<a id="model-experience"></a>
## Model Experience

None, as the service reads response headers and token usage after each request and adds no message, tool, or system prompt text; a step stopped at a cap sends no model request, and its messages are part of the next one.

#### KV Cache effect

No model request prefix changes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- A site without `/api/data/self/daily` gives daily usage only for the whole account, so Only Bob Work does not apply to the Daily usage tab there.
- Caps count estimates for requests the site's log has not confirmed yet, and a model without a price counts as zero until its request is matched.
- A request refused with a non-2xx status is not recorded, since pi-ai reports no response for it.
- A subagent cannot ask about a cap, so it stops, and the parent conversation asks at its next step.
- The cap question is in Chinese, the language of the Bob API site.
- The log keeps 30 days; a task older than that keeps the estimates of requests that were never matched.

<a id="dev-note"></a>
### Dev Note

`tests/money.host.spec.ts`, `tests/site.host.spec.ts`, `tests/ledger.host.spec.ts`, and `tests/limits.host.spec.ts` cover amounts, the site's listings, the task files, and the cap question. `tests/service.host.spec.ts` runs the Remote methods, task costs, matching, and caps over the real agent loop with a scripted model and a stubbed account. `tests/task-cost.client.spec.tsx`, `tests/usage-page.client.spec.tsx`, and `tests/mount.client.spec.tsx` cover the Cost section, the Usage panel, and the Remote mount. `tests/bob-usage.e2e.ts` boots the headless profile through the Loader with `bob-account` signed in to the mock Bob API site of `@deepseek-ai/dsh-bob-account`, runs one turn, and checks that its requests match the site's log, daily usage, and CSV file.
