/**
 * Isolation and page reading shared by Main's windows that show pages from the network: the web search windows and the
 * site browser windows. Such a window's session grants no permission and saves no download; its top-level page stays
 * on the hosts its owner allows; its pages reach public network addresses only; and its document is read in an
 * isolated world, so page scripts cannot change what the read returns.
 */
import type { Session, WebContents } from 'electron'

/** Isolated world pages are read from. */
const READ_WORLD = 1_001

/** Characters of a rendered document returned at most. */
const MAX_DOCUMENT_CHARS = 8_000_000

/** Time to read the rendered document after the load deadline. */
const READ_GRACE_MS = 2_000

/** A page operation that did not finish before its deadline. */
export class PageDeadlineError extends Error {
  override readonly name = 'PageDeadlineError'
}

/** Error messages of one kind of page window. */
export interface PageMessages {
  /** The page did not load, or its document was not read, before the deadline. */
  readonly late: string
  /** The read returned no document. */
  readonly unreadable: string
}

/**
 * Refuse every permission, device, screen capture, and download a page of `pageSession` asks for.
 * @param pageSession - the session of a page window; configure it once.
 */
export function denyPageCapabilities(pageSession: Session): void {
  pageSession.setPermissionRequestHandler((_contents, _permission, callback) => { callback(false) })
  pageSession.setPermissionCheckHandler(() => false)
  pageSession.setDevicePermissionHandler(() => false)
  pageSession.setDisplayMediaRequestHandler((_request, callback) => { callback({}) })
  pageSession.on('will-download', (event) => { event.preventDefault() })
}

/**
 * Keep a page window on its owner's pages: refuse new windows, main-frame navigations and redirects to addresses
 * `mainFrameAllowed` rejects, embedded web views, and HTTP authentication.
 * @param contents - the window's contents.
 * @param mainFrameAllowed - whether the top-level page may go to an address.
 */
export function guardPageWindow(contents: WebContents, mainFrameAllowed: (url: string) => boolean): void {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-frame-navigate', (event) => {
    if (event.isMainFrame && !mainFrameAllowed(event.url)) event.preventDefault()
  })
  contents.on('will-redirect', (event, url, _inPlace, mainFrame) => {
    if (mainFrame && !mainFrameAllowed(url)) event.preventDefault()
  })
  contents.on('will-attach-webview', (event) => { event.preventDefault() })
  contents.on('login', (event, _details, _authInfo, callback) => { event.preventDefault(); callback() })
}

/**
 * Whether a page's request may go out. Names are judged as written; a public name that resolves to a private address
 * is not detected.
 * @param value - address of a request a page makes.
 * @returns true for an inline address, or a network address without credentials whose host is neither this computer
 *   nor a private, link-local, or reserved address.
 */
export function publicPageRequest(value: string): boolean {
  if (!URL.canParse(value)) return false
  const url = new URL(value)
  if (['data:', 'blob:', 'about:'].includes(url.protocol)) return true
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol) || url.username !== '' || url.password !== '') return false
  const host = url.hostname.replace(/^\[|\]$/gu, '')
  if (host === 'localhost' || host.endsWith('.localhost')) return false
  if (/^\d+\.\d+\.\d+\.\d+$/u.test(host)) return publicIpv4(host.split('.').map(Number))
  if (host.includes(':')) return publicIpv6(host)
  return true
}

/** @returns whether four IPv4 octets name a public unicast address. */
function publicIpv4([a = 0, b = 0]: number[]): boolean {
  return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168))
}

