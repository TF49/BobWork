# Browser use

English | [中文](browser-use.zh.md)

Browser use lets a model inspect and operate web pages through a configured backend. DSH owns the task loop; the provider supplies browser operations and keeps browser state across turns of one live Session.

## Choose a provider

Mount [`dsh-browser-use`](../../packages/browser-use/browser-use/README.md) and one provider in the same composition. The providers are experimental public npm packages and require explicit activation. Their initial browser engine is Chromium.

| Provider | Integration |
|---|---|
| [Playwright MCP](../../packages/experimental/browser-use-playwright-mcp/README.md) | Playwright's browser-control MCP tools |
| [Chrome DevTools MCP](../../packages/experimental/browser-use-chrome-devtools-mcp/README.md) | Chrome DevTools inspection and control through MCP |
| [Stagehand](../../packages/experimental/browser-use-stagehand-native/README.md) | Native browser operations with AI-assisted actions, observation, and extraction |

The shared service registers only a name and rejects any second provider, including another instance with the same name. It has no common browser-operation methods, browser resources, or model-controlled selector. Provider configuration in a profile or preset selects launch or attachment for that activation.

## Session ownership

A launched browser belongs to the exact live Agent and Session that uses it. Calls across turns reuse that browser. Disposing the Session runtime closes its launched resources; reloading or forking a Session starts fresh browser state. Browser profiles and login state are not restored from the Session log.

An attached browser remains externally owned. The provider reserves it for one Session within that provider instance, preserves its existing browser state, and rejects simultaneous attachment by another Session. Teardown disconnects and leaves the external browser running. Separate DSH processes and other clients remain outside this reservation.

Provider shutdown stops tool admission and waits for owned work and resource cleanup before releasing the shared provider registration. Cancellation cannot undo a browser action already delivered.

## MCP initialization

An MCP provider initializes one client for each live Agent created after the provider loads. The existing serial `agent/created` event awaits connection and discovery before creation or resume completes and queued input runs. The client remains with the Session across turns. Startup failure or cancellation rejects creation or resume and triggers client cleanup.

If an attachment is busy, that activation continues without the browser and does not retry on later turns. After release, a newly created or resumed activation can acquire it. Loading or reloading the provider does not adopt already active Sessions; the [shared runtime](../../packages/experimental/browser-use-runtime/README.md) owns these initialization rules.

## Tools and recorded results

Provider tools use the normal DSH execution pipeline and Session log. The providers own their tool schemas, result rendering, image support, configuration, and upstream limitations; the shared service adds no model-visible content. Stagehand's AI-assisted operations use its explicitly configured native model while DSH retains the task loop. DSH model routing, credential reuse, underlying inference request/response capture, and integration into Session usage accounting are deferred; returned SDK data and metadata remain ordinary logged tool results.

Browser MCP connections also expose [resources and server instructions](mcp.md). Resource calls addressed to a browser server use its Session queue and reject other Sessions; server instructions are assembled only for its owning Session.

The [decision record](../../.agents/notes/implemented/architecture/2026-09-12-browser-use-provider-registration.md) explains the registration-only service and per-Session ownership.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxbrowseruse--browseruseregistry"></a>

### `ctx.browserUse` — `BrowserUseRegistry`

Owns one optional provider registration in the shared browser-use service.

```ts cordis-catalog
/**
 * Reserve the sole provider slot until the contribution is disposed.
 * A second registration fails even when it repeats the current name. Providers
 * must stop their tools and await owned work before releasing this registration.
 * @param name - provider-owned name used in registration diagnostics.
 * @returns the effect disposer for this exact registration.
 */
register(name: BrowserUseProviderName): () => Promise<void>
```

Source: [`packages/browser-use/browser-use/src/index.ts`](../../packages/browser-use/browser-use/src/index.ts)

<a id="ctxsitebrowser--sitebrowser"></a>

### `ctx.siteBrowser` — `SiteBrowser`

Reads websites with the user's own signed-in browser sessions in Bob Work desktop. Each profile is an isolated persistent browser session that only this service's windows use. A plugin that reads pages behind a sign-in calls SiteBrowser.show so the user signs in, or passes a verification, in a visible window, then calls SiteBrowser.load or SiteBrowser.capture, which run in a hidden window with the same session. The service never fills in sign-in forms or verifications.

Bob Work desktop's Host provides it as `ctx.siteBrowser` with its `desktop-site-browser` plugin, and the desktop main process runs every request. Other applications do not provide it, so a plugin that can run elsewhere injects it as optional. A request the provider refuses, or a page that fails, rejects with an `Error` whose message says why.

```ts cordis-catalog
/**
 * Load a page in the profile's hidden window and read the rendered document. A profile's loads and captures run one
 * at a time; other profiles run theirs at the same time. The hidden window loads no images, media, or fonts, plays
 * no sound, and closes after an idle period the provider sets, five minutes in Bob Work desktop.
 * @param request - the page, its allowed hosts, and the deadline.
 * @param signal - stops waiting for the result; the provider still ends the load by its deadline.
 * @returns the page; rejects when the page fails to load or does not load before the deadline.
 */
load(request: SiteLoadRequest, signal?: AbortSignal): Promise<SitePage>

/**
 * Load a page in the profile's hidden window, as {@link SiteBrowser.load} does, and record the bodies of matching
 * network responses until `maxResponses` are recorded or the deadline passes. A page that is still loading at the
 * deadline is read as it is.
 * @param request - the page, its allowed hosts, the response patterns, the limits, and the deadline.
 * @param signal - stops waiting for the result; the provider still ends the capture by its deadline.
 * @returns the page and the recorded responses; rejects when the page fails to load.
 */
capture(request: SiteCaptureRequest, signal?: AbortSignal): Promise<SiteCapture>

/**
 * List the cookies the profile would send to an address, without their values; for example, to tell whether the user
 * is signed in.
 * @param request - the profile and the address.
 * @returns the cookies' metadata.
 */
cookies(request: SiteCookiesRequest): Promise<SiteCookie[]>

/**
 * Open the page in a visible window of the profile, so the user can sign in or pass a verification. A profile has at
 * most one visible window: while it is open, another call focuses it and settles when it closes. The request has no
 * deadline.
 * @param request - the page and the hosts the window may navigate to.
 * @returns `{ closed: true }` once the user closes the window or the application quits.
 */
show(request: SitePageTarget): Promise<SiteWindowClosed>

/**
 * Sign the profile out of every site: after the profile's queued loads and captures finish, close its hidden window
 * and delete its cookies, storage, and cache. An open visible window stays open.
 * @param request - the profile.
 */
clear(request: SiteClearRequest): Promise<void>
```

Source: [`packages/browser-use/site-browser/src/types.ts`](../../packages/browser-use/site-browser/src/types.ts)
<!-- END GENERATED cordis-surface -->
