/** Typed Session events of one fake top-level or subagent Session, for the watcher and service specs. */
import { brandString } from '@deepseek-ai/dsh-brand'
import { createAssistantMessage, createUserMessage, type MessageId, type TextBlock, type ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionSeq, type Session, type SessionId } from '@deepseek-ai/dsh-session'
import type { SessionEvent, TurnEndReason } from '@deepseek-ai/dsh-session/types'
// Type-only: the `schedule` message source kind the Schedule runtime adds.
import type {} from '../../../schedule/schedule/src/runtime.ts'

let sessions = 0

/**
 * A Session that has only its identity and origin.
 * @param origin - `subagent` for a delegated Session.
 * @returns the Session.
 */
export function sessionOf(origin: 'user' | 'subagent' = 'user'): Session {
  return { id: brandString<SessionId>(`notify-session-${String(++sessions)}`), header: { origin } } as Session
}

/** A turn that failed with the message. */
export const failure = (message: string): TurnEndReason => ({ kind: 'error', error: { message, code: 'UNKNOWN' } })

/** A turn the user stopped. */
export const stopped: TurnEndReason = { kind: 'aborted', reason: { kind: 'user' } }

/**
 * Committed events of one Session in order, each passed to `emit`.
 * @param emit - receives each event.
 * @returns writers of the events the watcher reads.
 */
export function eventsOf(emit: (event: SessionEvent) => void) {
  let seq = 0
  const next = () => ({ seq: SessionSeq(++seq), time: 0 })
  const user = (content: TextBlock[], source: { kind: 'user' } | { kind: 'schedule' }, id?: string) => {
    const message = createUserMessage({ content, source })
    emit({ type: 'user/message', ...next(), surfaceOp: 'append', data: id === undefined ? message : { ...message, id: brandString<MessageId>(id) } })
  }
  return {
    start: (turn = 1) => { emit({ type: 'turn/start', ...next(), data: { turn } }) },
    user: (text: string, content: TextBlock[] = [{ type: 'text', text }]) => { user(content, { kind: 'user' }) },
    scheduled: (id: string) => { user([{ type: 'text', text: 'scheduled' }], { kind: 'schedule' }, id) },
    report: (text: string) => {
      const call = { type: 'tool-call' as const, id: brandString<ToolCallId>(`call-${String(seq)}`), name: 'read', arguments: '{}' }
      const message = createAssistantMessage({ content: text === '' ? [call] : [call, { type: 'text', text }], source: { provider: 'mock', model: 'mock' } })
      emit({ type: 'assistant/message', ...next(), surfaceOp: 'append', data: { turn: 1, step: 1, stream: [], message } })
    },
    other: () => { emit({ type: 'step/start', ...next(), data: { turn: 1, step: 1 } }) },
    end: (reason: TurnEndReason, turn = 1) => { emit({ type: 'turn/end', ...next(), data: { turn, reason } }) },
  }
}
