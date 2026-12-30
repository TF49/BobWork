/**
 * Client-safe types of the Bob API account service. Passwords, cookies, login tokens and model keys never
 * appear in any of these values.
 *
 * @module @deepseek-ai/dsh-bob-account/types
 */
import type { SessionProjectionSummaryExcluded } from '@deepseek-ai/dsh-session-projection/types'

/** Safe classification of a failed account operation; the message beside it is the site's own text or a fixed one. */
export type BobErrorCode =
  /** The request did not reach the site, or its response was lost. */
  | 'network'
  /** The site answered HTTP 429. */
  | 'rate-limited'
  /** The site refused the request and said why (wrong password, wrong code, disabled account). */
  | 'rejected'
  /** The site answered with something this client cannot use. */
  | 'protocol'
  /** Local credential storage failed. */
  | 'storage'
  /** Another sign-in is still running. */
  | 'busy'
  /** The captcha proof or the two-step flow is no longer valid; start again. */
  | 'expired'
  /** The site's sign-in settings are ones this client cannot satisfy. */
  | 'unsupported'

/** A failed account operation. */
export interface BobFailure {
  readonly status: 'failed'
  readonly code: BobErrorCode
  /** Text safe to show: the site's message when it gave one, otherwise empty. */
  readonly message: string
  /** Seconds the site asked the client to wait, when it said. */
  readonly retryAfterSeconds?: number
}

/** What the site requires before a password sign-in. */
export interface BobLoginOptions {
  readonly status: 'ready'
  /** Whether the site accepts password sign-in at all. */
  readonly passwordLogin: boolean
  /** `slide`: the slider puzzle must be solved first. `unsupported`: a check this client cannot show. */
  readonly captcha: 'none' | 'slide' | 'unsupported'
  /** Site pages opened in the system browser. */
  readonly registerUrl: string
  readonly resetPasswordUrl: string
}

/** The account name the sign-in page starts with. A password is never kept. */
export interface BobRememberedLogin {
  /** Account name to fill in, as it was typed; null when none is kept. */
  readonly username: string | null
  /** Whether the sign-in page offers to keep the name of the next sign-in; false after the person declined. */
  readonly remember: boolean
}

/** One slider puzzle. Images are data URLs; coordinates are in the background image's own pixels. */
export interface BobCaptchaChallenge {
  readonly status: 'ready'
  readonly captchaId: string
  readonly masterImage: string
  readonly tileImage: string
  readonly masterWidth: number
  readonly masterHeight: number
  readonly tileWidth: number
  readonly tileHeight: number
  /** Top edge of the tile; submitted unchanged. */
  readonly tileY: number
  /** Unix milliseconds after which the site no longer accepts an answer. */
  readonly expiresAt: number
}

/**
 * One sample of the person's drag: `x` is the tile's left edge in background-image pixels, `y` the pointer's
 * vertical travel since the drag began, `t` the milliseconds since it began. The first sample is all zeros.
 */
export interface BobCaptchaTracePoint {
  readonly x: number
  readonly y: number
  readonly t: number
}

/** Pointing device of a drag: the `pointerType` of its pointer events, or empty when the keyboard moved the slider. */
export type BobPointerType = '' | 'mouse' | 'touch' | 'pen'

/** The person's answer to one slider puzzle, recorded as they gave it. */
export interface BobCaptchaAnswer {
  readonly captchaId: string
  /** Tile's left edge in background-image pixels. */
  readonly x: number
  /** The challenge's `tileY`. */
  readonly y: number
  /** How the slider was moved. */
  readonly interaction: 'pointer' | 'keyboard'
  /** The pointing device of a dragged answer, as the window names it; empty for the keyboard. */
  readonly pointerType: BobPointerType
  /** Whether the window reports that a program, not a person, operates it (`navigator.webdriver`). */
  readonly automation: boolean
  /** The movement, first sample to last; the last sample's `x` equals `x`. At most 128 samples. */
  readonly trace: readonly BobCaptchaTracePoint[]
}

/** Outcome of submitting a slider position. A failed puzzle is spent: ask for a new one. */
export type BobCaptchaVerification = { readonly status: 'verified' } | BobFailure

