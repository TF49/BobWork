/**
 * Main's site windows load pages in each profile's own hidden window and partition, read the rendered document in an
 * isolated world, record matching network responses through the DevTools protocol, show a visible window per profile,
 * clear a profile's storage, and keep every window on its request's allowed hosts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EventEmitter } from 'node:events'
import { DesktopSiteWindows } from '../src/site-browser/windows.ts'

interface FakeDebugger extends EventEmitter {
  attached: boolean
  attach: ReturnType<typeof vi.fn<(version: string) => void>>
  detach: ReturnType<typeof vi.fn<() => void>>
  isAttached(): boolean
  sendCommand: ReturnType<typeof vi.fn<(method: string, params?: { requestId: string }) => Promise<unknown>>>
}
interface FakeContents extends EventEmitter {
  id: number
  url: string
  loadURL: ReturnType<typeof vi.fn<(url: string) => Promise<void>>>
  stop: ReturnType<typeof vi.fn>
  getURL(): string
  executeJavaScriptInIsolatedWorld: ReturnType<typeof vi.fn<(world: number, scripts: Array<{ code: string }>) => Promise<unknown>>>
  setWindowOpenHandler: ReturnType<typeof vi.fn>
  setAudioMuted: ReturnType<typeof vi.fn>
  debugger: FakeDebugger
}
interface FakeWindow extends EventEmitter {
  options: Record<string, unknown> & { webPreferences: Record<string, unknown> }
  webContents: FakeContents
  destroyed: boolean
  isDestroyed(): boolean
  destroy(): void
  focus: ReturnType<typeof vi.fn>
  loadURL: ReturnType<typeof vi.fn<(url: string) => Promise<void>>>
}
interface FakeSession {
  partition: string
  handlers: Map<string, Handler>
  configured: number
  cookies: { get: ReturnType<typeof vi.fn<(filter: { url: string }) => Promise<unknown[]>>> }
  clearStorageData: ReturnType<typeof vi.fn<() => Promise<void>>>
  clearCache: ReturnType<typeof vi.fn<() => Promise<void>>>
}
type Handler = (...args: unknown[]) => unknown
/** What reading a page answers: the ready selector checks in order, the document, and a scroll's failure. */
interface PageAnswer { matches: Array<boolean | Error>; html: unknown; scrollError: Error | undefined }

