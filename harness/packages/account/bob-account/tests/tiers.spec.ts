import { describe, expect, it } from 'vitest'
import { knownInputLimit, parseTiers } from '../src/tiers.ts'

const SHORT = 'tier("base", p * 2 + c * 10 + cr * 0.2 + cc * 2.5)'
const LONG = 'tier("第2档", p * 4 + c * 15 + cr * 0.4 + cc * 5)'

describe('parseTiers', () => {
  it('reads the longest input of the first tier from either comparison', () => {
    const tiers = (above: number) => ({ base: { input: 2, output: 10 }, long: { above, input: 4, output: 15 } })
    expect(parseTiers(`len <= 272000 ? ${SHORT} : ${LONG}`)).toEqual(tiers(272_000))
    expect(parseTiers(`len < 272000 ? ${SHORT} : ${LONG}`)).toEqual(tiers(271_999))
    expect(parseTiers(`len < 272001 ? ${SHORT} : ${LONG}`)).toEqual(tiers(272_000))
    expect(parseTiers(`v1:len <= 272000\n  ? ${SHORT}\n  : ${LONG}\n`)).toEqual(tiers(272_000))
  })

  it('reads the forms the site writes today', () => {
    expect(parseTiers('len <= 100000 ? tier("≤100K", p * 0.1 + c * 0.5 + cr * 0.01 + cc * 0.125 + cc1h * 0.2) : tier(">100K", p * 0.5 + c * 2.5 + cr * 0.05 + cc * 0.625 + cc1h * 1)'))
      .toEqual({ base: { input: 0.1, output: 0.5 }, long: { above: 100_000, input: 0.5, output: 2.5 } })
    expect(parseTiers('len <= 272000\n  ? tier("standard", p * 8 + c * 40 + cr * 0.4 + cc * 20 )\n  : tier("long_context", p * 16 + c * 60 + cr * 0.8 + cc * 40 )'))
      .toEqual({ base: { input: 8, output: 40 }, long: { above: 272_000, input: 16, output: 60 } })
  })

  it('gives one rate for an expression with a single tier', () => {
    expect(parseTiers('tier("base", p * 4 + c * 20 + cr * 0.2 + cc * 5 + cc1h * 8)')).toEqual({ base: { input: 4, output: 20 } })
  })

  it('gives the first two of several tiers', () => {
    expect(parseTiers(`len <= 32000 ? ${SHORT} : len <= 128000 ? ${LONG} : tier("max", p * 9 + c * 9)`))
      .toEqual({ base: { input: 2, output: 10 }, long: { above: 32_000, input: 4, output: 15 } })
  })

  it.each([
    undefined, 7, '', 'tier("base", fixed(0.075))', 'tier("image", fixed(0.04)) * image_count',
    `hour >= 8 ? ${SHORT} : ${LONG}`, `len > 272000 ? ${LONG} : ${SHORT}`, `len <= 272000 ? ${SHORT}`,
    `len <= 272000 ? ${SHORT} : ${LONG} * 2`, `len <= 0 ? ${SHORT} : ${LONG}`,
    `len <= 128000 ? ${SHORT} : len <= 32000 ? ${LONG} : ${LONG}`,
    'tier("base", p * 2)', 'tier("base", p * 2 + c)', `(${SHORT})`,
  ])('refuses an expression it cannot price by input length: %s', (expression) => {
    expect(parseTiers(expression)).toBeUndefined()
  })
})

describe('knownInputLimit', () => {
  it.each(['gpt-5.4', 'gpt-5.6-sol', 'gpt-5.6-luna', 'gpt-6-sol', 'gpt-6.1-terra', 'gpt-6.3-astra', 'GPT-6-Astra'])('holds %s at 272,000 tokens', (model) => {
    expect(knownInputLimit(model)).toBe(272_000)
  })

  it('holds Claude Haiku 5.5 at 100,000 tokens', () => {
    expect(knownInputLimit('claude-haiku-5-5')).toBe(100_000)
    expect(knownInputLimit('claude-haiku-5-5-20260901')).toBe(100_000)
  })

  it.each(['gpt-5', 'gpt-5.2', 'gpt-5.4-mini', 'gpt-4.1', 'gpt-image-2.5-flare', 'claude-opus-5-6', 'claude-haiku-4-5', 'codex-auto-review', 'qwen4-max'])('knows no limit of %s', (model) => {
    expect(knownInputLimit(model)).toBeUndefined()
  })
})
