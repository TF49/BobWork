import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveDesktopLocale } from '../src/locale.ts'
import { needsWelcome, WELCOME_IPC, type WelcomeOperations } from '../src/welcome-api.ts'

const electron = vi.hoisted(() => ({
  create: vi.fn<(options: unknown) => ReturnType<typeof createWindow>>(),
  root: '/desktop-app',
  handlers: new Map<string, (event: unknown, ...values: unknown[]) => Promise<unknown>>(),
}))
vi.mock('electron', () => ({
  app: { getAppPath: () => electron.root },
  BrowserWindow: vi.fn(function (options: unknown) { return electron.create(options) }),
  ipcMain: {
    handle: (name: string, handler: (event: unknown, ...values: unknown[]) => Promise<unknown>) => {
      if (electron.handlers.has(name)) throw new Error(`duplicate IPC handler: ${name}`)
      electron.handlers.set(name, handler)
    },
    removeHandler: (name: string) => electron.handlers.delete(name),
  },
}))

const { openWelcomeWindow, welcomeWindowOptions } = await import('../src/welcome-window.ts')

function createWindow() {
  return {
    webContents: {
      mainFrame: {},
      setWindowOpenHandler: vi.fn<(handler: () => { action: string }) => void>(),
      on: vi.fn<(name: string, handler: (event: { preventDefault(): void }) => void) => void>(),
    },
    loadFile: vi.fn<(path: string) => Promise<undefined>>().mockResolvedValue(undefined),
    isDestroyed: vi.fn().mockReturnValue(false),
    destroy: vi.fn(),
    show: vi.fn(),
    once: vi.fn<(name: string, callback: () => void) => void>(),
  }
}

beforeEach(() => { electron.create.mockReset(); electron.handlers.clear() })

const operations: WelcomeOperations = {
  analyticsEnabled: async () => true,
  takeNotice: async () => undefined,
  rememberedLogin: async () => ({ username: 'user', remember: true }),
  forgetLogin: async () => ({ username: null, remember: false }),
  loginOptions: async () => ({
    status: 'ready', passwordLogin: true, captcha: 'slide',
    registerUrl: 'http://localhost/sign-up', resetPasswordUrl: 'http://localhost/forgot-password',
  }),
  createCaptcha: async () => ({ status: 'failed', code: 'network', message: '' }),
  verifyCaptcha: async () => ({ status: 'verified' }),
  signIn: async () => ({ status: 'signed-in' }),
  submitTwoFactor: async () => ({ status: 'signed-in' }),
  abandonSignIn: async () => ({ links: { usageUrl: 'http://localhost/usage', topUpUrl: 'http://localhost/top_up' }, status: 'signed-out', attempt: null }),
  openAccountPage: async () => undefined,
}

