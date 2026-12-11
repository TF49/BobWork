/**
 * Turn-scoped acceptance Definition: the recorded request and outcome of the check of each turn, published as the
 * turn's `bobAcceptance` value. Records are validated, since they are read from the Session log.
 */
import type { ConversationNodeDefinition } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { requestFieldsSchema, resultSchema } from '../outcome.ts'
import type { BobAcceptanceOutcome } from '../types.ts'

/** What the Session log holds about the check of one turn. */
export interface AcceptanceTurnData {
  /** When the latest request was recorded, in epoch milliseconds, and its time limit. */
  readonly request?: { readonly at: number; readonly timeoutMs: number }
  /** The latest outcome. */
  readonly outcome?: BobAcceptanceOutcome
}

declare module '@deepseek-ai/dsh-client-ui-conversation/client' {
  interface ConversationTurnDataMap {
    /** The request and outcome of the turn's delivery check. */
    bobAcceptance: AcceptanceTurnData
  }
}

interface AcceptanceState {
  readonly turn: number
  readonly data: AcceptanceTurnData
}

/** Turn-local acceptance accumulator; it publishes no view Node. */
export const acceptanceDefinition: ConversationNodeDefinition<AcceptanceState> = {
  kind: 'bobAcceptance',
  match: (event) => {
    if (event.type === 'turn/start') return { id: String(event.data.turn), role: 'start' }
    if (event.type === 'bob-acceptance/request') {
      const fields = requestFieldsSchema.safeParse(event.data)
      return fields.success ? { id: String(fields.data.turn), role: 'update' } : null
    }
    if (event.type === 'bob-acceptance/result') {
      const result = resultSchema.safeParse(event.data)
      return result.success ? { id: String(result.data.turn), role: 'update' } : null
    }
    return null
  },
  start: (_context, match) => {
    if (match.event.type !== 'turn/start') throw new Error('bob-acceptance start requires turn/start')
    return { turn: match.event.data.turn, data: {} }
  },
  update: (context, match) => {
    const { event } = match
    if (event.type === 'bob-acceptance/request') {
      const fields = requestFieldsSchema.parse(event.data)
      // A newer request replaces the outcome of an older one.
      return { turn: context.state.turn, data: { request: { at: event.time, timeoutMs: fields.timeoutMs } } }
    }
    if (event.type !== 'bob-acceptance/result') return context.state
    return { turn: context.state.turn, data: { ...context.state.data, outcome: resultSchema.parse(event.data).outcome } }
  },
  buildLocationData: (context, scope, previous) => {
    if (scope !== 'turn' || context.state === undefined) return null
    const { data } = context.state
    if (data.request === undefined && data.outcome === undefined) return null
    if (previous?.kind === 'turn' && previous.key === 'bobAcceptance' && previous.value === data) return previous
    return { kind: 'turn', turn: context.state.turn, key: 'bobAcceptance', value: data }
  },
}
