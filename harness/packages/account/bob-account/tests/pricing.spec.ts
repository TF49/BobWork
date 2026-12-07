import { describe, expect, it } from 'vitest'
import { parsePricing, priceOf } from '../src/pricing.ts'
import type { BobPricing } from '../src/pricing.ts'

const USD = { currency: 'USD', rate: 1 } as const

function listing(overrides: Record<string, unknown> = {}): BobPricing {
  const pricing = parsePricing({
    success: true,
    data: [
      { model_name: 'claude-sonnet-4-5', quota_type: 0, model_ratio: 1.5, completion_ratio: 5, enable_groups: ['default', 'vip'] },
      { model_name: 'gpt-image-1', quota_type: 1, model_price: 0.04, enable_groups: ['all'] },
      { model_name: 'deepseek-chat', quota_type: 0, model_ratio: 0.135, completion_ratio: 0, enable_groups: ['cheap'] },
      { model_name: 'tiered-model', quota_type: 0, model_ratio: 1, billing_mode: 'tiered_expr', enable_groups: ['default'] },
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

  it('leaves unlisted and tiered models unpriced', () => {
    expect(priceOf(listing(), 'tiered-model', 'default', '', USD)).toBeUndefined()
    expect(priceOf(listing(), 'unknown', 'default', '', USD)).toBeUndefined()
  })
})
