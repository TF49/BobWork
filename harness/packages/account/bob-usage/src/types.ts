/**
 * Client-safe types of the Bob API usage service. No value here carries a credential.
 * @module @deepseek-ai/dsh-bob-usage/types
 */

import type {} from '@deepseek-ai/dsh-typert-protocol'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** Only the owner may read usage or change the spending caps; every other principal is refused. */
    'bobUsage/owner-only': {}
    /** A query, column list or cap was malformed; the message names the field. */
    'bobUsage/invalid': {}
  }
}

/** Currency the site displays amounts in. */
export type BobUsageCurrency = 'CNY' | 'USD'

/** Why a usage read has no answer. */
export type BobUsageFailure =
  /** No Bob API account is signed in. */
  | { readonly status: 'signed-out' }
  /** The site could not be reached; trying again may work. */
  | { readonly status: 'unavailable' }
  /** The site answered with a refusal; `message` is its own text. */
  | { readonly status: 'refused'; readonly message: string }

/** A request-log query. */
export interface BobUsageLogQuery {
  /** Page number, from 1. */
  readonly page: number
  /** Only requests of this model. */
  readonly model?: string
  /** Earliest request time, Unix seconds. */
  readonly start: number
  /** Latest request time, Unix seconds. */
  readonly end: number
  /** Only requests sent with Bob Work's own key. */
  readonly onlyBobWork: boolean
}

/** A request-log export query: the log filters and the user's time zone for the time column. */
export interface BobUsageExportQuery extends Omit<BobUsageLogQuery, 'page'> {
  /** Minutes the user's local time is ahead of UTC. */
  readonly utcOffsetMinutes: number
}

/** One billed request as the site logged it. */
export interface BobUsageLogRow {
  /** The site's log id. */
  readonly id: number
  /** Request time, Unix seconds. */
  readonly at: number
  readonly model: string
  /** Name of the key the request used. */
  readonly keyName: string
  readonly inputTokens: number
  readonly outputTokens: number
  /** Billed amount in the page's currency. */
  readonly cost: number
  /** The site's request id; empty when the log has none. */
  readonly requestId: string
  /** Seconds the request took. */
  readonly seconds: number
}

/** One page of the request log. */
export interface BobUsageLogPage {
  readonly status: 'listed'
  readonly currency: BobUsageCurrency
  readonly rows: readonly BobUsageLogRow[]
  /** Requests matching the query, over every page. */
  readonly total: number
  readonly page: number
  readonly pageSize: number
  /** The key the `onlyBobWork` filter used; absent when the filter was off or no key is in use yet. */
  readonly keyName?: string
}

/** A daily-usage query. */
export interface BobUsageDailyQuery {
  /** Days back from today, today included; at most 30. */
  readonly days: number
  /** Minutes the user's local time is ahead of UTC, as `-new Date().getTimezoneOffset()` gives it. */
  readonly utcOffsetMinutes: number
  /** Only requests sent with Bob Work's own key. */
  readonly onlyBobWork: boolean
}

/** Usage of one model over a period. */
export interface BobUsageModelTotal {
  readonly model: string
  readonly requests: number
  readonly tokens: number
  /** Amount in the listing's currency. */
  readonly cost: number
}

/** Usage of one local day. */
export interface BobUsageDay {
  /** Local date as `YYYY-MM-DD`. */
  readonly date: string
  readonly requests: number
  readonly tokens: number
  readonly cost: number
  /** The day's usage of each model, most expensive first. */
  readonly models: readonly BobUsageModelTotal[]
}

/** Daily usage of a period. */
export interface BobUsageDaily {
  readonly status: 'listed'
  readonly currency: BobUsageCurrency
  /** Every day of the period, oldest first; a day without requests has zeros. */
  readonly days: readonly BobUsageDay[]
  /** The period's usage of each model, most expensive first. */
  readonly models: readonly BobUsageModelTotal[]
  /** Whether only Bob Work's own key was counted; false when the site's data could not tell keys apart. */
  readonly onlyBobWork: boolean
}

/** A CSV file ready to save. */
export interface BobUsageExport {
  readonly status: 'exported'
  /** UTF-8 text with a byte-order mark, so spreadsheet programs read the Chinese text right. */
  readonly csv: string
  readonly rows: number
  /** Whether rows were left out because the period held more than one file takes. */
  readonly truncated: boolean
}

/** One model request of a task, as recorded when its answer ended. */
export interface BobTaskRequest {
  /** The site's request id. */
  readonly requestId: string
  /** Session id that issued the request (root or subagent), used for per-member cost breakdown. */
  readonly sessionId?: string
  /** End time, Unix milliseconds. */
  readonly at: number
  readonly model: string
  readonly inputTokens: number
  readonly outputTokens: number
  /** Amount in the cost's currency; absent when neither the log nor a price gives one. */
  readonly cost?: number
  /** Whether {@link cost} is computed from tokens and the price because the site's log was not matched yet. */
  readonly estimated: boolean
}

/** What one task, a conversation with its subagents, spent through Bob API. */
export interface BobTaskCost {
  readonly status: 'ready'
  readonly currency: BobUsageCurrency
  /** Requests in time order. */
  readonly requests: readonly BobTaskRequest[]
  /** Sum of every request's amount. */
  readonly total: number
  /** Whether any amount in {@link total} is an estimate. */
  readonly estimated: boolean
}

/** Spending caps; null turns a cap off. */
export interface BobSpendingLimits {
  /** Most one task may spend before Bob Work asks to go on. */
  readonly task: number | null
  /** Most Bob Work may spend in one local day before it asks to go on. */
  readonly daily: number | null
  /** Currency the caps are in. */
  readonly currency: BobUsageCurrency
}