/** Outcome of a password or two-step submission. */
export type BobSignInResult =
  | { readonly status: 'signed-in' }
  /** The password was right; a code from the authenticator (or a backup code) is still needed. */
  | { readonly status: 'two-factor'; readonly expiresAt: number }
  /** The slider puzzle must be solved (again) before the password is sent. */
  | { readonly status: 'captcha-required' }
  | BobFailure

/** Why the account's models cannot be used although the account is signed in. */
export type BobModelAccessReason =
  /** The site could not be reached; trying again may work. */
  | 'network'
  /** The saved key's state could not be read; the binding is kept. */
  | 'key-status-unknown'
  /** The key is disabled, expired or out of its own quota; fix it on the site. */
  | 'key-unusable'
  /** The account may no longer use the key's group; choose another key, or change the key's group on the site. */
  | 'group-unavailable'
  /** A key was requested but could not be confirmed; check the site before trying again. */
  | 'key-creation-pending'
  /** Several keys carry this installation's name; keep one on the site. */
  | 'key-duplicated'
  /** The site refused to create or reveal the key. */
  | 'key-refused'
  /** The key works but the site listed no chat model for it. */
  | 'no-models'
  /** Local credential storage failed. */
  | 'storage'

/** Model IDs by the route that serves them: Anthropic Messages, OpenAI Responses, and OpenAI Chat Completions. */
export interface BobModelCatalog {
  readonly claude: readonly string[]
  readonly gpt: readonly string[]
  readonly chat: readonly string[]
}

/** One key of the signed-in account. The key itself is never part of this value. */
export interface BobKeySummary {
  /** The key's id on the site. */
  readonly id: number
  /** The name the person gave the key on the site. */
  readonly name: string
  /** The group the key uses on the site; empty when it has none. */
  readonly group: string
  /** Whether the site reports the key enabled, unexpired and with quota left. */
  readonly usable: boolean
  /** Whether model requests use this key now. */
  readonly selected: boolean
  /** Whether this installation created the key for itself. */
  readonly own: boolean
}

/** The keys of the signed-in account. */
export interface BobKeyList {
  readonly status: 'listed'
  readonly keys: readonly BobKeySummary[]
  /** True when the account has more keys than one listing reads. */
  readonly truncated: boolean
}

/** The input tiers of one model the account offers. */
export interface BobModelTiers {
  /** Longest input in tokens the first tier bills; a longer one needs the conversation's long context. */
  readonly inputLimit: number
  /** The model's price, once the site gave it. */
  readonly price?: BobUsagePrice
}

/** A turn with a request whose input passed the first tier although long context was closed. */
export interface BobInputOverrun {
  readonly turn: number
  /** Input of the turn's longest such request, cached tokens included. */
  readonly tokens: number
  readonly limit: number
}

/** Long context of one conversation. */
export interface BobLongContextProjection {
  /** Whether the person opened long context for the conversation. */
  readonly enabled: boolean
  /** The latest turns whose requests passed the limit, oldest first. */
  readonly overruns: readonly BobInputOverrun[]
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * Log-only choice of the person: whether the conversation's requests, its subagents' included, may be longer
     * than their model's first price covers. The latest record counts; a conversation without one stays below it.
     */
    'bob-account/long-context': { enabled: boolean }
  }
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /** Long context of the conversation, and the turns that passed the limit without it. */
    longContext: SessionProjectionSummaryExcluded<BobLongContextProjection>
  }
}

/** Whether the signed-in account's models are ready to use. */
export interface BobModelAccess {
  readonly status: 'signed-out' | 'preparing' | 'ready' | 'needs-attention'
  readonly reason?: BobModelAccessReason
  /** The site's message, when it gave one. */
  readonly message?: string
  /** Name of this installation's key on the site, for the user to find it there. */
  readonly keyName?: string
  /** Number of chat models offered. */
  readonly models?: number
  /** The site's id of the key model requests use, once known. */
  readonly keyId?: number
  /** The models the key offers, listed under the route that serves each; present when the status is `ready`. */
  readonly catalog?: BobModelCatalog
  /** The provider id model selections name for each route; present with {@link catalog}. */
  readonly providers?: Readonly<Record<keyof BobModelCatalog, string>>
  /** The models billed at a higher price past an input length, by model id; present with {@link catalog}. */
  readonly tiers?: Readonly<Record<string, BobModelTiers>>
  /** Several model requests failed to connect lately and the site lists other nodes; another node may connect. */
  readonly connectionTrouble?: true
  /** The model new conversations start with; present with {@link catalog} when the Host serves a default model. */
  readonly defaultModel?: BobDefaultModel
  /** The site's key-management page. */
  readonly keysUrl: string
}

