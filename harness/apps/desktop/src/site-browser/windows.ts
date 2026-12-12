/**
 * Main's site browser windows. Each profile has its own persistent session, `persist:bob-site-<profile>`, which only
 * that profile's windows use: a hidden window loads one page at a time, reads the rendered document, and can record
 * network response bodies through the Chrome DevTools Protocol; a visible window shows a page so the user can sign in
 * or pass a verification. A window's top-level page stays on the hosts its request allows; new windows, downloads,
 * permissions, and requests to this computer or a private network address are refused; and the hidden window loads no
 * images, media, or fonts.
 */
import { Buffer } from 'node:buffer'
import { BrowserWindow, session, type Debugger, type Session, type WebContents } from 'electron'
import { z } from 'zod'
import type { SiteBrowserHostRequest } from '@deepseek-ai/dsh-desktop-host/types'
import type {
  SiteCapture, SiteCaptureRequest, SiteCapturedResponse, SiteCookie, SiteLoadRequest, SitePage, SitePageTarget, SiteWindowClosed,
} from '@deepseek-ai/dsh-site-browser'
import {
  PageDeadlineError, beforeDeadline, delay, denyPageCapabilities, guardPageWindow, openPage, pageMatches, publicPageRequest,
  readPage, runInPage, type PageMessages,
} from '../page-window.ts'
import { onSiteHosts, sitePartition } from './hosts.ts'

/** Interval between checks of the ready selector. */
const POLL_MS = 100

/** Resource types the hidden window does not load. */
const HIDDEN_BLOCKED_RESOURCES = new Set(['image', 'media', 'font', 'object'])

const MESSAGES: PageMessages = { late: 'The site page did not load in time', unreadable: 'The site page could not be read' }

/**
 * Scrolls the page, and the scrollable element under the middle of the window, to their ends; runs in the isolated
 * world, whose scrolling the page's own listeners and observers see.
 */
const SCROLL_SCRIPT = `(() => {
  const page = document.scrollingElement ?? document.documentElement
  page.scrollTop = page.scrollHeight
  for (let element = document.elementFromPoint(innerWidth / 2, innerHeight / 2); element !== null && element !== page; element = element.parentElement) {
    if (element.scrollHeight > element.clientHeight && /auto|scroll/u.test(getComputedStyle(element).overflowY)) {
      element.scrollTop = element.scrollHeight
      break
    }
  }
  return true
})()`

/** The DevTools protocol fields a capture reads; other fields are ignored. */
const responseReceived = z.object({
  requestId: z.string(),
  response: z.object({ url: z.string(), status: z.number(), mimeType: z.string() }),
})
const loadingEnded = z.object({ requestId: z.string() })
const responseBody = z.object({ body: z.string(), base64Encoded: z.boolean() })

/** What the site windows need from the rest of Main. */
export interface DesktopSiteWindowsOptions {
  /** Milliseconds after a profile's last load, capture, or clear when its hidden window closes. */
  readonly idleCloseMs: number
  /** Milliseconds to wait after each scroll, so lazily loaded content can arrive. */
  readonly scrollPauseMs: number
}

/** A profile's windows and the hosts each one's top-level page may go to. */
interface SiteProfile {
  readonly partition: string
  hidden?: { readonly window: BrowserWindow; hosts: readonly string[] }
  visible?: { readonly window: BrowserWindow; readonly hosts: readonly string[]; readonly closed: Promise<SiteWindowClosed> }
  /** A profile's loads, captures, and clears run one at a time. */
  queue: Promise<unknown>
  idleTimer?: ReturnType<typeof setTimeout>
}

/** Runs the Host's site browser requests in Main's site windows. */
export class DesktopSiteWindows {
  private readonly profiles = new Map<string, SiteProfile>()
  private readonly configured = new WeakSet<Session>()

  /** @param options - The hidden windows' idle time and scroll pause. */
  constructor(private readonly options: DesktopSiteWindowsOptions) {}

  /**
   * Run one validated Host request.
   * @param request - a load, capture, cookie listing, visible window, or clear.
   * @returns the result of the matching `SiteBrowser` method; a clear returns nothing.
   */
  handle(request: SiteBrowserHostRequest): Promise<SitePage | SiteCapture | SiteCookie[] | SiteWindowClosed | undefined> {
    const profile = this.profile(request.profile)
    switch (request.op) {
      case 'load': return this.enqueue(profile, () => this.load(profile, request))
      case 'capture': return this.enqueue(profile, () => this.capture(profile, request))
      case 'cookies': return this.cookies(profile, request.url)
      case 'show': return this.show(profile, request)
      case 'clear': return this.enqueue(profile, () => this.clear(profile))
      default: return assertNever(request)
    }
  }

