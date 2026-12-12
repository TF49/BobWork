/**
 * Main's search windows for local web search. A hidden window loads one search engine result page at a time and
 * returns the rendered document; a visible window shows an engine's human verification for the user to complete. Both
 * use the persistent `persist:bob-search` session, so cookies an engine sets, including those a completed verification
 * sets, carry over to later searches. Neither window reaches anything but search engine pages: main-frame navigations
 * and redirects stay on engine hosts; new windows, downloads, permissions, and requests to this computer or a private
 * network address are refused; and the hidden window loads no images, media, or fonts.
 */
import { BrowserWindow, session, type Session } from 'electron'
import { isSearchEngineUrl } from '@deepseek-ai/dsh-web-search-local/domains'
import type { WebSearchHostRequest } from '@deepseek-ai/dsh-desktop-host/types'
import { delay, denyPageCapabilities, guardPageWindow, openPage, pageMatches, publicPageRequest, readPage, type PageMessages } from '../page-window.ts'

/** Session partition of both search windows. */
export const WEB_SEARCH_PARTITION = 'persist:bob-search'

/** Longest wait for the ready selector after the document loads; a verification page never matches it. */
const SETTLE_MS = 3_000
const POLL_MS = 100

/** Idle time after which the hidden window closes. */
const IDLE_CLOSE_MS = 5 * 60_000

/** Resource types the hidden window does not load. */
const HIDDEN_BLOCKED_RESOURCES = new Set(['image', 'media', 'font', 'object'])

const MESSAGES: PageMessages = { late: 'The search page did not load in time', unreadable: 'The search page could not be read' }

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
    denyPageCapabilities(searchSession)
    searchSession.webRequest.onBeforeRequest((details, callback) => {
      const hidden = this.hidden !== undefined && !this.hidden.isDestroyed() && details.webContentsId === this.hidden.webContents.id
      callback({ cancel: !publicPageRequest(details.url) || (hidden && HIDDEN_BLOCKED_RESOURCES.has(details.resourceType)) })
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
    guardPageWindow(window.webContents, isSearchEngineUrl)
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
      // Baidu's verification redirect aborts the load; the read below sees the page it went to.
      await openPage(contents, url, deadline, MESSAGES.late)
      const settleUntil = Math.min(deadline, Date.now() + SETTLE_MS)
      while (Date.now() < settleUntil && !await pageMatches(contents, readySelector)) await delay(POLL_MS)
      const html = await readPage(contents, deadline, MESSAGES)
      return { url: contents.getURL(), html }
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
      guardPageWindow(window.webContents, isSearchEngineUrl)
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

/* v8 ignore start -- reached only by a value outside a closed union, which the compiler rejects. */
function assertNever(value: never): never {
  throw new Error(`desktop web search: unexpected request ${JSON.stringify(value)}`)
}
/* v8 ignore stop */
