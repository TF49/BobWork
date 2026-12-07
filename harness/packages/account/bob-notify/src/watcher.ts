/** Follows each top-level Session's committed events and reports every turn that ends. */
import type { Session, SessionEvent, TurnEndReason } from '@deepseek-ai/dsh-session'
import type { ContentBlock, MessageId } from '@deepseek-ai/dsh-llm'

/** One turn that ended. */
export interface EndedTurn {
  readonly session: Session
  readonly turn: number
  readonly reason: TurnEndReason
  /** Milliseconds from the turn's start to its end. */
  readonly durationMs: number
  /** The latest message the person sent, up to this turn; empty when there is none. */
  readonly request: string
  /** Identity of the scheduled-task message that started the turn; absent for other turns. */
  readonly scheduled?: MessageId
  /** The last text the agent wrote in the turn. */
  readonly report: string
}

interface SessionState {
  startedAt: number
  request: string
  scheduled: MessageId | undefined
  report: string
}

function textOf(content: readonly ContentBlock[]): string {
  return content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n').trim()
}

/** Collects what each live top-level Session's current turn needs for its notification. */
export class TurnWatcher {
  private readonly sessions = new Map<Session, SessionState>()

  /**
   * @param ended - receives each turn that ends.
   * @param now - the current time in milliseconds.
   */
  constructor(private readonly ended: (turn: EndedTurn) => void, private readonly now: () => number = Date.now) {}

  /**
   * Take in one committed Session event.
   * @param session - the Session.
   * @param event - the committed event.
   */
  observe(session: Session, event: SessionEvent): void {
    if (session.header.origin === 'subagent') return
    const state = this.stateOf(session)
    switch (event.type) {
      case 'turn/start':
        state.startedAt = this.now()
        state.scheduled = undefined
        state.report = ''
        return
      case 'user/message': {
        const message = event.data
        // The Schedule package adds the `schedule` source kind through an augmentation its entry types do not carry.
        const kind: string = message.source.kind
        if (kind === 'schedule') {
          state.scheduled = message.id
          return
        }
        const text = textOf(message.content)
        if (message.source.kind === 'user' && text !== '') state.request = text
        return
      }
      case 'assistant/message': {
        const text = textOf(event.data.message.content)
        if (text !== '') state.report = text
        return
      }
      case 'turn/end':
        this.ended({
          session, turn: event.data.turn, reason: event.data.reason, durationMs: this.now() - state.startedAt,
          request: state.request, report: state.report, ...state.scheduled === undefined ? {} : { scheduled: state.scheduled },
        })
        return
      default:
        return
    }
  }

  /**
   * What the Session is working on, for a list of running tasks.
   * @param session - the Session.
   * @returns the scheduled-task message of its current turn, and its latest request.
   */
  describe(session: Session): { readonly scheduled?: MessageId; readonly request: string } {
    const state = this.sessions.get(session)
    if (state === undefined) return { request: '' }
    return { request: state.request, ...state.scheduled === undefined ? {} : { scheduled: state.scheduled } }
  }

  /**
   * Drop a Session that closed.
   * @param session - the closed Session.
   */
  forget(session: Session): void {
    this.sessions.delete(session)
  }

  private stateOf(session: Session): SessionState {
    let state = this.sessions.get(session)
    if (state === undefined) {
      state = { startedAt: this.now(), request: '', scheduled: undefined, report: '' }
      this.sessions.set(session, state)
    }
    return state
  }
}