const native = vi.hoisted(() => ({
  windows: [] as FakeWindow[],
  sessions: new Map<string, FakeSession>(),
  page: { matches: [true], html: '<html>page</html>', scrollError: undefined } satisfies PageAnswer as PageAnswer,
  /** Runs while a page other than the blank page loads, for a test to send DevTools events. */
  network: undefined as ((contents: FakeContents) => void) | undefined,
  /** Response bodies by request id; a missing id fails like a body the browser no longer holds. */
  bodies: new Map<string, { body: string; base64Encoded: boolean }>(),
  /** Failure of the visible window's page load, when it fails. */
  visibleLoad: { error: undefined as Error | undefined },
}))

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  const fromPartition = (partition: string): FakeSession => {
    const existing = native.sessions.get(partition)
    if (existing !== undefined) return existing
    const handlers = new Map<string, Handler>()
    const created = {
      partition, handlers, configured: 0,
      cookies: { get: vi.fn(async (_filter: { url: string }) => [] as unknown[]) },
      clearStorageData: vi.fn(async () => {}),
      clearCache: vi.fn(async () => {}),
      setPermissionRequestHandler: (handler: Handler) => {
        created.configured++
        handlers.set('permission-request', handler)
      },
      setPermissionCheckHandler: (handler: Handler) => handlers.set('permission-check', handler),
      setDevicePermissionHandler: (handler: Handler) => handlers.set('device', handler),
      setDisplayMediaRequestHandler: (handler: Handler) => handlers.set('display-media', handler),
      on: (event: string, handler: Handler) => handlers.set(event, handler),
      webRequest: { onBeforeRequest: (handler: Handler) => handlers.set('before-request', handler) },
    }
    native.sessions.set(partition, created)
    return created
  }
  class BrowserWindow extends EventEmitter {
    destroyed = false
    webContents: FakeContents
    focus = vi.fn()
    loadURL = vi.fn(async (_url: string) => {
      if (native.visibleLoad.error !== undefined) throw native.visibleLoad.error
    })
    constructor(readonly options: FakeWindow['options']) {
      super()
      const devtools = Object.assign(new EventEmitter(), {
        attached: false,
        attach: vi.fn((_version: string) => { devtools.attached = true }),
        detach: vi.fn(() => { devtools.attached = false }),
        isAttached: () => devtools.attached,
        sendCommand: vi.fn(async (method: string, params?: { requestId: string }) => {
          if (method !== 'Network.getResponseBody') return {}
          const body = native.bodies.get(params!.requestId)
          if (body === undefined) throw new Error('No resource with given identifier found')
          return body
        }),
      })
      const contents = Object.assign(new EventEmitter(), {
        id: native.windows.length + 1,
        url: '',
        stop: vi.fn(),
        setWindowOpenHandler: vi.fn(),
        setAudioMuted: vi.fn(),
        debugger: devtools,
        getURL: () => contents.url,
        loadURL: vi.fn(async (url: string) => {
          contents.url = url
          if (url !== 'about:blank') native.network?.(contents)
        }),
        executeJavaScriptInIsolatedWorld: vi.fn(async (_world: number, [script]: Array<{ code: string }>) => {
          if (script!.code.includes('scrollTop')) {
            if (native.page.scrollError !== undefined) throw native.page.scrollError
            return true
          }
          if (!script!.code.includes('querySelector')) return native.page.html
          const next = native.page.matches.length > 1 ? native.page.matches.shift()! : native.page.matches[0]!
          if (next instanceof Error) throw next
          return next
        }),
      })
      this.webContents = contents
      native.windows.push(this)
    }
    isDestroyed(): boolean { return this.destroyed }
    destroy(): void {
      this.destroyed = true
      this.emit('closed')
    }
  }
  return { BrowserWindow, session: { fromPartition } }
})

const HOSTS = ['douyin.com']
const LOAD = { op: 'load', profile: 'douyin', url: 'https://www.douyin.com/user/self', allowedHosts: HOSTS, timeoutMs: 1_000 } as const
const CAPTURE = {
  op: 'capture', profile: 'douyin', url: 'https://www.douyin.com/user/self', allowedHosts: HOSTS, timeoutMs: 1_000,
  patterns: ['/aweme/v1/web/aweme/post/'], maxResponses: 2, maxBodyBytes: 1_024,
} as const
const SHOW = { op: 'show', profile: 'douyin', url: 'https://creator.douyin.com/', allowedHosts: HOSTS } as const
let windows: DesktopSiteWindows

beforeEach(() => {
  native.windows = []
  native.sessions.clear()
  native.page = { matches: [true], html: '<html>page</html>', scrollError: undefined }
  native.network = undefined
  native.bodies.clear()
  native.visibleLoad.error = undefined
  windows = new DesktopSiteWindows({ idleCloseMs: 60_000, scrollPauseMs: 1 })
})

afterEach(() => {
  windows.closeWindows()
  vi.useRealTimers()
  vi.clearAllMocks()
  vi.restoreAllMocks()
})

/** The session of `profile`. */
function siteSession(profile = 'douyin'): FakeSession {
  return native.sessions.get(`persist:bob-site-${profile}`)!
}

/** Scripts the window ran in its isolated world. */
function scripts(window: FakeWindow): string[] {
  return window.webContents.executeJavaScriptInIsolatedWorld.mock.calls.map(([, [script]]) => script!.code)
}

/** DevTools events of one matching or other response, sent while a page loads. */
function respond(contents: FakeContents, requestId: string, url: string, end: 'Network.loadingFinished' | 'Network.loadingFailed' = 'Network.loadingFinished'): void {
  contents.debugger.emit('message', {}, 'Network.responseReceived', { requestId, response: { url, status: 200, mimeType: 'application/json' } })
  contents.debugger.emit('message', {}, end, { requestId })
}

