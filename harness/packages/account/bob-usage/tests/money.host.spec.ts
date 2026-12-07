/** Amounts in the site's currency, estimates from tokens, and conversion between dollars and yuan. */
import { describe, expect, it } from 'vitest'
import { amountOf, convert, estimateOf, tidy } from '../src/money.ts'

describe('amounts', () => {
  it('rounds floating-point noise to 8 decimal places', () => {
    expect(tidy(0.1 + 0.2)).toBe(0.3)
    expect(tidy(1.234567891)).toBe(1.23456789)
  })

  it('converts quota units the way the site shows its balance', () => {
    expect(amountOf(1_000_000, { quotaPerUnit: 500_000, currency: 'USD', rate: 7.3 })).toBe(2)
    expect(amountOf(1_000_000, { quotaPerUnit: 500_000, currency: 'CNY', rate: 7.3 })).toBe(14.6)
  })

  it('estimates a request from its tokens, with cache reads at a tenth of the input price', () => {
    const tokens = { input: 1_000_000, output: 500_000, cacheRead: 1_000_000, cacheWrite: 200_000 }
    expect(estimateOf(tokens, { currency: 'CNY', unit: 'million-tokens', input: 2, output: 8 })).toBe(2 * 1.3 + 8 * 0.5)
    expect(estimateOf(tokens, { currency: 'CNY', unit: 'request', request: 0.25 })).toBe(0.25)
  })

  it('converts between dollars and yuan', () => {
    expect(convert(3, 'CNY', 'CNY', 7)).toBe(3)
    expect(convert(3, 'USD', 'CNY', 7)).toBe(21)
    expect(convert(21, 'CNY', 'USD', 7)).toBe(3)
  })
})
