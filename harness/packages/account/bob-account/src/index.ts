/**
 * Bob API account service (`ctx.bobAccount`, Remote namespace `account`).
 *
 * The person signs in with their Bob API username and password inside the app. The service then keeps the login
 * session current, finds or creates this installation's model key, stores that key under a credential reference,
 * and registers the account's models as pi-ai provider routes. The password is used for one request and never
 * stored; the login token stays in memory; the session cookie, the model key and the account name offered at the next
 * sign-in live in the credential store.
 *
 * The Remote namespace and the account-state types are the ones the DeepSeek account service publishes, so the
 * desktop shell and the account settings read this service without change.
 *
 * @module @deepseek-ai/dsh-bob-account
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import type { Logger } from '@deepseek-ai/cordis'
import type { Agent, ModelSelection, PreStepDecision } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import { brandString } from '@deepseek-ai/dsh-brand'
import { credentialKey, credentialRef } from '@deepseek-ai/dsh-credentials'
import type { CredentialRecord, CredentialRef } from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-deepseek-account'
import type {
  AccountClientMetadata, AccountDetails, AccountNotification, AccountNotificationBatch, AccountNotificationEvent,
  AccountNotificationId, AccountUpdate, AccountUserId, AccountView, SignInAttemptId, SignInAttemptView,
} from '@deepseek-ai/dsh-deepseek-account/types'
import { LlmError } from '@deepseek-ai/dsh-llm'
import type { LlmFailure } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-llm-pi-ai'
import { localTimestamp } from '@deepseek-ai/dsh-local-log/file'
import { keyEventLogger } from '@deepseek-ai/dsh-local-log/key-event'
import type { PiAiProviderRegistration } from '@deepseek-ai/dsh-llm-pi-ai'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import Schema from '@deepseek-ai/schemastery'
import { z } from 'zod'
import {
  bobRequest, BobTransportError, CAPTCHA_COOKIE, codeOf, conversationHeaders, CookieJar, encryptPassword, isRecord, messageOf,
  REFRESH_COOKIE, SOURCE_HEADERS, succeeded,
} from './http.ts'
import type { BobResponse } from './http.ts'
import { ExpiryHold } from './expiry-hold.ts'
import { LongContext } from './long-context.ts'
import { groupMayExplain, judgeFailure, judgeKey, parseGroupNames } from './groups.ts'
import type { KeyEvidence } from './groups.ts'
import { defaultKey, keyUsable } from './keys.ts'
import type { DefaultKeyRule, KeyRecord } from './keys.ts'
import {
  BOB_ROUTE_KINDS, BOB_ROUTES, catalogOf, EMPTY_CATALOG, GROUP_UNAVAILABLE_MESSAGE, MODEL_NOT_OFFERED_MESSAGE, parseListedModels,
  preferredModel, routeOutage, routeProfile, SIGN_IN_REQUIRED,
} from './models.ts'
import type { BobCatalog, BobListedModel, BobRouteKind } from './models.ts'
import { proofOfWork } from './pow.ts'
import { parseSiteNodes } from './nodes.ts'
import type { BobSiteNode } from './nodes.ts'
import {
  listedGroupOf, listedInputLimit, listedPriceOf, needsPricing, parseModelListing, parsePricing, pricedGroupOf, pricedInputLimit, priceOf,
} from './pricing.ts'
import type { BobModelPrice, BobPriceDisplay, BobPricing } from './pricing.ts'
import { knownInputLimit } from './tiers.ts'
import type {
  BobCaptchaAnswer, BobCaptchaChallenge, BobCaptchaVerification, BobErrorCode, BobFailure, BobKeyList, BobKeySummary,
  BobApiNodeList, BobDefaultModel, BobLoginOptions, BobModelAccess, BobModelAccessReason, BobModelChoice, BobModelTiers, BobSignInResult,
  BobRememberedLogin, BobUsageContext, BobUsagePath, BobUsageRead, BobSkillRead, BobSkillRequest,
} from './types.ts'

export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context { bobAccount: BobAccount }
}

const SESSION = credentialKey('bob-account', 'session')
const DEVICE = credentialKey('bob-account', 'device')
const KEYS = credentialKey('bob-account', 'keys')
/** The model API node the person chose; absent or empty for the site itself. */
const NODE = credentialKey('bob-account', 'api-node')
/** The account name offered at the next sign-in; it outlasts sign-out and session expiry. */
const LOGIN_NAME = credentialKey('bob-account', 'login-name')

/** A login token this close to expiry is renewed before use. */
const ACCESS_MARGIN_MS = 60_000
/** Providers of the account's model routes. */
const BOB_PROVIDERS: ReadonlySet<string> = new Set(BOB_ROUTE_KINDS.map(kind => BOB_ROUTES[kind].provider))
/** Models that stay within their first price tier until a conversation opens long context. */
const LIMITED_MODELS = /^(?:claude|gpt)-/iu
/** Failure codes of a model request whose connection to the model API broke. */
const CONNECTION_FAILURE_CODES: ReadonlySet<string> = new Set(['TRANSPORT', 'TIMEOUT', 'STREAM_CLOSED'])
/** Connection failures within {@link CONNECTION_TROUBLE_WINDOW_MS} after which another node is suggested. */
const CONNECTION_TROUBLE_FAILURES = 3
const CONNECTION_TROUBLE_WINDOW_MS = 600_000
/** How long the site's display settings are reused for balance formatting. */
const SITE_SETTINGS_MAX_AGE_MS = 600_000
/** How long the site's pricing listing is reused before it is read again. */
const PRICING_MAX_AGE_MS = 600_000
/** Deadline of the sign-out request; local sign-out never waits longer for the site. */
const LOGOUT_TIMEOUT_MS = 5_000
/** Site paths of skill packages, as the signed catalog lists them. */
const SKILL_PACKAGE_PATH = /^\/api\/skills\/packages\/[a-z0-9][a-z0-9-]{0,63}\/[0-9A-Za-z.+-]{1,64}$/

/** The only account paths {@link BobAccount.readUsage} sends; each is a read of the signed-in user's own usage. */
const USAGE_PATHS: ReadonlySet<string> = new Set<BobUsagePath>([
  '/api/log/self', '/api/log/self/stat', '/api/log/self/export', '/api/data/self', '/api/data/self/daily',
])
/** First delay before model access is prepared again after the site could not be reached; doubles up to ten minutes. */
const RETRY_DELAY_MS = 30_000
const RETRY_DELAY_MAX_MS = 600_000
/** Extra zero bits the site requires of the proof when the keyboard, not a pointer, moved the slider. */
const KEYBOARD_PROOF_EXTRA_BITS = 4
/** Listed model IDs quoted in the log line that reports an unusable model list. */
const LOGGED_MODEL_IDS = 12
/** Size of one page of the key search, and the most pages read for one name. */
const KEY_PAGE_SIZE = 100
const KEY_PAGE_LIMIT = 10

const storedSession = z.object({
  version: z.literal(1),
  issuer: z.string(),
  userId: z.number().int().positive(),
  username: z.string(),
  displayName: z.string(),
  sid: z.string().min(1),
  refresh: z.object({ value: z.string().min(1), path: z.string(), expiresAt: z.number().optional() }),
  /** Unix milliseconds at which the site ends the session whatever is renewed. */
  sessionExpiresAt: z.number(),
})
type StoredSession = z.infer<typeof storedSession>

const storedDevice = z.object({ installId: z.string().regex(/^[0-9a-f]{32}$/u) })

const listedModel = z.object({
  id: z.string(),
  endpoints: z.array(z.string()),
  contextWindow: z.number().int().positive().optional(),
  maxOutputTokens: z.number().int().positive().optional(),
})

const keyBinding = z.object({
  /** Name of this installation's key on the site. */
  name: z.string(),
  /** The key's id on the site, once known. */
  tokenId: z.number().int().positive().optional(),
  /** A creation request was sent and its result is not confirmed. */
  pendingCreate: z.boolean().optional(),
  /** The person selected this key. It is used as it is: never created again, renamed or moved to another group. */
  chosen: z.boolean().optional(),
  /**
   * The account already had this key in the configured group, and it is used by default. It is used as it is,
   * and the default is chosen again once the key is gone, unusable or in another group.
   */
  adopted: z.boolean().optional(),
  /** This installation sent its key-creation request for the account before it came to use an adopted key. */
  created: z.boolean().optional(),
  /** The models the key listed last time, shown until the next listing arrives. */
  models: z.array(listedModel).optional(),
  /** Longest input of each model's first price tier as the site gave it last time; null for a model without tiers. */
  inputLimits: z.record(z.string(), z.number().int().positive().nullable()).optional(),
})
type KeyBinding = z.infer<typeof keyBinding>
const storedKeys = z.object({ version: z.literal(1), keys: z.record(z.string(), keyBinding) })
const storedNode = z.object({ version: z.literal(1), id: z.string() })
/** `username` is null when the person chose not to keep a name. */
const storedLoginName = z.object({ version: z.literal(1), issuer: z.string(), username: z.string().min(1).nullable() })

/** Deployment choices of the account service. */
export interface Config {
  /** Site origin serving the management API, the model API and the account pages. */
  siteOrigin?: string
  /** Allow an HTTP origin on loopback, for a local test site. */
  allowLoopbackHttp?: boolean
  /** Deadline of each site request in milliseconds. */
  requestTimeoutMs?: number
  /** Deadline of one session renewal in milliseconds. */
  refreshTimeoutMs?: number
  /** Period in milliseconds of the background check that renews the session and notices its expiry while idle. */
  sessionCheckIntervalMs?: number
  /** Leading part of the name of this installation's key on the site. */
  keyNamePrefix?: string
  /**
   * Group of the key used by default. A usable key the account already has in this group is used as it is, before
   * this installation's own key. The account's lacking one, this installation creates its own key in the group,
   * and gives the group to a key of this installation that has none. `auto` lets the site choose among its automatic groups for each request. An
   * empty string uses only this installation's key and leaves it in the account's own group.
   */
  keyGroup?: string
  /** Credential reference the model key is stored under; the model routes read it per request. */
  apiKeyEnv?: string
  /** Client name sent as `User-Agent`, before the version. */
  clientName?: string
  /** Client version sent as `User-Agent`. */
  clientVersion?: string
  /**
   * Most zero bits of a puzzle's proof of work this client computes; each bit doubles the processor time. A
   * puzzle that asks for more is reported as unsupported.
   */
  captchaProofMaxBits?: number
  /** Longest time in milliseconds a failed model request waits for the check of its key and group. */
  failureCheckTimeoutMs?: number
  /** How long in milliseconds one check of the key and its group answers further failures before the site is read again. */
  failureCheckReuseMs?: number
  /** Tokens kept in the conversation of a message too long for the model's first price; its full text goes to a file. */
  longMessageKeepTokens?: number
  /** Attempts of the compaction that brings a request within the model's first price. */
  longInputCompactionAttempts?: number
  /** Milliseconds before the second of these attempts, doubled before each further one. */
  longInputCompactionRetryDelayMs?: number
}

const Config = Schema.object({
  siteOrigin: Schema.string().default('https://bob-api.com'),
  allowLoopbackHttp: Schema.boolean().default(false),
  requestTimeoutMs: Schema.number().min(1).max(120_000).default(30_000),
  refreshTimeoutMs: Schema.number().min(1).max(15_000).default(10_000),
  sessionCheckIntervalMs: Schema.number().min(10_000).max(3_600_000).default(300_000),
  keyNamePrefix: Schema.string().pattern(/^[A-Za-z0-9]{1,12}$/u).default('BobWork'),
  keyGroup: Schema.string().max(64).default('auto'),
  apiKeyEnv: Schema.string().default('BOB_API_KEY'),
  clientName: Schema.string().pattern(/^[A-Za-z0-9-]{1,32}$/u).default('BobWork-Desktop'),
  clientVersion: Schema.string().pattern(/^[0-9]+(?:\.[0-9]+){1,3}$/u).default('0.1.0'),
  captchaProofMaxBits: Schema.number().min(0).max(32).default(26),
  failureCheckTimeoutMs: Schema.number().min(1).max(60_000).default(10_000),
  failureCheckReuseMs: Schema.number().min(0).max(3_600_000).default(60_000),
  longMessageKeepTokens: Schema.number().step(1).min(1_000).max(50_000).default(12_500),
  longInputCompactionAttempts: Schema.number().step(1).min(1).max(10).default(3),
  longInputCompactionRetryDelayMs: Schema.number().min(0).max(60_000).default(2_000),
})

/** The login token of the current session; memory only. */
interface Access {
  readonly token: string
  /** Unix milliseconds. */
  readonly expiresAt: number
  readonly userId: number
}

/** A complete login as the site returns it after a password, a second step, or a renewal. */
interface LoginGrant {
  readonly accessToken: string
  readonly accessExpiresAt: number
  readonly userId: number
  readonly username: string
  readonly displayName: string
  readonly sid: string
  readonly sessionExpiresAt: number
}

/** Why a login token could not be produced. */
type AccessMiss = 'signed-out' | 'unavailable'

/** What one reading of the site's price listing tells about a model for a key group. */
interface SitePrices {
  /** The price in the currency the site displays; undefined when the site gives none. */
  readonly price: (model: string, keyGroup: string, display: BobPriceDisplay) => BobModelPrice | undefined
  /** The group that serves the key's requests; undefined when the listing names none. */
  readonly groupOf: (model: string, keyGroup: string) => string | undefined
  /** Longest input at the model's first price; null for one price at any length, undefined when the site does not tell. */
  readonly inputLimit: (model: string) => number | null | undefined
}

/** One reading of the key, its group and its models after a request failed. */
interface KeyCheck {
  readonly evidence: KeyEvidence
  readonly prices: SitePrices | undefined
}

/** Model access as this service tracks it. */
interface ModelAccessState {
  status: BobModelAccess['status']
  reason?: BobModelAccessReason
  message?: string
  keyName?: string
  keyId?: number
}

/**
 * Describe an operation's outcome for the local log. Only the status, the failure code and the site's own message
 * appear; a password, a cookie, a token or a key never does.
 */
function outcomeText(result: { readonly status: string, readonly code?: BobErrorCode, readonly message?: string }): string {
  if (result.status !== 'failed') return result.status
  return `failed (${String(result.code)})${result.message === undefined || result.message === '' ? '' : `: ${result.message}`}`
}

/** Describe a site answer that did not report success for the local log: HTTP status, error code and message. */
function answerText(response: BobResponse): string {
  const message = messageOf(response)
  return `HTTP ${[response.status, codeOf(response)].join(' ').trimEnd()}${message === '' ? '' : ` (${message})`}`
}

/** The value of a promise, or undefined once the signal aborts first. A value that is already there wins. */
function settledBefore<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | undefined> {
  return Promise.race([promise, new Promise<undefined>((resolve) => {
    if (signal.aborted) resolve(undefined)
    else signal.addEventListener('abort', () => { resolve(undefined) }, { once: true })
  })])
}

