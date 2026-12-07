/**
 * Session events of the delivery acceptance check: the exact request sent to the checking model and the outcome
 * the conversation's card shows.
 * @module dsh-bob-acceptance/types
 */
import type { Message } from '@deepseek-ai/dsh-llm/types'

/** How well the deliverables meet the request as a whole. */
export type BobAcceptanceVerdict = 'pass' | 'partial' | 'fail'

/** How well the deliverables meet one requirement; `unknown` when the delivered content cannot show it. */
export type BobAcceptanceCheckResult = 'met' | 'partial' | 'unmet' | 'unknown'

/** One requirement of the request and what the deliverables show about it. */
export interface BobAcceptanceCheck {
  /** The requirement, in the language of the request. */
  requirement: string
  /** How well the deliverables meet it. */
  result: BobAcceptanceCheckResult
  /** What in the deliverables shows the result. */
  evidence: string
  /** Where the evidence is: a delivered file's path, optionally with `:line` or `:start-end`, or `agent report`. */
  sources: string[]
}

/** Why a check gave no verdict. */
export type BobAcceptanceFailure = 'invalid-answer' | 'request-failed' | 'timeout'

/** The outcome of one check. */
export type BobAcceptanceOutcome =
  | {
    kind: 'checked'
    verdict: BobAcceptanceVerdict
    /** One or two sentences on the whole delivery, in the language of the request. */
    summary: string
    checks: BobAcceptanceCheck[]
  }
  | { kind: 'failed'; reason: BobAcceptanceFailure }
  /** Spending reached a cap of the Bob API account, so no request was sent. */
  | { kind: 'skipped'; reason: 'spending-cap' }

/** Exact model-visible request of one check, recorded before it is sent. */
export interface BobAcceptanceRequestEventData {
  /** The checked turn. */
  turn: number
  /** Absolute paths of the delivered files the request lists, with or without their content. */
  files: string[]
  /** Model route of the request. */
  route: { provider: string; model: string }
  /** Exact system prompt. */
  system: string
  /** Exact message list. */
  messages: Message[]
  /** Output-token cap. */
  maxTokens: number
  /** Time limit of the request in milliseconds; a request without a result after it was interrupted. */
  timeoutMs: number
}

/** Outcome of one check. */
export interface BobAcceptanceResultEventData {
  /** The checked turn. */
  turn: number
  /** What the check found, or why it found nothing. */
  outcome: BobAcceptanceOutcome
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /** Log-only record of one delivery acceptance request, written before it is sent. */
    'bob-acceptance/request': BobAcceptanceRequestEventData
    /** Log-only outcome of one delivery acceptance check, shown as a card under the checked turn. */
    'bob-acceptance/result': BobAcceptanceResultEventData
  }
}