describe('loading pages', () => {
  it('loads the page in the profile\'s own hidden sandboxed window and returns the rendered document', async () => {
    await expect(windows.handle(LOAD)).resolves.toEqual({ url: LOAD.url, html: '<html>page</html>' })
    const [hidden] = native.windows
    expect(hidden!.options).toMatchObject({
      show: false, webPreferences: { session: siteSession(), sandbox: true, contextIsolation: true, nodeIntegration: false, images: false },
    })
    expect(hidden!.webContents.setAudioMuted).toHaveBeenCalledWith(true)
    expect(hidden!.webContents.executeJavaScriptInIsolatedWorld).toHaveBeenLastCalledWith(1001, [{ code: 'document.documentElement.outerHTML' }])
    expect(scripts(hidden!).some(code => code.includes('querySelector'))).toBe(false)
    expect([...native.sessions.keys()]).toEqual(['persist:bob-site-douyin'])
  })

  it('waits for the ready selector, and reads the page at the deadline when it never matches', async () => {
    native.page.matches = [new Error('navigating'), false, true]
    await windows.handle({ ...LOAD, readySelector: '.user-info' })
    const checks = scripts(native.windows[0]!).filter(code => code.includes('querySelector'))
    expect(checks).toEqual(Array.from({ length: 3 }, () => 'document.querySelector(".user-info") !== null'))
    native.page.matches = [false]
    await expect(windows.handle({ ...LOAD, readySelector: '.user-info', timeoutMs: 150 })).resolves.toMatchObject({ html: '<html>page</html>' })
  })

  it('scrolls the page the requested number of times, through a page that is navigating', async () => {
    native.page.scrollError = new Error('navigating')
    await windows.handle({ ...LOAD, scrolls: 3 })
    expect(scripts(native.windows[0]!).filter(code => code.includes('scrollTop'))).toHaveLength(3)
  })

  it('rejects a page that fails to load, cannot be read, or misses its deadline', async () => {
    await windows.handle(LOAD)
    const contents = native.windows[0]!.webContents
    contents.loadURL.mockRejectedValueOnce(new Error('ERR_NAME_NOT_RESOLVED'))
    await expect(windows.handle(LOAD)).rejects.toThrow('ERR_NAME_NOT_RESOLVED')
    native.page.html = undefined
    await expect(windows.handle(LOAD)).rejects.toThrow('The site page could not be read')
    contents.loadURL.mockImplementationOnce(() => new Promise(() => {}))
    await expect(windows.handle({ ...LOAD, timeoutMs: 20 })).rejects.toThrow('The site page did not load in time')
    expect(contents.stop).toHaveBeenCalledOnce()
  })

  it('runs a profile\'s loads one at a time and other profiles\' loads in their own windows and partitions', async () => {
    await windows.handle(LOAD)
    const contents = native.windows[0]!.webContents
    let finish = (): void => {}
    contents.loadURL.mockClear()
    contents.loadURL.mockImplementationOnce(() => new Promise((resolve) => { finish = () => { resolve() } }))
    const second = windows.handle({ ...LOAD, url: 'https://www.douyin.com/two' })
    const third = windows.handle({ ...LOAD, url: 'https://www.douyin.com/three' })
    await vi.waitFor(() => { expect(contents.loadURL).toHaveBeenCalledOnce() })
    await expect(windows.handle({ ...LOAD, profile: 'other' })).resolves.toMatchObject({ url: LOAD.url })
    expect(native.windows[1]!.options.webPreferences.session).toBe(siteSession('other'))
    finish()
    await Promise.all([second, third])
    expect(contents.loadURL.mock.calls.map(([url]) => url)).toEqual(['https://www.douyin.com/two', 'https://www.douyin.com/three'])
    expect(native.windows).toHaveLength(2)
  })

  it('closes a profile\'s hidden window after the configured idle time and opens a new one for the next load', async () => {
    vi.useFakeTimers()
    await windows.handle(LOAD)
    await vi.advanceTimersByTimeAsync(59_999)
    expect(native.windows[0]!.destroyed).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(native.windows[0]!.destroyed).toBe(true)
    await windows.handle(LOAD)
    expect(native.windows).toHaveLength(2)
  })
})

