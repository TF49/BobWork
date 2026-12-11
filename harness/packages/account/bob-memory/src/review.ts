/**
 * Background memory review: collects the user and assistant text of each ordinary Session as it is committed,
 * and after a completed turn and a quiet period asks the Session's model, in one auxiliary request, which new
 * memories the conversation holds. Proposals are saved at once with origin `extracted`. Messages committed before
 * this process started are not reviewed.
 */

import type { Context } from '@deepseek-ai/cordis'
import { BlockAssembler, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, GenerateOptions, Message } from '@deepseek-ai/dsh-llm'
import type { Session, SessionEvent, SessionSeq } from '@deepseek-ai/dsh-session'
import { deadline } from '@deepseek-ai/dsh-timeout'
import { deepFreeze } from '@deepseek-ai/dsh-util-values'
import { extractionSystemPrompt, parseExtractionAnswer, renderExtractionInput } from './extraction-prompt.ts'
import type { ReviewedMessage } from './extraction-prompt.ts'
import { BobMemoryError } from './store.ts'
import type { BobMemoryStore } from './store.ts'
import type { BobMemoryProject } from './types.ts'

/** Reason code of a review that ran past its time limit. */
export const REVIEW_TIMEOUT_CODE = 'BOB_MEMORY_REVIEW_TIMEOUT'

/** Exact model-visible request recorded before one memory review is sent. */
export interface BobMemoryReviewRequestEventData {
  /** Seqs of the `user/message` and `assistant/message` events the request text covers. */
  readonly messageSeqs: SessionSeq[]
  /** Model route of the request. */
  readonly route: { readonly provider: string; readonly model: string }
  /** Exact system prompt. */
  readonly system: string
  /** Exact message list. */
  readonly messages: Message[]
  /** Output-token cap. */
  readonly maxTokens: number
}

/** Settings of the background review. */
export interface ReviewSettings {
  /** Milliseconds without a new turn after a completed turn before the review runs. */
  readonly idleMs: number
  /** Most UTF-8 bytes of one review request's text, existing memories included. */
  readonly maxInputBytes: number
  /** Most characters kept of one message. */
  readonly maxMessageChars: number
  /** Most memories one review saves. */
  readonly maxMemories: number
  /** Output-token cap of the review request. */
  readonly maxOutputTokens: number
  /** Time limit of one review request, in milliseconds. */
  readonly timeoutMs: number
  /** Model route for reviews; when absent, the route of the Session's latest request. */
  readonly route?: { readonly provider: string; readonly model: string }
}

/** What the reviewer needs from the service. */
export interface ReviewDependencies {
  readonly ctx: Context
  readonly store: BobMemoryStore
  readonly settings: ReviewSettings
  /** The project of a Session's current working directory. */
  readonly projectOf: (session: Session) => Promise<BobMemoryProject>
  /** Appends the request record to the Session log. */
  readonly record: (session: Session, data: BobMemoryReviewRequestEventData) => void
}

interface PendingMessage extends ReviewedMessage {
  readonly seq: SessionSeq
}

/** Unreviewed text and the quiet-period timer of one Session. */
interface SessionReview {
  messages: PendingMessage[]
  bytes: number
  timer: NodeJS.Timeout | undefined
}

function blockText(content: readonly ContentBlock[]): string {
  return content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
}

/**
 * Collects the text of ordinary Sessions and runs one review at a time.
 */
export class MemoryReviewer {
  private readonly sessions = new Map<Session, SessionReview>()
  private readonly lifetime = new AbortController()
  private queue: Promise<void> = Promise.resolve()

  constructor(private readonly deps: ReviewDependencies) {}

  /**
   * Take in one committed Session event.
   * @param session - the Session.
   * @param event - the committed event.
   */
  observe(session: Session, event: SessionEvent): void {
    if (session.header.origin === 'subagent') return
    switch (event.type) {
      case 'turn/start':
        this.stopTimer(session)
        return
      case 'user/message':
        if (event.data.source.kind === 'user') this.add(session, event.seq, 'user', blockText(event.data.content))
        return
      case 'assistant/message':
        this.add(session, event.seq, 'assistant', blockText(event.data.message.content))
        return
      case 'turn/end':
        if (event.data.reason.kind === 'completed') this.schedule(session)
        return
      default:
        return
    }
  }