/** One provider and model a default model choice names. */
export interface BobModelChoice {
  readonly provider: string
  readonly model: string
}

/** The model new conversations start with. */
export interface BobDefaultModel extends BobModelChoice {
  /** Whether the person chose it; otherwise the model last chosen in a conversation becomes the default. */
  readonly pinned: boolean
}

/** One origin model requests may go to: the site itself, or a node the site lists. */
export interface BobApiNode {
  /** The site's id of the node; empty for the site itself. */
  readonly id: string
  /** The name the site shows for the node; empty for the site itself. */
  readonly name: string
  /** Origin model requests through it go to. */
  readonly origin: string
  /** Whether model requests use it now. */
  readonly selected: boolean
}

/** The origins model requests may go to: the site first, then the nodes it lists. */
export interface BobApiNodeList {
  readonly status: 'listed'
  readonly nodes: readonly BobApiNode[]
}

/** Account paths the usage plugin may read with the sign-in session; every one is a read. */
export type BobUsagePath = '/api/log/self' | '/api/log/self/stat' | '/api/log/self/export' | '/api/data/self' | '/api/data/self/daily'

/**
 * A request of the skills plugin to one of the site's skill paths: the signed catalog, one page of the user's own
 * submissions, a package download of at most `maxBytes` from a catalog path `/api/skills/packages/<id>/<version>`,
 * or a new submission as a multipart form.
 */
export type BobSkillRequest =
  | { readonly kind: 'catalog' }
  | { readonly kind: 'submissions'; readonly page: number }
  | { readonly kind: 'package'; readonly path: string; readonly maxBytes: number }
  | { readonly kind: 'submit'; readonly form: FormData }

/** Outcome of one skill request: the site's answer, or why no request was made or answered. */
export type BobSkillRead =
  | {
    readonly status: 'answered'
    /** HTTP status. */
    readonly httpStatus: number
    /** Parsed JSON body; absent for a package download, and when it was empty or not JSON. */
    readonly body: unknown
    /** The package's bytes, for a 2xx package download. */
    readonly bytes?: Uint8Array
  }
  | { readonly status: 'signed-out' }
  | { readonly status: 'unavailable' }
  /** A package download whose body was longer than its `maxBytes`. */
  | { readonly status: 'too-large' }

/** Outcome of one usage read: the site's answer, or why no request was made or answered. */
export type BobUsageRead =
  | {
    readonly status: 'answered'
    /** HTTP status. */
    readonly httpStatus: number
    /** Parsed JSON body; absent when it was empty or not JSON. */
    readonly body: unknown
    /** JSON lines of an `application/x-ndjson` answer. */
    readonly lines?: readonly unknown[]
  }
  | { readonly status: 'signed-out' }
  | { readonly status: 'unavailable' }

/** A model's price: per million input and output tokens, or per request. */
export type BobUsagePrice =
  | {
    readonly currency: string
    readonly unit: 'million-tokens'
    readonly input: number
    readonly output: number
    /** Prices of a whole request whose input, cached tokens included, is longer than `above` tokens. */
    readonly longInput?: { readonly above: number; readonly input: number; readonly output: number }
  }
  | { readonly currency: string; readonly unit: 'request'; readonly request: number }

/** What the usage plugin needs to read and price the account's usage; never a credential. */
export interface BobUsageContext {
  /** Site origin the account is signed in to. */
  readonly origin: string
  /** Name and site id of the key model requests use, once model access is ready. */
  readonly key?: { readonly name: string; readonly id: number }
  /** The site's quota units per US dollar. */
  readonly quotaPerUnit: number
  /** Currency the site displays amounts in. */
  readonly currency: 'CNY' | 'USD'
  /** Yuan per US dollar for a yuan site; 1 otherwise. */
  readonly rate: number
  /** Price of each priced model in {@link currency}, keyed by model id. */
  readonly prices: Readonly<Record<string, BobUsagePrice>>
}