/** @returns whether a serialized IPv6 address names a public unicast address; an unreadable one is not public. */
function publicIpv6(host: string): boolean {
  const [head = '', tail, extra] = host.split('::')
  if (extra !== undefined) return false
  const groups = (part: string): number[] => part === '' ? [] : part.split(':').map(group => Number.parseInt(group, 16))
  const left = groups(head)
  const right = tail === undefined ? [] : groups(tail)
  const words = [...left, ...new Array<number>(tail === undefined ? 0 : 8 - left.length - right.length).fill(0), ...right]
  if (words.length !== 8 || words.some(word => !Number.isInteger(word) || word < 0 || word > 0xffff)) return false
  const [first = 0, , , , , sixth = 0, seventh = 0, eighth = 0] = words
  const embedded = [seventh >> 8, seventh & 0xff, eighth >> 8, eighth & 0xff]
  // IPv4-compatible (which covers :: and ::1), IPv4-mapped, and NAT64 addresses reach the IPv4 address they embed.
  if (words.slice(0, 5).every(word => word === 0) && (sixth === 0 || sixth === 0xffff)) return publicIpv4(embedded)
  if (first === 0x64 && words[1] === 0xff9b && words.slice(2, 6).every(word => word === 0)) return publicIpv4(embedded)
  return (first & 0xfe00) !== 0xfc00 && (first & 0xffc0) !== 0xfe80 && (first & 0xff00) !== 0xff00
}

/**
 * Settle with `promise`, or reject with {@link PageDeadlineError} once `deadline` passes.
 * @param promise - the operation.
 * @param deadline - epoch milliseconds.
 * @param onTimeout - stops the operation when the deadline passes.
 * @param message - the deadline error's message.
 * @returns the operation's value.
 */
export async function beforeDeadline<T>(promise: Promise<T>, deadline: number, onTimeout: () => void, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      onTimeout()
      reject(new PageDeadlineError(message))
    }, Math.max(0, deadline - Date.now()))
  })
  try { return await Promise.race([promise, timeout]) }
  finally { clearTimeout(timer) }
}

/**
 * Navigate a window's top-level page.
 * @param contents - the window's contents.
 * @param url - the page.
 * @param deadline - epoch milliseconds by which the page must load; the navigation stops then.
 * @param message - the deadline error's message.
 * @returns once the page loads, or once a page script navigates elsewhere during the load; rejects when the page fails
 *   to load or does not load in time.
 */
export async function openPage(contents: WebContents, url: string, deadline: number, message: string): Promise<void> {
  try {
    await beforeDeadline(contents.loadURL(url), deadline, () => { contents.stop() }, message)
  } catch (error) {
    // A page script that navigates during the load, as a verification redirect does, aborts it; a later read sees the
    // page it went to.
    if (!(error instanceof Error && 'code' in error && error.code === 'ERR_ABORTED')) throw error
  }
}

/**
 * @param contents - a page window's contents.
 * @param selector - a CSS selector list.
 * @returns whether the page currently has a matching element; false while the page is between documents.
 */
export async function pageMatches(contents: WebContents, selector: string): Promise<boolean> {
  try {
    const found: unknown = await contents.executeJavaScriptInIsolatedWorld(READ_WORLD,
      [{ code: `document.querySelector(${JSON.stringify(selector)}) !== null` }])
    return found === true
  } catch (_navigating) {
    return false /* The page is navigating; the next check reads the new document. */
  }
}

/**
 * Run a script in the page's isolated world, where it sees the page's DOM but none of the page's own variables.
 * @param contents - a page window's contents.
 * @param code - the script.
 * @returns the script's value; rejects while the page is between documents.
 */
export function runInPage(contents: WebContents, code: string): Promise<unknown> {
  return contents.executeJavaScriptInIsolatedWorld(READ_WORLD, [{ code }])
}

/**
 * Read the rendered document.
 * @param contents - a page window's contents.
 * @param deadline - the operation's deadline in epoch milliseconds; the read may take two seconds beyond it.
 * @param messages - the window's error messages.
 * @returns the serialized document, at most 8,000,000 characters.
 */
export async function readPage(contents: WebContents, deadline: number, messages: PageMessages): Promise<string> {
  const html: unknown = await beforeDeadline(runInPage(contents, 'document.documentElement.outerHTML'),
    Math.max(deadline, Date.now() + READ_GRACE_MS), () => {}, messages.late)
  if (typeof html !== 'string') throw new Error(messages.unreadable)
  return html.slice(0, MAX_DOCUMENT_CHARS)
}

/**
 * @param ms - milliseconds to wait.
 * @returns after `ms`.
 */
export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, ms) })
}
