import { describe, expect, it } from 'vitest'
import {
  listedGroupOf, listedInputLimit, listedPriceOf, needsPricing, parseModelListing, parsePricing, pricedGroupOf, pricedInputLimit, priceOf,
} from '../src/pricing.ts'
import type { BobModelListing, BobPricing } from '../src/pricing.ts'

const USD = { currency: 'USD', rate: 1 } as const

function listing(overrides: Record<string, unknown> = {}): BobPricing {
  const pricing = parsePricing({
    success: true,
    data: [
      { model_name: 'claude-sonnet-4-5', quota_type: 0, model_ratio: 1.5, completion_ratio: 5, enable_groups: ['default', 'vip'] },
      { model_name: 'gpt-image-1', quota_type: 1, model_price: 0.04, enable_groups: ['all'] },
      { model_name: 'deepseek-chat', quota_type: 0, model_ratio: 0.135, completion_ratio: 0, enable_groups: ['cheap'] },
      {
        model_name: 'tiered-model', quota_type: 0, model_ratio: 1, billing_mode: 'tiered_expr', enable_groups: ['default', 'vip'],
        billing_expr: 'len <= 272000 ? tier("standard", p * 2 + c * 10) : tier("long_context", p * 4 + c * 15)',
      },
      { model_name: 'flat-model', quota_type: 0, billing_mode: 'tiered_expr', billing_expr: 'tier("base", p * 4 + c * 20)', enable_groups: ['default'] },
      { model_name: 'image-model', quota_type: 0, billing_mode: 'tiered_expr', billing_expr: 'tier("base", fixed(0.075))', enable_groups: ['default'] },
    ],
    group_ratio: { default: 1, vip: 0.8, cheap: 0.5 },
    auto_groups: ['vip', 'default'],
    ...overrides,
  })
  if (pricing === undefined) throw new Error('listing did not parse')
  return pricing
}

describe('parsePricing', () => {
  it('refuses a body that is not a successful listing', () => {
    expect(parsePricing(undefined)).toBeUndefined()
    expect(parsePricing({ success: false, data: [] })).toBeUndefined()
    expect(parsePricing({ success: true, data: {} })).toBeUndefined()
  })

  it('skips entries it cannot price and ratios that are not amounts', () => {
    const pricing = parsePricing({
      success: true,
      data: [
        null,
        { model_name: 7 },
        { model_name: 'no-ratio', quota_type: 0 },
        { model_name: 'no-price', quota_type: 1, model_price: -1 },
        { model_name: 'kept', quota_type: 0, model_ratio: 2 },
      ],
      group_ratio: { bad: 'x', negative: -1, ok: 2 },
      auto_groups: 'vip',
    })
    expect([...pricing?.models.keys() ?? []]).toEqual(['kept'])
    expect(pricing?.models.get('kept')?.groups).toEqual([])
    expect([...pricing?.groupRatio ?? []]).toEqual([['ok', 2]])
    expect(pricing?.autoGroups).toEqual([])
  })

  it('reads a listing without group ratios', () => {
    expect(parsePricing({ success: true, data: [] })?.groupRatio.size).toBe(0)
  })
})

