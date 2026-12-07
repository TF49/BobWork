import type { Context } from '@deepseek-ai/cordis'
import { LlmAdapter, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'

/** The agent's answer. */
export const ANSWER = 'The weekly report is ready.'

/** Deterministic adapter for the bob-notify Loader fixture: every conversation request answers with one text. */
class BobNotifyMockAdapter extends LlmAdapter {
  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const value = options.purpose === undefined ? ANSWER : 'untitled'
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: value }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: value } }
    yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

export const name = 'bob-notify-mock-llm'
export const inject = ['llm']

/** Register the test-only `bob-notify-mock` adapter. */
export function apply(ctx: Context): void {
  ctx.llm.registerAdapter(['bob-notify-mock'], new BobNotifyMockAdapter())
}
