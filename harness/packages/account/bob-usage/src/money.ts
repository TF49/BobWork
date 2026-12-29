/**
 * Amounts: the site's quota units in its display currency, estimates from tokens and a price, and conversion
 * between dollars and yuan.
 * @module dsh-bob-usage/money
 */
import type { BobUsageContext, BobUsagePrice } from '@deepseek-ai/dsh-bob-account/types'
import type { BobUsageCurrency } from './types.ts'

/** The site's display settings an amount needs. */
export type SiteDisplay = Pick<BobUsageContext, 'quotaPerUnit' | 'currency' | 'rate'>

/** Tokens one request used, as its answer reported them. */
export interface RequestTokens {
  /** Input tokens not read from the provider's cache. */
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
}

/** Share of the input price a cached input token costs in an estimate. */
const CACHE_READ_SHARE = 0.1

/**
 * Round away floating-point noise; display rounding is the UI's.
 * @param amount - an amount.
 * @returns the amount to 8 decimal places.
 */
export function tidy(amount: number): number {
  return Math.round(amount * 1e8) / 1e8
}

/**
 * Convert the site's quota units to its display currency, as the site's balance does.
 * @param quota - quota units.
 * @param site - the site's display settings.
 * @returns the amount.
 */
export function amountOf(quota: number, site: SiteDisplay): number {
  const dollars = quota / site.quotaPerUnit
  return tidy(site.currency === 'CNY' ? dollars * site.rate : dollars)
}

/**
 * Estimate a request's amount from its tokens and its model's price. Cache writes count at the input price and
 * cache reads at a tenth of it, close to how the site bills most models. A request longer than the model's first tier
 * is billed whole at the second.
 * @param tokens - the request's tokens.
 * @param price - the model's price in the display currency.
 * @returns the estimate.
 */
export function estimateOf(tokens: RequestTokens, price: BobUsagePrice): number {
  if (price.unit === 'request') return tidy(price.request)
  const long = price.longInput
  const rate = long !== undefined && tokens.input + tokens.cacheWrite + tokens.cacheRead > long.above ? long : price
  const input = (tokens.input + tokens.cacheWrite + tokens.cacheRead * CACHE_READ_SHARE) * rate.input
  return tidy((input + tokens.output * rate.output) / 1_000_000)
}

/**
 * Convert an amount between dollars and yuan.
 * @param amount - the amount in `from`.
 * @param from - its currency.
 * @param to - the wanted currency.
 * @param rate - yuan per dollar.
 * @returns the amount in `to`.
 */
export function convert(amount: number, from: BobUsageCurrency, to: BobUsageCurrency, rate: number): number {
  if (from === to) return amount
  return tidy(from === 'USD' ? amount * rate : amount / rate)
}
