import type {
  BobCaptchaAnswer, BobCaptchaChallenge, BobCaptchaVerification, BobFailure, BobLoginOptions, BobRememberedLogin, BobSignInResult,
} from '@deepseek-ai/dsh-bob-account/types'
import type { AccountView } from '@deepseek-ai/dsh-deepseek-account/types'
/** Localized welcome copy and sign-in actions; no stored credential is readable from the renderer. */

import { installLinuxCaption } from './linux-caption.ts'
import { contextBridge, ipcRenderer } from 'electron'
import { resolveDesktopLocale } from './locale.ts'
import { WELCOME_IPC, type WelcomeAccountPage, type WelcomeApi, type WelcomeNotice } from './welcome-api.ts'

const prefix = '--dsh-welcome-locale='
const locale = process.argv.find(argument => argument.startsWith(prefix))?.slice(prefix.length)
if (locale === undefined) throw new Error('desktop welcome: missing window locale')
if (process.platform === 'linux') installLinuxCaption(locale)
const api: WelcomeApi = {
  ...resolveDesktopLocale(locale),
  analytics: async (eventName, attributes) => {
    if (await api.analyticsEnabled()) await ipcRenderer.invoke(WELCOME_IPC.analytics, eventName, attributes)
  },
  analyticsEnabled: () => ipcRenderer.invoke(WELCOME_IPC.analyticsEnabled) as Promise<boolean>,
  takeNotice: () => ipcRenderer.invoke(WELCOME_IPC.takeNotice) as Promise<WelcomeNotice | undefined>,
  rememberedLogin: () => ipcRenderer.invoke(WELCOME_IPC.rememberedLogin) as Promise<BobRememberedLogin>,
  forgetLogin: () => ipcRenderer.invoke(WELCOME_IPC.forgetLogin) as Promise<BobRememberedLogin>,
  loginOptions: () => ipcRenderer.invoke(WELCOME_IPC.loginOptions) as Promise<BobLoginOptions | BobFailure>,
  createCaptcha: () => ipcRenderer.invoke(WELCOME_IPC.createCaptcha) as Promise<BobCaptchaChallenge | BobFailure>,
  verifyCaptcha: (answer: BobCaptchaAnswer) => ipcRenderer.invoke(WELCOME_IPC.verifyCaptcha, answer) as Promise<BobCaptchaVerification>,
  signIn: (username: string, password: string, remember: boolean) =>
    ipcRenderer.invoke(WELCOME_IPC.signIn, username, password, remember) as Promise<BobSignInResult>,
  submitTwoFactor: (code: string) => ipcRenderer.invoke(WELCOME_IPC.twoFactor, code) as Promise<BobSignInResult>,
  abandonSignIn: () => ipcRenderer.invoke(WELCOME_IPC.abandon) as Promise<AccountView>,
  openAccountPage: (page: WelcomeAccountPage) => ipcRenderer.invoke(WELCOME_IPC.openAccountPage, page) as Promise<void>,
  onAccountState: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, state: AccountView): void =>{  listener(state) }
    ipcRenderer.on(WELCOME_IPC.state, receive)
    return () => { ipcRenderer.removeListener(WELCOME_IPC.state, receive) }
  },
}
contextBridge.exposeInMainWorld('dshWelcome', api)
