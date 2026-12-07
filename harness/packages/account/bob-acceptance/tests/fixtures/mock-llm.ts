import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { LlmAdapter, type GenerateOptions, type StreamChunk, type ToolCallId } from '@deepseek-ai/dsh-llm'

/** The file the turn writes. */
export const REPORT = { file_path: 'report.md', content: '# Weekly report\n\n| Task | Status |\n| --- | --- |\n| Login page | Done |\n' }

/** The checking model's answer. */
export const VERDICT = {
  verdict: 'partial',
  summary: 'The report has the table but no summary.',
  checks: [
    { requirement: 'A table of the tasks', result: 'met', evidence: 'Lines 3-5 hold the table.', sources: ['report.md:3-5'] },
    { requirement: 'A closing summary', result: 'unmet', evidence: 'The file ends after the table.', sources: ['agent report'] },
  ],
}

function text(value: string): StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: value },
    { type: 'block-end', index: 0, block: { type: 'text', text: value } },
    { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

function writeCall(): StreamChunk[] {
  const id = brandString<ToolCallId>('call_write_report')
  const args = JSON.stringify(REPORT)
  return [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id, name: 'write', argumentsDelta: args },
    { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: 'write', arguments: args } },
    { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
}

/**
 * Deterministic adapter for the bob-acceptance Loader fixture: the first conversation request writes a report, the
 * next one reports it, and a check request answers with a verdict.
 */
class BobAcceptanceMockAdapter extends LlmAdapter {
  #conversationRequests = 0

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    if (options.purpose === 'bob-acceptance') {
      yield * text(`\`\`\`json\n${JSON.stringify(VERDICT)}\n\`\`\``)
      return
    }
    if (options.purpose !== undefined) {
      yield * text('untitled')
      return
    }
    this.#conversationRequests += 1
    yield * this.#conversationRequests === 1 ? writeCall() : text('Wrote report.md with the task table.')
  }
}

export const name = 'bob-acceptance-mock-llm'
export const inject = ['llm']

/** Register the test-only `bob-acceptance-mock` adapter. */
export function apply(ctx: Context): void {
  ctx.llm.registerAdapter(['bob-acceptance-mock'], new BobAcceptanceMockAdapter())
}
