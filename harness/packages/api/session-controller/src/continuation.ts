/** Constant-size continuation eligibility over the complete durable Session. */
import type {} from './types.ts'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type { SessionSeq } from '@deepseek-ai/dsh-session/types'
import { brandNumber } from '@deepseek-ai/dsh-brand'
import { z } from 'zod'

// Explicit manual requests use a fixed product policy, independent of automatic retry configuration.
const CONTINUABLE_FAILURES: ReadonlySet<string> = new Set([
  'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT', 'EMPTY_RESPONSE', 'STREAM_CLOSED', 'INVALID_TOOL_ARGUMENTS',
  // Choosing another key or model lets the same turn go on.
  'MODEL_GROUP_UNAVAILABLE', 'MODEL_NOT_IN_GROUP',
])

const endingSchema = z.number().int().nonnegative().transform(brandNumber<SessionSeq>).nullable()
const stateSchema = z.object({
  admitted: z.boolean(),
  /** What became of the last step's request; `unsent` until an attempt settles. */
  request: z.enum(['unsent', 'failed', 'answered']),
  ending: endingSchema,
})

/** Recoverable manual-continuation facts over admitted user input and empty retry messages. */
export type ContinuationState = z.infer<typeof stateSchema>

const EMPTY: ContinuationState = { admitted: false, request: 'unsent', ending: null }

function withRequest(state: ContinuationState, request: ContinuationState['request']): ContinuationState {
  return state.request === request ? state : { ...state, request }
}

/**
 * Eligibility requires admitted human work whose last step failed without an answer. A request that was never sent can
 * be sent again whatever stopped it; one the model service refused needs a code of the manual policy.
 */
export const continuationProjectionDefinition = {
  key: 'conversationContinuation',
  stateVersion: 5,
  stateSchema,
  init: (): ContinuationState => EMPTY,
  apply: (state, event) => {
    switch (event.type) {
      case 'turn/start':
        return EMPTY
      case 'step/start':
        return withRequest(state, 'unsent')
      case 'assistant/message':
        return withRequest(state, 'answered')
      case 'assistant/attempt':
        return withRequest(state, 'failed')
      case 'user/message':
        return !state.admitted && event.surfaceOp === 'append'
          && ((event.data.source.kind === 'user' && event.data.content.length > 0)
            || (event.data.source.kind === 'retry' && event.data.content.length === 0))
          ? { ...state, admitted: true } : state
      case 'turn/end': {
        const { reason } = event.data
        const continuable = reason.kind === 'error' && state.admitted
          && (state.request === 'unsent' || (state.request === 'failed' && CONTINUABLE_FAILURES.has(reason.error.code)))
        return continuable ? { ...EMPTY, ending: event.seq } : EMPTY
      }
      default:
        return state
    }
  },
  wire: {
    viewSchema: endingSchema,
    view: (state: ContinuationState) => state.ending,
  },
} satisfies ProjectionDefinition<'conversationContinuation', ContinuationState>
