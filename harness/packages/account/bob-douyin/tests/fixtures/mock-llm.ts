/**
 * Test-only model of the bob-douyin Loader fixture: the first conversation request asks `douyin_analyze` to analyze a
 * shared link, later conversation requests answer with text, and analysis requests answer in the analysis format.
 */
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { LlmAdapter, type GenerateOptions, type StreamChunk, type ToolCallId } from '@deepseek-ai/dsh-llm'
import { ANSWER, awemeId } from './works.ts'

/** The work the conversation shares. */
export const SHARED = awemeId(1)

/** Size of the shared work's video. */
export const SHARED_VIDEO_BYTES = 4_096

/** The share text the model passes to `douyin_analyze`. */
export const SHARE_TEXT = `7.43 复制打开抖音，看看【咖啡博主的作品】 https://www.douyin.com/video/${SHARED}`

function text(value: string): StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: value },
    { type: 'block-end', index: 0, block: { type: 'text', text: value } },
    { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

function analyzeCall(): StreamChunk[] {
  const id = brandString<ToolCallId>('call_douyin_analyze')
  const args = JSON.stringify({ share: SHARE_TEXT })
  return [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id, name: 'douyin_analyze', argumentsDelta: args },
    { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: 'douyin_analyze', arguments: args } },
    { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
}

class BobDouyinMockAdapter extends LlmAdapter {
  #conversationRequests = 0

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    if (options.purpose === 'bob-douyin-analysis') {
      yield * text(JSON.stringify(ANSWER))
      return
    }
    if (options.purpose !== undefined) {
      yield * text('untitled')
      return
    }
    this.#conversationRequests += 1
    yield * this.#conversationRequests === 1 ? analyzeCall() : text('analyzed')
  }
}

export const name = 'bob-douyin-mock-llm'
export const inject = ['llm']

/**
 * Register the test-only `bob-douyin-mock` adapter.
 * @param ctx - the plugin's context.
 */
export function apply(ctx: Context): void {
  ctx.llm.registerAdapter(['bob-douyin-mock'], new BobDouyinMockAdapter())
}
