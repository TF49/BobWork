/**
 * Delivery acceptance for Bob Work. After a top-level turn completes with delivered files, a model checks in its
 * own context, apart from the agent that did the work, whether the files meet the user's request, and lists the
 * evidence and its sources. The request and the outcome are Session log records; the browser half shows the
 * outcome as a card under the turn and adds the on/off switch to the general settings.
 * @module @deepseek-ai/dsh-bob-acceptance
 */

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    'bob-acceptance': true
  }
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** The text of one delivery acceptance request. */
    'bob-acceptance': { kind: 'bob-acceptance' } & ContextFormed
  }
}

import { resolve } from 'node:path'
import type { Context, Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-bob-usage'
import type {} from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-tool-present/types'
import type {} from '@deepseek-ai/dsh-working-directory'
import type {} from '@deepseek-ai/dsh-workspace-changes/types'
import { DeliveryChecker } from './checker.ts'

export type * from './types.ts'

/** Plugin name; also the Loader entry id the settings switch edits. */
export const name = 'bob-acceptance'

/** Services the checks use; `workspaceChanges` and `bobUsage` are read when mounted. */
export const inject = ['llm', 'workingDirectory']

/** Deployment settings of the checks. */
export interface Config {
  /** Whether completed turns with delivered files are checked; the general settings switch edits it. */
  enabled: Volatile<boolean>
  /** Milliseconds after a completed turn before it is checked, so the turn's changed-file summary is recorded. */
  delayMs: number
  /** Most delivered files one check lists. */
  maxFiles: number
  /** Most bytes read of one delivered file. */
  maxFileBytes: number
  /** Most bytes read of all delivered files of one check. */
  maxTotalBytes: number
  /** Most characters kept of the request, of each earlier request, and of the agent's closing report. */
  maxMessageChars: number
  /** Most earlier user messages shown as context. */
  maxEarlierRequests: number
  /** Most requirements one answer lists. */
  maxChecks: number
  /** Most characters kept of the summary and of each text of a requirement. */
  maxTextChars: number
  /** Output-token cap of a check request. */
  maxOutputTokens: number
  /** Time limit of one check request, in milliseconds. */
  timeoutMs: number
  /** Provider of check requests; set together with `model`. Absent: the route of the Session's latest request. */
  provider?: string
  /** Model of check requests; set together with `provider`. */
  model?: string
}

/** Validation and defaults of {@link Config}. */
export const Config = z.object({
  enabled: z.boolean().default(true).volatile().description('Whether completed turns with delivered files are checked.'),
  delayMs: z.number().step(1).min(0).max(600_000).default(3_000).description('Milliseconds after a completed turn before it is checked.'),
  maxFiles: z.number().step(1).min(1).max(200).default(20).description('Most delivered files one check lists.'),
  maxFileBytes: z.number().step(1).min(256).max(1_048_576).default(16_384).description('Most bytes read of one delivered file.'),
  maxTotalBytes: z.number().step(1).min(1_024).max(4_194_304).default(98_304).description('Most bytes read of all delivered files of one check.'),
  maxMessageChars: z.number().step(1).min(100).max(100_000).default(8_000).description('Most characters kept of the request, of each earlier request, and of the closing report.'),
  maxEarlierRequests: z.number().step(1).min(0).max(20).default(3).description('Most earlier user messages shown as context.'),
  maxChecks: z.number().step(1).min(1).max(50).default(12).description('Most requirements one answer lists.'),
  maxTextChars: z.number().step(1).min(40).max(10_000).default(1_000).description('Most characters kept of the summary and of each text of a requirement.'),
  maxOutputTokens: z.number().step(1).min(256).max(65_536).default(4_096).description('Output-token cap of a check request.'),
  timeoutMs: z.number().step(1).min(1_000).max(900_000).default(180_000).description('Time limit of one check request, in milliseconds.'),
  provider: z.string().description('Provider of check requests; set together with model. Absent: the route of the Session\'s latest request.'),
  model: z.string().description('Model of check requests; set together with provider.'),
})

/**
 * Follow committed Session events and check completed turns with delivered files.
 * @param ctx - plugin context.
 * @param config - validated settings.
 * @throws {Error} when only one of `provider` and `model` is set.
 */
export function apply(ctx: Context, config: Config): void {
  if ((config.provider === undefined) !== (config.model === undefined)) {
    throw new Error('bob-acceptance: provider and model must be set together')
  }
  const checker = new DeliveryChecker({
    ctx,
    settings: {
      enabled: () => config.enabled.get(),
      delayMs: config.delayMs, maxFiles: config.maxFiles, maxFileBytes: config.maxFileBytes, maxTotalBytes: config.maxTotalBytes,
      maxMessageChars: config.maxMessageChars, maxEarlierRequests: config.maxEarlierRequests, maxChecks: config.maxChecks,
      maxTextChars: config.maxTextChars, maxOutputTokens: config.maxOutputTokens, timeoutMs: config.timeoutMs,
      ...config.provider === undefined || config.model === undefined ? {} : { route: { provider: config.provider, model: config.model } },
    },
    cwdOf: session => ctx.workingDirectory.get(session),
    changedFiles: async (session, seq) => {
      const summary = await ctx.get('workspaceChanges')?.summary(session.id, seq)
      return summary?.files.map(file => resolve(summary.cwd, file.path))
    },
    allowsSpending: async (session, provider) => await ctx.get('bobUsage')?.allowsSpending(session.id, provider) ?? true,
    recordRequest: (session, data) => { session.append('bob-acceptance/request', data) },
    recordResult: (session, data) => { session.append('bob-acceptance/result', data) },
  })
  ctx.effect(() => () => checker.close(), 'bob-acceptance: checks')
  ctx.on('session/event', (session, event) => { checker.observe(session, event) })
  ctx.on('session/disposed', (session) => { checker.forget(session) })
}