describe('priceOf', () => {
  it('prices an auto key in the first automatic group that serves the model', () => {
    expect(priceOf(listing(), 'claude-sonnet-4-5', 'auto', '', USD)).toEqual({ currency: 'USD', unit: 'million-tokens', input: 2.4, output: 12 })
    expect(priceOf(listing(), 'deepseek-chat', 'auto', '', USD)).toBeUndefined()
  })

  it('prices a key in its own group, and a key without one in the account group', () => {
    expect(priceOf(listing(), 'deepseek-chat', 'cheap', '', USD)).toEqual({ currency: 'USD', unit: 'million-tokens', input: 0.135, output: 0.135 })
    expect(priceOf(listing(), 'claude-sonnet-4-5', '', 'default', USD)).toMatchObject({ input: 3, output: 15 })
    expect(priceOf(listing(), 'claude-sonnet-4-5', '', '', USD)).toBeUndefined()
    expect(priceOf(listing(), 'claude-sonnet-4-5', 'cheap', '', USD)).toBeUndefined()
  })

  it('prices a per-request model in a group missing from the ratios at ratio 1', () => {
    expect(priceOf(listing(), 'gpt-image-1', 'other', '', USD)).toEqual({ currency: 'USD', unit: 'request', request: 0.04 })
  })

  it('converts to yuan at the site rate', () => {
    expect(priceOf(listing(), 'claude-sonnet-4-5', 'default', '', { currency: 'CNY', rate: 7.3 }))
      .toEqual({ currency: 'CNY', unit: 'million-tokens', input: 21.9, output: 109.5 })
  })

  it('prices a tiered model at its first tier and names the tier of a longer input', () => {
    expect(priceOf(listing(), 'tiered-model', 'default', '', USD)).toEqual({
      currency: 'USD', unit: 'million-tokens', input: 2, output: 10, longInput: { above: 272_000, input: 4, output: 15 },
    })
    expect(priceOf(listing(), 'tiered-model', 'vip', '', { currency: 'CNY', rate: 7 })).toEqual({
      currency: 'CNY', unit: 'million-tokens', input: 11.2, output: 56, longInput: { above: 272_000, input: 22.4, output: 84 },
    })
    expect(priceOf(listing(), 'flat-model', 'default', '', USD)).toEqual({ currency: 'USD', unit: 'million-tokens', input: 4, output: 20 })
  })

  it('leaves unlisted models and expressions it cannot read unpriced', () => {
    expect(priceOf(listing(), 'image-model', 'default', '', USD)).toBeUndefined()
    expect(priceOf(listing(), 'unknown', 'default', '', USD)).toBeUndefined()
  })
})

describe('the input limit of the first price', () => {
  it('is the tier\'s length, null at one price, and unknown for a model or an expression the site does not explain', () => {
    expect(['tiered-model', 'flat-model', 'claude-sonnet-4-5', 'image-model', 'unknown'].map(model => pricedInputLimit(listing(), model)))
      .toEqual([272_000, null, null, undefined, undefined])
  })

  it('comes from the pricing listing for the models the account listing marks', () => {
    const account = accountListing()
    expect(needsPricing(account)).toBe(true)
    expect(listedInputLimit(account, listing(), 'tiered-model')).toBe(272_000)
    expect(listedInputLimit(account, undefined, 'tiered-model')).toBeUndefined()
    expect(listedInputLimit(account, undefined, 'claude-sonnet-4-5')).toBeNull()
    expect(listedInputLimit(account, listing(), 'unknown')).toBeUndefined()
  })
})

function accountListing(): BobModelListing {
  const parsed = parseModelListing({
    success: true,
    data: {
      currency: 'USD',
      user_group: 'default',
      auto_groups: ['vip', 'default'],
      models: [
        {
          id: 'claude-sonnet-4-5', groups: ['default', 'vip'], auto_group: 'vip',
          group_prices: {
            default: { unit: 'million-tokens', input: 3, output: 15, cache_read: 0.3 },
            vip: { unit: 'million-tokens', input: 2.4, output: 12 },
          },
        },
        { id: 'gpt-image-1', groups: ['default'], auto_group: 'default', group_prices: { default: { unit: 'request', request: 0.04 } } },
        { id: 'tiered-model', groups: ['default'], billing_mode: 'tiered_expr', auto_group: 'default' },
        { id: 'cheap-only', groups: ['cheap'], group_prices: { cheap: { unit: 'million-tokens', input: 0.27, output: 1.1 } } },
      ],
    },
  })
  if (parsed === undefined) throw new Error('listing did not parse')
  return parsed
}

