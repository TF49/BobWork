/** Operations available to the isolated native welcome renderer. */

import type {
  BobCaptchaAnswer, BobCaptchaChallenge, BobCaptchaVerification, BobFailure, BobLoginOptions, BobRememberedLogin, BobSignInResult,
} from '@deepseek-ai/dsh-bob-account/types'
import type { AccountView } from '@deepseek-ai/dsh-deepseek-account/types'
import type { ProductEventMap } from '@deepseek-ai/dsh-client-product-analytics/types'
import type { DesktopLocale } from './locale.ts'

/** Private native welcome channels, installed only while its window exists. */
export const WELCOME_IPC = {
  analytics: 'dsh-welcome:analytics',
  analyticsEnabled: 'dsh-welcome:analytics-enabled',
  rememberedLogin: 'dsh-welcome:remembered-login',
  forgetLogin: 'dsh-welcome:forget-login',
  loginOptions: 'dsh-welcome:login-options',
  createCaptcha: 'dsh-welcome:create-captcha',
  verifyCaptcha: 'dsh-welcome:verify-captcha',
  signIn: 'dsh-welcome:sign-in',
  twoFactor: 'dsh-welcome:two-factor',
  abandon: 'dsh-welcome:abandon',
  openAccountPage: 'dsh-welcome:open-account-page',
  state: 'dsh-welcome:state',
  takeNotice: 'dsh-welcome:take-notice',
} as const

/** Site pages the welcome window may open in the system browser. */
export type WelcomeAccountPage = 'register' | 'reset-password'

/**
 * One-time notification retained by the main process until Welcome receives it:
 * the account session expired, or a startup recovery moved the credentials document aside.
 */
export type WelcomeNotice = 'session-expired' | 'credentials-reset'

type WelcomeEventName = 'auth_page_view' | 'auth_page_click'

/** Host-owned operations used by the welcome window. */
export interface WelcomeOperations {
  /** @param eventName - allowed welcome event. @param attributes - approved fields without credentials. */
  analytics?<K extends WelcomeEventName>(eventName: K, attributes: ProductEventMap[K]): Promise<void>
  /** @returns the Host's current effective collection policy. */
  analyticsEnabled(): Promise<boolean>
  /** @returns the pending notification, clearing it before another renderer can receive it. */
  takeNotice(): Promise<WelcomeNotice | undefined>
  /** @returns the account name to fill in, and whether to offer keeping the next one. */
  rememberedLogin(): Promise<BobRememberedLogin>
  /** @returns the state after removing the kept account name. */
  forgetLogin(): Promise<BobRememberedLogin>
  /** @returns what the site requires before a password sign-in. */
  loginOptions(): Promise<BobLoginOptions | BobFailure>
  /** @returns a new slider puzzle; each puzzle accepts one answer. */
  createCaptcha(): Promise<BobCaptchaChallenge | BobFailure>
  /** @param answer - the person's recorded slider movement. @returns whether the site accepted it. */
  verifyCaptcha(answer: BobCaptchaAnswer): Promise<BobCaptchaVerification>
  /**
   * Sign in with the account password. The password crosses to the Host once and is stored nowhere.
   * @param username - account name as typed.
   * @param password - password as typed.
   * @param remember - whether a completed sign-in keeps the account name for the next one.
   * @returns signed in, a required second step, a required puzzle, or the failure.
   */
  signIn(username: string, password: string, remember: boolean): Promise<BobSignInResult>
  /** @param code - authenticator or backup code. @returns signed in, or the failure. */
  submitTwoFactor(code: string): Promise<BobSignInResult>
  /** @returns account state after dropping the puzzle proof and a pending second step. */
  abandonSignIn(): Promise<AccountView>
  /** @param page - site page to open in the system browser. */
  openAccountPage(page: WelcomeAccountPage): Promise<void>
}

/** The renderer receives localized copy, login operations, and safe account snapshots. */
export type WelcomeApi = DesktopLocale & WelcomeOperations & {
  /** @param listener - safe account snapshot recipient. @returns subscription disposer. */
  onAccountState(listener: (state: AccountView) => void): () => void
}

/** Authentication facts supplied at cold start or after a completed sign-out. */
export interface WelcomeAuthentication {
  readonly loggedIn: boolean
  readonly hasApiKey: boolean
}

/**
 * Decide whether a startup or sign-out requires the welcome entry.
 * @param authentication - current account and independently stored API-key facts.
 * @returns true whenever no account is signed in; a stored API key does not replace the account.
 */
export function needsWelcome(authentication: WelcomeAuthentication): boolean {
  return !authentication.loggedIn
}
