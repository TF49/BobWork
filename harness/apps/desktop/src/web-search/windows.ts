/**
 * Main's search windows for local web search. A hidden window loads one search engine result page at a time and
 * returns the rendered document; a visible window shows an engine's human verification for the user to complete. Both
 * use the persistent `persist:bob-search` session, so cookies an engine sets, including those a completed verification
 * sets, carry over to later searches. Neither window reaches anything but search engine pages: main-frame navigations
 * and redirects stay on engine hosts, new windows, downloads, permissions, and requests to this computer are refused,
 * and the hidden window loads no images, media, or fonts.
 */
import { BrowserWindow, session, type Session, type WebContents } from 'electron'
import { isSearchEngineUrl } from '@deepseek-ai/dsh-web-search-local/domains'
import type { WebSearchHostRequest } from '@deepseek-ai/dsh-desktop-host/types'

/** Session partition of both search windows. */
export const WEB_SEARCH_PARTITION = 'persist:bob-search'

/** Isolated world the page is read from, so page scripts cannot change what the read returns. */
const READ_WORLD = 1_001

/** Longest wait for the ready selector after the document loads; a verification page never matches it. */
const SETTLE_MS = 3_000
const POLL_MS = 100

/** Time to read the rendered document after the load deadline. */
const READ_GRACE_MS = 2_000

/** Idle time after which the hidden window closes. */
const IDLE_CLOSE_MS = 5 * 60_000

/** Characters of a rendered document returned at most. */
const MAX_DOCUMENT_CHARS = 8_000_000

/** Resource types the hidden window does not load. */
const HIDDEN_BLOCKED_RESOURCES = new Set(['image', 'media', 'font', 'object'])

/** What the search windows need from the rest of Main. */
export interface DesktopSearchWindowsOptions {
  /**
   * Ask the user whether to open a verification page.
   * @param host - Host of the search engine page that showed the verification.
   * @returns Whether the user chose to open it.
   */
  confirmVerification(host: string): Promise<boolean>
  /** @returns Title of the verification window in the current language. */
  verificationTitle(): string
}

/** A loaded result page. */
export interface DesktopSearchPage {
  readonly url: string
  readonly html: string
}

/** Runs the Host's web search requests in Main's search windows. */
export class DesktopSearchWindows {
  private hidden: BrowserWindow | undefined
  private verification: BrowserWindow | undefined
  /** Set while a verification is being confirmed or shown, so only one is ever offered. */
  private verifying = false
  /** Loads run one at a time in the one hidden window. */
  private queue: Promise<unknown> = Promise.resolve()
  private idleTimer: ReturnType<typeof setTimeout> | undefined
  private configured: Session | undefined

  /** @param options - The confirmation dialog and window copy. */
  constructor(private readonly options: DesktopSearchWindowsOptions) {}

  /**
   * Run one validated Host request.
   * @param request - A load or a verification.
   * @returns The loaded page, or whether the user opened and closed the verification window.
   */
  handle(request: WebSearchHostRequest): Promise<DesktopSearchPage | boolean> {
    switch (request.op) {
      case 'load': {
        const next = this.queue.then(() => this.load(request.url, request.readySelector, request.timeoutMs))
        this.queue = next.catch(() => undefined)
        return next
      }
      case 'verify': return this.verify(request.url)
      default: return assertNever(request)
    }
  }

  /** Close both windows; the next request opens a new hidden window. */
  closeWindows(): void {
    clearTimeout(this.idleTimer)
    for (const window of [this.hidden, this.verification]) {
      if (window !== undefined && !window.isDestroyed()) window.destroy()
    }
    this.hidden = undefined
    this.verification = undefined
  }

  private searchSession(): Session {
    const searchSession = session.fromPartition(WEB_SEARCH_PARTITION)
    if (this.configured === searchSession) return searchSession
    this.configured = searchSession
    searchSession.setPermissionRequestHandler((_contents, _permission, callback) => { callback(false) })
    searchSession.setPermissionCheckHandler(() => false)
    searchSession.setDevicePermissionHandler(() => false)
    searchSession.setDisplayMediaRequestHandler((_request, callback) => { callback({}) })
    searchSession.on('will-download', (event) => { event.preventDefault() })
    searchSession.webRequest.onBeforeRequest((details, callback) => {
      const hidden = this.hidden !== undefined && !this.hidden.isDestroyed() && details.webContentsId === this.hidden.webContents.id
      callback({ cancel: !allowedRequest(details.url) || (hidden && HIDDEN_BLOCKED_RESOURCES.has(details.resourceType)) })
    })
    return searchSession
  }

  private hiddenWindow(): BrowserWindow {
    if (this.hidden !== undefined && !this.hidden.isDestroyed()) return this.hidden
    const window = new BrowserWindow({
      show: false, width: 1280, height: 900,
      webPreferences: {
        session: this.searchSession(), sandbox: true, contextIsolation: true, nodeIntegration: false,
        images: false, webgl: false, spellcheck: false, backgroundThrottling: false, autoplayPolicy: 'user-gesture-required',
      },
    })
    guard(window.webContents)
    window.webContents.setAudioMuted(true)
    window.once('closed', () => { if (this.hidden === window) this.hidden = undefined })
    this.hidden = window
    return window
  }

