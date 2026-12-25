/** Native account commands and Gateway state stream; no renderer receives credentials. */
import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'
import { parseRemoteStreamServerMessage, REMOTE_STREAM_MUX_PATH } from '@deepseek-ai/dsh-api-gateway/stream-protocol'
import type {
  BobCaptchaAnswer, BobCaptchaChallenge, BobCaptchaVerification, BobFailure, BobLoginOptions, BobRememberedLogin, BobSignInResult,
} from '@deepseek-ai/dsh-bob-account/types'
import type { AccountClientMetadata, AccountView, SignInAttemptId } from '@deepseek-ai/dsh-deepseek-account/types'

/** Authenticated unary caller shared with native onboarding. */
export type AccountInvoke = (request: { namespace: string; method: string; args: Record<string, unknown> }) => Promise<unknown>

/** Decode the UI-safe state received across HTTP or WebSocket. @param value - wire value. @returns account projection. */
export function accountView(value: unknown): AccountView {
  if (typeof value !== 'object' || value === null || !('status' in value)
    || !['signed-out', 'credential-stored'].includes(String(value.status)) || !('attempt' in value)) {
    throw new Error('desktop account: invalid state')
  }
  if (!('links' in value) || typeof value.links !== 'object' || value.links === null
    || !('usageUrl' in value.links) || typeof value.links.usageUrl !== 'string'
    || !('topUpUrl' in value.links) || typeof value.links.topUpUrl !== 'string') {
    throw new Error('desktop account: invalid platform links')
  }
  validateBrowserDestination(value.links.usageUrl)
  validateBrowserDestination(value.links.topUpUrl)
  const attempt = value.attempt
  if (attempt !== null && (typeof attempt !== 'object' || !('id' in attempt) || typeof attempt.id !== 'string'
    || !('phase' in attempt) || !['initializing', 'waiting-browser', 'exchanging', 'committing', 'succeeded', 'cancelled', 'expired', 'failed'].includes(String(attempt.phase))
    || ('authorizeUrl' in attempt && typeof attempt.authorizeUrl !== 'string')
    || ('expiresAt' in attempt && (typeof attempt.expiresAt !== 'number' || !Number.isFinite(attempt.expiresAt)))
    || ('errorCode' in attempt && !['no-response', 'network', 'protocol', 'expired', 'storage'].includes(String(attempt.errorCode))))) {
    throw new Error('desktop account: invalid attempt')
  }
  if (attempt !== null && 'authorizeUrl' in attempt) {
    validateBrowserDestination(String(attempt.authorizeUrl))
  }
  const parsed = value as AccountView
  return {
    status: parsed.status,
    links: { usageUrl: parsed.links.usageUrl, topUpUrl: parsed.links.topUpUrl },
    attempt: parsed.attempt === null ? null : {
      id: parsed.attempt.id, phase: parsed.attempt.phase,
      ...parsed.attempt.authorizeUrl === undefined ? {} : { authorizeUrl: parsed.attempt.authorizeUrl },
      ...parsed.attempt.expiresAt === undefined ? {} : { expiresAt: parsed.attempt.expiresAt },
      ...parsed.attempt.errorCode === undefined ? {} : { errorCode: parsed.attempt.errorCode },
    },
  }
}

/** Only HTTP loopback or HTTPS destinations can leave the native app. */
function validateBrowserDestination(value: string): void {
  const url = new URL(value)
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.username || url.password || !(url.protocol === 'https:' || (loopback && url.protocol === 'http:'))) {
    throw new Error('desktop account: invalid browser destination')
  }
}

const FAILURE_CODES = ['network', 'rate-limited', 'rejected', 'protocol', 'storage', 'busy', 'expired', 'unsupported']

function fields(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('desktop account: invalid sign-in value')
  return value as Record<string, unknown>
}

/** Decode a failed account operation. @param value - wire value. @returns the failure, or undefined for another outcome. */
function bobFailure(value: Record<string, unknown>): BobFailure | undefined {
  if (value.status !== 'failed') return undefined
  const { code, message, retryAfterSeconds } = value
  if (typeof code !== 'string' || !FAILURE_CODES.includes(code) || typeof message !== 'string'
    || (retryAfterSeconds !== undefined && (typeof retryAfterSeconds !== 'number' || !Number.isFinite(retryAfterSeconds)))) {
    throw new Error('desktop account: invalid sign-in failure')
  }
  return { status: 'failed', code: code as BobFailure['code'], message, ...retryAfterSeconds === undefined ? {} : { retryAfterSeconds } }
}

/** Decode the kept account name. @param wire - wire value. @returns the name, and whether to offer keeping the next one. */
export function bobRememberedLogin(wire: unknown): BobRememberedLogin {
  const { username, remember } = fields(wire)
  if ((username !== null && typeof username !== 'string') || typeof remember !== 'boolean') {
    throw /* plain-error: a malformed answer from the Host is a product defect, not an expected failure */ new Error('desktop account: invalid remembered sign-in')
  }
  return { username, remember }
}