describe('capturing responses', () => {
  it('records matching response bodies through the DevTools protocol and returns once enough are recorded', async () => {
    native.bodies.set('1', { body: '{"aweme_list":[1]}', base64Encoded: false })
    native.bodies.set('3', { body: Buffer.from('{"aweme_list":[2]}').toString('base64'), base64Encoded: true })
    native.network = (contents) => {
      respond(contents, '1', 'https://www.douyin.com/aweme/v1/web/aweme/post/?max_cursor=0')
      respond(contents, '2', 'https://www.douyin.com/aweme/v1/web/user/profile/')
      respond(contents, '3', 'https://www.douyin.com/aweme/v1/web/aweme/post/?max_cursor=1')
    }
    const started = Date.now()
    await expect(windows.handle({ ...CAPTURE, timeoutMs: 60_000 })).resolves.toEqual({
      url: CAPTURE.url, html: '<html>page</html>',
      responses: [
        { url: 'https://www.douyin.com/aweme/v1/web/aweme/post/?max_cursor=0', status: 200, mimeType: 'application/json', body: '{"aweme_list":[1]}', truncated: false },
        { url: 'https://www.douyin.com/aweme/v1/web/aweme/post/?max_cursor=1', status: 200, mimeType: 'application/json', body: '{"aweme_list":[2]}', truncated: false },
      ],
    })
    expect(Date.now() - started).toBeLessThan(10_000)
    const contents = native.windows[0]!.webContents
    expect(contents.loadURL.mock.calls.map(([url]) => url)).toEqual(['about:blank', CAPTURE.url])
    expect(contents.debugger.attach).toHaveBeenCalledWith('1.3')
    expect(contents.debugger.sendCommand.mock.calls.map(([method]) => method))
      .toEqual(['Network.enable', 'Network.getResponseBody', 'Network.getResponseBody'])
    expect([contents.debugger.detach.mock.calls.length, contents.debugger.listenerCount('message')]).toEqual([1, 0])
  })

  it('returns at the deadline with the responses recorded, leaving out failed loads, unreadable bodies, and malformed events', async () => {
    native.bodies.set('1', { body: 'one', base64Encoded: false })
    native.network = (contents) => {
      contents.debugger.emit('message', {}, 'Network.responseReceived', { requestId: 9 })
      contents.debugger.emit('message', {}, 'Network.loadingFinished', {})
      contents.debugger.emit('message', {}, 'Network.requestWillBeSent', { requestId: '1' })
      respond(contents, '1', 'https://www.douyin.com/aweme/v1/web/aweme/post/')
      respond(contents, '2', 'https://www.douyin.com/aweme/v1/web/aweme/post/', 'Network.loadingFailed')
      respond(contents, '3', 'https://www.douyin.com/aweme/v1/web/aweme/post/')
    }
    const captured = await windows.handle({ ...CAPTURE, maxResponses: 5, timeoutMs: 100, scrolls: 2 })
    expect(captured).toMatchObject({ responses: [{ body: 'one', truncated: false }] })
    expect(scripts(native.windows[0]!).filter(code => code.includes('scrollTop')).length).toBeGreaterThan(0)
    expect(native.windows[0]!.webContents.debugger.attached).toBe(false)
  })

  it('cuts a body longer than the limit at a character boundary', async () => {
    native.bodies.set('1', { body: `${'a'.repeat(1_022)}你好`, base64Encoded: false })
    native.network = (contents) => { respond(contents, '1', 'https://www.douyin.com/aweme/v1/web/aweme/post/') }
    const captured = await windows.handle({ ...CAPTURE, maxResponses: 1 })
    expect(captured).toMatchObject({ responses: [{ body: 'a'.repeat(1_022), truncated: true }] })
  })

  it('stops a page still loading at the deadline and reads it, and skips the blank page once the window has navigated', async () => {
    await windows.handle(LOAD)
    const contents = native.windows[0]!.webContents
    contents.loadURL.mockClear()
    contents.loadURL.mockImplementationOnce(() => new Promise(() => {}))
    await expect(windows.handle({ ...CAPTURE, timeoutMs: 30 })).resolves.toEqual({ url: LOAD.url, html: '<html>page</html>', responses: [] })
    expect(contents.loadURL.mock.calls.map(([url]) => url)).toEqual([CAPTURE.url])
    expect(contents.stop).toHaveBeenCalledOnce()
  })

  it('detaches the debugger when the page fails to load', async () => {
    await windows.handle(LOAD)
    const contents = native.windows[0]!.webContents
    contents.loadURL.mockRejectedValueOnce(new Error('ERR_CONNECTION_RESET'))
    await expect(windows.handle(CAPTURE)).rejects.toThrow('ERR_CONNECTION_RESET')
    expect([contents.debugger.attached, contents.debugger.listenerCount('message')]).toEqual([false, 0])
  })
})

