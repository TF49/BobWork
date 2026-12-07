/**
 * The site's usage answers read into rows: log pages, hourly and daily usage, and the CSV files made from them.
 * @module dsh-bob-usage/site
 */
import { amountOf, tidy } from './money.ts'
import type { SiteDisplay } from './money.ts'
import type { BobUsageDaily, BobUsageDay, BobUsageLogRow, BobUsageModelTotal } from './types.ts'

/** Log type of a billed request. */
export const CONSUME_LOG = 2

/** One model's usage in one period, before amounts are summed per day. */
export interface UsageSlice {
  /** Start of the period, Unix seconds; a daily slice carries its date instead. */
  readonly at?: number
  /** Local date `YYYY-MM-DD`, when the site already summed the day. */
  readonly date?: string
  readonly model: string
  readonly requests: number
  readonly tokens: number
  /** Quota units. */
  readonly quota: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * The site's own message of a refusal.
 * @param body - the answer's body.
 * @returns its message, or an empty string.
 */
export function messageOf(body: unknown): string {
  return isRecord(body) ? text(body.message) : ''
}

/**
 * Whether an answer is the site's success envelope.
 * @param httpStatus - HTTP status.
 * @param body - parsed body.
 * @returns whether it succeeded.
 */
export function succeeded(httpStatus: number, body: unknown): body is Record<string, unknown> & { data: unknown } {
  return httpStatus >= 200 && httpStatus < 300 && isRecord(body) && body.success === true
}

/**
 * Read one log the site returned.
 * @param item - one log object.
 * @param site - display settings for its amount.
 * @returns the row, or undefined for an object that is not a log.
 */
export function logRowOf(item: unknown, site: SiteDisplay): BobUsageLogRow | undefined {
  if (!isRecord(item) || typeof item.id !== 'number' || typeof item.created_at !== 'number') return undefined
  return {
    id: item.id,
    at: item.created_at,
    model: text(item.model_name),
    keyName: text(item.token_name),
    inputTokens: count(item.prompt_tokens),
    outputTokens: count(item.completion_tokens),
    cost: amountOf(count(item.quota), site),
    requestId: text(item.request_id),
    seconds: count(item.use_time),
  }
}

/**
 * Read one page of `/api/log/self`.
 * @param data - the success envelope's `data`.
 * @param site - display settings for the amounts.
 * @returns the rows and the total, or undefined when `data` is not a page.
 */
export function logPageOf(data: unknown, site: SiteDisplay): { rows: BobUsageLogRow[]; total: number } | undefined {
  if (!isRecord(data) || !Array.isArray(data.items)) return undefined
  const rows = data.items.map(item => logRowOf(item, site)).filter(row => row !== undefined)
  return { rows, total: Math.max(count(data.total), rows.length) }
}

/**
 * Read the request ids and billed quota of a log page, for matching recorded requests.
 * @param data - the success envelope's `data` of `/api/log/self`.
 * @returns each log's request id and quota, and how many logs the page held; undefined when `data` is not a page.
 */
export function quotasOf(data: unknown): { readonly quotas: ReadonlyMap<string, number>; readonly listed: number } | undefined {
  if (!isRecord(data) || !Array.isArray(data.items)) return undefined
  const quotas = new Map<string, number>()
  for (const item of data.items) {
    if (isRecord(item) && typeof item.request_id === 'string' && item.request_id !== '' && typeof item.quota === 'number') quotas.set(item.request_id, item.quota)
  }
  return { quotas, listed: data.items.length }
}

/**
 * Read the quota sum of `/api/log/self/stat`.
 * @param data - the success envelope's `data`.
 * @returns the quota units, or undefined when `data` holds none.
 */
export function statQuotaOf(data: unknown): number | undefined {
  return isRecord(data) && typeof data.quota === 'number' && Number.isFinite(data.quota) ? data.quota : undefined
}

/**
 * Read `/api/data/self`: usage per model per hour.
 * @param data - the success envelope's `data`.
 * @returns the slices; objects that are not usage are left out.
 */
export function hourlySlicesOf(data: unknown): UsageSlice[] {
  if (!Array.isArray(data)) return []
  return data.filter(isRecord).filter(item => typeof item.created_at === 'number').map(item => ({
    at: item.created_at as number,
    model: text(item.model_name),
    requests: count(item.count),
    tokens: count(item.token_used),
    quota: count(item.quota),
  }))
}

/**
 * Read `/api/data/self/daily`: usage per model per local day.
 * @param data - the success envelope's `data`.
 * @returns the slices; objects that are not usage are left out.
 */
export function dailySlicesOf(data: unknown): UsageSlice[] {
  if (!Array.isArray(data)) return []
  return data.filter(isRecord).filter(item => typeof item.date === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(item.date)).map(item => ({
    date: item.date as string,
    model: text(item.model_name),
    requests: count(item.count),
    tokens: count(item.token_used),
    quota: count(item.quota),
  }))
}

/**
 * The local date of a moment.
 * @param seconds - Unix seconds.
 * @param utcOffsetMinutes - minutes local time is ahead of UTC.
 * @returns `YYYY-MM-DD`.
 */
export function localDate(seconds: number, utcOffsetMinutes: number): string {
  return new Date((seconds + utcOffsetMinutes * 60) * 1000).toISOString().slice(0, 10)
}

/**
 * The local days of a period that ends today.
 * @param days - number of days, today included.
 * @param nowSeconds - now, Unix seconds.
 * @param utcOffsetMinutes - minutes local time is ahead of UTC.
 * @returns the dates oldest first and the period's start, Unix seconds.
 */
export function periodOf(days: number, nowSeconds: number, utcOffsetMinutes: number): { dates: string[]; start: number } {
  const today = localDate(nowSeconds, utcOffsetMinutes)
  const midnight = Date.parse(`${today}T00:00:00Z`) / 1000 - utcOffsetMinutes * 60
  const dates = Array.from({ length: days }, (_, index) => localDate(midnight + (index - days + 1) * 86_400 + 43_200, utcOffsetMinutes))
  return { dates, start: midnight - (days - 1) * 86_400 }
}

function byCost(left: BobUsageModelTotal, right: BobUsageModelTotal): number {
  return right.cost - left.cost || right.requests - left.requests || left.model.localeCompare(right.model)
}

function totals(slices: readonly UsageSlice[], site: SiteDisplay): BobUsageModelTotal[] {
  const models = new Map<string, { requests: number; tokens: number; quota: number }>()
  for (const slice of slices) {
    const total = models.get(slice.model) ?? { requests: 0, tokens: 0, quota: 0 }
    models.set(slice.model, {
      requests: total.requests + slice.requests, tokens: total.tokens + slice.tokens, quota: total.quota + slice.quota,
    })
  }
  return [...models]
    .map(([model, total]) => ({ model, requests: total.requests, tokens: total.tokens, cost: amountOf(total.quota, site) }))
    .sort(byCost)
}

/**
 * Sum usage slices into local days.
 * @param slices - hourly or daily slices.
 * @param dates - the period's dates, oldest first.
 * @param utcOffsetMinutes - minutes local time is ahead of UTC, for hourly slices.
 * @param site - display settings for the amounts.
 * @param onlyBobWork - whether the slices count Bob Work's key only.
 * @returns the daily usage; slices outside the period are left out.
 */
export function dailyOf(slices: readonly UsageSlice[], dates: readonly string[], utcOffsetMinutes: number, site: SiteDisplay,
  onlyBobWork: boolean): BobUsageDaily {
  const byDate = new Map<string, UsageSlice[]>(dates.map(date => [date, []]))
  for (const slice of slices) byDate.get(slice.date ?? localDate(slice.at ?? 0, utcOffsetMinutes))?.push(slice)
  const days: BobUsageDay[] = [...byDate].map(([date, daySlices]) => {
    const models = totals(daySlices, site)
    return {
      date, models,
      requests: models.reduce((sum, model) => sum + model.requests, 0),
      tokens: models.reduce((sum, model) => sum + model.tokens, 0),
      cost: tidy(models.reduce((sum, model) => sum + model.cost, 0)),
    }
  })
  return { status: 'listed', currency: site.currency, days, models: totals([...byDate.values()].flat(), site), onlyBobWork }
}

/** A CSV cell: quoted when needed, and a leading formula character neutralized so a spreadsheet shows it as text. */
function cell(value: string | number): string {
  let shown = String(value)
  if (typeof value === 'string' && /^[=+\-@\t\r]/u.test(shown)) shown = `'${shown}`
  return /[",\n\r]/u.test(shown) ? `"${shown.replaceAll('"', '""')}"` : shown
}

/**
 * Make a CSV file with a byte-order mark and CRLF line ends, as spreadsheet programs expect.
 * @param header - column names.
 * @param rows - the rows.
 * @returns the file's text.
 */
export function csvOf(header: readonly string[], rows: readonly (readonly (string | number)[])[]): string {
  return `﻿${[header, ...rows].map(row => row.map(cell).join(',')).join('\r\n')}\r\n`
}

/**
 * A local date-time for a CSV row.
 * @param seconds - Unix seconds.
 * @param utcOffsetMinutes - minutes local time is ahead of UTC.
 * @returns `YYYY-MM-DD HH:MM:SS`.
 */
export function localDateTime(seconds: number, utcOffsetMinutes: number): string {
  return new Date((seconds + utcOffsetMinutes * 60) * 1000).toISOString().slice(0, 19).replace('T', ' ')
}
