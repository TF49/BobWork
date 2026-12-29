/**
 * Long context of a conversation. A model billed in tiers charges a whole request at a higher price once its input
 * passes the first tier, so a conversation stays within that tier until the person opens long context for it.
 *
 * The limit reaches the rest of the Host through `agent/input-limit`: compaction starts below it and the context
 * meter measures against it. A step whose request would still pass it is shortened before it is sent.
 * @module dsh-bob-account/long-context
 */
import { setTimeout as sleep } from 'node:timers/promises'
import type { Context, Logger } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-compaction'
import { LlmError } from '@deepseek-ai/dsh-llm'
import type { LlmFailure, UserMessage } from '@deepseek-ai/dsh-llm'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-session-store'
import type {} from '@deepseek-ai/dsh-spill'
import type {} from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-token-meter'
import { estimateInput, estimateMessages } from './input-estimate.ts'
import { longContextProjection } from './long-context-projection.ts'
import type { LongContextState } from './long-context-projection.ts'
import { shortenMessage } from './long-message.ts'

/** What {@link LongContext} takes from the account service. */
export interface LongContextOptions {
  /** Longest input in tokens at the model's first price; undefined when no limit applies. */
  readonly inputLimitOf: (provider: string, model: string) => number | undefined
  /** Tokens a message that was too long keeps in the conversation. */
  readonly longMessageKeepTokens: number
  /** Attempts of the compaction before a request past the limit. */
  readonly compactionAttempts: number
  /** Milliseconds before its second attempt, doubled before each further one. */
  readonly compactionRetryDelayMs: number
}

/** Token count as messages write it. */
function thousands(tokens: number): string {
  return `${String(Math.ceil(tokens / 1000))}K`
}

type EnterDecision = Extract<PreStepDecision, { kind: 'enter' }>

/** Keeps each conversation within its model's first tier until long context is opened for it. */
export class LongContext {
  private projection: ProjectionHandle<LongContextState> | undefined

  /**
   * @param ctx - the account service's context.
   * @param options - the models' limits, and how a request is brought within them.
   * @param log - the account service's logger.
   */
  constructor(private readonly ctx: Context, private readonly options: LongContextOptions, private readonly log: Logger) {
    ctx.inject(['sessionProjections'], async (scope) => {
      scope.effect(() => () => { this.projection = undefined }, 'bob-account: long-context projection')
      this.projection = await scope.sessionProjections.register(longContextProjection)
    })
    ctx.on('agent/input-limit', ({ agent, provider, model }, next) => {
      const other = next()
      const own = this.limitOf(agent, provider, model)
      return own === undefined ? other : Math.min(own, other ?? own)
    })
    // Runs around the compaction before a step, so it sees what the request will hold.
    ctx.on('agent/pre-step', async ({ agent, signal, modelSelection }, next): Promise<PreStepDecision> => {
      const decision = await next()
      // A step that already carries a failure sends no request.
      if (decision.kind === 'reject' || decision.failure !== undefined) return decision
      const limit = this.limitOf(agent, modelSelection.provider, modelSelection.model)
      return limit === undefined ? decision : this.fit(agent, decision, modelSelection.model, limit, signal)
    }, { prepend: true })
  }

  /**
   * Open or close long context for the conversation an agent belongs to. The choice applies from the next request.
   * @param agent - the conversation's agent, or a subagent of it.
   * @param enabled - whether requests may pass the first tier.
   * @param signal - cancellation before the choice is recorded.
   * @returns fulfillment once the choice is stored.
   */
  async set(agent: Agent, enabled: boolean, signal?: AbortSignal): Promise<void> {
    const { session } = this.rootOf(agent)
    signal?.throwIfAborted()
    if (this.enabled(agent) !== enabled) session.append('bob-account/long-context', { enabled })
    await this.ctx.get('sessions')?.flush(session)
  }

  /** The conversation's own agent; its choice covers the subagents it started. */
  private rootOf(agent: Agent): Agent {
    try {
      return this.ctx.get('subagents')?.rootOf(agent) ?? agent
    } catch (_withoutOwner: unknown) {
      // An agent whose parent is not running has no root to ask, so its own record counts.
      return agent
    }
  }

  private enabled(agent: Agent): boolean {
    return this.projection?.stateOf(this.rootOf(agent).session).enabled === true
  }

