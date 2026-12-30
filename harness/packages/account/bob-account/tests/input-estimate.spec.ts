import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Message } from '@deepseek-ai/dsh-llm'
import { SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { TokenMeasurement } from '@deepseek-ai/dsh-token-meter'
import { describe, expect, it } from 'vitest'
import { estimateInput, estimateMessages } from '../src/input-estimate.ts'
import type { InputEstimateSource } from '../src/input-estimate.ts'

const user = (text: string): Message => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
const assistant = (text: string): Message => createAssistantMessage({ content: [{ type: 'text', text }], source: { provider: 'p', model: 'm' } })
/** The meter's price: four characters per token. */
const price = (message: Message): number => message.content.reduce((sum, block) => sum + (block.type === 'text' ? block.text.length / 4 : 0), 0)

function source(measurement: Partial<TokenMeasurement>, rest: Partial<InputEstimateSource> = {}): InputEstimateSource {
  return {
    measurement: {
      logRevision: SessionLogOffset(0), baseline: { kind: 'none', tokens: 0 }, surfaceDeltaTokens: 0, totalTokens: 0, surfaceTokens: 0, nodes: [], ...measurement,
    },
    header: { config: { provider: 'p', model: 'm' } }, history: [], replaced: false, incoming: [], price, ...rest,
  }
}
const usage = (tokens: number): Partial<TokenMeasurement> => ({ baseline: { kind: 'usage', tokens, usage: { inputTokens: tokens, outputTokens: 0 } }, totalTokens: tokens })

describe('estimateMessages', () => {
  it.each([
    ['English text', 'word'.repeat(100), 100],
    ['Chinese', '长'.repeat(400), 400],
    ['Japanese kana', 'かなカナ'.repeat(100), 400],
    ['Korean', '한글'.repeat(200), 400],
  ])('counts %s by its script', (_name, text, tokens) => {
    expect(estimateMessages([user(text)], price)).toBe(tokens)
  })
})

describe('estimateInput', () => {
  it('adds what the first request will hold before the log has it', () => {
    expect(estimateInput(source({}, { header: undefined, incoming: [user('长'.repeat(1000))] }))).toBe(31_000)
  })

  it('trusts the reported length up to the last answer and corrects only what follows it', () => {
    const history = [user('长'.repeat(4000)), assistant('长'.repeat(4000)), user('长'.repeat(400))]
    // The meter put the last message at 100 tokens.
    expect(estimateInput(source({ ...usage(50_000), surfaceDeltaTokens: 100, totalTokens: 50_100 }, { history }))).toBe(50_400)
  })

  it('corrects the whole history when no request reported a length', () => {
    const history = [user('长'.repeat(4000)), assistant('长'.repeat(400))]
    expect(estimateInput(source({ baseline: { kind: 'estimated', tokens: 1100 }, totalTokens: 1100 }, { history }))).toBe(4400)
  })

  it('puts the real density of the last request on what a compaction left', () => {
    // 100,000 real tokens the meter priced at 25,000; the compaction left 1,000 of those.
    const measurement = { ...usage(100_000), surfaceTokens: 1_000, surfaceDeltaTokens: -24_000, totalTokens: 76_000 }
    expect(estimateInput(source(measurement, { replaced: true }))).toBe(4_000)
    expect(estimateInput(source(measurement, { replaced: true, incoming: [user('word'.repeat(100))] }))).toBe(4_100)
  })
})