  /**
   * Load a result page and read the rendered document once `readySelector` matches or {@link SETTLE_MS} passes.
   * @returns The URL after redirects and the rendered document; rejects when the page does not load in time.
   */
  private async load(url: string, readySelector: string, timeoutMs: number): Promise<DesktopSearchPage> {
    clearTimeout(this.idleTimer)
    const deadline = Date.now() + timeoutMs
    const contents = this.hiddenWindow().webContents
    try {
      try {
        await beforeDeadline(contents.loadURL(url), deadline, () => { contents.stop() })
      } catch (error) {
        // A page script that navigates during the load, as Baidu's verification redirect does, aborts it; the read
        // below sees the page it went to.
        if (!(error instanceof Error && 'code' in error && error.code === 'ERR_ABORTED')) throw error
      }
      const settleUntil = Math.min(deadline, Date.now() + SETTLE_MS)
      while (Date.now() < settleUntil && !await matches(contents, readySelector)) await delay(POLL_MS)
      const html: unknown = await beforeDeadline(
        contents.executeJavaScriptInIsolatedWorld(READ_WORLD, [{ code: 'document.documentElement.outerHTML' }]),
        Math.max(deadline, Date.now() + READ_GRACE_MS), () => {})
      if (typeof html !== 'string') throw new Error('The search page could not be read')
      return { url: contents.getURL(), html: html.slice(0, MAX_DOCUMENT_CHARS) }
    } finally {
      this.idleTimer = setTimeout(() => {
        if (this.hidden !== undefined && !this.hidden.isDestroyed()) this.hidden.destroy()
      }, IDLE_CLOSE_MS)
    }
  }

  /**
   * Offer the verification; when the user accepts, show the page in a visible window and wait until the user closes it.
   * @returns Whether the user opened the page and closed its window; false while another verification is offered.
   */
  private async verify(url: string): Promise<boolean> {
    if (this.verifying) {
      if (this.verification !== undefined && !this.verification.isDestroyed()) this.verification.focus()
      return false
    }
    this.verifying = true
    try {
      if (!await this.options.confirmVerification(new URL(url).hostname)) return false
      const window = new BrowserWindow({
        width: 960, height: 760, title: this.options.verificationTitle(), autoHideMenuBar: true,
        webPreferences: { session: this.searchSession(), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
      })
      guard(window.webContents)
      window.on('page-title-updated', (event) => { event.preventDefault() })
      this.verification = window
      const closed = new Promise<void>((resolve) => { window.once('closed', () => { resolve() }) })
      window.loadURL(url).catch((error: unknown) => { console.error('desktop web search: verification page failed to load', error) })
      await closed
      return true
    } finally {
      this.verification = undefined
      this.verifying = false
    }
  }
}

/**
 * Keep a search window on search engine pages: refuse new windows, main-frame navigations and redirects off engine
 * hosts, embedded web views, and HTTP authentication.
 */
function guard(contents: WebContents): void {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-frame-navigate', (event) => {
    if (event.isMainFrame && !isSearchEngineUrl(event.url)) event.preventDefault()
  })
  contents.on('will-redirect', (event, url, _inPlace, mainFrame) => {
    if (mainFrame && !isSearchEngineUrl(url)) event.preventDefault()
  })
  contents.on('will-attach-webview', (event) => { event.preventDefault() })
  contents.on('login', (event, _details, _authInfo, callback) => { event.preventDefault(); callback() })
}

/**
 * @param value - Address of a request a search page makes.
 * @returns Whether it may go out: a network or inline address that does not name this computer.
 */
function allowedRequest(value: string): boolean {
  if (!URL.canParse(value)) return false
  const url = new URL(value)
  if (['data:', 'blob:', 'about:'].includes(url.protocol)) return true
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol) || url.username !== '' || url.password !== '') return false
  const host = url.hostname.replace(/^\[|\]$/gu, '')
  return host !== 'localhost' && !host.endsWith('.localhost') && host !== '::1' && !host.startsWith('127.') && host !== '0.0.0.0'
}

/** Whether the page currently has an element matching `selector`; false while the page is between documents. */
async function matches(contents: WebContents, selector: string): Promise<boolean> {
  try {
    const found: unknown = await contents.executeJavaScriptInIsolatedWorld(READ_WORLD,
      [{ code: `document.querySelector(${JSON.stringify(selector)}) !== null` }])
    return found === true
  } catch (_navigating) {
    return false /* The page is navigating; the next poll reads the new document. */
  }
}

/**
 * Settle with `promise`, or reject once `deadline` passes.
 * @param promise - The operation.
 * @param deadline - Epoch milliseconds.
 * @param onTimeout - Stops the operation when the deadline passes.
 * @returns The operation's value.
 */
async function beforeDeadline<T>(promise: Promise<T>, deadline: number, onTimeout: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      onTimeout()
      reject(new Error('The search page did not load in time'))
    }, Math.max(0, deadline - Date.now()))
  })
  try { return await Promise.race([promise, timeout]) }
  finally { clearTimeout(timer) }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, ms) })
}

/* v8 ignore start -- reached only by a value outside a closed union, which the compiler rejects. */
function assertNever(value: never): never {
  throw new Error(`desktop web search: unexpected request ${JSON.stringify(value)}`)
}
/* v8 ignore stop */