describe('desktop welcome window', () => {
  it.each(['darwin', 'win32', 'linux'] as const)('keeps the %s preview fixed-size and sandboxed', (platform) => {
    const options = welcomeWindowOptions(platform, resolveDesktopLocale('zh-CN'))
    expect(options).toMatchObject({
      width: 600, height: 700, useContentSize: true, center: true, show: false,
      resizable: false, maximizable: false, fullscreenable: false,
      webPreferences: {
        nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true,
        additionalArguments: ['--dsh-welcome-locale=zh-CN'],
      },
    })
    expect(options.webPreferences?.preload).toMatch(/preload-welcome\.cjs$/u)
    if (platform === 'darwin') {
      expect(options.vibrancy).toBe('menu')
      expect(options.visualEffectState).toBe('active')
      expect(options.trafficLightPosition).toEqual({ x: 21, y: 21 })
    } else if (platform === 'win32') {
      expect(options.backgroundMaterial).toBe('acrylic')
      expect(options.titleBarOverlay).toMatchObject({ height: 42 })
    } else {
      expect(options).toMatchObject({ frame: false, autoHideMenuBar: true })
      expect(options.backgroundColor).toBe('#FFFFFF')
      expect(options.vibrancy).toBeUndefined()
      expect(options.backgroundMaterial).toBeUndefined()
    }
  })

  it('waits for its local document and blocks renderer navigation', async () => {
    const window = createWindow()
    const loaded = Promise.withResolvers<undefined>()
    window.loadFile.mockReturnValue(loaded.promise)
    electron.create.mockReturnValue(window)
    const opening = openWelcomeWindow(resolveDesktopLocale('en'), operations)
    expect(window.show).not.toHaveBeenCalled()
    expect(window.loadFile).toHaveBeenCalledWith(join(electron.root, 'renderer', 'welcome.html'))
    expect(window.webContents.setWindowOpenHandler.mock.calls[0]![0]()).toEqual({ action: 'deny' })
    const event = { preventDefault: vi.fn() }
    window.webContents.on.mock.calls[0]![1](event)
    expect(event.preventDefault).toHaveBeenCalledOnce()
    loaded.resolve(undefined)
    expect(await opening).toBe(window)
    expect(window.show).toHaveBeenCalledOnce()
  })

  it('destroys a window whose document fails to load', async () => {
    const window = createWindow()
    window.loadFile.mockRejectedValue(new Error('missing welcome document'))
    electron.create.mockReturnValue(window)
    await expect(openWelcomeWindow(resolveDesktopLocale('en'), operations)).rejects.toThrow('missing welcome document')
    expect(window.destroy).toHaveBeenCalledOnce()
    expect(electron.handlers.size).toBe(0)
    expect(window.show).not.toHaveBeenCalled()
  })

  it('does not show a window closed while its document was loading', async () => {
    const window = createWindow()
    window.isDestroyed.mockReturnValue(true)
    electron.create.mockReturnValue(window)
    await openWelcomeWindow(resolveDesktopLocale('en'), operations)
    expect(window.show).not.toHaveBeenCalled()
    expect(window.destroy).not.toHaveBeenCalled()
  })

  it('accepts actions only from its own top frame and removes handlers on close', async () => {
    const window = createWindow()
    electron.create.mockReturnValue(window)
    const signIn = vi.fn(operations.signIn)
    const verifyCaptcha = vi.fn(operations.verifyCaptcha)
    const submitTwoFactor = vi.fn(operations.submitTwoFactor)
    const openAccountPage = vi.fn(operations.openAccountPage)
    const takeNotice = vi.fn(async () => 'session-expired' as const)
    await openWelcomeWindow(resolveDesktopLocale('en'), { ...operations, signIn, verifyCaptcha, submitTwoFactor, openAccountPage, takeNotice })
    const own = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
    const take = electron.handlers.get(WELCOME_IPC.takeNotice)!
    await expect(take({ ...own, senderFrame: {} })).rejects.toThrow('unowned frame')
    expect(takeNotice).not.toHaveBeenCalled()
    expect(await take(own)).toBe('session-expired')
    expect(takeNotice).toHaveBeenCalledOnce()
    const sign = electron.handlers.get(WELCOME_IPC.signIn)!
    await expect(sign({ sender: {}, senderFrame: {} }, 'user', 'secret', true)).rejects.toThrow('unowned frame')
    await expect(sign({ ...own, senderFrame: {} }, 'user', 'secret', true)).rejects.toThrow('unowned frame')
    await expect(sign(own, '', 'secret', true)).rejects.toThrow('invalid sign-in')
    await expect(sign(own, 'user', 'x'.repeat(1025), true)).rejects.toThrow('invalid sign-in')
    await expect(sign(own, 'user', 'secret', 'yes')).rejects.toThrow('invalid sign-in')
    expect(signIn).not.toHaveBeenCalled()
    expect(await sign(own, 'user', 'secret', false)).toEqual({ status: 'signed-in' })
    expect(signIn).toHaveBeenCalledExactlyOnceWith('user', 'secret', false)
    const remembered = electron.handlers.get(WELCOME_IPC.rememberedLogin)!
    await expect(remembered({ ...own, senderFrame: {} })).rejects.toThrow('unowned frame')
    expect(await remembered(own)).toEqual({ username: 'user', remember: true })
    const forget = electron.handlers.get(WELCOME_IPC.forgetLogin)!
    await expect(forget({ ...own, senderFrame: {} })).rejects.toThrow('unowned frame')
    expect(await forget(own)).toEqual({ username: null, remember: false })
    const verify = electron.handlers.get(WELCOME_IPC.verifyCaptcha)!
    const answer = {
      captchaId: 'c1', x: 120, y: 40, interaction: 'pointer', pointerType: 'mouse', automation: false,
      trace: [{ x: 0, y: 0, t: 0 }, { x: 120, y: 1, t: 400 }],
    }
    await expect(verify(own, { ...answer, trace: [{ x: 0, y: 0 }] })).rejects.toThrow('invalid puzzle answer')
    await expect(verify(own, { ...answer, interaction: 'script' })).rejects.toThrow('invalid puzzle answer')
    await expect(verify(own, { ...answer, pointerType: 'robot' })).rejects.toThrow('invalid puzzle answer')
    await expect(verify(own, { ...answer, automation: 'no' })).rejects.toThrow('invalid puzzle answer')
    await expect(verify(own, { ...answer, trace: Array.from({ length: 257 }, (_, t) => ({ x: 0, y: 0, t })) })).rejects.toThrow('invalid puzzle answer')
    expect(verifyCaptcha).not.toHaveBeenCalled()
    await verify(own, { ...answer, extra: 'dropped', trace: [{ x: 0, y: 0, t: 0, pressure: 1 }, { x: 120, y: 1, t: 400 }] })
    expect(verifyCaptcha).toHaveBeenCalledExactlyOnceWith(answer)
    const code = electron.handlers.get(WELCOME_IPC.twoFactor)!
    await expect(code(own, 123456)).rejects.toThrow('invalid code')
    await code(own, '123456')
    expect(submitTwoFactor).toHaveBeenCalledExactlyOnceWith('123456')
    const open = electron.handlers.get(WELCOME_IPC.openAccountPage)!
    await expect(open(own, 'https://example.com/')).rejects.toThrow('invalid account page')
    await open(own, 'register')
    expect(openAccountPage).toHaveBeenCalledExactlyOnceWith('register')
    window.once.mock.calls[0]![1]()
    expect(electron.handlers.size).toBe(0)
  })

  it('does not show a superseded window when its delayed document finishes loading', async () => {
    const previous = createWindow()
    const current = createWindow()
    const loaded = Promise.withResolvers<undefined>()
    previous.loadFile.mockReturnValue(loaded.promise)
    electron.create.mockReturnValueOnce(previous).mockReturnValueOnce(current)
    const opening = openWelcomeWindow(resolveDesktopLocale('en'), operations)
    await openWelcomeWindow(resolveDesktopLocale('en'), operations)
    loaded.resolve(undefined)
    await opening
    expect(previous.show).not.toHaveBeenCalled()
    expect(current.show).toHaveBeenCalledOnce()
    previous.once.mock.calls[0]![1]()
    current.once.mock.calls[0]![1]()
  })

  it('replaces handlers before the previous native window emits closed', async () => {
    const previous = createWindow()
    const current = createWindow()
    electron.create.mockReturnValueOnce(previous).mockReturnValueOnce(current)
    const previousStart = vi.fn(operations.loginOptions)
    const currentStart = vi.fn(operations.loginOptions)
    await openWelcomeWindow(resolveDesktopLocale('en'), { ...operations, loginOptions: previousStart })
    const previousHandler = electron.handlers.get(WELCOME_IPC.loginOptions)!
    const previousSender = { sender: previous.webContents, senderFrame: previous.webContents.mainFrame }
    await openWelcomeWindow(resolveDesktopLocale('en'), { ...operations, loginOptions: currentStart })
    const currentHandler = electron.handlers.get(WELCOME_IPC.loginOptions)!
    await expect(previousHandler(previousSender)).rejects.toThrow('unowned frame')
    await expect(currentHandler(previousSender)).rejects.toThrow('unowned frame')
    previous.once.mock.calls[0]![1]()
    expect(electron.handlers.get(WELCOME_IPC.loginOptions)).toBe(currentHandler)
    await currentHandler({ sender: current.webContents, senderFrame: current.webContents.mainFrame })
    expect(currentStart).toHaveBeenCalledOnce()
    expect(previousStart).not.toHaveBeenCalled()
    current.once.mock.calls[0]![1]()
    expect(electron.handlers.size).toBe(0)
  })

  it('shows the entry whenever no account is signed in, with or without a stored API key', () => {
    expect(needsWelcome({ loggedIn: true, hasApiKey: false })).toBe(false)
    expect(needsWelcome({ loggedIn: false, hasApiKey: false })).toBe(true)
    expect(needsWelcome({ loggedIn: false, hasApiKey: true })).toBe(true)
    expect(needsWelcome({ loggedIn: true, hasApiKey: true })).toBe(false)
  })
})

