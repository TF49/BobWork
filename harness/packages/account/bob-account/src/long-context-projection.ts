/**
 * What a conversation's log tells about long context: the person's choice, the requests that passed the model's first
 * price, and whether messages were replaced since the last request reported its length.
 * @module dsh-bob-account/long-context-projection
 */
import { lastAssistantStreamChunk } from '@deepseek-ai/dsh-llm'
import type { TokenUsage } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-compaction/types'
import { z } from 'zod'
import type { BobInputOverrun, BobLongContextProjection } from './types.ts'

/** Most turns whose overrun is kept; older turns no longer show one. */
const MAX_OVERRUNS = 20

const count = z.number().int().nonnegative()
const overrunSchema = z.object({ turn: count, tokens: count, limit: count }).strict()
const stateSchema = z.object({
  enabled: z.boolean(),
  overruns: z.array(overrunSchema),
  turn: count,
  /** Input limit of the latest request; null when it had none. */
  limit: count.nullable(),
  /** The turn's latest summary request, when no limit was recorded yet; the next request names the one it passed. */
  unlimited: z.object({ provider: z.string(), model: z.string(), tokens: count }).strict().nullable(),
  replaced: z.boolean(),
}).strict()

/** Host state of the projection. */
export type LongContextState = z.infer<typeof stateSchema>

/** Usage of one finished model request in the log. */
function usageOf(event: SessionEvent): TokenUsage | undefined {
  if (event.type === 'compaction/summary') return event.data.usage
  if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt') return undefined
  return (event.type === 'assistant/message' ? event.data.usage : undefined) ?? lastAssistantStreamChunk(event.data.stream, 'usage')?.usage
}

/** Record a request that passed the limit; a turn keeps its longest one. */
function withOverrun(overruns: BobInputOverrun[], overrun: BobInputOverrun): BobInputOverrun[] {
  const last = overruns.at(-1)
  if (last?.turn !== overrun.turn) return [...overruns, overrun].slice(-MAX_OVERRUNS)
  return last.tokens >= overrun.tokens ? overruns : [...overruns.slice(0, -1), overrun]
}

function apply(state: LongContextState, event: SessionEvent): LongContextState {
  if (event.type === 'bob-account/long-context') {
    return event.data.enabled === state.enabled ? state : { ...state, enabled: event.data.enabled }
  }
  if (event.type === 'turn/start') return { ...state, turn: event.data.turn, unlimited: null }
  if (event.type === 'request/context') {
    const { provider, model, inputLimit: limit = null } = event.data
    const { unlimited: summary } = state
    // Closing long context compacts at the length it was open for, before the limit is recorded.
    const passed = limit !== null && summary?.provider === provider && summary.model === model && summary.tokens > limit
    const overruns = passed ? withOverrun(state.overruns, { turn: state.turn, tokens: summary.tokens, limit }) : state.overruns
    return limit === state.limit && overruns === state.overruns ? state : { ...state, limit, overruns, unlimited: null }
  }
  let next = state
  const usage = usageOf(event)
  if (usage !== undefined) {
    const tokens = usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
    if (state.limit === null) {
      if (event.type === 'compaction/summary') next = { ...next, unlimited: { provider: event.data.provider, model: event.data.model, tokens } }
    } else if (tokens > state.limit) {
      const overruns = withOverrun(state.overruns, { turn: state.turn, tokens, limit: state.limit })
      if (overruns !== state.overruns) next = { ...next, overruns }
    }
  }
  let { replaced } = next
  if (event.type === 'assistant/message') replaced = false
  else if (event.surfaceOp !== undefined && event.surfaceOp !== 'append') replaced = true
  return replaced === next.replaced ? next : { ...next, replaced }
}

const views = new WeakMap<LongContextState['overruns'], BobLongContextProjection>()

/** The client view, the same object while neither the choice nor the overruns change. */
function view({ enabled, overruns }: LongContextState): BobLongContextProjection {
  const known = views.get(overruns)
  if (known?.enabled === enabled) return known
  const fresh = { enabled, overruns }
  views.set(overruns, fresh)
  return fresh
}

/** The long-context projection of every conversation. */
export const longContextProjection = {
  key: 'longContext',
  stateVersion: 1,
  stateSchema,
  init: (): LongContextState => ({ enabled: false, overruns: [], turn: 0, limit: null, unlimited: null, replaced: false }),
  apply,
  wire: { viewSchema: z.object({ enabled: z.boolean(), overruns: z.array(overrunSchema) }).strict(), view, summary: false },
} satisfies ProjectionDefinition<'longContext', LongContextState>