  /** Close every site window; a pending `show` settles, and the next request opens new windows. */
  closeWindows(): void {
    for (const profile of this.profiles.values()) {
      clearTimeout(profile.idleTimer)
      for (const window of [profile.hidden?.window, profile.visible?.window]) {
        if (window !== undefined && !window.isDestroyed()) window.destroy()
      }
      delete profile.hidden
      delete profile.visible
    }
  }

  private profile(name: string): SiteProfile {
    let profile = this.profiles.get(name)
    if (profile === undefined) {
      profile = { partition: sitePartition(name), queue: Promise.resolve() }
      this.profiles.set(name, profile)
    }
    return profile
  }

  private enqueue<T>(profile: SiteProfile, run: () => Promise<T>): Promise<T> {
    const next = profile.queue.then(run)
    profile.queue = next.catch(() => undefined)
    return next
  }

  private siteSession(profile: SiteProfile): Session {
    const siteSession = session.fromPartition(profile.partition)
    if (this.configured.has(siteSession)) return siteSession
    this.configured.add(siteSession)
    denyPageCapabilities(siteSession)
    siteSession.webRequest.onBeforeRequest((details, callback) => {
      const hidden = owns(profile.hidden?.window, details.webContentsId) ? profile.hidden : undefined
      const visible = owns(profile.visible?.window, details.webContentsId) ? profile.visible : undefined
      const owner = hidden ?? visible
      // A top-level page goes only to its window's allowed hosts, whichever navigation or redirect sends it there; a
      // capture first opens a blank page.
      const mainFrame = details.resourceType === 'mainFrame' && details.url !== 'about:blank'
        && (owner === undefined || !onSiteHosts(details.url, owner.hosts))
      const blocked = hidden !== undefined && HIDDEN_BLOCKED_RESOURCES.has(details.resourceType)
      callback({ cancel: !publicPageRequest(details.url) || mainFrame || blocked })
    })
    return siteSession
  }

  /** @returns the profile's hidden window, set to allow `hosts` until the next request changes them. */
  private hiddenWindow(profile: SiteProfile, hosts: readonly string[]): BrowserWindow {
    clearTimeout(profile.idleTimer)
    const current = profile.hidden
    if (current !== undefined && !current.window.isDestroyed()) {
      current.hosts = hosts
      return current.window
    }
    const window = new BrowserWindow({
      show: false, width: 1280, height: 900,
      webPreferences: {
        session: this.siteSession(profile), sandbox: true, contextIsolation: true, nodeIntegration: false,
        images: false, webgl: false, spellcheck: false, backgroundThrottling: false, autoplayPolicy: 'user-gesture-required',
      },
    })
    const hidden = { window, hosts }
    guardPageWindow(window.webContents, url => onSiteHosts(url, hidden.hosts))
    window.webContents.setAudioMuted(true)
    window.once('closed', () => { if (profile.hidden === hidden) delete profile.hidden })
    profile.hidden = hidden
    return window
  }

  private closeWhenIdle(profile: SiteProfile): void {
    clearTimeout(profile.idleTimer)
    profile.idleTimer = setTimeout(() => {
      const window = live(profile.hidden?.window)
      if (window !== undefined) window.destroy()
    }, this.options.idleCloseMs)
  }

  /**
   * Load a page, wait for its ready selector, scroll, and read the rendered document.
   * @returns the URL after redirects and the document; rejects when the page does not load in time.
   */
  private async load(profile: SiteProfile, request: SiteLoadRequest): Promise<SitePage> {
    const deadline = Date.now() + request.timeoutMs
    const contents = this.hiddenWindow(profile, request.allowedHosts).webContents
    try {
      await openPage(contents, request.url, deadline, MESSAGES.late)
      const selector = request.readySelector
      if (selector !== undefined) {
        while (Date.now() < deadline && !await pageMatches(contents, selector)) await delay(POLL_MS)
      }
      await this.scroll(contents, request.scrolls ?? 0, deadline, () => false)
      const html = await readPage(contents, deadline, MESSAGES)
      return { url: contents.getURL(), html }
    } finally {
      this.closeWhenIdle(profile)
    }
  }

