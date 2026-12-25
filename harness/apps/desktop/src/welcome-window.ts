/** Native welcome window and its presentation-only renderer. */

import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { app, BrowserWindow, ipcMain, type BrowserWindowConstructorOptions, type IpcMainInvokeEvent } from 'electron'
import type { BobCaptchaAnswer, BobPointerType } from '@deepseek-ai/dsh-bob-account/types'
import type { DesktopLocale } from './locale.ts'
import { WELCOME_IPC, type WelcomeOperations } from './welcome-api.ts'

/**
 * Resolve the fixed-size welcome window's native material and controls.
 * @param platform - operating system hosting Electron.
 * @param locale - shell-owned localized copy.
 * @returns sandboxed window options with a locale-only preload.
 */
export function welcomeWindowOptions(platform: NodeJS.Platform, locale: DesktopLocale): BrowserWindowConstructorOptions {
  return {
    width: 600,
    height: 700,
    useContentSize: true,
    center: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    title: locale.messages.welcomeTitle,
    backgroundColor: platform === 'darwin' || platform === 'win32' ? '#00000000' : '#FFFFFF',
    ...(platform === 'linux' ? { frame: false, autoHideMenuBar: true } : {}),
    ...(platform === 'darwin' ? {
      titleBarStyle: 'hidden',
      trafficLightPosition: { x: 21, y: 21 },
      vibrancy: 'menu',
      visualEffectState: 'active',
    } as const : {}),
    ...(platform === 'win32' ? {
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: '#00000000', symbolColor: '#0F1115', height: 42 },
      backgroundMaterial: 'acrylic',
    } as const : {}),
    webPreferences: {
      preload: fileURLToPath(new URL('./preload-welcome.cjs', import.meta.url)),
      additionalArguments: [`--dsh-welcome-locale=${locale.id}`],
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    },
  }
}

/** Most samples one slider movement may carry; the site refuses longer ones. */
const TRACE_LIMIT = 256
/** Pointing devices a slider answer may name; empty when the keyboard moved the slider. */
const POINTER_TYPES: ReadonlySet<unknown> = new Set<BobPointerType>(['', 'mouse', 'touch', 'pen'])

/** Decode the renderer's slider answer. @param value - IPC value. @returns the answer with only its declared fields. */
function captchaAnswer(value: unknown): BobCaptchaAnswer {
  const integer = (candidate: unknown): candidate is number => typeof candidate === 'number' && Number.isSafeInteger(candidate)
  if (typeof value !== 'object' || value === null || !('captchaId' in value) || typeof value.captchaId !== 'string'
    || value.captchaId === '' || value.captchaId.length > 128 || !('x' in value) || !integer(value.x)
    || !('y' in value) || !integer(value.y) || !('interaction' in value)
    || (value.interaction !== 'pointer' && value.interaction !== 'keyboard')
    || !('pointerType' in value) || !POINTER_TYPES.has(value.pointerType)
    || !('automation' in value) || typeof value.automation !== 'boolean'
    || !('trace' in value) || !Array.isArray(value.trace) || value.trace.length > TRACE_LIMIT) {
    throw new Error('desktop welcome: invalid puzzle answer')
  }
  const trace = (value.trace as unknown[]).map((point) => {
    if (typeof point !== 'object' || point === null || !('x' in point) || !integer(point.x)
      || !('y' in point) || !integer(point.y) || !('t' in point) || !integer(point.t)) {
      throw new Error('desktop welcome: invalid puzzle answer')
    }
    return { x: point.x, y: point.y, t: point.t }
  })
  return {
    captchaId: value.captchaId, x: value.x, y: value.y, interaction: value.interaction,
    pointerType: value.pointerType as BobPointerType, automation: value.automation, trace,
  }
}

let disposeActiveHandlers: (() => void) | undefined

/**
 * Open the process's sole welcome window with desktop-owned operations.
 * Replaces IPC ownership immediately; the caller closes the previous native window.
 * @param locale - shell-owned localized copy.
 * @param operations - sign-in actions owned by the main process.
 * @returns the visible window; a failed load destroys it before rejecting.
 */
