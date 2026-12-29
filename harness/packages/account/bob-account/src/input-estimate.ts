/**
 * Estimate of a request's input length, for a decision that must not be too low. The token meter prices text at a
 * fixed four characters per token, which is far too low for Chinese, Japanese and Korean, so this estimate counts
 * the characters of those scripts as one token each and learns the density of a conversation from its last request.
 * @module dsh-bob-account/input-estimate
 */
import type { Message } from '@deepseek-ai/dsh-llm'
import type { EpochHeader } from '@deepseek-ai/dsh-session'
import type { TokenMeasurement } from '@deepseek-ai/dsh-token-meter'

/** Characters of scripts written without spaces, at about one token each. */
const DENSE_CHARACTERS = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\p{sc=Thai}\u3000-\u303f\uff00-\uffef]/gu
const DENSE_CHARACTER = new RegExp(DENSE_CHARACTERS.source, 'u')
/** Characters per token the token meter assumes. */
const METER_CHARACTERS_PER_TOKEN = 4
/** System prompt and tool schemas of a conversation's first request, which its log does not hold yet. */
const FIRST_REQUEST_TOKENS = 30_000

/**
 * Estimate one character of a text.
 * @param character - one code point.
 * @returns its share of a token.
 */
export function characterTokens(character: string): number {
  return DENSE_CHARACTER.test(character) ? 1 : 1 / METER_CHARACTERS_PER_TOKEN
}

/**
 * Estimate a text by its characters.
 * @param text - the text.
 * @returns its tokens, with one token for each character of a script written without spaces.
 */
export function estimateText(text: string): number {
  const dense = text.match(DENSE_CHARACTERS)?.length ?? 0
  return Math.ceil(dense + (text.length - dense) / METER_CHARACTERS_PER_TOKEN)
}

/** Tokens the meter's price of one message leaves out. */
function undercount(message: Message): number {
  const dense = JSON.stringify(message.content).match(DENSE_CHARACTERS)?.length ?? 0
  return Math.ceil(dense * (1 - 1 / METER_CHARACTERS_PER_TOKEN))
}

/**
 * Estimate messages by their characters.
 * @param messages - the messages.
 * @param price - the meter's price of one message.
 * @returns the messages' tokens, with one token for each character of a script written without spaces.
 */
export function estimateMessages(messages: readonly Message[], price: (message: Message) => number): number {
  return messages.reduce((sum, message) => sum + price(message) + undercount(message), 0)
}

/** What {@link estimateInput} reads. */
export interface InputEstimateSource {
  /** The meter's measurement of the conversation. */
  readonly measurement: TokenMeasurement
  /** Header of the conversation's last request; undefined before the first. */
  readonly header: EpochHeader | undefined
  /** The conversation's messages in request order. */
  readonly history: readonly Message[]
  /** Whether a compaction or a pruning replaced messages since the last request reported its length. */
  readonly replaced: boolean
  /** Messages the next request adds. */
  readonly incoming: readonly Message[]
  /** The meter's price of one message. */
  readonly price: (message: Message) => number
}

/**
 * Estimate the input of a conversation's next request.
 * @param source - the conversation as it stands, and what the request adds.
 * @returns the input in tokens.
 */
export function estimateInput(source: InputEstimateSource): number {
  const { measurement, header, history, replaced, incoming, price } = source
  const added = estimateMessages(incoming, price)
  const missing = (messages: readonly Message[]): number => messages.reduce((sum, message) => sum + undercount(message), 0)
  const { baseline, surfaceTokens, surfaceDeltaTokens, totalTokens } = measurement
  if (baseline.kind !== 'usage') return totalTokens + missing(history) + added + (header === undefined ? FIRST_REQUEST_TOKENS : 0)
  if (!replaced) {
    // The last answer and everything before it are in the length the provider reported.
    return totalTokens + missing(history.slice(history.findLastIndex(message => message.role === 'assistant') + 1)) + added
  }
  // The meter takes the replaced messages off at its own price, which leaves the rest of their real length in the
  // total. The density of the last request puts the real length on what remains.
  const tools = header?.tools === undefined ? 0 : JSON.stringify(header.tools).length / METER_CHARACTERS_PER_TOKEN
  const density = baseline.tokens / Math.max(1, tools + surfaceTokens - surfaceDeltaTokens)
  return Math.ceil(density * (tools + surfaceTokens)) + added
}
