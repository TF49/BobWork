import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { LlmAdapter, type GenerateOptions, type StreamChunk, type ToolCallId } from '@deepseek-ai/dsh-llm'

/** Arguments of the `memory_save` call the first conversation request makes. */
export const SAVED = { title: 'Dev server port', content: 'The dev server listens on port 3100.', kind: 'fact' }

/** The memory the review answer proposes. */
export const EXTRACTED = { title: 'Release branches', content: 'Releases are cut from release/* branches.', kind: 'convention', keywords: ['release'] }

function text(value: string): StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: value },
    { type: 'block-end', index: 0, block: { type: 'text', text: value } },
    { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

function saveCall(): StreamChunk[] {
  const id = brandString<ToolCallId>('call_memory_save')
  const args = JSON.stringify(SAVED)
  return [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id, name: 'memory_save', argumentsDelta: args },
    { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: 'memory_save', arguments: args } },
    { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
}

/**
 * Deterministic adapter for the bob-memory Loader fixture: the first conversation request saves a memory, later
 * conversation requests answer with text, and a review request proposes one memory.
 */
class BobMemoryMockAdapter extends LlmAdapter {
  #conversationRequests = 0

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    if (options.purpose === 'bob-memory-review') {
      yield * text(JSON.stringify({ memories: [EXTRACTED] }))
      return
    }
    if (options.purpose !== undefined) {
      yield * text('untitled')
      return
    }
    this.#conversationRequests += 1
    yield * this.#conversationRequests === 1 ? saveCall() : text('noted')
  }
}

export const name = 'bob-memory-mock-llm'
export const inject = ['llm']

/** Register the test-only `bob-memory-mock` adapter. */
export function apply(ctx: Context): void {
  ctx.llm.registerAdapter(['bob-memory-mock'], new BobMemoryMockAdapter())
}
