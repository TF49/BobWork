/**
 * Billing tiers of a model the site prices by an expression. The site writes the tiers of a token-priced model as
 * `len <= 272000 ? tier("standard", p * 2 + c * 10 + …) : tier("long_context", p * 4 + c * 15 + …)`: `len` is the
 * whole input of one request, cached tokens included, and the factors are US dollars per million tokens, `p` for input
 * and `c` for output. One request is billed by one tier.
 *
 * Only this form is read. An expression that prices by anything else, such as the time of day or the number of
 * images, has no input tiers to show or to stay within.
 * @module dsh-bob-account/tiers
 */

/** What one tier bills, in US dollars per million tokens. */
export interface TierRate {
  readonly input: number
  readonly output: number
}

/** The tiers of one model that a conversation chooses between. */
export interface BobTiers {
  /** The first tier, or the only one. */
  readonly base: TierRate
  /** The tier of a longer request; absent when every input length costs the same. */
  readonly long?: TierRate & {
    /** Longest input in tokens the first tier bills. */
    readonly above: number
  }
}

const CONDITION = /^len\s*(<=?)\s*(\d+)\s*\?\s*/u
const TIER = /^tier\(\s*"[^"]*"\s*,([^()"]*)\)\s*/u
const TERM = /^([a-z][a-z0-9_]*)\s*\*\s*(\d+(?:\.\d+)?)$/u

/** The input and output rates of one tier's sum; undefined when a term is not a factor of a token count. */
function rateOf(sum: string): TierRate | undefined {
  const factors = new Map<string, number>()
  for (const part of sum.split('+')) {
    const term = TERM.exec(part.trim())
    if (term === null) return undefined
    factors.set(term[1] as string, Number(term[2]))
  }
  const input = factors.get('p')
  const output = factors.get('c')
  return input === undefined || output === undefined ? undefined : { input, output }
}

/**
 * Read the input tiers of a billing expression. Of three or more tiers, the first two are given: the one a
 * conversation stays in, and the one it enters first.
 * @param expression - the site's expression.
 * @returns the tiers, or undefined when the expression does not price tokens by input length alone.
 */
export function parseTiers(expression: unknown): BobTiers | undefined {
  if (typeof expression !== 'string') return undefined
  let rest = expression.trim().replace(/^v1:\s*/u, '')
  const bounds: number[] = []
  const rates: TierRate[] = []
  for (;;) {
    const condition = CONDITION.exec(rest)
    if (condition !== null) {
      const bound = Number(condition[2]) - (condition[1] === '<' ? 1 : 0)
      // Conditions are tried in order, so one that is not above the last never applies.
      if (!Number.isSafeInteger(bound) || bound <= (bounds.at(-1) ?? 0)) return undefined
      bounds.push(bound)
      rest = rest.slice(condition[0].length)
    }
    const tier = TIER.exec(rest)
    const rate = tier === null ? undefined : rateOf(tier[1] as string)
    if (tier === null || rate === undefined) return undefined
    rates.push(rate)
    rest = rest.slice(tier[0].length)
    if (condition === null) break
    if (!rest.startsWith(':')) return undefined
    rest = rest.slice(1).trimStart()
  }
  if (rest !== '') return undefined
  const [base, long] = rates as [TierRate, TierRate?]
  const above = bounds[0]
  return long === undefined || above === undefined ? { base } : { base, long: { above, ...long } }
}

/**
 * Longest input of the first tier of the models known to have tiers, used until the site's own tiers are read. The
 * vendors' price lists state the same limits.
 */
const KNOWN_INPUT_LIMITS: readonly { readonly model: RegExp; readonly limit: number }[] = [
  { model: /^gpt-(?:5\.[4-9]|[6-9](?:\.\d+)?)(?:-|$)(?!.*(?:mini|nano|image))/u, limit: 272_000 },
  { model: /^claude-haiku-5-5(?:-|$)/u, limit: 100_000 },
]

/**
 * The first tier's limit of a model whose tiers the site has not given yet.
 * @param model - model id.
 * @returns the longest input in tokens, or undefined for a model not known to have tiers.
 */
export function knownInputLimit(model: string): number | undefined {
  const id = model.toLowerCase()
  return KNOWN_INPUT_LIMITS.find(entry => entry.model.test(id))?.limit
}