function failure(code: BobErrorCode, message = '', retryAfterSeconds?: number): BobFailure {
  return { status: 'failed', code, message, ...retryAfterSeconds === undefined ? {} : { retryAfterSeconds } }
}

/** Classify a site answer that did not report success. */
function failureOf(response: BobResponse): BobFailure {
  if (response.status === 429) return failure('rate-limited', messageOf(response), response.retryAfterSeconds)
  const message = messageOf(response)
  return message === '' ? failure('protocol') : failure('rejected', message)
}

/** Unix seconds from the site to Unix milliseconds; undefined for anything that is no usable time. */
function milliseconds(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value * 1000 : undefined
}

/**
 * Read a complete login from a site answer. Every field a later renewal or request needs must be present and
 * unexpired; anything less is not a login.
 */
function loginGrant(body: unknown, now: number): LoginGrant | undefined {
  const data: unknown = isRecord(body) ? body.data : undefined
  if (!isRecord(data) || !isRecord(data.user) || !isRecord(data.session)) return undefined
  const accessExpiresAt = milliseconds(data.access_expires_at)
  const sessionExpiresAt = milliseconds(data.session.expires_at)
  const { id, username, display_name: displayName } = data.user
  if (typeof data.access_token !== 'string' || data.access_token === '' || data.token_type !== 'Bearer'
    || typeof id !== 'number' || !Number.isInteger(id) || id <= 0
    || typeof data.session.sid !== 'string' || data.session.sid === ''
    || accessExpiresAt === undefined || accessExpiresAt <= now
    || sessionExpiresAt === undefined || sessionExpiresAt <= now) {
    return undefined
  }
  return {
    accessToken: data.access_token, accessExpiresAt, userId: id,
    username: typeof username === 'string' ? username : '',
    displayName: typeof displayName === 'string' && displayName !== '' ? displayName : typeof username === 'string' ? username : '',
    sid: data.session.sid, sessionExpiresAt,
  }
}

/** Whether a jar holds the proof of a solved slider puzzle; the stricter site policy names the cookie per action. */
function hasCaptchaProof(jar: CookieJar): boolean {
  return jar.get(CAPTCHA_COOKIE) !== undefined || jar.get(`${CAPTCHA_COOKIE}_login`) !== undefined
}

/** Whether this installation already sent its key-creation request for the account. */
function creationSent(binding: KeyBinding): boolean {
  return binding.pendingCreate === true || binding.created === true || (binding.tokenId !== undefined && binding.adopted !== true)
}

/** Settings the site's whole-key update replaces; each is sent back as it was read. */
const KEY_UPDATE_REQUIRED = ['id', 'name', 'expired_time', 'remain_quota', 'unlimited_quota'] as const
const KEY_UPDATE_OPTIONAL = ['model_limits_enabled', 'model_limits', 'allow_ips', 'allow_user_quota_query', 'cross_group_retry', 'fallback_groups'] as const

/**
 * Body of a whole-key update that changes only the group. Undefined when the key record lacks a setting the update
 * would otherwise reset.
 */
function groupUpdate(token: Record<string, unknown>, group: string): Record<string, unknown> | undefined {
  const update: Record<string, unknown> = { group }
  for (const field of KEY_UPDATE_REQUIRED) {
    if (token[field] === undefined || token[field] === null) return undefined
    update[field] = token[field]
  }
  for (const field of KEY_UPDATE_OPTIONAL) if (token[field] !== undefined) update[field] = token[field]
  return update
}

/** The proof of work of one puzzle. `nonce` is the proof of a dragged answer; a keyboard answer needs a harder one. */
interface PuzzleProof {
  readonly captchaId: string
  readonly salt: string
  readonly bits: number
  readonly controller: AbortController
  readonly signal: AbortSignal
  readonly nonce: Promise<string>
}

/** The account name of a sign-in as typed, and whether to offer it at the next one. */
interface TypedLogin {
  readonly username: string
  readonly remember: boolean
}

/** The second step the site asked for after accepting a password. */
interface TwoFactorStep {
  readonly login: TypedLogin
  readonly flowToken: string
  /** Unix milliseconds. */
  readonly expiresAt: number
  readonly jar: CookieJar
}

/** Outcome of one model API request sent under the model key. */
export type BobModelApiResult =
  | { readonly kind: 'answered'; readonly status: number; readonly body: unknown; readonly retryAfterSeconds?: number }
  /** No answer arrived; `sent` tells whether the request may have reached the site. */
  | { readonly kind: 'no-answer'; readonly sent: boolean }
  /** No account is signed in, or its model key is not stored yet. */
  | { readonly kind: 'unavailable'; readonly reason: 'signed-out' | 'key-not-ready' }

/** Password sign-in, session renewal, model key and model routes of one Bob API account. */
export class BobAccount extends TypertRemoteService {
  static inject = ['credentials']
  static Config = Config
  private readonly origin: string
  private readonly requestTimeout: number
  private readonly refreshTimeout: number
  private readonly keyNamePrefix: string
  private readonly keyGroup: string
  private readonly allowLoopbackHttp: boolean
  private readonly keyRef: CredentialRef
  private readonly userAgent: string
  /** Stands in for the conversation of a model request made outside any, such as a background analysis. */
  private readonly launchId = `launch-${randomUUID()}`
  /** Local record of the key account operations; the Host's local-log plugin writes it to a file. */
  private readonly log: Logger
  /** Records the sign-ins, sign-outs and session losses the key-event log keeps. */
  private readonly keyLog: Logger
  private readonly proofMaxBits: number
  private readonly failureCheckTimeout: number
  private readonly failureCheckReuse: number
  private readonly lifetime = new AbortController()
  private readonly listeners = new Set<(kind: 'snapshot' | 'credentials-changed') => void>()
  private readonly runningTaskReports = new Set<() => boolean>()
  /** Cookies of the sign-in being prepared: the slider session and its proof. */
  private login: CookieJar | undefined
  /** Proof of work of the puzzle being shown; computed while the person drags. */
  private proof: PuzzleProof | undefined
  /** The second step of a sign-in whose password was accepted. */
  private twoFactor: TwoFactorStep | undefined
  private signingIn = false
  private attempt: SignInAttemptView | undefined
  private access: Access | undefined
  private refreshing: Promise<Access | AccessMiss> | undefined
  private removing: Promise<AccountView> | undefined
  /** Advances at every sign-in, sign-out and expiry; work started under an earlier value discards its result. */
  private generation = 0
  /** Whether an account is signed in and the end of its session is not recorded yet. */
  private sessionOpen = false
  /** When the site first failed to renew the session, in Unix milliseconds; undefined while renewals succeed. */
  private unrenewedSince: number | undefined
  private modelAccess: ModelAccessState = { status: 'signed-out' }
  private preparing: Promise<void> | undefined
  /** The latest check of the key after a failed request; undefined once model access is prepared again. */
  private keyCheck: { readonly at: number; readonly result: Promise<KeyCheck>; readonly finished: boolean } | undefined
  /** Every model the current key listed; the routed catalog below leaves out the models no chat route serves. */
  private listed: readonly BobListedModel[] = []
  private catalog: BobCatalog = EMPTY_CATALOG
  /** Group of the key model requests use, as the site last reported it; the group that serves a request sets its price. */
  private servingKeyGroup = ''
  /** The model API nodes the site listed last. */
  private siteNodes: readonly BobSiteNode[] = []
  /** Id of the node the person chose; empty for the site itself, undefined until read from storage. */
  private chosenNode: string | undefined
  /** When recent model requests failed to connect. */
  private connectionFailures: number[] = []
  /** When the site's prices were read, and how they price a model for a key group. */
  private pricing: SitePrices & { readonly at: number } | undefined
  /** Price of each listed model for the current key. */
  private prices: ReadonlyMap<string, BobModelPrice> = new Map()
  /** Longest input at each model's first price, as the site gave it last; null for a model without tiers. */
  private inputLimits: ReadonlyMap<string, number | null> = new Map()
  private readonly longContext: LongContext
  /** Provider ids of the Bob API model routes, registered or not. */
  readonly routeProviders: ReadonlySet<string> = BOB_PROVIDERS
  private retry: { timer: ReturnType<typeof setTimeout>; delay: number } | undefined
  /** Steps of Bob-routed Agents waiting for the expired session's account to sign in again. */
  private readonly expiryHold = new ExpiryHold()
  private siteSettings: { readonly at: number; readonly quotaPerUnit: number; readonly currency: 'CNY' | 'USD'; readonly rate: number } | undefined
  /** The mounted pi-ai adapter's scope and this service's route registrations in it. */
  private routes: { readonly ctx: Context; readonly handles: Map<BobRouteKind, PiAiProviderRegistration> } | undefined
  private closed = false

