---
description: "The credential-free local search backend for ctx.web: how it reads Baidu, Bing, Sogou, and DuckDuckGo result pages, in an application browser or over HTTP, and how it handles human verification."
kind: "package-reference"
---

# @deepseek-ai/dsh-web-search-local

English | [中文](README.zh.md)

## Summary

With `dsh-web-search-local`, the harness can search the web through the web service (`ctx.web`) without a search API or a credential. The `local` provider reads search engines' result pages from this computer and returns each result's address, title, and excerpt. When the application provides a browser as `ctx.webSearchBrowser`, as Bob Work desktop does, pages load in a hidden window; otherwise they are requested over HTTP. Choose it when no search API is available for the account or model route. Search text goes to those search engines. The model-facing `web_search` tool lives in `dsh-tool-web`.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount the provider in a composition that already loads the web service, and select it with `searchProvider: local`. Without that pin, `dsh-web` prefers the DeepSeek search provider on DeepSeek routes and hides `web_search` when that provider is not ready.

### When to choose it

Choose this backend when a deployment must search without a search API key or a provider account, for example a desktop product that routes models through another gateway. It is always ready: it sends no credential and needs no configuration.

### Minimal configuration

```yaml
- name: '@deepseek-ai/dsh-web'
  config:
    searchProvider: local
- name: '@deepseek-ai/dsh-web-search-local'
```

| Field | Default | Meaning |
|---|---|---|
| `browserEngines` | `[baidu, bing, sogou]` | Engines tried in order while the application provides a browser; a saved change applies to the next search |
| `httpEngines` | `[bing, duckduckgo]` | Engines tried in order over HTTP |
| `minResults` | `5` | Sources after which no further engine is tried; a smaller request bound wins |
| `pageTimeoutMs` | `15,000` | Deadline of one page load |
| `engineIntervalMs` | `1,000` | Least time between two page loads from one engine |
| `verificationPauseMs` | `1,800,000` | How long an engine that showed a human verification is skipped |
| `userAgent` | `deepseek-harness/…` | `User-Agent` header of HTTP page requests |
| `acceptLanguage` | `zh-CN,zh;q=0.9,en;q=0.8` | `Accept-Language` header of HTTP page requests |
| `maxPageBytes` | `3,000,000` | Bytes of an HTTP page body read at most |
| `maxRedirects` | `3` | Redirects an HTTP page request follows, each to an engine address |

An empty engine list fails at load, and saving one is refused. The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-web-search-local) is the exhaustive source for every accepted field.

### What a search returns

A search tries the configured engines in order until the sources it collected, deduplicated by address, reach `minResults`. Each source has the result's address, its title, and its excerpt when the page shows one. Bing and DuckDuckGo redirect links are decoded to their destinations; Baidu and Sogou results use the destination address the page lists, or the engine's redirect link when it lists none. When an engine answers that it found nothing and no engine found sources, the result is empty.

### Human verification

An engine that shows a human verification instead of results is skipped for `verificationPauseMs`. When no engine answers and one showed a verification, the search fails with `WEB_SEARCH_VERIFICATION_REQUIRED`, and the application's browser asks the user once per pause whether to open the verification page in a visible window. The provider never completes a verification. After the user closes that window the engine is tried again at the next search, with the cookies the verification set. Over HTTP the error tells the model that the application cannot show the verification.

### Failures

Failures throw `WebError`: `WEB_SEARCH_VERIFICATION_REQUIRED` as above, `WEB_PROVIDER_ERROR` with each engine's failure when no engine answered, and `WEB_ABORTED` after the caller aborts. HTTP page loads also fail with `WEB_BLOCKED_URL` for an address off the engine hosts, `WEB_REDIRECT_BLOCKED` past `maxRedirects`, and `WEB_FETCH_TIMEOUT` past `pageTimeoutMs`; the provider reports these per engine and tries the next one.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design philosophy

- **The application owns the window.** This package parses pages and never opens a window. An application with a browser implements `WebSearchBrowser` and provides it as `ctx.webSearchBrowser`; Bob Work desktop's main process loads each page in a hidden, sandboxed window on the `persist:bob-search` session and returns the rendered document.
- **One list of engine hosts.** `src/domains.ts` names the hosts each engine serves pages, verifications, and redirects from. The HTTP loader follows only those HTTPS addresses, and the desktop main process imports the same list to restrict its windows' navigations. The module has no dependencies, so the main process imports it without the page parser.
- **Parsing without scripts.** Pages are parsed with `@mixmark-io/domino`, which runs no page script; the desktop main process reads the document in an isolated world.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: config schema, engine list validation, provider registration |
| [`src/provider.ts`](src/provider.ts) | `LocalSearchProvider`: engine order, pacing, deduplication, verification pauses, failures |
| [`src/engines.ts`](src/engines.ts) | Result page address and reader of each engine |
| [`src/domains.ts`](src/domains.ts) | Engine hosts and the HTTPS address check |
| [`src/http-loader.ts`](src/http-loader.ts) | `HttpSearchPageLoader`: bounded HTTP page loads with checked redirects |
| [`src/types.ts`](src/types.ts) | `WebSearchBrowser`, page request and page types, and the `ctx.webSearchBrowser` declaration |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Web subsystem](../../../docs/subsystems/web.md) — the search request and result vocabulary and the error codes.
- [Web package map](../README.md) — the web package family and each role.
- [dsh-web](../web/README.md) — the web service this provider registers into, and its provider selection.
- [dsh-tool-web](../tool-web/README.md) — the model-facing `web_search` tool that renders this provider's sources.
- [Generated configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-web-search-local) — every accepted config field.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through `dsh-tool-web`, which renders this provider's sources under its search-result wrapper. A failed search reaches the model as its error message; a verification error says which engines asked for verification and whether the user was asked to complete it, so the model can tell the user and search again later.

#### KV Cache effect

No direct invalidation; selecting this provider makes `web_search` available on routes where it was hidden, which changes the tool list that `dsh-tool-web` registers.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Result page markup changes without notice** — each engine reader depends on the engine's current element names. When an engine changes them, its reader finds no results and the provider falls through to the next engine.
- **Engines throttle automated searches** — Baidu and Sogou answer most HTTP requests with a verification, so the HTTP engine list defaults to Bing and DuckDuckGo. A browser session also meets verifications under frequent searches.
- **No region or language selection** — the result page addresses are fixed; Bing results are requested in Simplified Chinese.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
