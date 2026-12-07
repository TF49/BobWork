/** Request metadata exposed to pi-ai transport-header contributors. */

import type { GenerateOptions, TokenUsage } from '@deepseek-ai/dsh-llm'

/** Model-hidden routing metadata from the exact prepared adapter call. */
export interface PiAiRequestHeaderContext extends Readonly<Pick<GenerateOptions<string>,
  'provider' | 'model' | 'sessionId' | 'purpose'>> {
  /** Resolved endpoint of the model selected for this call. */
  readonly baseURL: string
}

/** One inference call the provider answered: its routing metadata, the HTTP status and headers, and its usage. */
export interface PiAiResponseRecord extends PiAiRequestHeaderContext {
  /** HTTP status of the provider's answer. */
  readonly status: number
  /** Response headers as pi-ai reports them. */
  readonly headers: Readonly<Record<string, string>>
  /** The last token usage the stream reported; absent when it ended before reporting any. */
  readonly usage?: TokenUsage
}