/** Decode the site's sign-in requirements. @param wire - wire value. @returns the requirements or the failure. */
export function bobLoginOptions(wire: unknown): BobLoginOptions | BobFailure {
  const value = fields(wire)
  const failed = bobFailure(value)
  if (failed !== undefined) return failed
  const { passwordLogin, captcha, registerUrl, resetPasswordUrl } = value
  if (value.status !== 'ready' || typeof passwordLogin !== 'boolean' || (captcha !== 'none' && captcha !== 'slide' && captcha !== 'unsupported')
    || typeof registerUrl !== 'string' || typeof resetPasswordUrl !== 'string') {
    throw new Error('desktop account: invalid sign-in requirements')
  }
  validateBrowserDestination(registerUrl)
  validateBrowserDestination(resetPasswordUrl)
  return { status: 'ready', passwordLogin, captcha, registerUrl, resetPasswordUrl }
}

/** Decode one slider puzzle. @param wire - wire value. @returns the puzzle or the failure. */
export function bobCaptchaChallenge(wire: unknown): BobCaptchaChallenge | BobFailure {
  const value = fields(wire)
  const failed = bobFailure(value)
  if (failed !== undefined) return failed
  const { captchaId, masterImage, tileImage, masterWidth, masterHeight, tileWidth, tileHeight, tileY, expiresAt } = value
  const sizes = [masterWidth, masterHeight, tileWidth, tileHeight, tileY, expiresAt]
  // Only inline images are displayed, so a puzzle can never make the window request a network address.
  if (value.status !== 'ready' || typeof captchaId !== 'string'
    || typeof masterImage !== 'string' || !masterImage.startsWith('data:image/')
    || typeof tileImage !== 'string' || !tileImage.startsWith('data:image/')
    || !sizes.every(size => typeof size === 'number' && Number.isFinite(size) && size >= 0)) {
    throw new Error('desktop account: invalid puzzle')
  }
  const [width, height, tile, tall, top, expiry] = sizes as number[]
  return {
    status: 'ready', captchaId, masterImage, tileImage, masterWidth: width as number, masterHeight: height as number,
    tileWidth: tile as number, tileHeight: tall as number, tileY: top as number, expiresAt: expiry as number,
  }
}

/** Decode a puzzle verification. @param wire - wire value. @returns whether the site accepted the answer. */
export function bobCaptchaVerification(wire: unknown): BobCaptchaVerification {
  const value = fields(wire)
  const failed = bobFailure(value)
  if (failed !== undefined) return failed
  if (value.status !== 'verified') throw new Error('desktop account: invalid puzzle verification')
  return { status: 'verified' }
}

/** Decode a password or second-step outcome. @param wire - wire value. @returns the outcome. */
export function bobSignInResult(wire: unknown): BobSignInResult {
  const value = fields(wire)
  const failed = bobFailure(value)
  if (failed !== undefined) return failed
  if (value.status === 'signed-in' || value.status === 'captcha-required') return { status: value.status }
  if (value.status !== 'two-factor' || typeof value.expiresAt !== 'number' || !Number.isFinite(value.expiresAt)) {
    throw new Error('desktop account: invalid sign-in outcome')
  }
  return { status: 'two-factor', expiresAt: value.expiresAt }
}

/** Native account operations and explicitly owned stream lifetime. */
export interface DesktopAccountBackend {
  /** @returns current account snapshot. */
  state(): Promise<AccountView>
  /** @returns the account name to fill in, and whether to offer keeping the next one. */
  rememberedLogin(): Promise<BobRememberedLogin>
  /** @returns the state after removing the kept account name. */
  forgetLogin(): Promise<BobRememberedLogin>
  /** @returns what the site requires before a password sign-in. */
  loginOptions(): Promise<BobLoginOptions | BobFailure>
  /** @returns a new slider puzzle for the sign-in being prepared. */
  createCaptcha(): Promise<BobCaptchaChallenge | BobFailure>
  /** @param answer - the person's recorded slider movement. @returns whether the site accepted it. */
  verifyCaptcha(answer: BobCaptchaAnswer): Promise<BobCaptchaVerification>
  /**
   * @param username - account name as typed.
   * @param password - password as typed; sent once and not kept.
   * @param remember - whether a completed sign-in keeps the account name for the next one.
   * @returns the outcome.
   */
  signIn(username: string, password: string, remember: boolean): Promise<BobSignInResult>
  /** @param code - authenticator or backup code. @returns the outcome. */
  submitTwoFactor(code: string): Promise<BobSignInResult>
  /** @returns state after dropping the sign-in being prepared. */
  abandon(): Promise<AccountView>
  /** @param client - this window's identity and current language. @returns new or already-running login attempt. */
  start(client: AccountClientMetadata): Promise<AccountView>
  /** @param id - attempt to cancel. @returns cancellation or completed commit state. */
  cancel(id: SignInAttemptId): Promise<AccountView>
  /** @param client - this window's identity. @returns state after local sign-out. */
  signOut(client: AccountClientMetadata): Promise<AccountView>
  /**
   * @param listener - state recipient.
   * @param failed - stream failure recipient.
   * @param expired - live credential-expiry recipient.
   * @param onAnalyticsEnabledChanged - optional Desktop collection-policy recipient; disconnected streams publish false.
   * @returns stream disposer.
   */
  watch(
    listener: (state: AccountView) => void, failed: () => void, expired: () => void,
    onAnalyticsEnabledChanged?: (enabled: boolean) => void,
  ): () => void
}