export async function openWelcomeWindow(locale: DesktopLocale, operations: WelcomeOperations): Promise<BrowserWindow> {
  const options = welcomeWindowOptions(process.platform, locale)
  const window = new BrowserWindow(options)
  disposeActiveHandlers?.()
  let active = true
  const disposeHandlers = (): void => {
    if (!active) return
    active = false
    for (const channel of [
      WELCOME_IPC.analyticsEnabled, WELCOME_IPC.analytics, WELCOME_IPC.takeNotice, WELCOME_IPC.loginOptions,
      WELCOME_IPC.createCaptcha, WELCOME_IPC.verifyCaptcha, WELCOME_IPC.signIn, WELCOME_IPC.twoFactor,
      WELCOME_IPC.abandon, WELCOME_IPC.openAccountPage, WELCOME_IPC.rememberedLogin, WELCOME_IPC.forgetLogin,
    ]) {
      ipcMain.removeHandler(channel)
    }
    disposeActiveHandlers = undefined
  }
  disposeActiveHandlers = disposeHandlers
  const assertSender = (event: IpcMainInvokeEvent): void => {
    if (!active || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
      throw new Error('desktop welcome: rejected action from an unowned frame')
    }
  }
  ipcMain.handle(WELCOME_IPC.analyticsEnabled, (event) => {
    assertSender(event)
    return operations.analyticsEnabled()
  })
  ipcMain.handle(WELCOME_IPC.analytics, async (event, eventName: unknown, attributes: unknown) => {
    assertSender(event)
    if (typeof attributes !== 'object' || attributes === null || Array.isArray(attributes)) throw new Error('desktop welcome: invalid analytics attributes')
    if (eventName === 'auth_page_click' && 'button_name' in attributes && Object.keys(attributes).length === 1
      && attributes.button_name === 'sign_in') {
      await operations.analytics?.(eventName, { button_name: attributes.button_name })
    } else if (eventName === 'auth_page_view' && Object.keys(attributes).length === 0) {
      await operations.analytics?.(eventName, {})
    } else throw new Error('desktop welcome: invalid analytics event')
  })
  ipcMain.handle(WELCOME_IPC.takeNotice, async (event) => { assertSender(event); return operations.takeNotice() })
  ipcMain.handle(WELCOME_IPC.rememberedLogin, async (event) => { assertSender(event); return operations.rememberedLogin() })
  ipcMain.handle(WELCOME_IPC.forgetLogin, async (event) => { assertSender(event); return operations.forgetLogin() })
  ipcMain.handle(WELCOME_IPC.loginOptions, async (event) => { assertSender(event); return operations.loginOptions() })
  ipcMain.handle(WELCOME_IPC.createCaptcha, async (event) => { assertSender(event); return operations.createCaptcha() })
  ipcMain.handle(WELCOME_IPC.verifyCaptcha, async (event, answer: unknown) => {
    assertSender(event)
    return operations.verifyCaptcha(captchaAnswer(answer))
  })
  ipcMain.handle(WELCOME_IPC.signIn, async (event, username: unknown, password: unknown, remember: unknown) => {
    assertSender(event)
    if (typeof username !== 'string' || username === '' || username.length > 256
      || typeof password !== 'string' || password === '' || password.length > 1024 || typeof remember !== 'boolean') {
      throw new Error('desktop welcome: invalid sign-in')
    }
    return operations.signIn(username, password, remember)
  })
  ipcMain.handle(WELCOME_IPC.twoFactor, async (event, code: unknown) => {
    assertSender(event)
    if (typeof code !== 'string' || code === '' || code.length > 64) throw new Error('desktop welcome: invalid code')
    return operations.submitTwoFactor(code)
  })
  ipcMain.handle(WELCOME_IPC.abandon, async (event) => { assertSender(event); return operations.abandonSignIn() })
  ipcMain.handle(WELCOME_IPC.openAccountPage, async (event, page: unknown) => {
    assertSender(event)
    if (page !== 'register' && page !== 'reset-password') throw new Error('desktop welcome: invalid account page')
    await operations.openAccountPage(page)
  })
  window.once('closed', disposeHandlers)
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => { event.preventDefault() })
  try {
    await window.loadFile(join(app.getAppPath(), 'renderer', 'welcome.html'))
  } catch (error) {
    disposeHandlers()
    if (!window.isDestroyed()) window.destroy()
    throw error
  }
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Another window can replace ownership during loadFile.
  if (active && !window.isDestroyed()) {
    window.show()
    void operations.analytics?.('auth_page_view', {})
  }
  return window
}