describe('cookies and clearing', () => {
  it('lists the cookies a profile would send without their values', async () => {
    await windows.handle({ ...LOAD, profile: 'other' })
    siteSession('other').cookies.get.mockResolvedValueOnce([
      { name: 'sessionid', value: 'secret', domain: '.douyin.com', expirationDate: 1_900_000_000, httpOnly: true, secure: true },
      { name: 'ttwid', value: 'secret' },
    ])
    await expect(windows.handle({ op: 'cookies', profile: 'other', url: 'https://www.douyin.com/' })).resolves.toEqual([
      { name: 'sessionid', domain: '.douyin.com', expirationDate: 1_900_000_000, httpOnly: true, secure: true },
      { name: 'ttwid', domain: 'www.douyin.com', httpOnly: false, secure: false },
    ])
    expect(siteSession('other').cookies.get).toHaveBeenCalledWith({ url: 'https://www.douyin.com/' })
  })

  it('clears a profile after its queued loads, closing its hidden window and deleting its storage and cache', async () => {
    await windows.handle(LOAD)
    const contents = native.windows[0]!.webContents
    let finish = (): void => {}
    contents.loadURL.mockImplementationOnce(() => new Promise((resolve) => { finish = () => { resolve() } }))
    const loading = windows.handle(LOAD)
    const clearing = windows.handle({ op: 'clear', profile: 'douyin' })
    await vi.waitFor(() => { expect(contents.loadURL).toHaveBeenCalledTimes(2) })
    expect(siteSession().clearStorageData).not.toHaveBeenCalled()
    finish()
    await loading
    await expect(clearing).resolves.toBeUndefined()
    expect([native.windows[0]!.destroyed, siteSession().clearStorageData.mock.calls.length, siteSession().clearCache.mock.calls.length])
      .toEqual([true, 1, 1])
  })
})

describe('the visible window', () => {
  it('shows the page titled with its host and settles once the user closes it', async () => {
    const showing = windows.handle(SHOW)
    const [window] = native.windows
    expect(window!.options).toMatchObject({ title: 'creator.douyin.com', webPreferences: { session: siteSession(), sandbox: true, contextIsolation: true } })
    expect(window!.options.show).toBeUndefined()
    expect(window!.loadURL).toHaveBeenCalledWith(SHOW.url)
    const title = { preventDefault: vi.fn() }
    window!.emit('page-title-updated', title)
    expect(title.preventDefault).toHaveBeenCalledOnce()

    const again = windows.handle({ ...SHOW, url: 'https://www.douyin.com/' })
    expect([window!.focus.mock.calls.length, native.windows.length]).toEqual([1, 1])
    window!.destroy()
    await expect(Promise.all([showing, again])).resolves.toEqual([{ closed: true }, { closed: true }])
    const next = windows.handle(SHOW)
    expect(native.windows).toHaveLength(2)
    windows.closeWindows()
    await expect(next).resolves.toEqual({ closed: true })
  })

  it('logs a page that fails to load and still waits for the window to close', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failure = new Error('ERR_CONNECTION_RESET')
    native.visibleLoad.error = failure
    const showing = windows.handle(SHOW)
    await vi.waitFor(() => { expect(error).toHaveBeenCalledWith('desktop site browser: page failed to load', failure) })
    native.windows[0]!.destroy()
    await expect(showing).resolves.toEqual({ closed: true })
  })
})

