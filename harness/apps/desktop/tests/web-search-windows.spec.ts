/**
 * Main's search windows load result pages in one hidden window, read the rendered document in an isolated world, keep
 * both windows on search engine pages, and show a verification page only after the user agrees.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EventEmitter } from 'node:events'
import { DesktopSearchWindows, WEB_SEARCH_PARTITION } from '../src/web-search/windows.ts'

interface FakeContents extends EventEmitter {
  id: number
  url: string
  loadURL: ReturnType<typeof vi.fn<(url: string) => Promise<void>>>
  stop: ReturnType<typeof vi.fn>
  getURL(): string
  executeJavaScriptInIsolatedWorld: ReturnType<typeof vi.fn<(world: number, scripts: Array<{ code: string }>) => Promise<unknown>>>
  setWindowOpenHandler: ReturnType<typeof vi.fn>
  setAudioMuted: ReturnType<typeof vi.fn>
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
type Handler = (...args: unknown[]) => unknown
interface PageAnswer { matches: Array<boolean | Error>; html: unknown }

const native = vi.hoisted(() => ({
  windows: [] as FakeWindow[],
  partitions: [] as string[],
  session: { handlers: new Map<string, Handler>(), configured: 0 },
  /** What reading a page answers: the ready selector check, then the document. */
  page: { matches: [true], html: '<html>result</html>' } satisfies PageAnswer as PageAnswer,
  /** Failure of the verification window's page load, when it fails. */
  verificationLoad: { error: undefined as Error | undefined },
}))

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  const handlers = native.session.handlers
  const searchSession = {
    setPermissionRequestHandler: (handler: Handler) => {
      native.session.configured++
      handlers.set('permission-request', handler)
    },
    setPermissionCheckHandler: (handler: Handler) => handlers.set('permission-check', handler),
    setDevicePermissionHandler: (handler: Handler) => handlers.set('device', handler),
    setDisplayMediaRequestHandler: (handler: Handler) => handlers.set('display-media', handler),
    on: (event: string, handler: Handler) => handlers.set(event, handler),
    webRequest: { onBeforeRequest: (handler: Handler) => handlers.set('before-request', handler) },
  }
  class BrowserWindow extends EventEmitter {
    destroyed = false
    webContents: FakeContents
    focus = vi.fn()
    loadURL = vi.fn(async (_url: string) => {
      if (native.verificationLoad.error !== undefined) throw native.verificationLoad.error
    })
    constructor(readonly options: FakeWindow['options']) {
      super()
      const contents = Object.assign(new EventEmitter(), {
        id: native.windows.length + 1,
        url: '',
        stop: vi.fn(),
        setWindowOpenHandler: vi.fn(),
        setAudioMuted: vi.fn(),
        getURL: () => contents.url,
        loadURL: vi.fn(async (url: string) => { contents.url = url }),
        executeJavaScriptInIsolatedWorld: vi.fn(async (_world: number, [script]: Array<{ code: string }>) => {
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
  return { BrowserWindow, session: { fromPartition: (partition: string) => { native.partitions.push(partition); return searchSession } } }
})

const LOAD = { op: 'load', url: 'https://www.bing.com/search?q=q', readySelector: '#b_results', timeoutMs: 1_000 } as const
const confirmVerification = vi.fn(async (_host: string) => true)
let windows: DesktopSearchWindows

beforeEach(() => {
  native.windows = []
  native.partitions = []
  native.session.handlers.clear()
  native.session.configured = 0
  native.verificationLoad.error = undefined
  native.page = { matches: [true], html: '<html>result</html>' }
  windows = new DesktopSearchWindows({ confirmVerification, verificationTitle: () => '搜索验证' })
})

afterEach(() => {
  windows.closeWindows()
  vi.useRealTimers()
  vi.clearAllMocks()
  vi.restoreAllMocks()
})

/** The session handler registered for `name`. */
function handler(name: string): Handler {
  return native.session.handlers.get(name)!
}

describe('loading result pages', () => {
  it('loads the page in a hidden sandboxed window and returns the rendered document', async () => {
    await expect(windows.handle(LOAD)).resolves.toEqual({ url: LOAD.url, html: '<html>result</html>' })
    const [hidden] = native.windows
    expect(hidden!.options).toMatchObject({
      show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, images: false },
    })
    expect(hidden!.webContents.setAudioMuted).toHaveBeenCalledWith(true)
    expect(hidden!.webContents.executeJavaScriptInIsolatedWorld).toHaveBeenLastCalledWith(1001, [{ code: 'document.documentElement.outerHTML' }])
    expect(native.partitions).toEqual([WEB_SEARCH_PARTITION])
  })

  it('waits for the ready selector, treating a navigating page as not ready', async () => {
    native.page.matches = [new Error('navigating'), false, true]
    await windows.handle(LOAD)
    const checks = native.windows[0]!.webContents.executeJavaScriptInIsolatedWorld.mock.calls
      .filter(([, [script]]) => script!.code.includes('querySelector'))
    expect(checks).toHaveLength(3)
    expect(checks[0]![1]).toEqual([{ code: 'document.querySelector("#b_results") !== null' }])
  })

  it('reads the page a script navigated to when the navigation aborts the load', async () => {
    await windows.handle(LOAD)
    const contents = native.windows[0]!.webContents
    contents.loadURL.mockImplementationOnce(async () => {
      contents.url = 'https://wappass.baidu.com/static/captcha'
      throw Object.assign(new Error('navigation aborted'), { code: 'ERR_ABORTED' })
    })
    await expect(windows.handle(LOAD)).resolves.toMatchObject({ url: 'https://wappass.baidu.com/static/captcha' })
  })

  it('rejects a page that fails to load, cannot be read, or misses its deadline', async () => {
    await windows.handle(LOAD)
    const contents = native.windows[0]!.webContents
    contents.loadURL.mockRejectedValueOnce(new Error('ERR_NAME_NOT_RESOLVED'))
    await expect(windows.handle(LOAD)).rejects.toThrow('ERR_NAME_NOT_RESOLVED')
    native.page.html = undefined
    await expect(windows.handle(LOAD)).rejects.toThrow('The search page could not be read')
    contents.loadURL.mockImplementationOnce(() => new Promise(() => {}))
    await expect(windows.handle({ ...LOAD, timeoutMs: 20 })).rejects.toThrow('The search page did not load in time')
    expect(contents.stop).toHaveBeenCalledOnce()
  })

  it('runs loads one at a time in the same window', async () => {
    await windows.handle(LOAD)
    const contents = native.windows[0]!.webContents
    let finish = (): void => {}
    contents.loadURL.mockClear()
    contents.loadURL.mockImplementationOnce(() => new Promise((resolve) => { finish = () => { resolve() } }))
    const second = windows.handle({ ...LOAD, url: 'https://www.bing.com/search?q=two' })
    const third = windows.handle({ ...LOAD, url: 'https://www.bing.com/search?q=three' })
    await vi.waitFor(() => { expect(contents.loadURL).toHaveBeenCalledOnce() })
    finish()
    await Promise.all([second, third])
    expect(contents.loadURL.mock.calls.map(([url]) => url)).toEqual(['https://www.bing.com/search?q=two', 'https://www.bing.com/search?q=three'])
    expect(native.windows).toHaveLength(1)
  })

  it('closes the hidden window after five idle minutes and opens a new one for the next load', async () => {
    vi.useFakeTimers()
    await windows.handle(LOAD)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(native.windows[0]!.destroyed).toBe(true)
    await windows.handle(LOAD)
    expect(native.windows).toHaveLength(2)
  })
})

describe('keeping the windows on search engine pages', () => {
  it('denies permissions, devices, screen capture, and downloads once per session', async () => {
    await windows.handle(LOAD)
    const verifying = windows.handle({ op: 'verify', url: LOAD.url })
    await vi.waitFor(() => { expect(native.windows).toHaveLength(2) })
    const permission = vi.fn()
    handler('permission-request')({}, 'geolocation', permission)
    const display = vi.fn()
    handler('display-media')({}, display)
    const download = { preventDefault: vi.fn() }
    handler('will-download')(download)
    expect([permission.mock.calls, display.mock.calls, download.preventDefault.mock.calls.length]).toEqual([[[false]], [[{}]], 1])
    expect([handler('permission-check')(), handler('device')()]).toEqual([false, false])
    expect([native.partitions, native.session.configured]).toEqual([[WEB_SEARCH_PARTITION, WEB_SEARCH_PARTITION], 1])
    windows.closeWindows()
    await expect(verifying).resolves.toBe(true)
  })

  it('refuses requests to this computer, and images and media in the hidden window only', async () => {
    await windows.handle(LOAD)
    const hiddenId = native.windows[0]!.webContents.id
    const before = handler('before-request')
    const cancelled = (url: string, resourceType = 'script', webContentsId = hiddenId): boolean => {
      let cancel = false
      before({ url, webContentsId, resourceType }, (response: { cancel: boolean }) => { cancel = response.cancel })
      return cancel
    }
    expect([
      cancelled('https://www.bing.com/rp/script.js'),
      cancelled('data:text/plain,1'),
      cancelled('wss://www.bing.com/socket'),
      cancelled('https://www.bing.com/th?id=1', 'image'),
      cancelled('https://www.bing.com/th?id=1', 'image', hiddenId + 1),
      cancelled('http://localhost:3080/'),
      cancelled('http://app.localhost/'),
      cancelled('http://127.0.0.1:9334/json'),
      cancelled('http://[::1]:8080/'),
      cancelled('http://0.0.0.0/'),
      cancelled('file:///etc/hosts'),
      cancelled('https://user:pw@www.bing.com/'),
      cancelled('not a url'),
    ]).toEqual([false, false, false, true, false, true, true, true, true, true, true, true, true])
    windows.closeWindows()
    expect(cancelled('https://www.bing.com/th?id=1', 'image')).toBe(false)
  })

  it('denies new windows and keeps main-frame navigations and redirects on search engine hosts', async () => {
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
      navigation('https://www.baidu.com/s?wd=q', true), navigation('https://example.com/', true), navigation('https://example.com/', false),
      redirect('https://bioc-static.cdn.bcebos.com/pages/ds_svcp.html', true), redirect('http://www.bing.com/', true), redirect('https://ads.example/', false),
    ]).toEqual([false, true, false, false, true, false])
    const webview = { preventDefault: vi.fn() }
    contents.emit('will-attach-webview', webview)
    const login = { preventDefault: vi.fn() }
    const credentials = vi.fn()
    contents.emit('login', login, {}, {}, credentials)
    expect([webview.preventDefault, login.preventDefault, credentials].map(fn => fn.mock.calls)).toEqual([[[]], [[]], [[]]])
  })
})

describe('verification', () => {
  const VERIFY = { op: 'verify', url: 'https://www.baidu.com/s?wd=q' } as const

  it('opens nothing when the user declines', async () => {
    confirmVerification.mockResolvedValueOnce(false)
    await expect(windows.handle(VERIFY)).resolves.toBe(false)
    expect(confirmVerification).toHaveBeenCalledWith('www.baidu.com')
    expect(native.windows).toEqual([])
  })

  it('shows the page in a visible window and answers once the user closes it', async () => {
    const verifying = windows.handle(VERIFY)
    await vi.waitFor(() => { expect(native.windows).toHaveLength(1) })
    const [window] = native.windows
    expect(window!.options).toMatchObject({ title: '搜索验证', webPreferences: { sandbox: true, contextIsolation: true } })
    expect(window!.options.show).toBeUndefined()
    expect(window!.loadURL).toHaveBeenCalledWith(VERIFY.url)
    const title = { preventDefault: vi.fn() }
    window!.emit('page-title-updated', title)
    expect(title.preventDefault).toHaveBeenCalledOnce()

    await expect(windows.handle(VERIFY)).resolves.toBe(false)
    expect(window!.focus).toHaveBeenCalledOnce()
    expect(confirmVerification).toHaveBeenCalledOnce()

    window!.destroy()
    await expect(verifying).resolves.toBe(true)
    confirmVerification.mockResolvedValueOnce(false)
    await expect(windows.handle(VERIFY)).resolves.toBe(false)
    expect(confirmVerification).toHaveBeenCalledTimes(2)
  })

  it('refuses a second verification while the first is still being confirmed', async () => {
    let answer = (_open: boolean): void => {}
    confirmVerification.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    const first = windows.handle(VERIFY)
    await expect(windows.handle(VERIFY)).resolves.toBe(false)
    answer(false)
    await expect(first).resolves.toBe(false)
  })

  it('logs a verification page that fails to load and still waits for the window to close', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failure = new Error('ERR_CONNECTION_RESET')
    native.verificationLoad.error = failure
    const verifying = windows.handle(VERIFY)
    await vi.waitFor(() => { expect(error).toHaveBeenCalledWith('desktop web search: verification page failed to load', failure) })
    native.windows[0]!.destroy()
    await expect(verifying).resolves.toBe(true)
  })
})
