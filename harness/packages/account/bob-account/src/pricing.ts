/**
 * Model prices of one key. The account's model listing (`GET /api/user/self/models`) states each model's US dollar
 * price in every group that serves it. A site without that listing has the model-square listing (`GET /api/pricing`),
 * from which the price is computed: the site bills a token-priced model `model_ratio × 2` US dollars per million
 * input tokens, output tokens at `completion_ratio` times that, and a request-priced model `model_price` dollars per
 * request; the group the key's request is served in multiplies either by its group ratio.
 *
 * @module dsh-bob-account/pricing
 */
import type { PiAiModelProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import { isRecord } from './http.ts'

/** A model's price as a route profile declares it. */
export type BobModelPrice = NonNullable<PiAiModelProfile['price']>

/** One model's pricing entry, as the listing gives it. */
interface PricingEntry {
  /** `0`: priced per token through ratios. `1`: priced per request. */
  readonly quotaType: number
  readonly modelRatio: number
  readonly modelPrice: number
  readonly completionRatio: number
  /** Groups whose channels serve the model; `all` serves every group. */
  readonly groups: readonly string[]
}

/** The parts of the site's pricing listing a price needs. */
export interface BobPricing {
  readonly models: ReadonlyMap<string, PricingEntry>
  /** Ratio of each group the account may use, with the account's own overrides applied. */
  readonly groupRatio: ReadonlyMap<string, number>
  /** Groups an `auto` key tries, in order; the first that serves a model serves its request. */
  readonly autoGroups: readonly string[]
}

/** How the site displays amounts: its currency and, for yuan, the dollar's exchange rate. */
export interface BobPriceDisplay {
  readonly currency: 'CNY' | 'USD'
  readonly rate: number
}

function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

/**
 * Read the site's pricing listing.
 * @param body - the response body of `GET /api/pricing`.
 * @returns the listing, or undefined when the body is not one.
 */
export function parsePricing(body: unknown): BobPricing | undefined {
  if (!isRecord(body) || body.success !== true || !Array.isArray(body.data)) return undefined
  const models = new Map<string, PricingEntry>()
  for (const item of body.data as unknown[]) {
    if (!isRecord(item) || typeof item.model_name !== 'string') continue
    // A tiered expression prices each request by its own usage, so it has no single price to show.
    if (item.billing_mode === 'tiered_expr') continue
    const quotaType = item.quota_type === 1 ? 1 : 0
    const modelRatio = finite(item.model_ratio)
    const modelPrice = finite(item.model_price)
    if (quotaType === 0 ? modelRatio === undefined : modelPrice === undefined) continue
    models.set(item.model_name, {
      quotaType,
      modelRatio: modelRatio ?? 0,
      modelPrice: modelPrice ?? 0,
      completionRatio: finite(item.completion_ratio) ?? 0,
      groups: strings(item.enable_groups),
    })
  }
  const groupRatio = new Map<string, number>()
  if (isRecord(body.group_ratio)) {
    for (const [group, ratio] of Object.entries(body.group_ratio)) {
      const value = finite(ratio)
      if (value !== undefined) groupRatio.set(group, value)
    }
  }
  return { models, groupRatio, autoGroups: strings(body.auto_groups) }
}

/**
 * The group that serves a key's requests for one model.
 * @param entry - the model's pricing entry.
 * @param keyGroup - the key's group: `auto`, a group name, or empty for the account's own group.
 * @param pricing - the listing, for the automatic groups.
 * @param userGroup - the account's own group, used by a key without a group.
 * @returns the serving group, or undefined when none of the key's groups serves the model.
 */
function groupServing(entry: PricingEntry, keyGroup: string, pricing: BobPricing, userGroup: string): string | undefined {
  const serves = (group: string): boolean => entry.groups.includes(group) || entry.groups.includes('all')
  if (keyGroup === 'auto') return pricing.autoGroups.find(serves)
  const group = keyGroup === '' ? userGroup : keyGroup
  return group !== '' && serves(group) ? group : undefined
}

/**
 * The group a key's requests for one model are served in, from the site's pricing listing.
 * @param pricing - the site's listing.
 * @param model - model id.
 * @param keyGroup - the key's group: `auto`, a group name, or empty for the account's own group.
 * @param userGroup - the account's own group.
 * @returns the group, or undefined when the listing names none.
 */
export function pricedGroupOf(pricing: BobPricing, model: string, keyGroup: string, userGroup: string): string | undefined {
  const entry = pricing.models.get(model)
  return entry === undefined ? undefined : groupServing(entry, keyGroup, pricing, userGroup)
}

/** Six decimals hide binary rounding without hiding any price a site sets. */
function round(value: number): number {
  return Math.round(value * 1e6) / 1e6
}

/**
 * Price one model for a key, in the currency the site displays.
 * @param pricing - the site's listing.
 * @param model - model id.
 * @param keyGroup - the key's group: `auto`, a group name, or empty for the account's own group.
 * @param userGroup - the account's own group.
 * @param display - the site's display currency.
 * @returns the price, or undefined when the listing does not price the model for this key.
 */
export function priceOf(
  pricing: BobPricing, model: string, keyGroup: string, userGroup: string, display: BobPriceDisplay,
): BobModelPrice | undefined {
  const entry = pricing.models.get(model)
  if (entry === undefined) return undefined
  const group = groupServing(entry, keyGroup, pricing, userGroup)
  if (group === undefined) return undefined
  // The site treats a group missing from its ratios as ratio 1.
  const ratio = (pricing.groupRatio.get(group) ?? 1) * (display.currency === 'CNY' ? display.rate : 1)
  if (entry.quotaType === 1) return { currency: display.currency, unit: 'request', request: round(entry.modelPrice * ratio) }
  const input = entry.modelRatio * 2 * ratio
  // The site bills output at the input price when a model has no completion ratio.
  return { currency: display.currency, unit: 'million-tokens', input: round(input), output: round(input * (entry.completionRatio > 0 ? entry.completionRatio : 1)) }
}

/** A price in US dollars, as the account's model listing states it. */
type UsdPrice =
  | { readonly unit: 'million-tokens'; readonly input: number; readonly output: number }
  | { readonly unit: 'request'; readonly request: number }

/** One model of the account's model listing. */
interface ListedModel {
  /** The group a request of an `auto` key for this model is served in; absent when no automatic group serves it. */
  readonly autoGroup: string | undefined
  /** The model's price in each group that serves it. */
  readonly groupPrices: ReadonlyMap<string, UsdPrice>
}

/** The account's chat models with their price in each group. */
export interface BobModelListing {
  /** The account's own group. */
  readonly userGroup: string
  readonly models: ReadonlyMap<string, ListedModel>
}

function usdPrice(value: unknown): UsdPrice | undefined {
  if (!isRecord(value)) return undefined
  if (value.unit === 'request') {
    const request = finite(value.request)
    return request === undefined ? undefined : { unit: 'request', request }
  }
  if (value.unit !== 'million-tokens') return undefined
  const input = finite(value.input)
  const output = finite(value.output)
  return input === undefined || output === undefined ? undefined : { unit: 'million-tokens', input, output }
}

/**
 * Read the account's model listing.
 * @param body - the response body of `GET /api/user/self/models`.
 * @returns the listing, or undefined when the body is not one.
 */
export function parseModelListing(body: unknown): BobModelListing | undefined {
  if (!isRecord(body) || body.success !== true) return undefined
  const data = body.data
  if (!isRecord(data) || !Array.isArray(data.models)) return undefined
  const models = new Map<string, ListedModel>()
  for (const item of data.models as unknown[]) {
    if (!isRecord(item) || typeof item.id !== 'string') continue
    // A model billed by a tiered expression has no group prices, so it stays without a price.
    const groupPrices = new Map<string, UsdPrice>()
    if (isRecord(item.group_prices)) {
      for (const [group, value] of Object.entries(item.group_prices)) {
        const price = usdPrice(value)
        if (price !== undefined) groupPrices.set(group, price)
      }
    }
    models.set(item.id, { autoGroup: typeof item.auto_group === 'string' ? item.auto_group : undefined, groupPrices })
  }
  return { userGroup: typeof data.user_group === 'string' ? data.user_group : '', models }
}

/**
 * The group a key's requests for one model are served in, from the account's model listing.
 * @param listing - the account's model listing.
 * @param model - model id.
 * @param keyGroup - the key's group: `auto`, a group name, or empty for the account's own group.
 * @returns the group, or undefined when the listing names no automatic group for the model.
 */
export function listedGroupOf(listing: BobModelListing, model: string, keyGroup: string): string | undefined {
  if (keyGroup === 'auto') return listing.models.get(model)?.autoGroup
  return keyGroup === '' ? listing.userGroup : keyGroup
}

/**
 * Price one model for a key from the account's model listing, in the currency the site displays.
 * @param listing - the account's model listing.
 * @param model - model id.
 * @param keyGroup - the key's group: `auto`, a group name, or empty for the account's own group.
 * @param display - the site's display currency.
 * @returns the price, or undefined when the listing does not price the model in the key's group.
 */
export function listedPriceOf(
  listing: BobModelListing, model: string, keyGroup: string, display: BobPriceDisplay,
): BobModelPrice | undefined {
  const entry = listing.models.get(model)
  if (entry === undefined) return undefined
  const group = listedGroupOf(listing, model, keyGroup)
  const usd = group === undefined ? undefined : entry.groupPrices.get(group)
  if (usd === undefined) return undefined
  const rate = display.currency === 'CNY' ? display.rate : 1
  if (usd.unit === 'request') return { currency: display.currency, unit: 'request', request: round(usd.request * rate) }
  return { currency: display.currency, unit: 'million-tokens', input: round(usd.input * rate), output: round(usd.output * rate) }
}