describe('keeping the windows on allowed hosts', () => {
  it('denies permissions, devices, screen capture, and downloads once per profile session', async () => {
    await windows.handle(LOAD)
    void windows.handle(SHOW)
    const { handlers } = siteSession()
    const permission = vi.fn()
    handlers.get('permission-request')!({}, 'geolocation', permission)
    const display = vi.fn()
    handlers.get('display-media')!({}, display)
    const download = { preventDefault: vi.fn() }
    handlers.get('will-download')!(download)
    expect([permission.mock.calls, display.mock.calls, download.preventDefault.mock.calls.length]).toEqual([[[false]], [[{}]], 1])
    expect([handlers.get('permission-check')!(), handlers.get('device')!()]).toEqual([false, false])
    expect(siteSession().configured).toBe(1)
  })

  it('refuses private addresses, top-level pages off each window\'s hosts, and images in the hidden window only', async () => {
    await windows.handle({ ...LOAD, allowedHosts: ['douyin.com', 'douyinstatic.com'] })
    void windows.handle({ ...SHOW, allowedHosts: ['creator.douyin.com'] })
    const [hidden, visible] = native.windows.map(window => window.webContents.id)
    const before = siteSession().handlers.get('before-request')!
    const cancelled = (url: string, resourceType: string, webContentsId: number | undefined): boolean => {
      let cancel = false
      before({ url, webContentsId, resourceType }, (response: { cancel: boolean }) => { cancel = response.cancel })
      return cancel
    }
    expect([
      cancelled('https://lf-cdn.example.net/app.js', 'script', hidden),
      cancelled('https://www.douyinstatic.com/', 'mainFrame', hidden),
      cancelled('https://example.com/', 'mainFrame', hidden),
      cancelled('about:blank', 'mainFrame', hidden),
      cancelled('https://p3.douyinpic.com/cover.jpg', 'image', hidden),
      cancelled('https://p3.douyinpic.com/cover.jpg', 'image', visible),
      cancelled('https://creator.douyin.com/login', 'mainFrame', visible),
      cancelled('https://www.douyin.com/', 'mainFrame', visible),
      cancelled('https://www.douyin.com/', 'mainFrame', 99),
      cancelled('https://www.douyin.com/sw-fetch', 'other', undefined),
      cancelled('http://192.168.1.1/', 'xhr', hidden),
      cancelled('http://localhost:3080/', 'xhr', visible),
    ]).toEqual([false, false, true, false, true, false, false, true, true, false, true, true])
  })

  it('denies new windows and keeps main-frame navigations and redirects on the allowed hosts', async () => {
    await windows.handle(LOAD)
    const contents = native.windows[0]!.webContents
    const openHandler = contents.setWindowOpenHandler.mock.calls[0]![0] as () => unknown
    expect(openHandler()).toEqual({ action: 'deny' })
    const navigation = (url: string, isMainFrame: boolean): boolean => {
      const event = { url, isMainFrame, preventDefault: vi.fn() }
      contents.emit('will-frame-navigate', event)
      return event.preventDefault.mock.calls.length > 0
    }
    const redirect = (url: string, mainFrame: boolean): boolean => {
      const event = { preventDefault: vi.fn() }
      contents.emit('will-redirect', event, url, false, mainFrame)
      return event.preventDefault.mock.calls.length > 0
    }
    expect([
      navigation('https://creator.douyin.com/', true), navigation('https://douyin.com/', true),
      navigation('https://notdouyin.com/', true), navigation('https://example.com/', false),
      redirect('http://www.douyin.com/', true), redirect('https://sso.example.com/', true), redirect('https://ads.example/', false),
    ]).toEqual([false, false, true, false, true, true, false])
    await windows.handle({ ...LOAD, url: 'https://example.com/', allowedHosts: ['example.com'] })
    expect([navigation('https://www.douyin.com/', true), navigation('https://example.com/a', true)]).toEqual([true, false])
    const webview = { preventDefault: vi.fn() }
    contents.emit('will-attach-webview', webview)
    const login = { preventDefault: vi.fn() }
    const credentials = vi.fn()
    contents.emit('login', login, {}, {}, credentials)
    expect([webview.preventDefault, login.preventDefault, credentials].map(fn => fn.mock.calls)).toEqual([[[]], [[]], [[]]])
  })
})