it('accepts only permitted event fields and reads the current policy over IPC', async () => {
  const window = createWindow()
  electron.create.mockReturnValue(window)
  const analytics = vi.fn(async () => {})
  let enabled = true
  await openWelcomeWindow(resolveDesktopLocale('en'), { ...operations, analytics, analyticsEnabled: async () => enabled })
  const own = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
  const policy = electron.handlers.get(WELCOME_IPC.analyticsEnabled)!
  expect(await policy(own)).toBe(true)
  enabled = false
  expect(await policy(own)).toBe(false)
  const report = electron.handlers.get(WELCOME_IPC.analytics)!
  await report(own, 'auth_page_click', { button_name: 'sign_in' })
  expect(analytics).toHaveBeenLastCalledWith('auth_page_click', { button_name: 'sign_in' })
  await expect(report(own, 'auth_page_click', { button_name: 'sign_in', token: 'private' })).rejects.toThrow('invalid analytics')
  await expect(report(own, 'auth_page_click', { button_name: 'api-key' })).rejects.toThrow('invalid analytics')
  await expect(report(own, 'desktop_app_launch', {})).rejects.toThrow('invalid analytics')
  await expect(report(own, 'auth_page_view', null)).rejects.toThrow('invalid analytics')
  await report(own, 'auth_page_view', {})
  expect(analytics).toHaveBeenLastCalledWith('auth_page_view', {})
})