  /**
   * Load a page with the DevTools protocol's network domain enabled and record the bodies of matching responses until
   * enough are recorded or the deadline passes, then read the document. The debugger is detached before this returns.
   * @returns the page and the recorded responses; rejects when the page fails to load.
   */
  private async capture(profile: SiteProfile, request: SiteCaptureRequest): Promise<SiteCapture> {
    const deadline = Date.now() + request.timeoutMs
    const contents = this.hiddenWindow(profile, request.allowedHosts).webContents
    const devtools = contents.debugger
    const recorder = new ResponseRecorder(devtools, request)
    const receive = (_event: unknown, method: string, params: unknown): void => { recorder.receive(method, params) }
    try {
      // The protocol answers commands only after the window's first navigation.
      if (contents.getURL() === '') await openPage(contents, 'about:blank', deadline, MESSAGES.late)
      devtools.attach('1.3')
      devtools.on('message', receive)
      await beforeDeadline(devtools.sendCommand('Network.enable'), deadline, () => {}, MESSAGES.late)
      try {
        await openPage(contents, request.url, deadline, MESSAGES.late)
      } catch (error) {
        // A page still loading at the deadline is read as it is.
        if (!(error instanceof PageDeadlineError)) throw error
      }
      await this.scroll(contents, request.scrolls ?? 0, deadline, () => recorder.full())
      await untilDeadline(recorder.filled, deadline)
      const html = await readPage(contents, deadline, MESSAGES)
      return { url: contents.getURL(), html, responses: recorder.responses() }
    } finally {
      devtools.off('message', receive)
      if (devtools.isAttached()) devtools.detach()
      this.closeWhenIdle(profile)
    }
  }

  /**
   * Scroll to the end of the page `times` times, pausing after each, until `done` or the deadline.
   * @param contents - the hidden window's contents.
   * @param times - scrolls requested.
   * @param deadline - epoch milliseconds.
   * @param done - whether scrolling can stop early.
   */
  private async scroll(contents: WebContents, times: number, deadline: number, done: () => boolean): Promise<void> {
    for (let scrolled = 0; scrolled < times && Date.now() < deadline && !done(); scrolled++) {
      try {
        await runInPage(contents, SCROLL_SCRIPT)
      } catch (_navigating) {
        // The page is between documents; the next scroll reaches the new one.
      }
      await delay(Math.max(0, Math.min(this.options.scrollPauseMs, deadline - Date.now())))
    }
  }

  /** @returns the metadata of the cookies the profile would send to `url`. */
  private async cookies(profile: SiteProfile, url: string): Promise<SiteCookie[]> {
    const cookies = await this.siteSession(profile).cookies.get({ url })
    const host = new URL(url).hostname
    return cookies.map(cookie => ({
      name: cookie.name,
      domain: cookie.domain ?? host,
      ...(cookie.expirationDate === undefined ? {} : { expirationDate: cookie.expirationDate }),
      httpOnly: cookie.httpOnly === true,
      secure: cookie.secure === true,
    }))
  }

  /**
   * Show a page in the profile's visible window, or focus the window when it is already open.
   * @returns once the window closes.
   */
  private show(profile: SiteProfile, request: SitePageTarget): Promise<SiteWindowClosed> {
    const current = profile.visible
    if (current !== undefined && !current.window.isDestroyed()) {
      current.window.focus()
      return current.closed
    }
    const window = new BrowserWindow({
      width: 1100, height: 820, title: new URL(request.url).hostname, autoHideMenuBar: true,
      webPreferences: {
        session: this.siteSession(profile), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false,
      },
    })
    const hosts = [...request.allowedHosts]
    guardPageWindow(window.webContents, url => onSiteHosts(url, hosts))
    window.on('page-title-updated', (event) => { event.preventDefault() })
    const closed = new Promise<SiteWindowClosed>((resolve) => {
      window.once('closed', () => {
        if (profile.visible?.window === window) delete profile.visible
        resolve({ closed: true })
      })
    })
    profile.visible = { window, hosts, closed }
    window.loadURL(request.url).catch((error: unknown) => { console.error('desktop site browser: page failed to load', error) })
    return closed
  }

  /** Close the profile's hidden window and delete its cookies, storage, and cache. */
  private async clear(profile: SiteProfile): Promise<undefined> {
    clearTimeout(profile.idleTimer)
    const window = live(profile.hidden?.window)
    if (window !== undefined) window.destroy()
    const siteSession = this.siteSession(profile)
    await siteSession.clearStorageData()
    await siteSession.clearCache()
    return undefined
  }
}

