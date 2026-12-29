---
description: "Sign in to Bob API with a username and password, keep the session, bind one of the account's model keys, and publish the account's models as model routes."
kind: "package-reference"
---

# @deepseek-ai/dsh-bob-account

English | [中文](README.zh.md)

## Summary

Sign in to a Bob API site (`https://bob-api.com` by default) with a username and password, keep the session across restarts, bind one of the account's model keys, and publish the models that key may call as model routes. The user configures no address and no key.

The service owns the `account` Remote namespace that the desktop welcome window and the main window read, so it replaces [`deepseek-account`](../deepseek-account/README.md) in the base bundle; only one service may own that namespace in a Host program.

## Table of Contents

- [Use this package](#use-this-package)
- [Sign-in](#sign-in)
- [Session](#session)
- [Model key and model routes](#model-key-and-model-routes)
- [Long context](#long-context)
- [Choosing another key](#choosing-another-key)
- [Failed requests](#failed-requests)
- [Local log](#local-log)
- [Testing against a local site](#testing-against-a-local-site)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

The base bundle mounts the service as `bob-account` and reads two environment variables:

```yaml
- id: bob-account
  name: '@deepseek-ai/dsh-bob-account'
  config:
    siteOrigin: !!js "process.env.BOB_WORK_SITE_ORIGIN ?? 'https://bob-api.com'"
    allowLoopbackHttp: !!js "process.env.BOB_WORK_ALLOW_LOOPBACK_HTTP === '1'"
```

| Config field | Default | Meaning |
|---|---|---|
| `siteOrigin` | `https://bob-api.com` | The only origin that receives the password, the session cookies, and the model key. HTTPS is required. |
| `allowLoopbackHttp` | `false` | Accept `http://127.0.0.1`, `http://localhost`, and `http://[::1]` as `siteOrigin`, for tests. |
| `requestTimeoutMs` | `30000` | Timeout of one site request. |
| `refreshTimeoutMs` | `10000` | Timeout of one session refresh. |
| `keyNamePrefix` | `BobWork` | Prefix of the name of this installation's key on the site. |
| `keyGroup` | `auto` | Group of the key used by default. A usable key the account already has in this group is used as it is; without one, this installation creates its own key in the group, and gives the group to a key of this installation that has none. The site opens models per group, so a key without a group lists no models. An empty value uses only this installation's key and leaves it as the site created it. |
| `apiKeyEnv` | `BOB_API_KEY` | Credential reference the model routes read the key from. |
| `clientName`, `clientVersion` | `BobWork-Desktop`, `0.1.0` | Reported in the `User-Agent` of site requests. |
| `captchaProofMaxBits` | `26` | Most zero bits of a puzzle's proof of work this client computes. Each bit doubles the processor time; a puzzle that asks for more fails with `unsupported`. |
| `sessionCheckIntervalMs` | `300000` | Interval of the background session check, which renews a session that is due so an expiry is noticed while no task runs. 10 seconds to 1 hour. |
| `failureCheckTimeoutMs` | `10000` | Longest time a failed model request waits for the check of its key and group. At most 1 minute. |
| `failureCheckReuseMs` | `60000` | How long one such check answers further failures before the site is read again. At most 1 hour. |
| `longMessageKeepTokens` | `12500` | Tokens kept in the conversation of a message too long for the model's first price; see [Long context](#long-context). |
| `longInputCompactionAttempts` | `3` | Attempts of the compaction that brings a request within the first price. |
| `longInputCompactionRetryDelayMs` | `2000` | Wait before the second of these attempts, doubled before each further one. |

Clients call the service through `ctx.remote.account`. Every value that crosses the Remote namespace is declared in the `/types` entry; passwords, cookies, login tokens, and model keys never appear in them.

Host plugins reach the service as `ctx.bobAccount`. `listedModelIds()` returns every model ID the key in use listed, including the image and other models no chat route serves. `requestModelApi(path, body, { timeoutMs, signal, sessionId })` sends one request below `/v1/` to the site under that key, a `FormData` body as `multipart/form-data` and any other body as JSON, and returns the answer, `no-answer`, or `unavailable`; the key itself is never returned. [`bob-image`](../bob-image/README.md) creates and edits images through these two methods.

<a id="sign-in"></a>
## Sign-in

The welcome window drives these operations in order:

1. `getLoginOptions()` reads `GET /api/status` and reports whether password sign-in is enabled and which human check the site requires: `none`, `slide`, or `unsupported` (a check this client cannot show, such as Turnstile).
2. `createCaptcha()` reads `GET /api/captcha/generate?action=login`. The puzzle images cross the Remote namespace as `data:` URLs. When the answer carries `pow_salt` and `pow_bits`, the service starts computing the proof of work (`src/pow.ts`) while the person drags: the smallest counter whose SHA-256 of `<puzzle id>:<salt>:<counter>` begins with that many zero bits.
3. `verifyCaptcha(answer)` posts the tile position, the recorded movement, how the slider was moved, and the proof of work (`pow_nonce`) to `POST /api/captcha/verify`. A slider moved with the keyboard needs a proof 4 bits harder. The site accepts one answer per puzzle, and its proof cookie is valid for 90 seconds. The puzzle, its proof cookie, and the sign-in request share one cookie jar, because the site ties them together by cookie.
4. `signInWithPassword(username, password, remember)` posts `POST /api/user/login`. When the site reports `password_login_encryption_enabled`, the password is encrypted with the key from `GET /api/user/login/encryption-key` (RSA-OAEP, SHA-256), and a key that is not RSA of at least 2048 bits fails with `protocol` before the password is sent; otherwise it is sent as the site's own page sends it, over HTTPS.
5. `submitTwoFactor(code)` posts `POST /api/user/login/2fa` when the answer to step 4 asks for a second step.

Each operation returns either its result or a `BobFailure` whose `code` is one of `network`, `rate-limited`, `rejected`, `protocol`, `storage`, `busy`, `expired`, and `unsupported`. `rejected` carries the site's own message. `abandonSignIn()` discards the puzzle proof and a pending second step.

A completed sign-in with `remember` keeps the account name as typed in the `bob-account/login-name` credential record, together with the site origin; without `remember` it removes a kept name. The record outlasts sign-out and session expiry, so the welcome window fills in the name and the person types only the password. `getRememberedLogin()` returns `{ username, remember }`: the name kept for this site or null, and whether to offer keeping the next one, which is false after the person declined. `forgetLogin()` removes the name at once. A session stored before names were kept leaves its account name at the next start. The password is never stored.

If the answer to a sign-in request is lost after the site has already issued the session cookie, the service refreshes once to recover the session instead of asking for the password again.

<a id="session"></a>
## Session

The session is stored in the `bob-account/session` credential record: the access token, its expiry, the session ID, and the site's cookies. The access token is refreshed through `POST /api/user/auth/refresh` 60 seconds before it expires, and on start. Refreshes are single-flight. The refresh cookie rotates on every use, and the site answers a replay of the cookie it retired within 30 seconds with the same refresh, so a refresh that got no answer or an HTTP 5xx answer is sent once more at once. Only the site's refusal ends the session: HTTP 401 from the refresh endpoint signs the account out locally and emits `deepseek-account/session-expired`, which returns the desktop app to the welcome window. A refresh that still has no answer keeps the session and the stored cookie, and the next session check or request that needs the access token refreshes again. Agents on a Bob route are not cancelled: each next model step waits in `agent/pre-step`. When the same user signs in again the held steps continue; another user's sign-in, a sign-out, or stopping the service ends them with `ACCOUNT_SIGN_IN_REQUIRED`, and a turn cancelled while held ends at once.

`getState()` links usage to `/usage-logs` and top-up to `/wallet` with `openInBrowser` set: the site's web pages renew a session of their own, which would retire the session this service holds, so Desktop opens them in the system browser.

`usageContext()` and `readUsage(path, query, signal)` serve [`bob-usage`](../bob-usage/README.md). The first gives the site origin, the name and id of the model key, the currency, the quota units per US dollar, the yuan rate, and each model's price, or `signed-out` or `unavailable`. The second sends one GET with the session's access token to `/api/log/self`, `/api/log/self/stat`, `/api/log/self/export`, `/api/data/self`, or `/api/data/self/daily` and returns the HTTP status, the JSON body, and for an `application/x-ndjson` answer its JSON lines, skipping a line that does not parse; a request without a session answers `signed-out`, and a request the site does not answer answers `unavailable`. Neither returns the token or a cookie.

`skillRequest(request, signal)` serves [`bob-skills`](../bob-skills/README.md) with the session's access token. It reads the skill catalog at `/api/skills/catalog`, the user's submissions at `/api/skills/submissions/self`, or a package at a path under `/api/skills/packages/<id>/<version>`, or posts a submission form to `/api/skills/submissions`. It returns the HTTP status and the JSON body. A package is read as bytes up to the caller's limit; a longer one is cancelled and answers `too-large`. A request without a session answers `signed-out`, and a request the site does not answer answers `unavailable`. A package path outside that pattern throws before any request, and the method never returns the token or a cookie.

`signOut()` tells the site (`POST /api/user/auth/logout`, 5 second timeout), then removes the local session, the stored key, and the model routes whether or not the site answered. It publishes `deepseek-account/signed-out` and cancels Agents running on a Bob route. The key stays on the site and the next sign-in on this installation reuses it.

<a id="model-key-and-model-routes"></a>
## Model key and model routes

After a sign-in, and on every start with a stored session, the service prepares model access:

1. A key the person chose is read by its saved ID (`GET /api/token/:id`) and used from here. A key of the account that was adopted by default is read the same way and stays in use only while it is usable and still in the `keyGroup` group.
2. Without the person's choice or an adopted key to keep, and with a non-empty `keyGroup`, it reads the account's keys (`GET /api/token/`, up to 10 pages) and adopts one that is in the `keyGroup` group, enabled, not expired, and has quota: the first in the site's order that this installation did not create, and this installation's own key only when there is no other. `defaultKey()` in `src/keys.ts` implements this rule. An adopted key is used as it is, never renamed or given a group.
3. If the account has no other such key, it uses this installation's key: read by its saved ID, or otherwise looked up by its exact name `<keyNamePrefix>-<mac|win|linux>-<32 hex digits>` (`GET /api/token/search`) and created in the `keyGroup` group when it is missing (`POST /api/token/`). The 32 digits come from the `bob-account/device` record, so each installation has its own key name. A marker written before the request prevents a second creation when the answer is lost; the state is then `needs-attention` with reason `key-creation-pending`. This installation sends one creation request per account.
4. When this installation's key has no group and `keyGroup` is not empty, it sets the group with `PATCH /api/token/:id/group`. A site without that endpoint answers 404 or 405; the service then sends the whole key back through `PUT /api/token/` with only the group changed.
5. It reads the key (`POST /api/token/:id/key`) and stores it under the `apiKeyEnv` credential reference.
6. It lists the key's models (`GET /v1/models`) and registers up to three routes with `ctx.piAiProviders`:

| Route key | Display name | Protocol | Base URL |
|---|---|---|---|
| `bob-claude` | Bob API · Claude | Anthropic Messages | `<siteOrigin>` |
| `bob-gpt` | Bob API · GPT | OpenAI Responses | `<siteOrigin>/v1` |
| `bob` | Bob API | OpenAI Chat Completions | `<siteOrigin>/v1` |

Every model request names its conversation, so the site can keep the conversation on the upstream that holds its prompt cache. All of them carry the conversation's id in the `session-id` and `thread-id` headers; the body names it in the field the site reads for the protocol:

| Request | Body field | Prompt-cache markers |
|---|---|---|
| `bob-claude` | `metadata.user_id` | `cache_control` on the system prompt, the last tool, and the last message |
| `bob-gpt` | `prompt_cache_key`, with the id in `x-client-request-id` too | None; OpenAI caches prefixes by itself |
| `bob` | `prompt_cache_key` | None; the vendors behind it cache prefixes by themselves |
| `requestModelApi()` | None | None |

A request made outside any conversation, such as a background analysis, carries an id of this launch, `launch-<uuid>`, in the two headers and nothing in the body. Every request to the site, account requests included, also carries `x-request-source: bob-work`. Cache entries keep the provider's default lifetime; no route asks for the longer one, which costs more to write on Claude.

Every route is marked `billing: 'account'`, so pi-ai reports an exhausted balance on it as `ACCOUNT_QUOTA`, which opens the account's top-up notice. `routeOf()` in `src/models.ts` chooses the route of one model from the site's `supported_endpoint_types` and the model's family. Image, audio, video, embedding, and rerank models are left out. The context window is the `context_length` the site lists for the model, otherwise the installed pi-ai entry of the same model ID, otherwise the route default: 200,000 tokens for Claude and 128,000 for the others. The answer length a Claude model is asked for is the site's `max_output_tokens`, otherwise that of the pi-ai entry, otherwise a limit by Claude generation; the other routes ask for 16,384 tokens, or the site's `max_output_tokens` when it is lower. Input modalities and reasoning levels come from the pi-ai entry when one exists. The Bob API server takes both limits from the models.dev catalog and leaves them out for a model the catalog does not describe.

When the saved default model is not among the listed models, `preferredModel()` chooses the newest Claude Sonnet, then other families in a fixed order. That choice also drops a pin on the missing model.

`setDefaultModel(choice)` sets the model new conversations start with. A `{ provider, model }` the routes offer is pinned in [`agent-default-model`](../../core/agent-default-model/README.md), so a model chosen in a conversation no longer replaces it; the reasoning effort is kept when the model stays the same. `null` drops the pin, and the default follows the model last chosen in a conversation again. A model the routes do not offer, or a call while the models are not ready, returns `rejected`. After the change the service emits `llm/models-updated`, so model selectors read the new default. `getModelAccess()` reports the default as `defaultModel: { provider, model, pinned }` while ready.

`getModelAccess()` reports `signed-out`, `preparing`, `ready`, or `needs-attention` with a reason from `BobModelAccessReason`. When ready it also carries the key's ID and the model IDs of each route (`catalog`). `retryModelAccess()` runs the preparation again: it reads the key and its group from the site, lists the group's models again, and reads the prices again instead of using the cached ones. When the site refuses the key and no longer lists its group, the reason is `group-unavailable` and the stored key and the routes stay; with `key-unusable` they are removed. A network failure is retried after 30 seconds, doubling to 10 minutes. The last model list is cached in the `bob-account/keys` record so the routes exist immediately on the next start.

Each listed model carries the site's price for the key's group, read with the session and kept for 10 minutes. The account model listing (`GET /api/user/self/models`) states each model's US dollar price in every group that serves it; a key in the `auto` group is priced at the model's `auto_group`, a key without a group at the listing's `user_group`, and any other key at its own group. A site that does not answer that listing is read from `GET /api/pricing` instead. There the group is the key's own; a key in the `auto` group is priced at the first group of the site's `auto_groups` that may call the model, and a key without a group at the user's group. Per million tokens, input costs `model_ratio × 2 × group_ratio` US dollars and output the input price times `completion_ratio` (a ratio of 0 counts as 1); a model priced per request costs `model_price × group_ratio`. A site that shows amounts in yuan converts them at its own rate, as for the balance. For a model billed by an expression (`billing_mode: 'tiered_expr'`), the listing gives no price, so the service also reads `GET /api/pricing`; an expression with one tier, or with two tiers of the input length `len`, gives the price and, in `longInput`, the second tier's. A model whose expression prices by anything else carries no price. A failed pricing read leaves the prices out and changes nothing else.

The site may list other origins of its model API in `GET /api/status` as `bob_work_api_nodes: [{ id, name, url }]`. `parseSiteNodes()` in `src/nodes.ts` keeps at most 16 nodes whose URL is an HTTPS origin without path, query, fragment, or user info, and leaves out a repeated id and the site's own origin. `listApiNodes()` returns the site itself (id `''`) and these nodes, marking the one in use. `selectApiNode(id)` saves the choice in the `bob-account/api-node` record and registers the routes again with that origin; it refuses an id the site does not list. Model requests, and with them the key, go only to the chosen origin, while sign-in and account requests always go to the site's origin. When the site stops listing the chosen node, model requests return to the site.

A Bob route request that fails with `TRANSPORT`, `TIMEOUT`, or `STREAM_CLOSED` counts as a connection failure. While the site lists other nodes, three failures within 10 minutes set `connectionTrouble` in `getModelAccess()`; choosing a node clears the count. `getModelAccess()` also reports each route's provider id in `providers`.

<a id="long-context"></a>
## Long context

A model billed in tiers charges a whole request at its second price once the input, cached tokens included, passes the first tier. The service keeps each conversation within the first tier until the person opens long context for it. The limit of a Claude or GPT model comes from its expression in `GET /api/pricing` and is kept in the `bob-account/keys` record; until the site gave one, `knownInputLimit()` in `src/tiers.ts` supplies 272,000 tokens for GPT-5.4 and later and 100,000 for Claude Haiku 5.5. A Claude or GPT model with one price, and every other vendor's model, has no limit.

`LongContext` in `src/long-context.ts` applies the limit in two places. It answers `agent/input-limit`, so automatic compaction starts at 80% of the limit and the context meter measures against it. Before each step it also estimates the request; `src/input-estimate.ts` counts one token for each Chinese, Japanese, Korean, or Thai character, where the token meter assumes a quarter. A request over the limit is brought within it without asking:

1. The conversation is compacted, up to `longInputCompactionAttempts` times when attempts fail.
2. The text of a new message that is still too long is saved through `ctx.spillStore`. The message keeps the first and last halves of `longMessageKeepTokens`, and says where the full text is, so the agent reads it in parts. This comes first when the new messages alone pass the limit.
3. When neither helps, the step records its messages and ends without a request: with the model failure of the last compaction attempt, or with `LONG_CONTEXT_REQUIRED`.

`setLongContext(agent, enabled)` opens or closes long context for a conversation and its subagents. It appends `bob-account/long-context` to the conversation's log, so the choice survives a restart; the next request applies it. Closing it over the limit compacts the conversation once, and that request still reads the long conversation at the second price. The `longContext` projection carries the choice and, for the latest 20 turns, the longest request that passed the limit while long context was closed. `getModelAccess()` reports the limit and the prices of each limited model in `tiers`.

<a id="choosing-another-key"></a>
## Choosing another key

The Models page of the settings ([`ui-settings-account`](../../client/ui-settings-account/README.md)) lets the person use any key of the account instead of the default key.

- `listKeys()` reads `GET /api/token/?p=<page>&page_size=100`, up to 10 pages, and returns each key's ID, name, group, whether the site reports it as enabled, whether it is the key in use, and whether it is this installation's own key. Key values are not read.
- `selectKey(id)` reads the key's name (`GET /api/token/:id`), saves the choice in the `bob-account/keys` record, and prepares model access with that key. The routes and the default model follow the chosen key's models.

A chosen key is always read by its ID, is never created, renamed, or given a group, and is never replaced by the default key. A chosen key without a group therefore reports `no-models`.

<a id="failed-requests"></a>
## Failed requests

The site answers HTTP 403 both for a key that may not be used and for a key whose group is gone, so an authentication failure alone does not say that the key is invalid. After a Bob route request fails with `AUTH`, `RATE_LIMIT`, or `SERVER` and an HTTP status, or with HTTP 404, the service reads the key (`GET /api/token/:id`), the account's groups (`GET /api/user/self/groups`), the key's models (`GET /v1/models`), and the account model listing, and `judgeFailure()` in `src/groups.ts` judges the cause from them, never from the text of the failure:

| What the site lists | How the turn ends |
|---|---|
| The key is disabled, expired, out of quota, or not accepted | With the observed failure |
| The key is refused and its group is not among the account's groups | `MODEL_GROUP_UNAVAILABLE` |
| The key's models do not include the requested one | `MODEL_NOT_IN_GROUP` |
| The key's models include the requested one | With the observed failure, naming the group |
| Too little to tell, or no answer within `failureCheckTimeoutMs` | With the observed failure |

The three results that name a group carry it in `modelGroup` of the turn's recorded failure. When the group is `auto` and offers the model, the failure also names the group the site chooses for the model. A broken connection, an exhausted balance, an invalid or too long request, and a cancelled turn start no check.

The check starts with the first failure and runs while the retry policy waits. When it finds the group unavailable or the model missing, the turn ends without the remaining retries. Failures within `failureCheckReuseMs` share one check, whatever conversation they come from; choosing a key, `retryModelAccess()`, and a new sign-in end that period.

The check only reads. It creates, changes, and chooses no key, sets no group, and leaves the default model alone. It serves the models it read, with their prices, so the model selector follows the group without a restart, and records a problem of the key or its group as `needs-attention` while the routes and the stored key stay. When a later request succeeds, the service prepares model access again and the problem is gone.

A step whose selected model the key no longer lists ends with `MODEL_NOT_IN_GROUP` before a request is sent. The site is always read again first, so a model that the site offers again runs at once.

A step that ends before its request, because the account is signed out, the key or its group cannot be used, or the key does not list the model, still records its messages: the listener adds the failure to the `agent/pre-step` decision instead of throwing. The conversation keeps the message above the failure, and Continue generating or the next message sends it once the cause is fixed. When another `agent/pre-step` listener fails during such a step, the turn ends with the account's failure and the message returns to the queue.

<a id="local-log"></a>
## Local log

The service writes sign-in, session, key, and model-access steps to the Host log through `ctx.logger('bob-account')`; [`local-log`](../../host/local-log/README.md) stores them in the detailed log, `$DSH_HOME/state/local-log/detail-<date>.log`. Site requests are logged at debug level as method, path, HTTP status, and duration. Passwords, cookies, tokens, key values, and puzzle images are never logged; an account appears as its user ID.

These key events also go to `key-<date>.log` in the same directory:

| Line starts with | Meaning |
|---|---|
| `start: signed in as`, `start: not signed in` | Whether the application started with a stored session, and when that session ends. |
| `signed in` | A sign-in finished. |
| `sign-in failed at the password`, `sign-in failed at the second step` | A sign-in failed, with the failure code and the site's message. |
| `signed out: user #… signed out in the application` | The person signed out, with the site's HTTP status or that it was not reached. |
| `signed out: the session of user #… ended without a sign-out` | The account was signed out without being asked: the site refused to renew the session, with its HTTP status, code, and message; the session reached its end; or the site renewed it for another account. The line also tells since when earlier renewals had failed. |
| `signed out: the credential store no longer has the session`, `signed out: the stored session could not be read` | The stored session disappeared or was unusable. |
| `signed out: the session of user #… is replaced`, `signed out: the stored session … belongs to another site` | Another sign-in or another site origin replaced the session. |
| `session not renewed`, `session renewed` | A renewal failed and the account stays signed in; the first renewal that succeeds afterwards. Further failures in a row go to the detailed log only. |

<a id="testing-against-a-local-site"></a>
## Testing against a local site

`tests/fixtures/mock-bob-site.mjs` is a loopback stand-in for the site: sign-in settings, the slider puzzle with the site's movement rules and proof of work, password encryption, the second step, refresh with cookie rotation, key management with groups, the model list of each group with the context window and answer limit of three models, streaming answers on all three model protocols, and image generation and editing. Each model answer carries an `X-Oneapi-Request-Id` header and adds a billed log at the model's and the key group's ratios, which the request log, its sum, its NDJSON export, and the hourly and daily usage endpoints read. It serves a skill catalog of three skills signed with the test key in `tests/fixtures/mock-skill-key.json`, their packages, and submissions kept in memory. A chat-completions request whose latest user text asks for images is answered with a scripted conversation: a call of `generate_images`, then the saved files shown as Markdown images. Text with “生图” asks for one image, text with “批量” or a count such as “3张” for a batch of up to four, and text with “改图”, “修改”, or “换成” for an edit of the image attached to that message, or else of the latest saved image of the conversation.

```sh
node packages/account/bob-account/tests/fixtures/mock-bob-site.mjs 8799
BOB_WORK_SITE_ORIGIN=http://127.0.0.1:8799 BOB_WORK_ALLOW_LOOPBACK_HTTP=1 pnpm run start:desktop
```

Its test accounts and their password are constants at the top of the file. Use a separate `DSH_HOME` and `DSH_DESKTOP_USER_DATA_DIR` so the run does not touch real state.

| Variable | Effect |
|---|---|
| `MOCK_POW_BITS` | Zero bits of the proof of work the puzzle asks for. |
| `MOCK_UNGROUPED_KEYS=1` | New keys are created without a group, as the production site does. |
| `MOCK_NO_GROUP_ROUTE=1` | `PATCH /api/token/:id/group` answers 404, as the production site does. |
| `MOCK_SEED_KEYS=1` | The first test account starts with keys in several groups, one without a group, and one disabled. |
| `MOCK_SEED_AUTO_KEY=1` | The first test account starts with a usable key in the `auto` group, which the default key choice adopts. |
| `MOCK_IMAGE_FAILS=<n>` | The first `n` image generation requests answer HTTP 503. |
| `MOCK_SEED_SESSION=<refresh>:<sid>[:<user>]` | Accepts a session an earlier run issued, so a stored desktop sign-in keeps working after the site restarts. The user defaults to `demo`. |
| `MOCK_NODE=1` | Also serves the model API one port up and lists it in the status as the node `Mock node B`. |
| `MOCK_CURRENCY=CNY` | The site displays amounts in yuan at 7.3 yuan per dollar. |
| `MOCK_SEED_LOGS=<n>` | The first test account starts with `n` billed requests over the last ten days, half of them with the key Bob Work creates. |
| `MOCK_NO_EXPORT=1` | `GET /api/log/self/export` answers 403, as on a site where the administrator turned export off. |
| `MOCK_NO_DAILY=1` | `GET /api/data/self/daily` answers 404, as on a site without that endpoint. |
| `MOCK_NO_SELF_MODELS=1` | `GET /api/user/self/models` answers 404, as on a site without the account model listing, so prices come from `GET /api/pricing`. |
| `MOCK_TIER_LIMIT=<tokens>` | Longest input of `gpt-6-sol` billed at its first tier, 272000 by default. Its answers report an input length of a quarter of the request's characters, so a small value is passed by a short conversation. |
| `MOCK_SKILLS=off` | `GET /api/skills/catalog` answers 404, as on a site without the skill catalog. |

`PUT /mock/groups` changes how the groups answer while the site runs. `gone` groups refuse their keys with HTTP 403, `without` leaves models out of a group, and `failing` answers the group's model requests with an HTTP status; a field left out is cleared.

```sh
curl -X PUT http://127.0.0.1:8799/mock/groups -d '{"gone":["claude"],"without":{"gpt":["gpt-5"]},"failing":{"domestic":503}}'
```

<a id="model-experience"></a>
## Model Experience

### Messages too long for the first price

#### What the model sees

A new user message that would take the request over the model's input limit keeps its start and its end. A Chinese notice in place of the middle gives the number of omitted characters, the locator of the full text, and the storage backend's retrieval guidance. The Session log records the message as the model received it. The account session and the key never enter model prompts, Session logs, or tool results.

#### Token effect

Each shortened text keeps about `longMessageKeepTokens` by this package's estimate, plus the notice.

#### KV Cache effect

Shortening changes only messages that no request has carried yet. A compaction before a request over the limit replaces the conversation's prefix, as every compaction does.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The session and the model key are stored in the Harness credential file (`$DSH_HOME/.credentials.yaml`). Bob Work desktop encrypts that file with a key the operating system's keychain protects; a Harness started another way writes it in plain text.
- Site requests send no `Accept-Language`, so a `rejected` message arrives in the site's default language.
- `getBalance()` reports the account quota from `GET /api/user/self`; [`bob-usage`](../bob-usage/README.md) reads the request log and daily usage.
- `getNotifications()` always returns null; Bob API publishes no account notifications.
- When the site renewed the session but its answer was lost, and the immediate repeat got no answer either, the stored cookie is one the site retired; the next refresh after the site's 30-second replay window is refused and signs the account out. Only a longer replay window on the site removes this case.
- When the site cannot be read after an HTTP 403, or refuses the whole account, the turn keeps the `AUTH` failure, which the conversation shows as an invalid key.
- Messages that wait in the queue while a turn runs, or that return to it, are cancelled when the application closes.
- A failure the site reports inside an answer that began with HTTP 200 carries no status and starts no check.
- Of the service itself, session refresh, the kept account name, and the check after a failed request have unit tests: `tests/session-renewal.spec.ts` runs it against a loopback site with the site's cookie rotation, replay window, and revocation, and `tests/failure-check.spec.ts` runs turns of the real agent loop against a loopback site whose key, groups, and models change. `tests/groups.spec.ts` covers the judgement itself. `tests/remembered-login.spec.ts` covers the kept account name and the password encryption key, `tests/models.spec.ts` covers route selection, `tests/pow.spec.ts` the proof of work, and `tests/expiry-hold.spec.ts` the steps held while the session is expired, `tests/pricing.spec.ts` and `tests/tiers.spec.ts` the price of each model, `tests/long-context.spec.ts` the limit with the real agent loop and compaction, `tests/nodes.spec.ts` the nodes the site lists, and `tests/http.spec.ts` how site answers, NDJSON lines, `Retry-After`, and bodies capped at a byte limit are read; `tests/bob-skills.e2e.ts` of `bob-skills` exercises the skill requests against the mock site. The sign-in, refresh, key, and key-choice flows were exercised through the desktop app against the mock site, and the prices through the desktop app against the production site.
- `listKeys()` stops after 1000 keys and reports `truncated`.
- The length of a request is an estimate until the provider reports it. A request the estimate puts just under the limit may still pass it and is billed at the second price; the conversation notes this under the turn.
- The conversation shows a shortened message as shortened. Its full text is a file of the spill storage, which [`spill-local`](../../spill/spill-local/README.md) keeps for 30 days in the system's temporary directory by default.
- A long message that an earlier failed step already recorded, for example one sent to a model without a limit before the person switched models, is not shortened; compaction cannot remove it before a model answered it, so the step ends with `LONG_CONTEXT_REQUIRED`.
- Text and images of tool results are bounded by [`spill-policy`](../../spill/spill-policy/README.md), not here.

<a id="dev-note"></a>
### Dev Note

The production site runs a newer server than its published source: it requires the proof of work, creates keys without a group, and has no `PATCH /api/token/:id/group`. The mock site reproduces each of these behind the variables above; check a change to sign-in or key handling against both settings.