/**
 * Connect native account operations to the standard authenticated Web backend.
 * @param origin - Host Web origin.
 * @param invoke - validated unary RPC caller.
 * @param cookie - Host authentication Cookie header for the account WebSocket.
 * @returns account operations; watch callers own their subscriptions.
 */
export function desktopAccountBackend(origin: string, invoke: AccountInvoke, cookie: string): DesktopAccountBackend {
  const call = async (method: string, args: Record<string, unknown> = {}): Promise<AccountView> =>
    accountView(await invoke({ namespace: 'account', method, args }))
  const raw = (method: string, args: Record<string, unknown> = {}): Promise<unknown> => invoke({ namespace: 'account', method, args })
  return {
    state: () => call('getState'),
    rememberedLogin: async () => bobRememberedLogin(await raw('getRememberedLogin')),
    forgetLogin: async () => bobRememberedLogin(await raw('forgetLogin')),
    loginOptions: async () => bobLoginOptions(await raw('getLoginOptions')),
    createCaptcha: async () => bobCaptchaChallenge(await raw('createCaptcha')),
    verifyCaptcha: async answer => bobCaptchaVerification(await raw('verifyCaptcha', { answer })),
    signIn: async (username, password, remember) => bobSignInResult(await raw('signInWithPassword', { username, password, remember })),
    submitTwoFactor: async code => bobSignInResult(await raw('submitTwoFactor', { code })),
    abandon: () => call('abandonSignIn'),
    start: client => call('startSignIn', { client, callbackOrigin: new URL(origin).origin, loginSource: 'desktop' }),
    cancel: attemptId => call('cancelSignIn', { attemptId }), signOut: client => call('signOut', { client }),
    watch(listener, failed, expired, onAnalyticsEnabledChanged) {
      let closed = false
      let socket: WebSocket | undefined
      let retry: ReturnType<typeof setTimeout> | undefined
      const connect = (): void => {
        const streamId = randomUUID()
        const expiryStreamId = randomUUID()
        const analyticsPolicyStreamId = randomUUID()
        const url = new URL(REMOTE_STREAM_MUX_PATH, origin)
        url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
        socket = new WebSocket(url, { headers: { cookie, origin }, maxPayload: 65_536 })
        socket.on('open', () => {
          if (onAnalyticsEnabledChanged !== undefined) socket?.send(JSON.stringify({ type: 'open', streamId: analyticsPolicyStreamId, endpoint: 'productAnalytics/watchPolicy', payload: { args: {} } }))
          socket?.send(JSON.stringify({ type: 'open', streamId: expiryStreamId, endpoint: 'account/watchExpiry', payload: { args: {} } }))
          socket?.send(JSON.stringify({ type: 'open', streamId, endpoint: 'account/watch', payload: { args: {} } }))
        })
        socket.on('message', (data) => {
          try {
            const bytes = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data)
            const frame = parseRemoteStreamServerMessage(bytes.toString('utf8'))
            if (frame.streamId === analyticsPolicyStreamId) {
              if (frame.type === 'item' && typeof frame.value === 'boolean') onAnalyticsEnabledChanged?.(frame.value)
              else onAnalyticsEnabledChanged?.(false)
              return
            }
            if (frame.streamId === expiryStreamId && frame.type === 'item' && frame.value === 'session-expired') { expired(); return }
            if (frame.streamId !== streamId) throw new Error('desktop account: unexpected stream')
            if (frame.type === 'item') {
              const update = frame.value
              if (typeof update !== 'object' || update === null || !('type' in update)
                || (update.type !== 'snapshot' && update.type !== 'credentials-changed') || !('state' in update)) {
                throw new Error('desktop account: invalid stream update')
              }
              listener(accountView(update.state))
            }
            else socket?.close()
          } catch { socket?.close() }
        })
        socket.on('error', () => { socket?.close() })
        socket.on('close', () => { if (!closed) { onAnalyticsEnabledChanged?.(false); failed(); retry = setTimeout(connect, 1000) } })
      }
      connect()
      return () => { closed = true; onAnalyticsEnabledChanged?.(false); clearTimeout(retry); socket?.close() }
    },
  }
}