describe('parseModelListing', () => {
  it('refuses a body that is not a successful listing', () => {
    expect(parseModelListing(undefined)).toBeUndefined()
    expect(parseModelListing({ success: false, data: { models: [] } })).toBeUndefined()
    expect(parseModelListing({ success: true, data: [] })).toBeUndefined()
    expect(parseModelListing({ success: true, data: { models: {} } })).toBeUndefined()
  })

  it('skips entries without an id and prices it cannot read', () => {
    const parsed = parseModelListing({
      success: true,
      data: {
        models: [
          null,
          { id: 7 },
          { id: 'odd', auto_group: 3, group_prices: {
            a: null, b: { unit: 'request' }, c: { unit: 'million-tokens', input: 1 }, d: { unit: 'second', input: 1, output: 1 },
            e: { unit: 'million-tokens', input: 1, output: -2 },
          } },
          { id: 'bare' },
        ],
      },
    })
    expect(parsed?.userGroup).toBe('')
    expect([...parsed?.models.keys() ?? []]).toEqual(['odd', 'bare'])
    expect(parsed?.models.get('odd')).toEqual({ autoGroup: undefined, groupPrices: new Map(), tiered: false })
  })
})

describe('the group that serves a key', () => {
  it('is the automatic group of the model, the account\'s own group, or the key\'s group', () => {
    const account = accountListing()
    expect(listedGroupOf(account, 'cheap-only', 'auto')).toBeUndefined()
    expect(listedGroupOf(account, 'not-listed', 'auto')).toBeUndefined()
    expect(listedGroupOf(account, 'claude-sonnet-4-5', '')).toBe(account.userGroup)
    expect(listedGroupOf(account, 'claude-sonnet-4-5', 'cheap')).toBe('cheap')
  })

  it('is read from the model-square listing on a site without the account listing', () => {
    expect(pricedGroupOf(listing(), 'claude-sonnet-4-5', 'auto', 'default')).toBe('vip')
    expect(pricedGroupOf(listing(), 'claude-sonnet-4-5', '', 'default')).toBe('default')
    expect(pricedGroupOf(listing(), 'deepseek-chat', 'auto', 'default')).toBeUndefined()
    expect(pricedGroupOf(listing(), 'not-listed', 'vip', 'default')).toBeUndefined()
  })
})

describe('listedPriceOf', () => {
  it('prices an auto key in the group the site serves it in', () => {
    expect(listedPriceOf(accountListing(), 'claude-sonnet-4-5', 'auto', USD)).toEqual({ currency: 'USD', unit: 'million-tokens', input: 2.4, output: 12 })
    expect(listedPriceOf(accountListing(), 'cheap-only', 'auto', USD)).toBeUndefined()
  })

  it('prices a key in its own group, and a key without one in the account group', () => {
    expect(listedPriceOf(accountListing(), 'cheap-only', 'cheap', USD)).toEqual({ currency: 'USD', unit: 'million-tokens', input: 0.27, output: 1.1 })
    expect(listedPriceOf(accountListing(), 'claude-sonnet-4-5', '', USD)).toMatchObject({ input: 3, output: 15 })
    expect(listedPriceOf(accountListing(), 'claude-sonnet-4-5', 'cheap', USD)).toBeUndefined()
  })

  it('converts a per-request and a per-token price to yuan at the site rate', () => {
    const yuan = { currency: 'CNY', rate: 7.3 } as const
    expect(listedPriceOf(accountListing(), 'gpt-image-1', 'default', yuan)).toEqual({ currency: 'CNY', unit: 'request', request: 0.292 })
    expect(listedPriceOf(accountListing(), 'claude-sonnet-4-5', 'default', yuan))
      .toEqual({ currency: 'CNY', unit: 'million-tokens', input: 21.9, output: 109.5 })
  })

  it('leaves unlisted and tiered models unpriced', () => {
    expect(listedPriceOf(accountListing(), 'tiered-model', 'default', USD)).toBeUndefined()
    expect(listedPriceOf(accountListing(), 'unknown', 'default', USD)).toBeUndefined()
  })
})
