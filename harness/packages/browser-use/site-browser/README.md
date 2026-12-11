---
description: "ctx.siteBrowser Service Definition: types for plugins that read websites with the user's own signed-in browser sessions in Bob Work desktop."
kind: "package-library"
---

# @deepseek-ai/dsh-site-browser

English | [中文](README.zh.md)

## Summary

A plugin that reads a website behind the user's own sign-in, such as a Douyin creator monitor, uses `ctx.siteBrowser`. This package declares that service and its request and result types; it has no runtime code. Bob Work desktop provides the service through its Desktop Host plugin `desktop-site-browser`, and the desktop main process runs every request in its own windows.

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

### When to use it

Use it in a plugin that needs pages or API responses only a signed-in browser receives. The plugin lists this package in `dependencies` when its published declarations name these types, otherwise in `devDependencies`, imports it with `import type`, and injects `siteBrowser` as optional, because only Bob Work desktop provides it.

### Entry point

```ts
import type { Context } from '@deepseek-ai/cordis'
import type { SitePage } from '@deepseek-ai/dsh-site-browser'

export const inject = { optional: ['siteBrowser'] }

export async function readCreatorPage(ctx: Context): Promise<SitePage | undefined> {
  const browser = ctx.get('siteBrowser')
  if (browser === undefined) return undefined
  const target = { profile: 'douyin', url: 'https://creator.douyin.com/', allowedHosts: ['douyin.com'] }
  const cookies = await browser.cookies(target)
  if (!cookies.some(cookie => cookie.name === 'sessionid')) await browser.show(target)
  return await browser.load({ ...target, readySelector: '.creator-home, .login-panel', timeoutMs: 30_000 })
}
```

A profile names one isolated persistent browser session. `show` opens a visible window in which the user signs in or passes a verification; `load` and `capture` read pages in a hidden window of the same profile, and `capture` also returns the bodies of network responses whose URL contains one of its patterns; `cookies` lists cookie metadata without values; `clear` signs the profile out. A refused request or a failed page rejects with an `Error` whose message says why. [`src/types.ts`](src/types.ts) states every field, limit, and result.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

| Source | Contents |
|---|---|
| [`src/types.ts`](src/types.ts) | `SiteBrowser`, its request and result types, and the `ctx.siteBrowser` declaration |
| [`src/index.ts`](src/index.ts) | Type-only re-exports of `src/types.ts` |

The provider is [`apps/desktop-host/src/site-browser.ts`](../../../apps/desktop-host/src/site-browser.ts); it sends each request to the desktop main process, which checks it and runs it in [`apps/desktop/src/site-browser/`](../../../apps/desktop/src/site-browser/windows.ts).

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Desktop Host browser services](../../../apps/desktop/README.md#host-browser-services) — the windows that run the requests and the isolation they keep.
- [Browser use](../../../docs/subsystems/browser-use.md) — browser providers that operate pages for the model.

<a id="model-experience"></a>
## Model Experience

None, as this package only exports types.

#### KV Cache effect

Type declarations add no model input, so provider cache reuse is unaffected.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Bob Work desktop only.** No other application provides `ctx.siteBrowser`; a plugin handles its absence.
- **No site automation.** The service loads, scrolls, and reads pages; it never fills in forms, clicks, signs in, or completes a verification.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
