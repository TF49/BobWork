/**
 * Types Electron Main compiles against for the exchanges it runs with this Host process. The shared-texture control
 * messages are the first: they are the only traffic the child-process channel carries for textures, because frames,
 * their delivery replies, and their settlements travel on the hop addon's native connection. Neither side trusts the
 * other: each validates every message it receives at runtime, so this module only keeps one declaration of a message
 * set. It is not a plugin API: plugins use `ctx.sharedTexture` from `@deepseek-ai/dsh-shared-texture`,
 * `ctx.webSearchBrowser` from `@deepseek-ai/dsh-web-search-local`, and `ctx.siteBrowser` from
 * `@deepseek-ai/dsh-site-browser`.
 */
import type { SharedTextureCapabilities } from '@deepseek-ai/dsh-shared-texture'
import type {
  SiteCaptureRequest, SiteClearRequest, SiteCookiesRequest, SiteLoadRequest, SitePageTarget,
} from '@deepseek-ai/dsh-site-browser'

/** Host control request; Main validates every field before Electron or native work. */
export type SharedTextureHostRequest =
  | { op: 'capabilities' }
  | {
    /** Main replies with the LUID text of Chromium's compositor adapter or null; see `SharedTextureService.adapterLuid`. */
    op: 'adapter-luid'
    /** Deadline in milliseconds for exporting the compositor texture whose adapter Main reads. */
    timeoutMs: number
  }

/** Main's capabilities: what the `sharedTexture` service reports, plus what the Host needs to reach Main. */
export interface SharedTextureMainCapabilities extends SharedTextureCapabilities {
  /** Electron main process. */
  pid: number
  /** Hop addon the Desktop Host loads; present on macOS and Windows whenever textures are supported. */
  hop?: { addon: string }
  /**
   * Ingress endpoint the hop connects to; it accepts the requesting Host process only and lives as long as that
   * process. Present on macOS and Windows whenever textures are supported.
   */
  ingress?: { endpoint: string }
}

/** Host → Main message on the Desktop Host child-process channel; `requestId` is a positive safe integer unique per Host. */
export interface SharedTextureHostMessage {
  type: 'shared-texture'
  requestId: number
  request: SharedTextureHostRequest
}

/** Main → Host reply correlated by `requestId`; exactly one of `value` and `error` is present. */
export interface SharedTextureMainReply {
  type: 'shared-texture'
  requestId: number
  value?: unknown
  error?: string
}

/**
 * Host request of a local web search: load one search engine result page in Main's hidden search window, or ask the
 * user to complete an engine's verification in a visible one. Main accepts only HTTPS addresses of the search engines
 * it knows.
 */
export type WebSearchHostRequest =
  | {
    op: 'load'
    /** Result page address. */
    url: string
    /** CSS selector list that matches once the page can be read. */
    readySelector: string
    /** Deadline of the load in milliseconds. */
    timeoutMs: number
  }
  | {
    op: 'verify'
    /** Result page whose load showed the verification. */
    url: string
  }

/** Host → Main web search message; `requestId` is a positive safe integer unique per Host. */
export interface WebSearchHostMessage {
  type: 'web-search'
  requestId: number
  request: WebSearchHostRequest
}

/**
 * Main → Host reply correlated by `requestId`; exactly one of `value` and `error` is present. A load's value is the
 * page `{ url, html }`; a verification's value is whether the user opened the page and closed its window.
 */
export interface WebSearchMainReply {
  type: 'web-search'
  requestId: number
  value?: unknown
  error?: string
}

/** A Host request Main runs against the desktop shell. */
export type DesktopShellHostRequest =
  | {
    op: 'trash'
    /** Absolute path of an existing file Main moves into the platform trash. */
    path: string
  }
  | {
    op: 'notify'
    /** Notification title. */
    title: string
    /** Notification text. */
    body: string
  }

/** Host → Main desktop shell message; `requestId` is a positive safe integer unique per Host. */
export interface DesktopShellHostMessage {
  type: 'desktop-shell'
  requestId: number
  request: DesktopShellHostRequest
}

/**
 * Main → Host reply correlated by `requestId`; exactly one of `value` and `error` is present. A trash request's value
 * is absent; a notification's value is whether Main showed it, which it does not while the app's window has focus.
 */
export interface DesktopShellMainReply {
  type: 'desktop-shell'
  requestId: number
  value?: unknown
  error?: string
}

/** Host request of the site browser: one `SiteBrowser` call. Main validates every field before it acts. */
export type SiteBrowserHostRequest =
  | ({ op: 'load' } & SiteLoadRequest)
  | ({ op: 'capture' } & SiteCaptureRequest)
  | ({ op: 'cookies' } & SiteCookiesRequest)
  | ({ op: 'show' } & SitePageTarget)
  | ({ op: 'clear' } & SiteClearRequest)

/** Host → Main site browser message; `requestId` is a positive safe integer unique per Host. */
export interface SiteBrowserHostMessage {
  type: 'site-browser'
  requestId: number
  request: SiteBrowserHostRequest
}

/**
 * Main → Host reply correlated by `requestId`; exactly one of `value` and `error` is present. The value is the
 * `SiteBrowser` method's result; a clear's value is absent.
 */
export interface SiteBrowserMainReply {
  type: 'site-browser'
  requestId: number
  value?: unknown
  error?: string
}
