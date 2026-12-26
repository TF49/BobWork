/**
 * Why a model request failed: the key, the key's group, or the model in that group. The site refuses a key it does
 * not know and a key whose group is gone with the same kind of answer, so the cause is judged from what the site
 * lists after the failure, never from the text of the failure.
 *
 * @module dsh-bob-account/groups
 */
import type { LlmFailure } from '@deepseek-ai/dsh-llm'
import { isRecord } from './http.ts'

/** What the site reported about the key and its group after a request failed. An absent field was not read. */
export interface KeyEvidence {
  /** The key as the account's key record describes it. */
  readonly key?: {
    /** Whether the key is enabled, unexpired and has quota left. */
    readonly usable: boolean
    /** The key's group; empty for a key served in the account's own group. */
    readonly group: string
  } | undefined
  /** Names of the groups the account may use. */
  readonly groups?: ReadonlySet<string> | undefined
  /**
   * Models the site lists for the key. `key-refused` when it did not accept the key, `group-refused` when it knows the
   * key and refuses it, as it does for a key whose group is gone.
   */
  readonly models?: ReadonlySet<string> | 'key-refused' | 'group-refused' | undefined
}

/**
 * Why a request failed. `group-failing` means the group offers the model and the request failed nevertheless;
 * `unknown` means the site did not report enough to tell.
 */
export type FailureCause = 'key' | 'group-unavailable' | 'model-not-offered' | 'group-failing' | 'unknown'

/** Failure codes the state of the key's group can explain. */
const GROUP_FAILURE_CODES: ReadonlySet<string> = new Set(['AUTH', 'RATE_LIMIT', 'SERVER'])

/**
 * Whether reading the key and its group can explain a failure. A broken connection, an exhausted balance, a request
 * that is too long and an invalid request have other causes.
 * @param failure - the failed request's failure.
 * @returns true for a refusal, a rate limit, a server error and an unknown model that the site answered with.
 */
export function groupMayExplain(failure: LlmFailure): boolean {
  // Some protocol errors carry a server code without any answer of the site.
  if (failure.status === undefined) return false
  return GROUP_FAILURE_CODES.has(failure.code) || failure.status === 404
}

/**
 * Judge whether the key and its group can be used.
 * @param evidence - what the site reported.
 * @returns the models the site offers the key, or why there are none to tell.
 */
export function judgeKey(evidence: KeyEvidence): ReadonlySet<string> | 'key' | 'group-unavailable' | 'unknown' {
  const { key, groups, models } = evidence
  if (key?.usable === false || models === 'key-refused') return 'key'
  if (models === undefined) return 'unknown'
  if (models === 'group-refused') {
    if (key === undefined || groups === undefined) return 'unknown'
    // A key without a group has none that could be gone, so its refusal is about the key or the account.
    return key.group === '' || groups.has(key.group) ? 'key' : 'group-unavailable'
  }
  return models
}

/**
 * Judge why a request for one model failed.
 * @param evidence - what the site reported after the failure.
 * @param model - the requested model.
 * @returns the cause.
 */
export function judgeFailure(evidence: KeyEvidence, model: string): FailureCause {
  const offered = judgeKey(evidence)
  if (typeof offered === 'string') return offered
  return offered.has(model) ? 'group-failing' : 'model-not-offered'
}

/**
 * Read the names of the groups the account may use.
 * @param body - the response body of `GET /api/user/self/groups`.
 * @returns the names, or undefined when the body is not a group listing.
 */
export function parseGroupNames(body: unknown): ReadonlySet<string> | undefined {
  if (!isRecord(body) || body.success !== true || !isRecord(body.data)) return undefined
  return new Set(Object.keys(body.data))
}
