---
description: "The Firecrawl search backend for ctx.web: configuration, credential reference, what a search returns, and how failures reach the model."
kind: "package-reference"
---

# @deepseek-ai/dsh-web-search-firecrawl

English | [中文](README.zh.md)

## Summary

With `dsh-web-search-firecrawl`, the harness can search the web through the web service (`ctx.web`) with a Firecrawl API key. The `firecrawl` provider sends one request to the Firecrawl search endpoint per search and returns each result's address, title, and description. Choose it when a Firecrawl account should pay for web search. Each search uses Firecrawl credits, and search text goes to Firecrawl. The model-facing `web_search` tool lives in `dsh-tool-web`.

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

The shipped base composition mounts this provider without selecting it. In the Web client or the desktop app, open **Plugins**, choose **Web search and fetch**, select **Firecrawl** under **Web search provider**, enter an API key, and save. The key goes to the credential store, never to a configuration file.

### Minimal configuration

A composition without that page selects the provider in YAML and supplies `FIRECRAWL_API_KEY` through the credential store or the launch environment.

```yaml
- name: '@deepseek-ai/dsh-web'
  config:
    searchProvider: firecrawl
- name: '@deepseek-ai/dsh-web-search-firecrawl'
```

| Field | Default | Meaning |
|---|---|---|
| `apiKeyEnv` | `FIRECRAWL_API_KEY` | Credential reference of the API key, read for each search |
| `baseURL` | `https://api.firecrawl.dev/v2` | API base including its version prefix; `/search` is appended |

Set `baseURL` for a self-hosted Firecrawl. A base that is not an HTTP(S) URL, or that embeds credentials, fails at load. The endpoint named here receives the API key and every query. The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-web-search-firecrawl) is the exhaustive source for every accepted field.

### What a search returns

A search asks for web results only and does not scrape the result pages. The request's source bound becomes the endpoint's `limit`, up to 100; without a bound Firecrawl's own default applies. Firecrawl's description of a result can hold several sections of the page as Markdown. The provider removes its images and reduces each link to its text; the rest becomes the model-facing summary that `dsh-tool-web` caps, and its first 300 characters on one line become the display snippet.

### Failures

Failures throw `WebError`. A missing key is `WEB_PROVIDER_CREDENTIAL_MISSING`, and a stored key that an HTTP header cannot carry is `WEB_PROVIDER_MISCONFIGURED`; neither sends a request. An HTTP failure is `WEB_PROVIDER_ERROR` with Firecrawl's error text, followed by what the user can do for a rejected key (401), exhausted credits (402), or the rate limit (429). Redirects, network failures, and malformed responses are also `WEB_PROVIDER_ERROR`. A cancelled search is `WEB_ABORTED`. A failed search never falls back to another provider.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design philosophy

- **The key is read per search.** The provider keeps no key, so a key saved on the settings page reaches the next search without a restart. `ready()` asks only whether a key is configured, which is why `web_search` is not offered while Firecrawl is selected without one.
- **The key is checked before the request.** `fetch` quotes an illegal header value in its error, so a key with illegal characters is refused first and never appears in an error message.
- **Redirects are rejected.** The request carries a credential, so the HTTP client fails before it contacts a redirect target.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: config schema, base URL check, provider registration |
| [`src/provider.ts`](src/provider.ts) | `FirecrawlSearchProvider`: request, response validation, failures |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Web subsystem](../../../docs/subsystems/web.md) — the search request and result vocabulary and the error codes.
- [Web package map](../README.md) — the web package family and each role.
- [dsh-web](../web/README.md) — the web service this provider registers into, and its provider selection.
- [dsh-client-ui-settings-web-search](../../client/ui-settings-web-search/README.md) — the settings page that selects the provider and stores its key.
- [Generated configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-web-search-firecrawl) — every accepted config field.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through `dsh-tool-web`, which renders this provider's sources under its search-result wrapper. A failed search reaches the model as its error message, which names the settings page when the user has to change the key.

#### KV Cache effect

No direct invalidation; saving or removing the key changes whether `web_search` is offered while this provider is selected, which changes the tool list that `dsh-tool-web` registers.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Search only** — the package registers no fetch provider, so `web_fetch` does not use Firecrawl's scraping.
- **No region, time, or source filters** — every search uses Firecrawl's defaults for them, including its default country, and requests web results only.
- **Credits are not shown** — neither the settings page nor a search result reports the credits a search used or the credits left.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

`tests/firecrawl.e2e.ts` calls the real endpoint and is skipped unless `FIRECRAWL_API_KEY` is set.

</details>