  /** @param ctx - Host with the credentials service. @param config - deployment options. */
  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'bobAccount', { namespace: 'account' })
    const resolved = Config(config)
    this.log = ctx.logger('bob-account')
    this.keyLog = keyEventLogger(ctx, 'bob-account')
    const site = new URL(resolved.siteOrigin)
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(site.hostname)
    if (site.username || site.password || site.pathname !== '/' || site.search || site.hash
      || !(site.protocol === 'https:' || (resolved.allowLoopbackHttp && loopback && site.protocol === 'http:'))) {
      throw new Error('bob-account: siteOrigin must be an HTTPS origin, or a loopback HTTP origin with allowLoopbackHttp')
    }
    this.origin = site.origin
    this.allowLoopbackHttp = resolved.allowLoopbackHttp
    this.requestTimeout = resolved.requestTimeoutMs
    this.refreshTimeout = resolved.refreshTimeoutMs
    this.keyNamePrefix = resolved.keyNamePrefix
    this.keyGroup = resolved.keyGroup
    this.keyRef = credentialRef(resolved.apiKeyEnv)
    this.proofMaxBits = resolved.captchaProofMaxBits
    this.failureCheckTimeout = resolved.failureCheckTimeoutMs
    this.failureCheckReuse = resolved.failureCheckReuseMs
    this.userAgent = `${resolved.clientName}/${resolved.clientVersion} (${process.platform === 'win32' ? 'Windows' : process.platform === 'darwin' ? 'macOS' : 'Linux'})`
    this.log.info('account service started for %s as %s', this.origin, this.userAgent)
    ctx.on('credentials/record-updated', (key) => {
      if (key === SESSION) this.changed('credentials-changed')
    })
    ctx.inject(['piAiProviders'], (adapter) => {
      adapter.effect(() => {
        this.routes = { ctx: adapter, handles: new Map() }
        this.applyRoutes()
        return () => { this.routes = undefined }
      }, 'bob-account: model routes')
    })
    ctx.on('llm-pi-ai/request-headers', (request, headers, next) => {
      if (BOB_PROVIDERS.has(request.provider)) {
        const named = { ...SOURCE_HEADERS, ...conversationHeaders(request.sessionId ?? this.launchId) }
        for (const [name, value] of Object.entries(named)) headers.set(name, value)
      }
      return next()
    })
    // Runs around the retry policy, so the cause replaces the failure only after the policy has decided.
    ctx.on('agent/request-finish', async ({ config, reason, signal }, next) => {
      if (!BOB_PROVIDERS.has(config.provider) || reason.kind === 'aborted') return next()
      if (reason.kind !== 'error') {
        this.noteServed()
        return next()
      }
      const { failure } = reason
      if (CONNECTION_FAILURE_CODES.has(failure.code)) this.noteConnectionFailure()
      if (!groupMayExplain(failure)) return next()
      // The check runs while the retry policy waits, so a failure seldom waits for it.
      const checking = this.checkKey(this.failureCheckReuse)
      const action = await next()
      const cause = this.causeOf(await this.awaitCheck(checking, signal), config.model, failure)
      if (cause === undefined || signal.aborted || (action !== undefined && cause.code === failure.code)) return action
      throw cause
    }, { prepend: true })
    ctx.on('agent/pre-step', async ({ agent, signal, modelSelection }, next): Promise<PreStepDecision> => {
      if (!BOB_PROVIDERS.has(modelSelection.provider)) return next()
      const failure = await this.stepFailure(agent.session.id, modelSelection, signal)
      signal.throwIfAborted()
      if (failure === undefined) return next()
      let decision: PreStepDecision
      try {
        decision = await next()
      } catch (error: unknown) {
        signal.throwIfAborted()
        // A listener that uses the same route, such as a compaction, can fail because of the same outage.
        throw LlmError.fromFailure(failure, { cause: error })
      }
      // The step ends with the failure in place of its request, so its messages stay in the conversation.
      return decision.kind === 'reject' ? decision : { ...decision, failure }
    })
    this.longContext = new LongContext(ctx, {
      inputLimitOf: (provider, model) => BOB_PROVIDERS.has(provider) ? this.inputLimitOf(model) : undefined,
      longMessageKeepTokens: resolved.longMessageKeepTokens,
      compactionAttempts: resolved.longInputCompactionAttempts,
      compactionRetryDelayMs: resolved.longInputCompactionRetryDelayMs,
    }, this.log)
    ctx.effect(() => {
      // Renews the session while idle, so an expiry shows, and holds steps, before the next task needs the account.
      const timer = setInterval(() => { void this.checkSession() }, resolved.sessionCheckIntervalMs)
      timer.unref()
      return () => { clearInterval(timer) }
    }, 'bob-account: session check')
    ctx.effect(() => async () => {
      this.closed = true
      this.lifetime.abort()
      this.expiryHold.refuse()
      if (this.retry !== undefined) clearTimeout(this.retry.timer)
      await this.removing
      await this.preparing
      await this.keyCheck?.result
      this.changed('snapshot')
    }, 'bob-account: lifetime')
  }

  async [Service.init](): Promise<void> {
    const stored = await this.readSession()
    if (stored === undefined) {
      this.keyLog.info('start: not signed in, no session is stored')
      return
    }
    if (stored.issuer !== this.origin) {
      this.keyLog.warn('signed out: the stored session of user #%d belongs to another site (%s) and was removed', stored.userId, stored.issuer)
      await this.clearLocal()
      return
    }
    this.keyLog.info('start: signed in as user #%d, the session ends %s', stored.userId, localTimestamp(new Date(stored.sessionExpiresAt)))
    this.sessionOpen = true
    // A session stored before account names were kept still leaves its name for the sign-in after it.
    await this.storeLoginName(current => current === undefined && stored.username !== '' ? stored.username : undefined)
    // The models listed last time show at once; the key behind them is checked again before it counts as ready.
    const binding = (await this.readKeys())[this.bindingKey(stored.userId)]
    if (binding?.models !== undefined) {
      this.listed = binding.models
      this.catalog = catalogOf(binding.models)
    }
    if (binding?.inputLimits !== undefined) this.inputLimits = new Map(Object.entries(binding.inputLimits))
    this.modelAccess = { status: 'preparing' }
    this.applyRoutes()
    void this.prepareModelAccess(false)
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Account state

  /**
   * Read whether an account is signed in and the latest sign-in attempt.
   * @returns a snapshot without credentials.
   */
  @Remote
  async getState(): Promise<AccountView> {
    const stored = await this.readSession()
    return {
      status: stored === undefined ? 'signed-out' : 'credential-stored',
      attempt: stored === undefined ? null : this.attempt ?? null,
      // The site's web pages renew their own session and would retire the one held here, so they are not embedded.
      links: { usageUrl: new URL('/usage-logs', this.origin).href, topUpUrl: new URL('/wallet', this.origin).href, openInBrowser: true },
    }
  }

  /**
   * Read the account's display identity from the site.
   * @param client - identity of the requesting UI; unused, kept for the shared account interface.
   * @returns the profile outcome, or null while signed out.
   */
  @Remote
  async getProfile(client: AccountClientMetadata): Promise<AccountDetails['profile'] | null> {
    void client
    const self = await this.self()
    if (self === 'signed-out') return null
    if (self === undefined) return { status: 'failed' }
    const { id, username, display_name: displayName, email, group } = self
    const name = typeof displayName === 'string' && displayName !== '' ? displayName : typeof username === 'string' ? username : null
    return {
      status: 'ready',
      value: {
        id: typeof id === 'number' ? brandString<AccountUserId>(String(id)) : null,
        name,
        contact: typeof email === 'string' && email !== '' ? email : typeof username === 'string' ? username : null,
        group: typeof group === 'string' && group !== '' ? group : null,
      },
    }
  }

  /**
   * Read the account balance from the site, in the currency the site displays.
   * @param client - identity of the requesting UI; unused, kept for the shared account interface.
   * @returns the balance outcome, or null while signed out.
   */
  @Remote
  async getBalance(client: AccountClientMetadata): Promise<AccountDetails['balance'] | null> {
    void client
    const self = await this.self()
    if (self === 'signed-out') return null
    const settings = await this.displaySettings()
    if (self === undefined || settings === undefined || typeof self.quota !== 'number') return { status: 'failed' }
    const dollars = self.quota / settings.quotaPerUnit
    const balance = (settings.currency === 'CNY' ? dollars * settings.rate : dollars).toFixed(2)
    return { status: 'ready', value: [{ currency: settings.currency, balance }], bonusWallets: [] }
  }

  /**
   * Read one of the signed-in user's usage listings with the sign-in session. Only the usage paths are sent, and
   * the answer carries the site's body as it came, which holds no credential.
   * @param path - one of the usage paths.
   * @param query - query parameters; absent values are left out.
   * @param signal - cancellation.
   * @returns the site's answer, or why there was none.
   * @throws {Error} for a path that is not a usage path.
   */
  async readUsage(path: BobUsagePath, query: Readonly<Record<string, string | number | undefined>>,
    signal?: AbortSignal): Promise<BobUsageRead> {
    if (!USAGE_PATHS.has(path)) throw new Error(`bob-account: ${path} is not a usage path`)
    const search = new URLSearchParams()
    for (const [name, value] of Object.entries(query)) if (value !== undefined) search.set(name, String(value))
    const target = search.size === 0 ? path : `${path}?${search.toString()}`
    try {
      const response = await this.authed('GET', target, { repeatable: true, ...signal === undefined ? {} : { signal } })
      if (typeof response === 'string') return { status: response }
      return { status: 'answered', httpStatus: response.status, body: response.body, ...response.lines === undefined ? {} : { lines: response.lines } }
    } catch (error) {
      if (error instanceof BobTransportError) return { status: 'unavailable' }
      throw error
    }
  }

  /**
   * Send one request of the skills plugin with the sign-in session. Only the skill paths are sent: the catalog, the
   * user's own submissions, a package path of the catalog's form, and a new submission, which is never repeated.
   * @param request - what to send.
   * @param signal - cancellation.
   * @returns the site's answer, or why there was none.
   * @throws {Error} for a package path that is not of the catalog's form.
   */
  async skillRequest(request: BobSkillRequest, signal?: AbortSignal): Promise<BobSkillRead> {
    if (request.kind === 'package' && !SKILL_PACKAGE_PATH.test(request.path)) {
      throw new Error(`bob-account: ${request.path} is not a skill package path`)
    }
    const target = request.kind === 'catalog' ? '/api/skills/catalog'
      : request.kind === 'submissions' ? `/api/skills/submissions/self?p=${String(request.page)}&page_size=100`
        : request.kind === 'package' ? request.path : '/api/skills/submissions'
    try {
      const response = await this.authed(request.kind === 'submit' ? 'POST' : 'GET', target, {
        repeatable: request.kind !== 'submit',
        ...request.kind === 'submit' ? { body: request.form } : {},
        ...request.kind === 'package' ? { maxBytes: request.maxBytes } : {},
        ...signal === undefined ? {} : { signal },
      })
      if (typeof response === 'string') return { status: response }
      if (response.tooLarge === true) return { status: 'too-large' }
      return { status: 'answered', httpStatus: response.status, body: response.body, ...response.bytes === undefined ? {} : { bytes: response.bytes } }
    } catch (error) {
      if (error instanceof BobTransportError) return { status: 'unavailable' }
      throw error
    }
  }

  /**
   * What reading and pricing the account's usage needs: the key in use, the site's currency and model prices.
   * @returns the context; `signed-out` without a session, `unavailable` while the site's display settings cannot be read.
   */
  async usageContext(): Promise<BobUsageContext | 'signed-out' | 'unavailable'> {
    if (await this.readSession() === undefined) return 'signed-out'
    const settings = await this.displaySettings()
    if (settings === undefined) return 'unavailable'
    const { keyName, keyId } = this.modelAccess
    return {
      origin: this.origin,
      ...this.modelAccess.status === 'ready' && keyName !== undefined && keyId !== undefined ? { key: { name: keyName, id: keyId } } : {},
      quotaPerUnit: settings.quotaPerUnit, currency: settings.currency, rate: settings.rate,
      prices: Object.fromEntries(this.prices),
    }
  }

  /**
   * Account notifications; Bob API publishes none.
   * @param client - identity of the requesting UI; unused.
   * @returns null, the answer of an account without notifications.
   */
  @Remote
  getNotifications(client: AccountClientMetadata): Promise<AccountNotificationBatch | null> {
    void client
    return Promise.resolve(null)
  }

  /**
   * Content of one account notification; Bob API publishes none.
   * @param id - notification identity; unused.
   * @param client - identity of the requesting UI; unused.
   * @returns null.
   */
  @Remote
  getNotificationContent(id: AccountNotificationId, client: AccountClientMetadata): Promise<AccountNotification | null> {
    void id
    void client
    return Promise.resolve(null)
  }

  /**
   * Report a notification interaction; Bob API publishes none.
   * @param id - notification identity; unused.
   * @param event - interaction; unused.
   * @param client - identity of the requesting UI; unused.
   * @returns false: nothing was reported.
   */
  @Remote
  reportNotificationEvent(id: AccountNotificationId, event: AccountNotificationEvent, client: AccountClientMetadata): Promise<boolean> {
    void id
    void event
    void client
    return Promise.resolve(false)
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Sign-in

  /**
   * Read what the site requires before a password sign-in.
   * @returns the site's sign-in settings, or why they could not be read.
   */
  @Remote
  async getLoginOptions(): Promise<BobLoginOptions | BobFailure> {
    const settings = await this.loginSettings()
    if ('status' in settings) {
      this.log.warn('sign-in: site settings not read: %s', outcomeText(settings))
      return settings
    }
    this.log.info('sign-in: site settings read: password sign-in %s, human check %s, password encryption %s',
      settings.passwordLogin ? 'on' : 'off', settings.captcha, settings.encryption ? 'on' : 'off')
    return {
      status: 'ready', passwordLogin: settings.passwordLogin, captcha: settings.captcha,
      registerUrl: new URL('/sign-up', this.origin).href, resetPasswordUrl: new URL('/forgot-password', this.origin).href,
    }
  }

  /**
   * Read the account name to fill in on the sign-in page. It is kept through sign-out and session expiry.
   * @returns the name kept for this site, and whether to offer keeping the next one.
   */
  @Remote
  async getRememberedLogin(): Promise<BobRememberedLogin> {
    const username = this.loginName(await this.ctx.credentials.readRecord(LOGIN_NAME))
    return { username: username ?? null, remember: username !== null }
  }

  /**
   * Remove the kept account name at once, and keep none until a sign-in asks for it again.
   * @returns the state after the removal.
   */
  @Remote
  async forgetLogin(): Promise<BobRememberedLogin> {
    await this.storeLoginName(() => null)
    return this.getRememberedLogin()
  }

  /**
   * Request a new slider puzzle for the sign-in being prepared. Every puzzle allows one answer; a wrong answer or
   * a failed sign-in needs a new one.
   * @returns the puzzle, or why none could be issued.
   */
  @Remote
  async createCaptcha(): Promise<BobCaptchaChallenge | BobFailure> {
    const result = await this.requestCaptcha()
    if (result.status === 'failed') this.log.warn('sign-in: no puzzle issued: %s', outcomeText(result))
    else {
      this.log.info('sign-in: puzzle issued (%dx%d, proof of work %s)', result.masterWidth, result.masterHeight,
        this.proof === undefined ? 'not required' : `${String(this.proof.bits)} bits`)
    }
    return result
  }

  private async requestCaptcha(): Promise<BobCaptchaChallenge | BobFailure> {
    // The site ties puzzle, proof and sign-in together by the cookies of one context.
    this.login ??= new CookieJar()
    const jar = this.login
    let response: BobResponse
    try { response = await this.send('GET', '/api/captcha/generate?action=login', { jar }) }
    catch (_transport) { return failure('network') }
    if (!succeeded(response)) return failureOf(response)
    const data: unknown = isRecord(response.body) ? response.body.data : undefined
    if (!isRecord(data)) return failure('protocol')
    const {
      captcha_id: captchaId, master_image: masterImage, tile_image: tileImage, master_width: masterWidth,
      master_height: masterHeight, tile_width: tileWidth, tile_height: tileHeight, thumb_display_y: tileY, expires_in: expiresIn,
    } = data
    const sizes = [masterWidth, masterHeight, tileWidth, tileHeight, tileY]
    if (typeof captchaId !== 'string' || captchaId === ''
      || typeof masterImage !== 'string' || !masterImage.startsWith('data:image/')
      || typeof tileImage !== 'string' || !tileImage.startsWith('data:image/')
      || !sizes.every(value => typeof value === 'number' && Number.isInteger(value) && value >= 0)) {
      return failure('protocol')
    }
    const [width, height, tile, tall, top] = sizes as number[]
    const lifetime = typeof expiresIn === 'number' && expiresIn > 0 ? expiresIn : 300
    const { pow_salt: salt, pow_bits: bits } = data
    this.dropProof()
    if (salt !== undefined || bits !== undefined) {
      if (typeof salt !== 'string' || salt.length > 256 || typeof bits !== 'number' || !Number.isInteger(bits)) return failure('protocol')
      if (bits > this.proofMaxBits) return failure('unsupported')
      if (bits > 0 && salt !== '') this.startProof(captchaId, salt, bits)
    }
    return {
      status: 'ready', captchaId, masterImage, tileImage,
      masterWidth: width as number, masterHeight: height as number, tileWidth: tile as number, tileHeight: tall as number,
      tileY: top as number, expiresAt: Date.now() + lifetime * 1000,
    }
  }

  /**
   * Submit the person's answer to a slider puzzle. On success the proof stays with the sign-in being prepared and
   * the next password submission uses it.
   * @param answer - the position and the recorded movement.
   * @returns whether the site accepted it.
   */
  @Remote
  async verifyCaptcha(answer: BobCaptchaAnswer): Promise<BobCaptchaVerification> {
    const started = Date.now()
    const result = await this.submitCaptcha(answer)
    // The position itself is not recorded; how the slider was moved is enough to diagnose a refusal.
    const detail = `${answer.interaction}${answer.pointerType === '' ? '' : ` ${answer.pointerType}`}, ${String(answer.trace.length)} samples over ${String(answer.trace.at(-1)?.t ?? 0)} ms, answered in ${String(Date.now() - started)} ms`
    if (result.status === 'verified') this.log.info('sign-in: puzzle answer accepted (%s)', detail)
    else this.log.warn('sign-in: puzzle answer not accepted: %s (%s)', outcomeText(result), detail)
    return result
  }

  private async submitCaptcha(answer: BobCaptchaAnswer): Promise<BobCaptchaVerification> {
    const jar = this.login
    if (jar === undefined) return failure('expired')
    if (answer.trace.length > 256) return failure('protocol')
    let nonce = ''
    const proof = this.proof
    if (proof !== undefined) {
      // An answer to a puzzle that has since been replaced cannot be accepted.
      if (proof.captchaId !== answer.captchaId) return failure('expired')
      const keyboard = answer.interaction === 'keyboard'
      if (keyboard && proof.bits + KEYBOARD_PROOF_EXTRA_BITS > this.proofMaxBits) return failure('unsupported')
      try {
        nonce = await (keyboard
          ? proofOfWork(proof.captchaId, proof.salt, proof.bits + KEYBOARD_PROOF_EXTRA_BITS, proof.signal)
          : proof.nonce)
      } catch (_dropped) {
        // The puzzle was replaced or the sign-in abandoned while its proof was being computed.
        return failure('expired')
      }
    }
    let response: BobResponse
    try {
      response = await this.send('POST', '/api/captcha/verify', {
        jar,
        body: {
          captcha_id: answer.captchaId, x: answer.x, y: answer.y, action: 'login',
          interaction: answer.interaction, pointer_type: answer.pointerType, automation: answer.automation,
          pow_nonce: nonce, trace: answer.trace.map(point => ({ x: point.x, y: point.y, t: point.t })),
        },
      })
    } catch (_transport) {
      // The site may have spent the puzzle already.
      return failure('network')
    }
    if (!succeeded(response)) return failureOf(response)
    // Without the proof cookie the sign-in would be refused as unverified, whatever this answer said.
    return hasCaptchaProof(jar) ? { status: 'verified' } : failure('protocol')
  }

  /**
   * Sign in with the account password. The password is sent once, encrypted when the site asks for it, and is not
   * kept. A request whose answer is lost is not sent again.
   * @param username - account name as typed.
   * @param password - password exactly as typed.
   * @param remember - whether a completed sign-in keeps the account name for the next one; otherwise a kept name is removed.
   * @returns signed in, a required second step, a required slider puzzle, or the failure.
   */
  @Remote
  async signInWithPassword(username: string, password: string, remember: boolean): Promise<BobSignInResult> {
    if (this.signingIn || this.removing !== undefined) return failure('busy')
    this.signingIn = true
    try {
      const result = await this.passwordSignIn({ username, remember }, password)
      if (result.status === 'failed') this.keyLog.warn('sign-in failed at the password: %s', outcomeText(result))
      else this.log.info('sign-in: password step: %s', result.status)
      return result
    } finally { this.signingIn = false }
  }

  /**
   * Finish a sign-in with the code of the account's second step.
   * @param code - authenticator code or backup code, as typed.
   * @returns signed in, or the failure; a wrong code may be corrected until the step expires.
   */
  @Remote
  async submitTwoFactor(code: string): Promise<BobSignInResult> {
    const flow = this.twoFactor
    if (flow === undefined || flow.expiresAt <= Date.now()) {
      this.twoFactor = undefined
      this.keyLog.warn('sign-in failed at the second step: the step expired before a code was sent')
      return failure('expired')
    }
    if (this.signingIn || this.removing !== undefined) return failure('busy')
    this.signingIn = true
    try {
      const result = await this.twoFactorSignIn(flow, code)
      if (result.status === 'failed') this.keyLog.warn('sign-in failed at the second step: %s', outcomeText(result))
      else this.log.info('sign-in: second step: %s', result.status)
      return result
    } finally { this.signingIn = false }
  }

  /**
   * Drop the sign-in being prepared: the slider proof and a pending second step.
   * @returns the current account state.
   */
  @Remote
  abandonSignIn(): Promise<AccountView> {
    if (this.login !== undefined || this.twoFactor !== undefined) this.log.info('sign-in: abandoned before it finished')
    this.login = undefined
    this.dropProof()
    this.twoFactor = undefined
    return this.getState()
  }

  /**
   * Browser sign-in of the shared account interface. Bob API signs in with a password inside the app, so no
   * browser attempt starts.
   * @param client - identity of the requesting UI; unused.
   * @param callbackOrigin - unused.
   * @param loginSource - unused.
   * @returns the current account state.
   */
  @Remote
  startSignIn(client: AccountClientMetadata, callbackOrigin: string, loginSource: 'web' | 'desktop'): Promise<AccountView> {
    void client
    void callbackOrigin
    void loginSource
    return this.getState()
  }

  /**
   * Cancel a browser sign-in attempt of the shared account interface; none exists here.
   * @param attemptId - unused.
   * @returns the current account state.
   */
  @Remote
  cancelSignIn(attemptId: SignInAttemptId): Promise<AccountView> {
    void attemptId
    return this.getState()
  }

  /**
   * Sign out: end the session on the site when it can be reached, then remove the session cookie and the model
   * key from this machine. The key itself stays on the site and is reused by the next sign-in.
   * @param client - identity of the requesting UI; unused.
   * @returns the signed-out state; local removal does not depend on the site's answer.
   */
  @Remote
  signOut(client: AccountClientMetadata): Promise<AccountView> {
    void client
    this.removing ??= (async () => {
      const stored = await this.readSession()
      const token = this.access?.token
      // Renewals and key work of this account stop here; their late results are discarded.
      this.generation++
      const answer = stored === undefined ? undefined : await this.remoteSignOut(stored, token)
      await this.clearLocal()
      if (stored === undefined) this.log.info('sign-out: requested while no session was stored')
      else {
        this.keyLog.info('signed out: user #%d signed out in the application; %s', stored.userId,
          answer === undefined ? 'the site was not reached' : `the site answered HTTP ${String(answer)}`)
      }
      this.publishSignedOut()
      this.changed('snapshot')
      return this.getState()
    })().finally(() => { this.removing = undefined })
    return this.removing
  }

  /**
   * Register a report of running work that signing out would interrupt.
   * @param report - answers whether such work is running now.
   * @returns the disposer removing the report.
   */
  registerRunningTaskReport(report: () => boolean): () => void {
    this.runningTaskReports.add(report)
    return () => { this.runningTaskReports.delete(report) }
  }

  /**
   * Inspect running work before sign-out.
   * @returns whether a running task uses one of the account's model routes.
   */
  @Remote
  hasRunningAccountTasks(): boolean {
    for (const report of this.runningTaskReports) if (report()) return true
    return this.accountAgents().length > 0
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Model access

  /**
   * Read whether the account's models are ready to use.
   * @returns the state, with the reason and the key's name when the person has to act.
   */
  @Remote
  getModelAccess(): BobModelAccess {
    const models = BOB_ROUTE_KINDS.reduce((count, kind) => count + this.catalog[kind].length, 0)
    return {
      status: this.modelAccess.status,
      ...this.modelAccess.reason === undefined ? {} : { reason: this.modelAccess.reason },
      ...this.modelAccess.message === undefined || this.modelAccess.message === '' ? {} : { message: this.modelAccess.message },
      ...this.modelAccess.keyName === undefined ? {} : { keyName: this.modelAccess.keyName },
      ...this.modelAccess.keyId === undefined ? {} : { keyId: this.modelAccess.keyId },
      ...this.modelAccess.status === 'ready'
        ? {
          models,
          catalog: { claude: [...this.catalog.claude], gpt: [...this.catalog.gpt], chat: [...this.catalog.chat] },
          providers: { claude: BOB_ROUTES.claude.provider, gpt: BOB_ROUTES.gpt.provider, chat: BOB_ROUTES.chat.provider },
          tiers: this.modelTiers(),
          ...this.defaultModel(),
        }
        : {},
      ...this.connectionTrouble() ? { connectionTrouble: true as const } : {},
      keysUrl: new URL('/keys', this.origin).href,
    }
  }

  /**
   * Open or close long context for a conversation. Until it is open, the conversation's requests to a model billed in
   * tiers stay within the first tier; the choice also covers the subagents of the conversation.
   * @param agent - the conversation's agent.
   * @param enabled - whether its requests may be longer.
   * @param signal - cancellation before the choice is recorded.
   * @returns fulfillment once the choice is stored; it applies from the next request.
   */
  @Remote
  async setLongContext(agent: Agent, enabled: boolean, signal?: AbortSignal): Promise<void> {
    await this.longContext.set(agent, enabled, signal)
  }

  /**
   * List the origins model requests may go to: the site itself, then the nodes the site lists.
   * @returns the origins, with the one model requests use marked.
   */
  @Remote
  async listApiNodes(): Promise<BobApiNodeList> {
    await this.displaySettings()
    await this.readChosenNode()
    return this.nodeList()
  }

  /**
   * Send model requests through one origin. The choice is kept on this computer and outlasts sign-out.
   * @param id - a node id from {@link listApiNodes}, or empty for the site itself.
   * @returns the origins after the choice, or `rejected` when the site does not list the node.
   */
  @Remote
  async selectApiNode(id: string): Promise<BobApiNodeList | BobFailure> {
    await this.displaySettings()
    if (id !== '' && !this.siteNodes.some(node => node.id === id)) return failure('rejected')
    await this.ctx.credentials.modifyRecord(NODE, () => Promise.resolve({ kind: 'grant', payload: { version: 1, id } }))
    this.chosenNode = id
    this.connectionFailures = []
    this.applyRoutes()
    this.log.info('model access: model requests go to %s', this.modelOrigin())
    return this.nodeList()
  }

  /**
   * Check the model key again and list the account's models and their prices. A key is created only on the first
   * sign-in of this installation; afterwards this only reads.
   * @param rebind - look the key up by name again, after the person replaced it on the site.
   * @returns the state after the check.
   */
  @Remote
  async retryModelAccess(rebind: boolean): Promise<BobModelAccess> {
    this.pricing = undefined
    await this.prepareModelAccess(rebind)
    return this.getModelAccess()
  }

  /**
   * Choose the model new conversations start with. A chosen model stays the default when a conversation picks
   * another; without one, the model last chosen in a conversation becomes the default.
   * @param choice - a provider and model the account offers, or null to follow the model last chosen.
   * @returns the model access with the new default, or `rejected` when the account does not offer the model or the
   * Host serves no default model.
   */
  @Remote
  async setDefaultModel(choice: BobModelChoice | null): Promise<BobModelAccess | BobFailure> {
    const defaults = this.ctx.get('agentDefaultModel')
    if (defaults === undefined || this.modelAccess.status !== 'ready') return failure('rejected')
    const saved = defaults.currentSelection()
    if (choice === null) {
      if (defaults.isPinned()) await defaults.saveSelection(saved, 'unpin')
      this.log.info('model access: the default model follows the model last chosen, now %s/%s', saved.provider, saved.model)
    } else {
      const provider: unknown = typeof choice === 'object' ? choice.provider : undefined
      const model: unknown = typeof choice === 'object' ? choice.model : undefined
      const kind = BOB_ROUTE_KINDS.find(candidate => BOB_ROUTES[candidate].provider === provider)
      if (kind === undefined || typeof model !== 'string' || !this.catalog[kind].includes(model)) return failure('rejected')
      // The reasoning effort chosen for the same model is kept; another model starts at its own default.
      const effort = saved.provider === provider && saved.model === model ? saved.reasoningEffort : undefined
      const selection = { provider: BOB_ROUTES[kind].provider, model, ...effort === undefined ? {} : { reasoningEffort: effort } }
      await defaults.saveSelection(selection, 'pin')
      this.log.info('model access: default model pinned to %s/%s', BOB_ROUTES[kind].provider, model)
    }
    // Selectors read the default with the model catalog, so a blank conversation shows the new one.
    this.routes?.ctx.emit('llm/models-updated', defaults.currentSelection().provider)
    return this.getModelAccess()
  }

  /**
   * The models the current key listed, including those no chat route serves, such as image models.
   * @returns the model IDs in the site's order; empty until a key listed its models.
   */
  listedModelIds(): string[] {
    return this.listed.map(model => model.id)
  }

  /**
   * Send one request to the site's model API under the current model key. The key goes only to the configured
   * site origin and is never returned.
   * @param path - path of the model API below `/v1/`, such as `/v1/images/generations`.
   * @param body - a `FormData`, sent as `multipart/form-data`, or a JSON value.
   * @param options - deadline of the request in milliseconds, the caller's cancellation, and the conversation the
   * request belongs to, which the site receives in its headers.
   * @returns the answer, or why there is none. The caller's cancellation rejects with the signal's reason.
   */
  async requestModelApi(
    path: string, body: unknown, options: { timeoutMs: number; signal?: AbortSignal; sessionId?: string },
  ): Promise<BobModelApiResult> {
    // A path of another form could name another host once resolved against the origin.
    if (!/^\/v1\/[A-Za-z0-9/_-]+$/u.test(path)) throw new Error('bob-account: a model API path lies below /v1/')
    if (this.modelAccess.status === 'signed-out') return { kind: 'unavailable', reason: 'signed-out' }
    const key = await this.ctx.credentials.resolve(this.keyRef)
    if (key === undefined) return { kind: 'unavailable', reason: 'key-not-ready' }
    try {
      const response = await this.send('POST', path, {
        origin: this.modelOrigin(), bearer: key.value, body, timeout: options.timeoutMs,
        headers: conversationHeaders(options.sessionId ?? this.launchId),
        ...options.signal === undefined ? {} : { signal: options.signal },
      })
      return { kind: 'answered', ...response }
    } catch (error) {
      options.signal?.throwIfAborted()
      if (error instanceof BobTransportError) return { kind: 'no-answer', sent: error.sent }
      throw error
    }
  }

  /**
   * List the account's keys, so the person can choose the one model requests use.
   * @returns the keys in the site's order, or why they could not be read. The keys themselves are not included.
   */
  @Remote
  async listKeys(): Promise<BobKeyList | BobFailure> {
    const stored = await this.readSession()
    if (stored === undefined) return failure('expired')
    try {
      const own = await this.keyName()
      const selected = (await this.readKeys())[this.bindingKey(stored.userId)]?.tokenId
      const keys: BobKeySummary[] = []
      let truncated = false
      for (let page = 1; ; page++) {
        const response = await this.authed('GET', `/api/token/?p=${String(page)}&page_size=${String(KEY_PAGE_SIZE)}`, { repeatable: true })
        if (response === 'signed-out') return failure('expired')
        if (response === 'unavailable') return failure('network')
        if (!succeeded(response)) return failureOf(response)
        const data: unknown = isRecord(response.body) ? response.body.data : undefined
        const items: unknown[] = Array.isArray(data) ? data : isRecord(data) && Array.isArray(data.items) ? data.items : []
        for (const item of items) {
          if (!isRecord(item) || typeof item.id !== 'number' || typeof item.name !== 'string') continue
          keys.push({
            id: item.id, name: item.name, group: typeof item.group === 'string' ? item.group : '',
            usable: keyUsable(item, Date.now()), selected: item.id === selected, own: item.name === own,
          })
        }
        const total = isRecord(data) && typeof data.total === 'number' ? data.total : items.length
        if (items.length === 0 || page * KEY_PAGE_SIZE >= total) break
        if (page === KEY_PAGE_LIMIT) {
          truncated = true
          break
        }
      }
      this.log.info('keys: the account has %d keys%s', keys.length, truncated ? ' in the part read' : '')
      return { status: 'listed', keys, truncated }
    } catch (error) {
      if (error instanceof BobTransportError) return failure('network')
      throw error
    }
  }

  /**
   * Use one of the account's keys for model requests, and list the models it offers. The choice is kept for this
   * account on this installation. A key the person selects is used as it is.
   * @param id - the key's id from {@link listKeys}.
   * @returns the model access with the selected key, or why the key could not be read.
   */
  @Remote
  async selectKey(id: number): Promise<BobModelAccess | BobFailure> {
    if (!Number.isSafeInteger(id) || id <= 0) return failure('protocol')
    const stored = await this.readSession()
    if (stored === undefined) return failure('expired')
    let name: string
    try {
      const response = await this.authed('GET', `/api/token/${String(id)}`, { repeatable: true })
      if (response === 'signed-out') return failure('expired')
      if (response === 'unavailable') return failure('network')
      const data: unknown = isRecord(response.body) ? response.body.data : undefined
      if (!succeeded(response) || !isRecord(data) || typeof data.name !== 'string') return failureOf(response)
      name = data.name
    } catch (error) {
      if (error instanceof BobTransportError) return failure('network')
      throw error
    }
    if (this.retry !== undefined) clearTimeout(this.retry.timer)
    this.retry = undefined
    // A check that is running reads the previous key; it ends before the selection is stored and checked.
    while (this.preparing !== undefined) await this.preparing
    await this.writeBinding(stored.userId, () => ({ name, tokenId: id, chosen: true }))
    while (this.preparing !== undefined) await this.preparing
    this.log.info('keys: key "%s" (#%d) selected for model requests', name, id)
    // The previous key's models are not offered while the selected key is checked.
    this.listed = []
    this.catalog = EMPTY_CATALOG
    this.prices = new Map()
    this.applyRoutes()
    this.modelAccess = { status: 'preparing', keyName: name, keyId: id }
    await this.prepareModelAccess(false)
    return this.getModelAccess()
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Streams

  /**
   * Subscribe to session expiry without replay.
   * @param signal - subscription lifetime; service disposal also ends it.
   * @returns expiry notifications emitted during the subscription.
   */
  @Remote({ mode: 'stream' })
  async *watchExpiry(signal: AbortSignal): AsyncIterable<'session-expired'> {
    const lifetime = AbortSignal.any([signal, this.lifetime.signal])
    let pending = 0
    let wake: (() => void) | undefined
    const stop = this.ctx.on('deepseek-account/session-expired', () => { pending++; wake?.() })
    const abort = (): void => { wake?.() }
    lifetime.addEventListener('abort', abort, { once: true })
    try {
      while (!lifetime.aborted) {
        if (pending > 0) { pending--; yield 'session-expired'; continue }
        await new Promise<void>((resolve) => { wake = resolve })
      }
    } finally {
      stop()
      lifetime.removeEventListener('abort', abort)
    }
  }

  /**
   * Subscribe to account state, starting with the current state.
   * @param signal - subscription lifetime.
   * @returns the state after every sign-in, sign-out and expiry.
   */
  @Remote({ name: 'watch', mode: 'stream' })
  async *watchState(signal: AbortSignal): AsyncIterable<AccountUpdate> {
    let pending: AccountUpdate['type'] | undefined = 'snapshot'
    let wake: (() => void) | undefined
    const changed = (kind: 'snapshot' | 'credentials-changed'): void => {
      if (kind === 'credentials-changed' || pending === undefined) pending = kind
      wake?.()
    }
    const abort = (): void => { wake?.() }
    this.listeners.add(changed)
    signal.addEventListener('abort', abort, { once: true })
    try {
      while (!this.closed && !signal.aborted) {
        if (pending !== undefined) {
          const type: AccountUpdate['type'] = pending
          pending = undefined
          const state = await this.getState()
          // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- abort or disposal can occur during the read.
          if (signal.aborted || this.closed) continue
          yield { type, state }
          continue
        }
        await new Promise<void>((resolve) => { wake = resolve })
      }
    } finally {
      this.listeners.delete(changed)
      signal.removeEventListener('abort', abort)
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Sign-in internals

  private async passwordSignIn(login: TypedLogin, password: string): Promise<BobSignInResult> {
    this.twoFactor = undefined
    const settings = await this.loginSettings()
    if ('status' in settings) return settings
    if (!settings.passwordLogin || settings.captcha === 'unsupported') return failure('unsupported')
    const jar = this.login ?? new CookieJar()
    if (settings.captcha === 'slide' && !hasCaptchaProof(jar)) return { status: 'captcha-required' }
    const { username } = login
    let body: Record<string, string>
    if (settings.encryption) {
      let key: BobResponse
      try { key = await this.send('GET', '/api/user/login/encryption-key', {}) }
      catch (_transport) { return failure('network') }
      if (!succeeded(key)) return failureOf(key)
      const data: unknown = isRecord(key.body) ? key.body.data : undefined
      // A key the site reports as disabled contradicts its own settings; no plaintext fallback.
      if (!isRecord(data) || data.enabled !== true || typeof data.kid !== 'string' || typeof data.public_key !== 'string') {
        return failure('protocol')
      }
      let encrypted: string
      try { encrypted = encryptPassword(data.public_key, password) }
      catch (_unusableKey) { return failure('protocol') }
      body = { username, password_encrypted: encrypted, encryption_key_id: data.kid }
    } else body = { username, password }
    // The site spends the slider proof on this request whatever it answers.
    this.login = undefined
    this.dropProof()
    let response: BobResponse
    try { response = await this.send('POST', '/api/user/login', { jar, body }) }
    catch (error) {
      if (error instanceof BobTransportError && error.sent && jar.get(REFRESH_COOKIE) !== undefined) return this.recover(jar, login)
      return failure('network')
    }
    if (!succeeded(response)) return failureOf(response)
    const data: unknown = isRecord(response.body) ? response.body.data : undefined
    if (isRecord(data) && data.require_2fa === true) {
      const expiresAt = milliseconds(data.expires_at)
      if (typeof data.flow_token !== 'string' || data.flow_token === '' || expiresAt === undefined) return failure('protocol')
      this.twoFactor = { login, flowToken: data.flow_token, expiresAt, jar }
      return { status: 'two-factor', expiresAt }
    }
    return this.commit(response.body, jar, login)
  }

  private async twoFactorSignIn(flow: TwoFactorStep, code: string): Promise<BobSignInResult> {
    let response: BobResponse
    try {
      response = await this.send('POST', '/api/user/login/2fa', { jar: flow.jar, body: { flow_token: flow.flowToken, code } })
    } catch (error) {
      // The site may have consumed the step. A session cookie that did arrive recovers the login; nothing is resent.
      this.twoFactor = undefined
      if (error instanceof BobTransportError && error.sent && flow.jar.get(REFRESH_COOKIE) !== undefined) {
        return this.recover(flow.jar, flow.login)
      }
      return failure('network')
    }
    if (!succeeded(response)) return failureOf(response)
    this.twoFactor = undefined
    return this.commit(response.body, flow.jar, flow.login)
  }

  /** Complete a sign-in whose answer was lost after its session cookie arrived, by renewing with that cookie once. */
  private async recover(jar: CookieJar, login: TypedLogin): Promise<BobSignInResult> {
    let response: BobResponse
    try { response = await this.send('POST', '/api/user/auth/refresh', { jar, headers: { origin: this.origin }, timeout: this.refreshTimeout }) }
    catch (_transport) { return failure('network') }
    if (!succeeded(response)) return failure('network')
    return this.commit(response.body, jar, login)
  }

  /** Store a complete login, then prepare the account's models before the sign-in reports success. */
  private async commit(body: unknown, jar: CookieJar, login: TypedLogin): Promise<BobSignInResult> {
    const grant = loginGrant(body, Date.now())
    const cookie = jar.get(REFRESH_COOKIE)
    // Without the session cookie the login could not be renewed or restored after a restart.
    if (grant === undefined || cookie === undefined) return failure('protocol')
    const previous = await this.readSession()
    if (previous !== undefined) {
      // Another account's key and models must not outlive its session on this machine.
      this.generation++
      await this.clearLocal()
      this.keyLog.info('signed out: the session of user #%d is replaced by a new sign-in of user #%d', previous.userId, grant.userId)
      this.publishSignedOut()
    }
    this.generation++
    const generation = this.generation
    const session: StoredSession = {
      version: 1, issuer: this.origin, userId: grant.userId, username: grant.username, displayName: grant.displayName,
      sid: grant.sid, refresh: { value: cookie.value, path: cookie.path, ...cookie.expiresAt === undefined ? {} : { expiresAt: cookie.expiresAt } },
      sessionExpiresAt: grant.sessionExpiresAt,
    }
    try { await this.ctx.credentials.modifyRecord(SESSION, () => Promise.resolve({ kind: 'grant', payload: session })) }
    catch (_storage) { return failure('storage') }
    this.access = { token: grant.accessToken, expiresAt: grant.accessExpiresAt, userId: grant.userId }
    this.sessionOpen = true
    this.unrenewedSince = undefined
    this.keyLog.info('signed in: user #%d, the session ends %s', grant.userId, localTimestamp(new Date(grant.sessionExpiresAt)))
    await this.storeLoginName(() => login.remember ? login.username : null)
    this.attempt = { id: brandString<SignInAttemptId>(randomUUID()), phase: 'committing' }
    this.modelAccess = { status: 'preparing' }
    this.changed('credentials-changed')
    await this.prepareModelAccess(false)
    if (this.generation !== generation) return failure('expired')
    this.attempt = { id: this.attempt.id, phase: 'succeeded' }
    const held = this.expiryHold.signedIn(grant.userId)
    if (held !== 'none') this.log.info('sign-in: %s the steps held since the session expired', held === 'resumed' ? 'continuing' : 'refusing')
    this.changed('snapshot')
    return { status: 'signed-in' }
  }

  /** The name a login-name record keeps for this site: null when the person declined, undefined without such a record. */
  private loginName(record: CredentialRecord | undefined): string | null | undefined {
    const parsed = record?.kind === 'grant' ? storedLoginName.safeParse(record.payload) : undefined
    return parsed?.success === true && parsed.data.issuer === this.origin ? parsed.data.username : undefined
  }

  /**
   * Replace the kept account name. A failure is logged and leaves the sign-in state as it is: the name only saves typing.
   * @param next - the new name, null to keep none, or undefined to leave the record unchanged.
   */
  private async storeLoginName(next: (current: string | null | undefined) => string | null | undefined): Promise<void> {
    try {
      await this.ctx.credentials.modifyRecord(LOGIN_NAME, (current) => {
        const username = next(this.loginName(current))
        return Promise.resolve(username === undefined ? undefined : { kind: 'grant', payload: { version: 1, issuer: this.origin, username } })
      })
    } catch (error) {
      this.log.warn('sign-in: the account name for the next sign-in was not stored (%s)', error instanceof Error ? error.name : typeof error)
    }
  }

  /** Read the site's sign-in settings for one attempt; they are not reused across attempts. */
  private async loginSettings(): Promise<{ passwordLogin: boolean; captcha: 'none' | 'slide' | 'unsupported'; encryption: boolean } | BobFailure> {
    let response: BobResponse
    try { response = await this.send('GET', '/api/status', {}) }
    catch (_transport) { return failure('network') }
    if (!succeeded(response)) return failureOf(response)
    const data: unknown = isRecord(response.body) ? response.body.data : undefined
    if (!isRecord(data)) return failure('protocol')
    this.rememberDisplaySettings(data)
    const captcha = data.captcha_enabled === true
      ? (data.captcha_type === 'slide' ? 'slide' : 'unsupported')
      // A site without the captcha switch may still require the browser-only check.
      : data.turnstile_check === true ? 'unsupported' : 'none'
    return {
      passwordLogin: data.password_login_enabled !== false, captcha,
      encryption: data.password_login_encryption_enabled === true,
    }
  }

  /** Tell the site to end the session. @returns the HTTP status of its answer, or undefined without one. */
  private async remoteSignOut(stored: StoredSession, token: string | undefined): Promise<number | undefined> {
    const jar = new CookieJar()
    jar.set(REFRESH_COOKIE, stored.refresh)
    try {
      const response = await this.send('POST', '/api/user/auth/logout', {
        jar, headers: { origin: this.origin, 'x-auth-session': stored.sid }, timeout: LOGOUT_TIMEOUT_MS,
        ...token === undefined ? {} : { bearer: token },
      })
      return response.status
    } catch (_unreachable) {
      // Offline sign-out still removes the local credentials; the site's session then ends by its own expiry.
      return undefined
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Session

  private async readSession(): Promise<StoredSession | undefined> {
    const record = await this.ctx.credentials.readRecord(SESSION)
    if (record === undefined) {
      if (this.sessionOpen) {
        this.sessionOpen = false
        this.keyLog.warn('signed out: the credential store no longer has the session, and this service did not remove it')
      }
      return undefined
    }
    const parsed = record.kind === 'grant' ? storedSession.safeParse(record.payload) : undefined
    if (parsed?.success !== true) {
      // A record this version cannot read is no session; removing it returns the app to the sign-in page.
      this.sessionOpen = false
      this.keyLog.warn('signed out: the stored session could not be read and was removed')
      await this.ctx.credentials.deleteRecord(SESSION)
      return undefined
    }
    return parsed.data
  }

  /** Replace the stored session only while it still belongs to the same login. */
  private async writeSession(sid: string, next: (current: StoredSession) => StoredSession): Promise<StoredSession | undefined> {
    let written: StoredSession | undefined
    await this.ctx.credentials.modifyRecord(SESSION, (current) => {
      const parsed = current?.kind === 'grant' ? storedSession.safeParse(current.payload) : undefined
      if (parsed?.success !== true || parsed.data.sid !== sid) return Promise.resolve(undefined)
      written = next(parsed.data)
      return Promise.resolve({ kind: 'grant', payload: written })
    })
    return written
  }

  /** A login token good for at least a minute, renewing the session when needed. */
  private async ensureAccess(): Promise<Access | AccessMiss> {
    const access = this.access
    if (access !== undefined && access.expiresAt - Date.now() > ACCESS_MARGIN_MS) return access
    return this.refresh()
  }

  /** Renew the session; concurrent callers share one renewal, because each one rotates the session cookie. */
  private refresh(): Promise<Access | AccessMiss> {
    this.refreshing ??= this.runRefresh().finally(() => { this.refreshing = undefined })
    return this.refreshing
  }

  /**
   * Renew the session with the stored cookie. Only the site's refusal ends the session. A renewal without an answer
   * may have rotated the cookie on the site; the site answers a replay of the retired cookie within 30 seconds with
   * the same renewal, so that renewal is sent once more at once. A cookie retired longer ago is refused by the site,
   * which ends the session just as a local sign-out would; until the site answers, the session is kept.
   * @returns the renewed login token, `signed-out` when the site refused the session, or `unavailable`.
   */
  private async runRefresh(): Promise<Access | AccessMiss> {
    const generation = this.generation
    const session = await this.readSession()
    if (session === undefined) return 'signed-out'
    if (session.sessionExpiresAt <= Date.now()) {
      await this.expire(generation, session.userId, `it reached its end at ${localTimestamp(new Date(session.sessionExpiresAt))}`)
      return 'signed-out'
    }
    let sid: string | undefined = session.sid
    let repeated = false
    // One send, one without the session header after a mismatch, and one repeat of a send without an answer.
    for (let round = 0; round < 3; round++) {
      const jar = new CookieJar()
      jar.set(REFRESH_COOKIE, session.refresh)
      let response: BobResponse
      try {
        response = await this.send('POST', '/api/user/auth/refresh', {
          jar, timeout: this.refreshTimeout,
          headers: { origin: this.origin, ...sid === undefined ? {} : { 'x-auth-session': sid } },
        })
      } catch (error) {
        if (error instanceof BobTransportError && error.sent && !repeated && !this.closed) {
          repeated = true
          continue
        }
        this.noteUnrenewed(session.userId, 'the site gave no answer')
        return 'unavailable'
      }
      if (this.generation !== generation) return 'signed-out'
      if (succeeded(response)) {
        const grant = loginGrant(response.body, Date.now())
        const cookie = jar.get(REFRESH_COOKIE)
        if (grant === undefined || cookie === undefined || cookie.value === session.refresh.value) {
          this.noteUnrenewed(session.userId, 'the answer carried no usable login token or session cookie')
          return 'unavailable'
        }
        // A renewal that names another account must not take over this one's key and models.
        if (grant.userId !== session.userId) {
          await this.expire(generation, session.userId, `the site renewed it for user #${String(grant.userId)}`)
          return 'signed-out'
        }
        const written = await this.writeSession(session.sid, current => ({
          ...current, sid: grant.sid, sessionExpiresAt: grant.sessionExpiresAt,
          refresh: { value: cookie.value, path: cookie.path, ...cookie.expiresAt === undefined ? {} : { expiresAt: cookie.expiresAt } },
        }))
        if (written === undefined || this.generation !== generation) {
          this.log.warn('session: the stored session changed while it was renewed; the renewal is discarded')
          return 'signed-out'
        }
        this.access = { token: grant.accessToken, expiresAt: grant.accessExpiresAt, userId: grant.userId }
        if (this.unrenewedSince !== undefined) {
          this.keyLog.info('session renewed: user #%d, after failed renewals since %s', grant.userId, localTimestamp(new Date(this.unrenewedSince)))
          this.unrenewedSince = undefined
        }
        this.log.info('session: renewed, login token valid for %d s', Math.round((grant.accessExpiresAt - Date.now()) / 1000))
        return this.access
      }
      const code = codeOf(response)
      if (response.status === 409 && code === 'AUTH_SESSION_MISMATCH' && sid !== undefined) {
        sid = undefined
        continue
      }
      if (response.status === 401 || code === 'AUTH_UNAUTHORIZED' || code === 'AUTH_SESSION_REVOKED') {
        await this.expire(generation, session.userId, `the site refused to renew it with ${answerText(response)}`)
        return 'signed-out'
      }
      // A server error may follow a renewal the site already made; the repeat collects it.
      if (response.status >= 500 && !repeated && !this.closed) {
        this.log.warn('session: renewal failed with HTTP %d %s; sending it once more', response.status, code)
        repeated = true
        continue
      }
      this.noteUnrenewed(session.userId, `the site answered ${answerText(response)}`)
      return 'unavailable'
    }
    return 'unavailable'
  }

  /**
   * Remove the session the site no longer accepts and tell every listener. Running tasks are not ended: their next
   * Bob-routed step waits until the same account signs in again.
   * @param generation - the account generation the caller read the session under.
   * @param userId - the expired session's user.
   * @param reason - why the session ended, for the key-event log.
   */
  private async expire(generation: number, userId: number, reason: string): Promise<void> {
    if (this.generation !== generation || this.closed) return
    this.generation++
    const unrenewed = this.unrenewedSince === undefined ? '' : `; renewals had failed since ${localTimestamp(new Date(this.unrenewedSince))}`
    await this.clearLocal()
    this.keyLog.warn('signed out: the session of user #%d ended without a sign-out: %s%s; tasks wait for sign-in', userId, reason, unrenewed)
    this.expiryHold.start(userId)
    this.ctx.emit('deepseek-account/session-expired')
    this.ctx.emit('deepseek-account/signed-out')
    this.changed('snapshot')
  }

  /** Record a renewal that failed and left the session in place; of failures in a row only the first is a key event. */
  private noteUnrenewed(userId: number, reason: string): void {
    // Stopping the service aborts a renewal in progress, which says nothing about the session.
    if (this.closed) return
    const log = this.unrenewedSince === undefined ? this.keyLog : this.log
    this.unrenewedSince ??= Date.now()
    log.warn('session not renewed: %s; user #%d stays signed in and the renewal is sent again later', reason, userId)
  }

  /** Renew a session that is about to lapse; an expired one is removed and its tasks wait for sign-in. */
  private async checkSession(): Promise<void> {
    if (this.closed || this.signingIn || await this.readSession() === undefined) return
    await this.ensureAccess()
  }

  /** Remove this machine's session cookie and model key; the key binding and the account name stay for the next sign-in. */
  private async clearLocal(): Promise<void> {
    this.sessionOpen = false
    this.unrenewedSince = undefined
    this.access = undefined
    this.attempt = undefined
    this.login = undefined
    this.dropProof()
    this.twoFactor = undefined
    this.listed = []
    this.catalog = EMPTY_CATALOG
    this.prices = new Map()
    this.pricing = undefined
    this.keyCheck = undefined
    this.modelAccess = { status: 'signed-out' }
    if (this.retry !== undefined) clearTimeout(this.retry.timer)
    this.retry = undefined
    this.applyRoutes()
    await this.ctx.credentials.deleteRecord(SESSION)
    await this.ctx.credentials.unset(this.keyRef)
  }

  /** Announce a completed sign-out, then end the running tasks that used the account's models and refuse held steps. */
  private publishSignedOut(): void {
    try { this.ctx.emit('deepseek-account/signed-out') }
    finally {
      this.expiryHold.refuse()
      for (const agent of this.accountAgents()) agent.cancel({ kind: 'hook', reason: 'deepseek-account/signed-out' }, { keepInbox: true })
    }
  }

  /** Running Agents whose latest request used one of the account's model routes. */
  private accountAgents(): ReturnType<NonNullable<ReturnType<Context['get']> & Context['agents']>['list']> {
    return (this.ctx.get('agents')?.list() ?? []).filter((agent) => {
      const provider = agent.session.requestContext()?.provider
      return agent.status === 'running' && provider !== undefined && BOB_PROVIDERS.has(provider)
    })
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Site requests

  /** Begin computing the proof of a newly shown puzzle; it is ready by the time the person has dragged the slider. */
  private startProof(captchaId: string, salt: string, bits: number): void {
    const controller = new AbortController()
    const signal = AbortSignal.any([this.lifetime.signal, controller.signal])
    const nonce = proofOfWork(captchaId, salt, bits, signal)
    nonce.catch((_dropped: unknown) => {
      // verifyCaptcha reports a dropped proof; a puzzle nobody answers has no other reader.
    })
    this.proof = { captchaId, salt, bits, controller, signal, nonce }
  }

  /** Stop computing the proof of a puzzle that will not be answered. */
  private dropProof(): void {
    this.proof?.controller.abort()
    this.proof = undefined
  }

  private send(method: 'GET' | 'POST' | 'PATCH' | 'PUT', path: string, options: {
    jar?: CookieJar; bearer?: string; body?: unknown; headers?: Record<string, string>; timeout?: number; signal?: AbortSignal
    maxBytes?: number
    /** Origin of a model API request; others go to the site. */
    origin?: string
  }): Promise<BobResponse> {
    const { timeout, signal, origin, ...rest } = options
    const started = Date.now()
    // Query values may name a key; the log keeps the path only.
    const route = path.split('?', 1)[0] as string
    return bobRequest(origin ?? this.origin, method, path, {
      ...rest, userAgent: this.userAgent,
      signal: AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(timeout ?? this.requestTimeout), ...signal === undefined ? [] : [signal]]),
    }).then((response) => {
      this.log.debug('%s %s -> HTTP %d in %d ms', method, route, response.status, Date.now() - started)
      return response
    }, (error: unknown) => {
      this.log.warn('%s %s got no answer after %d ms (%s)', method, route, Date.now() - started,
        error instanceof BobTransportError && !error.sent ? 'the site was not reached' : 'the response was lost')
      throw error
    })
  }

  /**
   * One management request under the login token. A request that only reads is repeated once after renewal when
   * the site reports the token expired; one that creates is never repeated.
   */
  private async authed(method: 'GET' | 'POST' | 'PATCH' | 'PUT', path: string,
    options: { body?: unknown; repeatable: boolean; signal?: AbortSignal; maxBytes?: number }): Promise<BobResponse | AccessMiss> {
    for (let round = 0; ; round++) {
      const access = await this.ensureAccess()
      if (typeof access === 'string') return access
      const response = await this.send(method, path, {
        bearer: access.token, ...options.body === undefined ? {} : { body: options.body },
        ...options.signal === undefined ? {} : { signal: options.signal },
        ...options.maxBytes === undefined ? {} : { maxBytes: options.maxBytes },
      })
      if (response.status !== 401 || round > 0 || !options.repeatable) return response
      this.log.info('session: the site refused the login token with %s; renewing the session', answerText(response))
      if (this.access === access) this.access = undefined
    }
  }

  /** The signed-in account as the site describes it; undefined when the site gave no usable answer. */
  private async self(): Promise<Record<string, unknown> | 'signed-out' | undefined> {
    let response: BobResponse | AccessMiss
    try { response = await this.authed('GET', '/api/user/self', { repeatable: true }) }
    catch (_transport) { return undefined }
    if (response === 'signed-out') return 'signed-out'
    if (response === 'unavailable' || !succeeded(response)) return undefined
    const data: unknown = isRecord(response.body) ? response.body.data : undefined
    return isRecord(data) ? data : undefined
  }

  private rememberDisplaySettings(data: Record<string, unknown>): void {
    this.rememberNodes(data.bob_work_api_nodes)
    const { quota_per_unit: perUnit, quota_display_type: display, usd_exchange_rate: rate } = data
    if (typeof perUnit !== 'number' || perUnit <= 0) return
    const yuan = display === 'CNY' && typeof rate === 'number' && rate > 0
    this.siteSettings = { at: Date.now(), quotaPerUnit: perUnit, currency: yuan ? 'CNY' : 'USD', rate: yuan ? rate : 1 }
  }

  /** Keep the nodes the site lists; when the chosen node is gone, model requests return to the site. */
  private rememberNodes(value: unknown): void {
    const before = this.modelOrigin()
    this.siteNodes = parseSiteNodes(value, this.origin, this.allowLoopbackHttp)
    if (this.modelOrigin() === before) return
    this.log.info('model access: the site changed its nodes; model requests go to %s', this.modelOrigin())
    this.applyRoutes()
  }

  /** Origin of model requests: the chosen node while the site lists it, otherwise the site. */
  private modelOrigin(): string {
    return this.siteNodes.find(node => node.id === this.chosenNode)?.origin ?? this.origin
  }

  private async readChosenNode(): Promise<void> {
    if (this.chosenNode !== undefined) return
    const record = await this.ctx.credentials.readRecord(NODE)
    const parsed = record?.kind === 'grant' ? storedNode.safeParse(record.payload) : undefined
    this.chosenNode ??= parsed?.success === true ? parsed.data.id : ''
  }

  private nodeList(): BobApiNodeList {
    const origin = this.modelOrigin()
    return {
      status: 'listed',
      nodes: [
        { id: '', name: '', origin: this.origin, selected: origin === this.origin },
        ...this.siteNodes.map(node => ({ ...node, selected: node.origin === origin })),
      ],
    }
  }

  private noteConnectionFailure(): void {
    const now = Date.now()
    this.connectionFailures = [...this.connectionFailures.filter(at => now - at < CONNECTION_TROUBLE_WINDOW_MS), now]
    if (this.connectionTrouble()) {
      this.log.warn('model access: %d model requests failed to connect to %s within %d minutes', this.connectionFailures.length,
        this.modelOrigin(), CONNECTION_TROUBLE_WINDOW_MS / 60_000)
      this.changed('snapshot')
    }
  }

  /** Whether recent model requests failed to connect often enough to suggest another node the site lists. */
  private connectionTrouble(): boolean {
    const now = Date.now()
    return this.siteNodes.length > 0
      && this.connectionFailures.filter(at => now - at < CONNECTION_TROUBLE_WINDOW_MS).length >= CONNECTION_TROUBLE_FAILURES
  }

  private async displaySettings(): Promise<BobAccount['siteSettings']> {
    if (this.siteSettings !== undefined && Date.now() - this.siteSettings.at < SITE_SETTINGS_MAX_AGE_MS) return this.siteSettings
    let response: BobResponse
    try {
      response = await this.send('GET', '/api/status', {})
    } catch (_transport) {
      // The last settings, when any, still format the balance.
      return this.siteSettings
    }
    const data: unknown = isRecord(response.body) ? response.body.data : undefined
    if (succeeded(response) && isRecord(data)) this.rememberDisplaySettings(data)
    return this.siteSettings
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Model key

  private bindingKey(userId: number): string {
    return `${this.origin}|${String(userId)}`
  }

  private async readKeys(): Promise<Record<string, KeyBinding>> {
    const record = await this.ctx.credentials.readRecord(KEYS)
    const parsed = record?.kind === 'grant' ? storedKeys.safeParse(record.payload) : undefined
    return parsed?.success === true ? parsed.data.keys : {}
  }

  private async writeBinding(userId: number, next: (current: KeyBinding | undefined) => KeyBinding): Promise<KeyBinding> {
    const key = this.bindingKey(userId)
    let written: KeyBinding | undefined
    await this.ctx.credentials.modifyRecord(KEYS, (current) => {
      const parsed = current?.kind === 'grant' ? storedKeys.safeParse(current.payload) : undefined
      const keys = parsed?.success === true ? parsed.data.keys : {}
      written = next(keys[key])
      return Promise.resolve({ kind: 'grant', payload: { version: 1, keys: { ...keys, [key]: written } } })
    })
    return written as KeyBinding
  }

  /** The name of this installation's key: prefix, platform, and an id generated once and kept. */
  private async keyName(): Promise<string> {
    const record = await this.ctx.credentials.modifyRecord(DEVICE, (current) => {
      const parsed = current?.kind === 'grant' ? storedDevice.safeParse(current.payload) : undefined
      return Promise.resolve(parsed?.success === true ? undefined : { kind: 'grant', payload: { installId: randomBytes(16).toString('hex') } })
    })
    const { installId } = storedDevice.parse(record?.kind === 'grant' ? record.payload : undefined)
    const platform = process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'mac' : 'linux'
    return `${this.keyNamePrefix}-${platform}-${installId}`
  }

  /** Check the key and list the models; concurrent callers share one run. */
  private prepareModelAccess(rebind: boolean): Promise<void> {
    // A preparation reads what a check reads and more, so a check that is still running changes nothing any more.
    this.keyCheck = undefined
    this.preparing ??= this.runPrepare(rebind)
      .catch((error: unknown) => {
        // Nothing here may carry a credential: only the failure class is reported.
        console.error('[bob-account] model access failed', { error: error instanceof Error ? error.name : typeof error })
        this.log.error('model access: preparation failed (%s)', error instanceof Error ? error.name : typeof error)
        this.settle(this.generation, error instanceof BobTransportError ? 'network' : 'storage')
      })
      .finally(() => { this.preparing = undefined })
    return this.preparing
  }

  /** Record why models are unavailable and, for an unreachable site, try again later. */
  private settle(generation: number, reason: BobModelAccessReason, message = '', keyName?: string): void {
    if (this.generation !== generation || this.modelAccess.status === 'signed-out') return
    const keyId = this.modelAccess.keyId
    this.modelAccess = { status: 'needs-attention', reason, message, ...keyName === undefined ? {} : { keyName }, ...keyId === undefined ? {} : { keyId } }
    this.log.warn('model access: needs attention: %s%s', reason, message === '' ? '' : ` (${message})`)
    if (reason !== 'network' || this.closed) return
    const delay = this.retry === undefined ? RETRY_DELAY_MS : Math.min(this.retry.delay * 2, RETRY_DELAY_MAX_MS)
    if (this.retry !== undefined) clearTimeout(this.retry.timer)
    const timer = setTimeout(() => { void this.prepareModelAccess(false) }, delay)
    timer.unref()
    this.retry = { timer, delay }
  }

  /** Withdraw the routes and this machine's copy of a key that must not serve requests. */
  private withdrawKey(): void {
    this.listed = []
    this.catalog = EMPTY_CATALOG
    this.prices = new Map()
    this.applyRoutes()
    void this.ctx.credentials.unset(this.keyRef).catch(() => undefined)
  }

  /** Record the group of the key in use. Prices belong to a group, so another group's are dropped. */
  private useKeyGroup(group: string): void {
    if (group === this.servingKeyGroup) return
    this.servingKeyGroup = group
    this.prices = new Map()
  }

  /** Serve the models a key listed and report model access as ready. */
  private offerModels(key: { readonly id: number; readonly name: string | undefined; readonly group: string },
    listed: readonly BobListedModel[], catalog: BobCatalog): void {
    this.listed = listed
    this.catalog = catalog
    this.useKeyGroup(key.group)
    if (this.retry !== undefined) clearTimeout(this.retry.timer)
    this.retry = undefined
    this.modelAccess = { status: 'ready', keyId: key.id, ...key.name === undefined ? {} : { keyName: key.name } }
    this.applyRoutes()
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Failed requests

  /** Prepare model access again after a request succeeded although the last check found its key or group unusable. */
  private noteServed(): void {
    const { reason } = this.modelAccess
    if (reason === 'group-unavailable' || reason === 'key-unusable') void this.prepareModelAccess(false)
  }

  /**
   * Read the key, its group and its models after a failed request, or join the reading in progress. It only reads: the
   * site's key, the chosen key and the default model stay as they are.
   * @param reuse - how long in milliseconds a finished reading answers for.
   */
  private checkKey(reuse: number): Promise<KeyCheck> {
    const last = this.keyCheck
    if (last !== undefined && (!last.finished || Date.now() - last.at < reuse)) return last.result
    const result: Promise<KeyCheck> = this.readKeyCheck(() => this.keyCheck?.result === result && !this.closed)
      .catch((error: unknown) => {
        // Nothing here may carry a credential: only the failure class is reported.
        this.log.error('model access: the check after a failed request failed (%s)', error instanceof Error ? error.name : typeof error)
        return { evidence: {}, prices: undefined }
      })
    const reading = { at: Date.now(), result, finished: false }
    this.keyCheck = reading
    void result.then(() => { reading.finished = true })
    return result
  }

  /** Wait for a check as long as a failed request may; undefined when it took longer or the turn was cancelled. */
  private awaitCheck(checking: Promise<KeyCheck>, signal: AbortSignal): Promise<KeyCheck | undefined> {
    return settledBefore(checking, AbortSignal.any([signal, AbortSignal.timeout(this.failureCheckTimeout)]))
  }

  /**
   * Read what the site reports about the key now, and serve or flag it accordingly.
   * @param current - whether no newer check and no preparation replaced this one.
   */
  private async readKeyCheck(current: () => boolean): Promise<KeyCheck> {
    await this.preparing
    const { keyId, keyName } = this.modelAccess
    const secret = await this.ctx.credentials.resolve(this.keyRef)
    if (keyId === undefined || secret === undefined || !current()) return { evidence: {}, prices: undefined }
    const signal = AbortSignal.timeout(this.failureCheckTimeout)
    /** The value of one read; undefined when the site did not answer it. */
    const answered = <T>(read: Promise<T>): Promise<T | undefined> => read.catch((error: unknown) => {
      if (error instanceof BobTransportError) return undefined
      throw error
    })
    const account = async (path: string): Promise<unknown> => {
      const response = await answered(this.authed('GET', path, { repeatable: true, signal }))
      return response === undefined || typeof response === 'string' || !succeeded(response) ? undefined : response.body
    }
    const [record, groups, listing, prices] = await Promise.all([
      account(`/api/token/${String(keyId)}`),
      account('/api/user/self/groups'),
      answered(this.send('GET', '/v1/models', { origin: this.modelOrigin(), bearer: secret.value, signal })),
      answered(this.readPrices(signal)),
    ])
    const data: unknown = isRecord(record) ? record.data : undefined
    let key: { readonly usable: boolean; readonly group: string } | undefined
    if (isRecord(data)) key = { usable: keyUsable(data, Date.now()), group: typeof data.group === 'string' ? data.group : '' }
    const listed = listing === undefined || listing.status < 200 || listing.status >= 300 ? undefined : parseListedModels(listing.body)
    let models: KeyEvidence['models']
    if (listing?.status === 401) models = 'key-refused'
    else if (listing?.status === 403) models = 'group-refused'
    else if (listed !== undefined) models = new Set(listed.map(model => model.id))
    const check: KeyCheck = { prices, evidence: { key, groups: parseGroupNames(groups), models } }
    if (!current()) return check
    const before = JSON.stringify([this.modelAccess, this.listed, this.servingKeyGroup])
    if (key !== undefined) this.useKeyGroup(key.group)
    const offered = judgeKey(check.evidence)
    if (offered === 'key') this.settle(this.generation, 'key-unusable', '', keyName)
    else if (offered === 'group-unavailable') this.settle(this.generation, 'group-unavailable', '', keyName)
    else if (listed !== undefined && key !== undefined) {
      await this.serveCheckedKey({ id: keyId, name: keyName, group: key.group }, listed, prices, current)
    }
    if (JSON.stringify([this.modelAccess, this.listed, this.servingKeyGroup]) !== before) this.changed('snapshot')
    return check
  }

  /** Serve the models a check found a usable key to offer. */
  private async serveCheckedKey(key: { readonly id: number; readonly name: string | undefined; readonly group: string },
    listed: readonly BobListedModel[], prices: SitePrices | undefined, current: () => boolean): Promise<void> {
    const stored = await this.readSession()
    if (stored === undefined || !current()) return
    const catalog = catalogOf(listed)
    if (BOB_ROUTE_KINDS.every(kind => catalog[kind].length === 0)) {
      this.settle(this.generation, 'no-models', '', key.name)
      return
    }
    // Selectors read the models again whenever the routes change, so an unchanged listing leaves them alone.
    if (this.modelAccess.status !== 'ready' || JSON.stringify(listed) !== JSON.stringify(this.listed)) this.offerModels(key, listed, catalog)
    const fresh = listed.map(model => ({ ...model, endpoints: [...model.endpoints] }))
    await this.writeBinding(stored.userId, (existing = { name: key.name ?? '' }) => existing.tokenId === key.id ? { ...existing, models: fresh } : existing)
    if (prices === undefined || !current()) return
    this.pricing = { at: Date.now(), ...prices }
    void this.refreshPrices(current)
  }

  /**
   * The failure a request ends with once a check found its cause.
   * @param check - the reading after the failure; undefined when it was not finished in time.
   * @param model - the requested model.
   * @param observed - the request's own failure.
   * @returns the failure naming the group, or undefined when the observed one stays as it is.
   */
  private causeOf(check: KeyCheck | undefined, model: string, observed: LlmFailure): LlmError | undefined {
    if (check === undefined) return undefined
    const cause = judgeFailure(check.evidence, model)
    this.log.warn('model access: a request for %s failed with %s (HTTP %s): %s', model, observed.code, String(observed.status), cause)
    if (cause === 'key' || cause === 'unknown') return undefined
    const name = check.evidence.key?.group ?? this.servingKeyGroup
    if (cause === 'group-failing') {
      const chosen = check.prices?.groupOf(model, name)
      const modelGroup = { name, ...chosen === undefined || chosen === '' || chosen === name ? {} : { chosen } }
      return LlmError.fromFailure({ ...observed, modelGroup })
    }
    const { status, requestId, traceId } = observed
    const facts = {
      modelGroup: { name }, ...status === undefined ? {} : { status },
      ...requestId === undefined ? {} : { requestId }, ...traceId === undefined ? {} : { traceId },
    }
    return cause === 'group-unavailable'
      ? new LlmError(GROUP_UNAVAILABLE_MESSAGE, 'MODEL_GROUP_UNAVAILABLE', facts)
      : new LlmError(MODEL_NOT_OFFERED_MESSAGE, 'MODEL_NOT_IN_GROUP', facts)
  }

  /**
   * Why a step of a Bob route cannot send its request. While the session is expired, the step first waits for the
   * account to sign in again.
   * @param session - the step's Session, for the log.
   * @param selection - the model the step selected.
   * @param signal - the turn's cancellation.
   * @returns the failure the step ends with, or undefined when the request can be sent.
   */
  private async stepFailure(session: Agent['id'], selection: Readonly<ModelSelection>, signal: AbortSignal): Promise<LlmFailure | undefined> {
    if (this.expiryHold.active) {
      this.log.info('session expired: holding the next step of session %s until the account signs in again', session)
      if (!await this.expiryHold.wait(signal)) return SIGN_IN_REQUIRED
    }
    // The provider's route is gone because the account signed out or its key is unusable (quota exhausted,
    // disabled, or refused). Name that reason instead of letting the dispatch raise the internal NO_ADAPTER
    // ("no adapter registered for provider ...").
    const outage = routeOutage(selection.provider, this.catalog, this.modelAccess)
    if (outage === undefined) return await this.offerFailure(selection.provider, selection.model, signal)
    this.log.warn('model route unavailable for session %s: %s', session, outage.code)
    return outage.code === 'MODEL_GROUP_UNAVAILABLE' ? { ...outage, modelGroup: { name: this.servingKeyGroup } } : outage
  }

  /**
   * Why the key cannot run a step's model, when it does not offer the model. The listing is read again first, so a
   * model the site offers again runs at once.
   * @param provider - the Bob provider the step selected.
   * @param model - the selected model.
   * @param signal - the turn's cancellation.
   * @returns the failure, or undefined when the request can be sent.
   */
  private async offerFailure(provider: string, model: string, signal: AbortSignal): Promise<LlmFailure | undefined> {
    const offered = (): boolean => BOB_ROUTE_KINDS
      .some(kind => BOB_ROUTES[kind].provider === provider && this.catalog[kind].includes(model))
    const access = this.modelAccess
    // An unavailable group keeps the earlier listing, so a model outside it is still the group's failure.
    const listed = access.status === 'ready' || (access.status === 'needs-attention' && access.reason === 'group-unavailable')
    if (!listed || offered()) return undefined
    const check = await this.awaitCheck(this.checkKey(0), signal)
    if (offered() || signal.aborted) return undefined
    const cause = check === undefined ? 'unknown' : judgeFailure(check.evidence, model)
    // The key still offers the model through another route; the dispatch reports the outdated selection.
    if (cause === 'group-failing') return undefined
    this.log.warn('model access: the step of a turn selected %s/%s, which the key does not offer: %s', provider, model, cause)
    const modelGroup = { name: check?.evidence.key?.group ?? this.servingKeyGroup }
    return cause === 'group-unavailable'
      ? { message: GROUP_UNAVAILABLE_MESSAGE, code: 'MODEL_GROUP_UNAVAILABLE', modelGroup }
      : { message: MODEL_NOT_OFFERED_MESSAGE, code: 'MODEL_NOT_IN_GROUP', modelGroup }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Preparation

  private async runPrepare(rebind: boolean): Promise<void> {
    const generation = this.generation
    const current = (): boolean => this.generation === generation && !this.closed
    const stored = await this.readSession()
    if (stored === undefined) {
      this.modelAccess = { status: 'signed-out' }
      return
    }
    if (this.modelAccess.status !== 'ready') this.modelAccess = { ...this.modelAccess, status: 'preparing' }
    // The nodes and the chosen one decide where the key and the model requests go.
    await this.displaySettings()
    await this.readChosenNode()
    const installed = await this.keyName()
    let binding = await this.writeBinding(stored.userId, existing => existing ?? { name: installed })
    // A binding to this installation's key keeps the name the key was created under.
    const own = binding.chosen === true || binding.adopted === true ? installed : binding.name
    let name = binding.name
    if (binding.tokenId !== undefined) this.modelAccess = { ...this.modelAccess, keyId: binding.tokenId }
    const stop = (reason: BobModelAccessReason, message = ''): void => {
      this.settle(generation, reason, message, name)
      // A key the site reports unusable must not keep serving requests from this machine's copy.
      if ((reason === 'key-unusable' || reason === 'key-duplicated') && this.generation === generation) this.withdrawKey()
    }
    const request = async (method: 'GET' | 'POST' | 'PATCH' | 'PUT', path: string, options: { body?: unknown; repeatable: boolean }): Promise<BobResponse | undefined> => {
      const response = await this.authed(method, path, options)
      if (response === 'signed-out') return undefined
      if (response === 'unavailable') {
        stop('network')
        return undefined
      }
      return response
    }
    /** The key records of a paged listing; undefined after a failure that was already recorded. */
    const pagedKeys = async (path: (page: number) => string): Promise<KeyRecord[] | undefined> => {
      const found: KeyRecord[] = []
      for (let page = 1; page <= KEY_PAGE_LIMIT; page++) {
        const response = await request('GET', path(page), { repeatable: true })
        if (response === undefined) return undefined
        if (!succeeded(response)) {
          stop(response.status === 429 ? 'network' : 'key-status-unknown', messageOf(response))
          return undefined
        }
        const data: unknown = isRecord(response.body) ? response.body.data : undefined
        const items: unknown[] = Array.isArray(data) ? data : isRecord(data) && Array.isArray(data.items) ? data.items : []
        for (const item of items) if (isRecord(item) && typeof item.id === 'number') found.push(item)
        const total = isRecord(data) && typeof data.total === 'number' ? data.total : items.length
        if (items.length === 0 || page * KEY_PAGE_SIZE >= total) break
      }
      return found
    }
    /** Keys carrying exactly this installation's name. */
    const namedKeys = async (): Promise<KeyRecord[] | undefined> =>
      (await pagedKeys(page => `/api/token/search?keyword=${encodeURIComponent(own)}&p=${String(page)}&size=${String(KEY_PAGE_SIZE)}`))
        ?.filter(item => item.name === own)

    const rule = (): DefaultKeyRule => ({ group: this.keyGroup, own, now: Date.now() })
    let token: KeyRecord | undefined
    let adopted: KeyRecord | undefined
    // Without the person's choice, a usable key the account already has in the group is used before this installation's own.
    if (binding.chosen !== true && this.keyGroup !== '') {
      if (binding.adopted === true && binding.tokenId !== undefined && !rebind) {
        const response = await request('GET', `/api/token/${String(binding.tokenId)}`, { repeatable: true })
        if (response === undefined) return
        if (response.status === 429) {
          stop('network', messageOf(response))
          return
        }
        const data: unknown = isRecord(response.body) ? response.body.data : undefined
        // An adopted key is kept while it is still a usable key of the group.
        if (succeeded(response) && isRecord(data) && defaultKey([data], rule()) !== undefined) token = data
      }
      if (token === undefined) {
        const listed = await pagedKeys(page => `/api/token/?p=${String(page)}&page_size=${String(KEY_PAGE_SIZE)}`)
        if (listed === undefined) return
        const preferred = defaultKey(listed, rule())
        // This installation's own key is bound below by its id or its name, which also detects a second key of that name.
        if (preferred !== undefined && preferred.name !== own) adopted = preferred
      }
    }
    if (adopted !== undefined) {
      const tokenId = adopted.id as number
      const sent = creationSent(binding)
      name = typeof adopted.name === 'string' ? adopted.name : ''
      // The previous key's model listing does not describe this key.
      binding = await this.writeBinding(stored.userId, () => ({ name, tokenId, adopted: true, ...sent ? { created: true } : {} }))
      if (!current()) return
      this.log.info('model access: using key "%s" (#%d), which the account already has in the "%s" group', name, tokenId, this.keyGroup)
      token = adopted
    } else if (token === undefined && binding.tokenId !== undefined && binding.adopted !== true && (!rebind || binding.chosen === true)) {
      // A key the person selected is always read by its id: a search by name could bind another key of the same name.
      const response = await request('GET', `/api/token/${String(binding.tokenId)}`, { repeatable: true })
      if (response === undefined) return
      const data: unknown = isRecord(response.body) ? response.body.data : undefined
      // The site answers a deleted key and a database error alike; the binding is kept either way.
      if (!succeeded(response) || !isRecord(data)) {
        stop(response.status === 429 ? 'network' : 'key-status-unknown', messageOf(response))
        return
      }
      token = data
    } else if (token === undefined) {
      name = own
      let found = await namedKeys()
      if (found === undefined) return
      if (found.length === 0) {
        // After the first creation request a missing key is the person's to resolve on the site; no second request.
        if (creationSent(binding)) {
          stop(binding.pendingCreate === true ? 'key-creation-pending' : 'key-status-unknown')
          return
        }
        binding = await this.writeBinding(stored.userId, () => ({ name, pendingCreate: true }))
        if (!current()) return
        this.log.info('model access: the account has no usable key in the "%s" group; creating "%s" in it', this.keyGroup, name)
        let created: BobResponse | undefined
        try {
          created = await request('POST', '/api/token/', {
            repeatable: false,
            body: {
              name, expired_time: -1, remain_quota: 0, unlimited_quota: true, model_limits_enabled: false, model_limits: '',
              allow_ips: '', group: this.keyGroup, auto_groups: [], cross_group_retry: false, fallback_groups: [],
            },
          })
        } catch (error) {
          if (error instanceof BobTransportError && !error.sent) {
            await this.writeBinding(stored.userId, ({ pendingCreate: _pending, ...rest }: KeyBinding = { name }) => rest)
            stop('network')
          } else stop('key-creation-pending')
          return
        }
        if (created === undefined) return
        found = await namedKeys()
        if (found === undefined) return
        if (found.length === 0) {
          stop(succeeded(created) ? 'key-creation-pending' : 'key-refused', messageOf(created))
          return
        }
      }
      if (found.length > 1) {
        stop('key-duplicated')
        return
      }
      token = found[0] as KeyRecord
      const tokenId = token.id as number
      binding = await this.writeBinding(stored.userId, existing => ({
        name, tokenId, ...existing?.tokenId === tokenId && existing.models !== undefined ? { models: existing.models } : {},
      }))
    }
    if (!current()) return
    if (!keyUsable(token, Date.now())) {
      stop('key-unusable')
      return
    }
    this.modelAccess = { ...this.modelAccess, keyId: binding.tokenId as number }
    // A key without a group serves only the account's own group, for which the site may list no model.
    // A group the person chose on the site is kept, and so is every setting of a key the person selected.
    if (binding.chosen !== true && this.keyGroup !== '' && token.group === '') {
      let moved = await request('PATCH', `/api/token/${String(binding.tokenId)}/group`, { repeatable: true, body: { group: this.keyGroup } })
      if (moved === undefined) return
      if (moved.status === 404 || moved.status === 405) {
        // A site without the group-only operation takes the whole key; the values just read are sent back unchanged.
        const update = groupUpdate(token, this.keyGroup)
        if (update === undefined) {
          stop('key-refused')
          return
        }
        moved = await request('PUT', '/api/token/', { repeatable: true, body: update })
        if (moved === undefined) return
      }
      if (!succeeded(moved)) {
        stop(moved.status === 429 ? 'network' : 'key-refused', messageOf(moved))
        return
      }
      this.log.info('model access: key "%s" (#%d) had no group; it now uses the "%s" group', name, binding.tokenId, this.keyGroup)
      if (!current()) return
    }
    const keyGroup = binding.chosen !== true && this.keyGroup !== '' && token.group === '' ? this.keyGroup : typeof token.group === 'string' ? token.group : ''
    const revealed = await request('POST', `/api/token/${String(binding.tokenId)}/key`, { repeatable: true })
    if (revealed === undefined) return
    const revealedData: unknown = isRecord(revealed.body) ? revealed.body.data : undefined
    const raw: unknown = isRecord(revealedData) ? revealedData.key : undefined
    if (!succeeded(revealed) || typeof raw !== 'string' || !/^[\x21-\x7e]+$/u.test(raw)) {
      stop(revealed.status === 429 ? 'network' : 'key-refused', messageOf(revealed))
      return
    }
    const key = raw.startsWith('sk-') ? raw : `sk-${raw}`
    if (!current()) return
    await this.ctx.credentials.set(this.keyRef, key)

    const models = await this.send('GET', '/v1/models', { origin: this.modelOrigin(), bearer: key })
    if (models.status === 401) {
      stop('key-unusable')
      return
    }
    if (models.status === 403) {
      // The site refuses a key whose group is gone as it refuses a key that may not be used; the group listing tells them apart.
      const response = await request('GET', '/api/user/self/groups', { repeatable: true })
      if (response === undefined || !current()) return
      const groups = parseGroupNames(response.body)
      // Only a site without the listing leaves the question open for good; any other answer may be better later.
      if (groups === undefined && response.status !== 404) {
        stop('network', messageOf(response))
        return
      }
      if (judgeKey({ key: { usable: true, group: keyGroup }, groups, models: 'group-refused' }) === 'group-unavailable') {
        this.useKeyGroup(keyGroup)
        stop('group-unavailable')
      } else stop('key-unusable')
      return
    }
    let listed = models.status >= 200 && models.status < 300 ? parseListedModels(models.body) : undefined
    if (!current()) return
    if (listed === undefined) {
      // The key is good; the last listing keeps serving until the site lists again.
      if (binding.models === undefined) {
        stop('network', messageOf(models))
        return
      }
      listed = binding.models
    } else {
      const fresh = listed.map(model => ({ ...model, endpoints: [...model.endpoints] }))
      await this.writeBinding(stored.userId, (existing = { name }) => ({ ...existing, models: fresh }))
    }
    const catalog = catalogOf(listed)
    if (BOB_ROUTE_KINDS.every(kind => catalog[kind].length === 0)) {
      // Model IDs are not secret; the first few show whether the list was empty or only held models no route serves.
      this.log.warn('model access: the site listed %d models for key "%s" (#%d) and no route serves any of them%s',
        listed.length, name, binding.tokenId,
        listed.length === 0 ? '' : `: ${listed.slice(0, LOGGED_MODEL_IDS).map(model => `${model.id} [${model.endpoints.join('|')}]`).join(', ')}`)
      stop('no-models')
      return
    }
    if (!current()) return
    this.offerModels({ id: binding.tokenId as number, name, group: keyGroup }, listed, catalog)
    this.log.info('model access: ready with key "%s" (#%d): %s; the site gave the context window of %d of %d listed models', name, binding.tokenId,
      BOB_ROUTE_KINDS.map(kind => `${BOB_ROUTES[kind].provider} ${String(catalog[kind].length)}`).join(', '),
      listed.filter(model => model.contextWindow !== undefined).length, listed.length)
    await this.chooseDefaultModel(catalog)
    await this.refreshPrices(current)
  }

  /**
   * Read the site's prices for the current key's models and serve them with the routes. The models stay offered
   * without prices when the site gives none.
   * @param current - whether the preparation that asked is still the latest.
   */
  private async refreshPrices(current: () => boolean): Promise<void> {
    let pricing = this.pricing
    if (pricing === undefined || Date.now() - pricing.at >= PRICING_MAX_AGE_MS) {
      let read: SitePrices | undefined
      try { read = await this.readPrices() }
      catch (error) {
        this.log.warn('model access: prices not read (%s)', String(error))
        return
      }
      if (read === undefined) return
      pricing = { at: Date.now(), ...read }
      if (current()) this.pricing = pricing
    }
    await this.keepInputLimits(pricing, current)
    const display = await this.displaySettings()
    if (display === undefined || !current()) return
    const prices = new Map<string, BobModelPrice>()
    for (const model of this.listed) {
      const price = pricing.price(model.id, this.servingKeyGroup, display)
      if (price !== undefined) prices.set(model.id, price)
    }
    if (JSON.stringify([...prices]) === JSON.stringify([...this.prices])) return
    this.prices = prices
    this.applyRoutes()
    this.log.info('model access: priced %d of %d listed models in %s', prices.size, this.listed.length, display.currency)
  }

  /** Serve the first-tier limits of the listed models and keep them for the next start. */
  private async keepInputLimits(pricing: SitePrices, current: () => boolean): Promise<void> {
    const limits = new Map<string, number | null>()
    for (const model of this.listed) {
      const read = pricing.inputLimit(model.id)
      // A model the site did not tell about this time keeps what it told before.
      const limit = read === undefined ? this.inputLimits.get(model.id) : read
      if (limit !== undefined) limits.set(model.id, limit)
    }
    const stored = await this.readSession()
    if (stored === undefined || !current() || JSON.stringify([...limits]) === JSON.stringify([...this.inputLimits])) return
    this.inputLimits = limits
    const { keyName: name = '' } = this.modelAccess
    await this.writeBinding(stored.userId, (existing = { name }) => ({ ...existing, inputLimits: Object.fromEntries(limits) }))
  }

  /** Longest input a conversation without long context may send to a model; undefined when no limit applies. */
  private inputLimitOf(model: string): number | undefined {
    if (!LIMITED_MODELS.test(model)) return undefined
    const read = this.inputLimits.get(model)
    return read === undefined ? knownInputLimit(model) : read ?? undefined
  }

  /** The offered models with an input limit, and their prices. */
  private modelTiers(): Record<string, BobModelTiers> {
    return Object.fromEntries(BOB_ROUTE_KINDS.flatMap(kind => this.catalog[kind]).flatMap((model): [string, BobModelTiers][] => {
      const inputLimit = this.inputLimitOf(model)
      if (inputLimit === undefined) return []
      const price = this.prices.get(model)
      return [[model, price === undefined ? { inputLimit } : { inputLimit, price }]]
    }))
  }

  /**
   * Read the site's prices: the account's model listing, or the model-square listing on a site that does not answer it.
   * The first leaves out how a model is billed in tiers, so the second is read beside it when any model is.
   * @param signal - cancellation of the reads.
   * @returns the prices and serving groups, or undefined when the site gave neither listing.
   */
  private async readPrices(signal?: AbortSignal): Promise<SitePrices | undefined> {
    const options = { repeatable: true, ...signal === undefined ? {} : { signal } }
    const listed = await this.authed('GET', '/api/user/self/models', options)
    const listing = typeof listed === 'string' || !succeeded(listed) ? undefined : parseModelListing(listed.body)
    if (listing !== undefined) {
      const tiered = needsPricing(listing) ? await this.readPricing(options) : undefined
      return {
        price: (model, keyGroup, display) => listedPriceOf(listing, model, keyGroup, display, tiered),
        groupOf: (model, keyGroup) => listedGroupOf(listing, model, keyGroup),
        inputLimit: model => listedInputLimit(listing, tiered, model),
      }
    }
    const value = await this.readPricing(options)
    if (value === undefined) return undefined
    // A key without a group is served in the account's own group.
    const self = this.servingKeyGroup === '' ? await this.self() : undefined
    const userGroup = isRecord(self) && typeof self.group === 'string' ? self.group : ''
    return {
      price: (model, keyGroup, display) => priceOf(value, model, keyGroup, userGroup, display),
      groupOf: (model, keyGroup) => pricedGroupOf(value, model, keyGroup, userGroup),
      inputLimit: model => pricedInputLimit(value, model),
    }
  }

  /** Read the model-square listing; undefined when the site did not give one. */
  private async readPricing(options: { readonly repeatable: boolean; readonly signal?: AbortSignal }): Promise<BobPricing | undefined> {
    const response = await this.authed('GET', '/api/pricing', options)
    const value = typeof response === 'string' || !succeeded(response) ? undefined : parsePricing(response.body)
    if (value === undefined) {
      this.log.warn('model access: the site gave no pricing listing%s', typeof response === 'string' ? '' : ` (HTTP ${String(response.status)})`)
    }
    return value
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Model routes

  /** Register, replace or withdraw each route so the mounted adapter serves exactly the current catalog. */
  private applyRoutes(): void {
    const routes = this.routes
    if (routes === undefined) return
    const limits = new Map(this.listed.map(model => [model.id, model]))
    for (const kind of BOB_ROUTE_KINDS) {
      const ids = this.catalog[kind]
      const handle = routes.handles.get(kind)
      if (ids.length === 0) {
        handle?.()
        routes.handles.delete(kind)
        continue
      }
      // A reasoning declaration the installed adapter refuses must not cost the whole route.
      for (const reasoning of [true, false]) {
        const profile = routeProfile(kind, ids, {
          origin: this.modelOrigin(), apiKeyEnv: this.keyRef, reasoning, limits, prices: this.prices,
        })
        try {
          if (handle === undefined) routes.handles.set(kind, routes.ctx.piAiProviders.register(BOB_ROUTES[kind].provider, profile))
          else {
            handle.replace(profile)
            // The route set is unchanged, so selectors learn of new prices or limits only from this event.
            routes.ctx.emit('llm/models-updated', BOB_ROUTES[kind].provider)
          }
          break
        } catch (error) {
          console.error('[bob-account] model route refused', { route: BOB_ROUTES[kind].provider, reasoning, error: String(error) })
        }
      }
    }
  }

  /** The default model of new conversations, as {@link getModelAccess} reports it. */
  private defaultModel(): { defaultModel: BobDefaultModel } | Record<never, never> {
    const defaults = this.ctx.get('agentDefaultModel')
    if (defaults === undefined) return {}
    const { provider, model } = defaults.currentSelection()
    return { defaultModel: { provider, model, pinned: defaults.isPinned() } }
  }

  /** Point new conversations at an offered model when the saved choice is not one; a pin on a model gone is dropped. */
  private async chooseDefaultModel(catalog: BobCatalog): Promise<void> {
    const defaults = this.ctx.get('agentDefaultModel')
    if (defaults === undefined) return
    const saved = defaults.currentSelection()
    const kind = BOB_ROUTE_KINDS.find(candidate => BOB_ROUTES[candidate].provider === saved.provider)
    if (kind !== undefined && catalog[kind].includes(saved.model)) return
    const preferred = preferredModel(catalog)
    if (preferred === undefined) return
    try {
      const pinned = defaults.isPinned()
      await defaults.saveSelection(preferred, 'unpin')
      this.log.info('model access: default model set to %s/%s%s', preferred.provider, preferred.model,
        pinned ? `; the pinned ${saved.provider}/${saved.model} is no longer offered` : '')
    } catch (error) {
      console.error('[bob-account] default model not saved', { error: String(error) })
      this.log.error('model access: default model not saved (%s)', String(error))
    }
  }

  private changed(kind: 'snapshot' | 'credentials-changed'): void {
    for (const listener of this.listeners) listener(kind)
  }
}

export default BobAccount