  /** The input limit of an agent's requests to one model; undefined while long context is open or without tiers. */
  private limitOf(agent: Agent, provider: string, model: string): number | undefined {
    const limit = this.options.inputLimitOf(provider, model)
    return limit === undefined || this.enabled(agent) ? undefined : limit
  }

  /** Estimated input of the agent's next request; undefined when none follows or nothing can measure it. */
  private estimate(agent: Agent, incoming: readonly UserMessage[]): number | undefined {
    const meter = this.ctx.get('tokenMeter')
    if (meter === undefined) return undefined
    const { session } = agent
    const history = session.deriveMessages()
    // The driver also runs the pre-step chain after a turn's last answer, when no request follows.
    if (incoming.length === 0 && history.at(-1)?.role === 'assistant') return undefined
    return estimateInput({
      measurement: meter.measure(session), header: session.requestHeader(), history, incoming,
      replaced: this.projection?.stateOf(session).replaced === true,
      price: message => meter.estimateMessage(message),
    })
  }

  /**
   * Bring a step's request within the limit: compact the conversation, and shorten new messages that are too long.
   * @returns the decision with the messages that fit, or with the failure the step ends with when nothing helped.
   */
  private async fit(agent: Agent, decision: EnterDecision, model: string, limit: number, signal: AbortSignal): Promise<PreStepDecision> {
    let { messages } = decision
    const before = this.estimate(agent, messages)
    if (before === undefined || before <= limit) return decision
    let tokens = before
    let refused: LlmFailure | undefined
    // Compacting the history cannot make room for messages that alone pass the limit.
    for (const measure of this.priceOf(messages) > limit ? ['shorten', 'compact'] as const : ['compact', 'shorten'] as const) {
      if (measure === 'compact') refused = await this.compact(agent, signal)
      else messages = await this.shorten(agent, messages)
      tokens = this.estimate(agent, messages) ?? 0
      this.log.info('long context: a request for %s of about %d tokens passes the limit of %d; %s left %d', model, before, limit, measure, tokens)
      if (tokens <= limit) return { ...decision, messages }
    }
    // The step ends with the failure in place of its request, so its messages stay in the conversation.
    return { ...decision, messages, failure: refused ?? {
      code: 'LONG_CONTEXT_REQUIRED',
      message: `自动压缩后，这次请求的输入仍约 ${thousands(tokens)} token，超过 ${model} 第一档价格的上限 ${thousands(limit)}，没有发送。`,
    } }
  }

  /** Estimated tokens of messages the next request adds. */
  private priceOf(messages: readonly UserMessage[]): number {
    const meter = this.ctx.get('tokenMeter')
    return meter === undefined ? 0 : estimateMessages(messages, message => meter.estimateMessage(message))
  }

  /**
   * Compact the conversation below its usual threshold, again when an attempt fails.
   * @returns the model failure of the last attempt; undefined when compaction ran or failed for another reason.
   */
  private async compact(agent: Agent, signal: AbortSignal): Promise<LlmFailure | undefined> {
    const compaction = this.ctx.get('compaction')
    const { compactionAttempts, compactionRetryDelayMs } = this.options
    for (let attempt = 1; ; attempt++) {
      try {
        await compaction?.compactIfNeeded(agent, 'context-overflow', signal)
        return undefined
      } catch (error) {
        signal.throwIfAborted()
        this.log.warn('long context: compaction attempt %d of %d failed: %s', attempt, compactionAttempts, error instanceof Error ? error.message : String(error))
        if (attempt >= compactionAttempts) return error instanceof LlmError ? error.failure : undefined
      }
      await sleep(compactionRetryDelayMs * 2 ** (attempt - 1), undefined, { signal })
    }
  }

  /** Move the text of messages that are too long into files; a text that cannot be stored stays whole. */
  private async shorten(agent: Agent, messages: UserMessage[]): Promise<UserMessage[]> {
    const store = this.ctx.get('spillStore')
    if (store === undefined) return messages
    const owner = { sessionId: agent.session.header.id }
    try {
      return await Promise.all(messages.map(message => shortenMessage(message, {
        keepTokens: this.options.longMessageKeepTokens,
        save: content => store.saveText({ owner, source: { kind: 'message', messageId: message.id, label: 'message' }, suggestedName: 'message.txt', content }),
      })))
    } catch (error) {
      this.log.warn('long context: a long message could not be stored: %s', error instanceof Error ? error.message : String(error))
      return messages
    }
  }
}
