/**
 * Spending caps: the saved caps, the question asked when spending reaches one, and what the answer means. The
 * question is in Chinese, the language of the Bob API site.
 * @module dsh-bob-usage/limits
 */
import { readFile } from 'node:fs/promises'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import type { LlmFailure } from '@deepseek-ai/dsh-llm/types'
import type { AskUserQuestionAnswer, AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions/types'
import { z } from 'zod'
import type { BobSpendingLimits, BobUsageCurrency } from './types.ts'

/** Which cap was reached. */
export type CapKind = 'task' | 'daily'

/** What the user chose when spending reached a cap. */
export type CapAnswer = { readonly action: 'continue' } | { readonly action: 'raise'; readonly limit: number } | { readonly action: 'stop' }

/** Answer labels; they are also the values the answer carries. */
export const CAP_OPTIONS = { continue: '继续', raise: '提高上限', stop: '停止' } as const

/** Largest cap accepted, in either currency. */
export const MAX_LIMIT = 1_000_000

const amount = z.number().positive().max(MAX_LIMIT).nullable()

/** Wire and file validation of spending caps. */
export const limitsSchema = z.object({ task: amount, daily: amount, currency: z.enum(['CNY', 'USD']) })

/** The caps file. */
export class LimitsFile {
  /** @param file - absolute path of the caps file. */
  constructor(private readonly file: string) {}

  /**
   * Read the caps.
   * @returns the saved caps; undefined when none were saved or the file is not valid.
   */
  async read(): Promise<BobSpendingLimits | undefined> {
    let text: string
    try {
      text = await readFile(this.file, 'utf8')
    } catch (_missing) {
      // No caps were saved yet.
      return undefined
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch (_notJson) {
      // A damaged file counts as no caps; saving caps replaces it.
      return undefined
    }
    const limits = limitsSchema.safeParse(parsed)
    return limits.success ? limits.data : undefined
  }

  /**
   * Save the caps.
   * @param limits - validated caps.
   */
  async write(limits: BobSpendingLimits): Promise<void> {
    await writeFileAtomic(this.file, `${JSON.stringify(limits)}\n`, { mode: 0o600, dirMode: 0o700 })
  }
}

/**
 * Show an amount the way the site does.
 * @param value - the amount.
 * @param currency - its currency.
 * @returns e.g. `¥0.52`; amounts under a cent keep four decimals.
 */
export function money(value: number, currency: BobUsageCurrency): string {
  return `${currency === 'CNY' ? '¥' : '$'}${value > 0 && value < 0.01 ? value.toFixed(4) : value.toFixed(2)}`
}

/**
 * The cap offered when the user chooses to raise it: twice the cap, and at least half again what was spent,
 * rounded up to two significant digits.
 * @param limit - the cap reached.
 * @param spent - the amount spent.
 * @returns the raised cap.
 */
export function raisedLimit(limit: number, spent: number): number {
  const wanted = Math.max(limit * 2, spent * 1.5)
  const step = 10 ** (Math.floor(Math.log10(wanted)) - 1)
  return Math.min(MAX_LIMIT, Math.ceil(wanted / step - 1e-9) * step)
}

/**
 * The question asked when spending reaches a cap.
 * @param kind - which cap.
 * @param spent - the amount spent.
 * @param limit - the cap.
 * @param raised - the cap the raise option sets.
 * @param currency - the caps' currency.
 * @returns the question.
 */
export function capQuestion(kind: CapKind, spent: number, limit: number, raised: number, currency: BobUsageCurrency): AskUserQuestionItem {
  const what = kind === 'task' ? '这个任务' : 'Bob Work 今天'
  return {
    id: `bob-usage-${kind}-limit`,
    header: kind === 'task' ? '单任务花费上限' : '每日花费上限',
    question: `${what}已花费 ${money(spent, currency)}，达到上限 ${money(limit, currency)}。要继续吗？`,
    detail: '金额包含尚未和 Bob API 账单对上的估算。选择停止后，这一步不再发送模型请求。也可以直接输入新的上限金额。',
    options: [
      { label: CAP_OPTIONS.continue, description: kind === 'task' ? '这个任务不再因为上限询问' : '今天不再因为上限询问' },
      { label: CAP_OPTIONS.raise, description: `把上限提高到 ${money(raised, currency)}` },
      { label: CAP_OPTIONS.stop, description: '停在这一步' },
    ],
  }
}

/**
 * The failure recorded for a step that stopped at a cap.
 * @param kind - which cap.
 * @param limits - the caps, with that one set.
 * @returns the failure; its code tells a chosen stop from a failed request.
 */
export function capFailureOf(kind: CapKind, limits: BobSpendingLimits): LlmFailure {
  const what = kind === 'task' ? '这个任务' : 'Bob Work 今天'
  return { code: 'SPENDING_LIMIT', message: `${what}的花费已达到上限 ${money(limits[kind] as number, limits.currency)}，这一步没有发送模型请求。` }
}

/**
 * Read the user's answer to a cap question. A typed amount sets the cap to it; anything else not understood stops.
 * @param answer - the answer.
 * @param raised - the cap the raise option sets.
 * @returns what to do.
 */
export function capAnswerOf(answer: AskUserQuestionAnswer, raised: number): CapAnswer {
  const item = answer.answers[0]
  const typed = item?.custom?.trim().replace(/^[¥$￥]/u, '')
  if (typed !== undefined && typed !== '') {
    const value = Number(typed)
    return Number.isFinite(value) && value > 0 && value <= MAX_LIMIT ? { action: 'raise', limit: value } : { action: 'stop' }
  }
  const selected = item?.selected[0]
  if (selected === CAP_OPTIONS.continue) return { action: 'continue' }
  if (selected === CAP_OPTIONS.raise) return { action: 'raise', limit: raised }
  return { action: 'stop' }
}