/**
 * Records the bodies of responses whose URL contains a pattern, as the DevTools protocol reports them: a response is
 * matched when its headers arrive and its body is read when it finishes loading.
 */
class ResponseRecorder {
  private readonly matched = new Map<string, Omit<SiteCapturedResponse, 'body' | 'truncated'>>()
  private readonly recorded: SiteCapturedResponse[] = []
  /** Bodies being read or recorded; never more than `maxResponses`. */
  private reserved = 0
  private fill: () => void = () => {}
  /** Settles once `maxResponses` bodies are recorded. */
  readonly filled = new Promise<void>((resolve) => { this.fill = resolve })

  constructor(
    private readonly devtools: Debugger,
    private readonly request: Pick<SiteCaptureRequest, 'patterns' | 'maxResponses' | 'maxBodyBytes'>,
  ) {}

  /** @returns whether `maxResponses` bodies are recorded. */
  full(): boolean {
    return this.recorded.length >= this.request.maxResponses
  }

  /** @returns a copy of the recorded responses. */
  responses(): SiteCapturedResponse[] {
    return [...this.recorded]
  }

  /**
   * Handle one DevTools protocol event of the hidden window.
   * @param method - the event name.
   * @param params - the event's untrusted parameters.
   */
  receive(method: string, params: unknown): void {
    if (method === 'Network.responseReceived') {
      const event = responseReceived.safeParse(params)
      if (!event.success) return
      const { url, status, mimeType } = event.data.response
      if (this.request.patterns.some(pattern => url.includes(pattern))) this.matched.set(event.data.requestId, { url, status, mimeType })
      return
    }
    if (method !== 'Network.loadingFinished' && method !== 'Network.loadingFailed') return
    const event = loadingEnded.safeParse(params)
    if (!event.success) return
    const response = this.matched.get(event.data.requestId)
    this.matched.delete(event.data.requestId)
    if (response === undefined || method === 'Network.loadingFailed' || this.reserved >= this.request.maxResponses) return
    this.reserved++
    void this.record(event.data.requestId, response)
  }

  private async record(requestId: string, response: Omit<SiteCapturedResponse, 'body' | 'truncated'>): Promise<void> {
    let body: z.infer<typeof responseBody>
    try {
      body = responseBody.parse(await this.devtools.sendCommand('Network.getResponseBody', { requestId }))
    } catch (_unavailable) {
      // The browser no longer holds the body, or the debugger detached; another response can take this one's place.
      this.reserved--
      return
    }
    const bytes = body.base64Encoded ? Buffer.from(body.body, 'base64') : Buffer.from(body.body, 'utf8')
    const kept = utf8Prefix(bytes, this.request.maxBodyBytes)
    this.recorded.push({ ...response, body: kept.toString('utf8'), truncated: kept.length < bytes.length })
    if (this.full()) this.fill()
  }
}

/**
 * @param bytes - UTF-8 text.
 * @param max - bytes kept at most.
 * @returns the longest prefix of at most `max` bytes that does not end inside a character.
 */
function utf8Prefix(bytes: Buffer, max: number): Buffer {
  if (bytes.length <= max) return bytes
  let end = max
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--
  return bytes.subarray(0, end)
}

/** @returns the window unless it is absent or destroyed. */
function live(window: BrowserWindow | undefined): BrowserWindow | undefined {
  return window !== undefined && !window.isDestroyed() ? window : undefined
}

/** @returns whether the window exists and its contents have the id `id`, which a service worker's request lacks. */
function owns(window: BrowserWindow | undefined, id: number | undefined): boolean {
  return id !== undefined && live(window)?.webContents.id === id
}

/** @returns once `promise` settles or `deadline` passes, whichever is first. */
async function untilDeadline(promise: Promise<void>, deadline: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const passed = new Promise<void>((resolve) => { timer = setTimeout(resolve, Math.max(0, deadline - Date.now())) })
  try { await Promise.race([promise, passed]) }
  finally { clearTimeout(timer) }
}

/* v8 ignore start -- reached only by a value outside a closed union, which the compiler rejects. */
function assertNever(value: never): never {
  throw new Error(`desktop site browser: unexpected request ${JSON.stringify(value)}`)
}
/* v8 ignore stop */
