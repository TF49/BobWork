/**
 * The `ctx.siteBrowser` Service Definition: a browser that reads websites with the user's own signed-in sessions, its
 * requests, and its results. Bob Work desktop provides the service; a plugin imports these types with `import type`
 * and injects `siteBrowser`.
 * @module @deepseek-ai/dsh-site-browser/types
 */

// Resolves the module the declaration below merges into.
import type {} from '@deepseek-ai/cordis'

/**
 * Fields that name the page a site browser request opens. The provider refuses a request whose fields break these rules.
 */
export interface SitePageTarget {
  /**
   * Browser profile: `^[a-z0-9][a-z0-9-]{0,31}$`. Each profile keeps its cookies and storage in its own persistent
   * session partition, `persist:bob-site-<profile>`, which no other profile and no other window of the application
   * reads.
   */
  readonly profile: string
  /** HTTPS address without user name or password, on one of `allowedHosts`. */
  readonly url: string
  /**
   * 1–16 lowercase domain names of at least two labels; no IP address and no `localhost`. An address is allowed when
   * its host equals an entry or is a subdomain of one. The window's top-level page, including every navigation and
   * redirect of it, stays on these hosts; the page's own requests may go to any public host, never to this computer
   * or a private network address.
   */
  readonly allowedHosts: readonly string[]
}

/** A page to load in the profile's hidden window and read. */
export interface SiteLoadRequest extends SitePageTarget {
  /**
   * CSS selector list, 1–1024 characters. When present, the read waits until it matches or the deadline passes; list
   * the selectors of a sign-in or verification page too, so such a page is read without waiting for the deadline.
   * When absent, the page is read as soon as it loads.
   */
  readonly readySelector?: string
  /** Deadline of the load, 1–120000 milliseconds; the read may take up to two seconds more. */
  readonly timeoutMs: number
  /**
   * Times to scroll to the end of the page before reading it, 0–20, with a pause after each so lazily loaded content
   * can arrive; scrolling stops at the deadline. Absent means 0.
   */
  readonly scrolls?: number
}

/** A page read from a site. */
export interface SitePage {
  /** URL of the document after redirects. */
  readonly url: string
  /** The serialized rendered document, at most 8,000,000 characters. */
  readonly html: string
}

/**
 * A page to load in the profile's hidden window while recording the bodies of the network responses whose URL contains
 * one of `patterns`.
 */
export interface SiteCaptureRequest extends SitePageTarget {
  /** 1–8 plain substrings, 1–512 characters each, such as `/aweme/v1/web/aweme/post/`; not regular expressions. */
  readonly patterns: readonly string[]
  /** Deadline of the capture, 1–120000 milliseconds; reading the page afterwards may take up to two seconds more. */
  readonly timeoutMs: number
  /** Times to scroll to the end of the page, 0–20, as in {@link SiteLoadRequest.scrolls}; absent means 0. */
  readonly scrolls?: number
  /** Responses to record, 1–50; the capture ends as soon as this many are recorded. */
  readonly maxResponses: number
  /**
   * Bytes of one decoded body kept, 1–8 MiB; a longer body is cut at a UTF-8 character boundary and marked
   * `truncated`. `maxResponses × maxBodyBytes` may not exceed 64 MiB.
   */
  readonly maxBodyBytes: number
}

/** One recorded network response. */
export interface SiteCapturedResponse {
  /** Address of the response. */
  readonly url: string
  /** HTTP status code. */
  readonly status: number
  /** MIME type the browser determined. */
  readonly mimeType: string
  /** The body decoded as UTF-8 text, base64-encoded bodies included. */
  readonly body: string
  /** Whether `body` was cut to `maxBodyBytes`. */
  readonly truncated: boolean
}

/** A captured page and the responses recorded while it loaded and scrolled. */
export interface SiteCapture extends SitePage {
  /**
   * Responses in the order their bodies were read. Fewer than `maxResponses` means the deadline passed first; responses
   * whose body could not be read are left out.
   */
  readonly responses: readonly SiteCapturedResponse[]
}

/** The cookies a profile would send to one address. */
export interface SiteCookiesRequest {
  /** Browser profile; see {@link SitePageTarget.profile}. */
  readonly profile: string
  /** HTTPS address without user name or password whose host is a domain name; no IP address and no `localhost`. */
  readonly url: string
}

/** A cookie's metadata. The service never returns cookie values. */
export interface SiteCookie {
  readonly name: string
  /** Domain the cookie belongs to. */
  readonly domain: string
  /** Expiry in seconds since the UNIX epoch; absent for a session cookie. */
  readonly expirationDate?: number
  readonly httpOnly: boolean
  readonly secure: boolean
}

/** A profile whose storage is cleared. */
export interface SiteClearRequest {
  /** Browser profile; see {@link SitePageTarget.profile}. */
  readonly profile: string
}

/** Settlement of {@link SiteBrowser.show}. */
export interface SiteWindowClosed {
  readonly closed: true
}

/**
 * Reads websites with the user's own signed-in browser sessions in Bob Work desktop. Each profile is an isolated
 * persistent browser session that only this service's windows use. A plugin that reads pages behind a sign-in calls
 * {@link SiteBrowser.show} so the user signs in, or passes a verification, in a visible window, then calls
 * {@link SiteBrowser.load} or {@link SiteBrowser.capture}, which run in a hidden window with the same session. The
 * service never fills in sign-in forms or verifications.
 *
 * Bob Work desktop's Host provides it as `ctx.siteBrowser` with its `desktop-site-browser` plugin, and the desktop main
 * process runs every request. Other applications do not provide it, so a plugin that can run elsewhere injects it as
 * optional. A request the provider refuses, or a page that fails, rejects with an `Error` whose message says why.
 */
export interface SiteBrowser {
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
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Bob Work desktop's site browser; only the Desktop Host provides it, so inject it as optional elsewhere. */
    siteBrowser: SiteBrowser
  }
}