  /**
   * Drop what was collected for a Session that closed.
   * @param session - the closed Session.
   */
  forget(session: Session): void {
    this.stopTimer(session)
    this.sessions.delete(session)
  }

  /**
   * Stop the timers and the running review, and wait for it to end.
   * @returns when no review runs.
   */
  async close(): Promise<void> {
    this.lifetime.abort()
    for (const session of this.sessions.keys()) this.stopTimer(session)
    this.sessions.clear()
    await this.queue
  }

  private add(session: Session, seq: SessionSeq, role: ReviewedMessage['role'], text: string): void {
    if (text.trim() === '') return
    const review = this.sessions.get(session) ?? { messages: [], bytes: 0, timer: undefined }
    this.sessions.set(session, review)
    review.messages.push({ seq, role, text })
    review.bytes += Buffer.byteLength(text, 'utf8')
    // Older text than one request can carry would never be sent.
    while (review.bytes > this.deps.settings.maxInputBytes && review.messages.length > 1) {
      const dropped = review.messages.shift() as PendingMessage
      review.bytes -= Buffer.byteLength(dropped.text, 'utf8')
    }
  }

  private stopTimer(session: Session): void {
    const review = this.sessions.get(session)
    if (review?.timer === undefined) return
    clearTimeout(review.timer)
    review.timer = undefined
  }

  private schedule(session: Session): void {
    const review = this.sessions.get(session)
    if (review === undefined || !review.messages.some(message => message.role === 'user') || this.lifetime.signal.aborted) return
    this.stopTimer(session)
    review.timer = setTimeout(() => {
      review.timer = undefined
      const messages = review.messages
      review.messages = []
      review.bytes = 0
      this.queue = this.queue.then(() => this.review(session, messages)).catch((error: unknown) => {
        this.deps.ctx.logger.warn('bob-memory: review failed: %s', String(error))
      })
    }, this.deps.settings.idleMs)
    review.timer.unref()
  }

  private async review(session: Session, messages: readonly PendingMessage[]): Promise<void> {
    const { ctx, store, settings } = this.deps
    const signal = this.lifetime.signal
    if (signal.aborted) return
    const header = session.requestHeader()?.config
    const route = settings.route ?? (header === undefined ? undefined : { provider: header.provider, model: header.model })
    if (route === undefined) return
    const project = await this.deps.projectOf(session)
    const memories = (await store.list(project)).memories
    const input = renderExtractionInput(memories, messages, settings.maxInputBytes, settings.maxMessageChars)
    if (input === undefined) return
    const system = extractionSystemPrompt(settings.maxMemories)
    const requestMessages: Message[] = [createUserMessage({ content: [{ type: 'text', text: input }], source: { kind: 'bob-memory-review' } })]
    using limit = deadline(signal, settings.timeoutMs, REVIEW_TIMEOUT_CODE)
    const call = await ctx.llm.prepareCall({ ...route, maxTokens: settings.maxOutputTokens }, limit.signal)
    const options: GenerateOptions = deepFreeze({
      ...call.config, messages: requestMessages, system, sessionId: session.id, purpose: 'bob-memory-review', signal: limit.signal,
    })
    this.deps.record(session, {
      messageSeqs: messages.map(message => message.seq), route, system, messages: requestMessages, maxTokens: settings.maxOutputTokens,
    })
    const assembler = new BlockAssembler()
    for await (const chunk of call.stream(options)) {
      limit.signal.throwIfAborted()
      assembler.push(chunk)
    }
    limit.signal.throwIfAborted()
    const answer = parseExtractionAnswer(blockText(assembler.blocks()), settings.maxMemories)
    if ('error' in answer) {
      ctx.logger.warn('bob-memory: review answer of session %s ignored: %s', session.id, answer.error)
      return
    }
    const active = new Set<string>(memories.map(memory => memory.id))
    for (const proposal of answer) {
      try {
        const replaces = proposal.replaces.filter(id => active.has(id))
        const saved = await store.save(project, proposal, { origin: 'extracted', sessionId: session.id }, replaces)
        for (const replaced of saved.replaced) active.delete(replaced.id)
        active.add(saved.record.id)
        if (!saved.existed) ctx.logger.info('bob-memory: saved %s from session %s', saved.record.id, session.id)
      } catch (error) {
        if (!(error instanceof BobMemoryError)) throw error
        ctx.logger.warn('bob-memory: a reviewed memory of session %s was not saved: %s', session.id, error.message)
      }
    }
  }
}
