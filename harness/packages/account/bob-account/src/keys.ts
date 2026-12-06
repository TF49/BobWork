/**
 * Rules for the account key that model requests use when the person selected none.
 *
 * @module
 */

/** One key as the site describes it in a listing or a single read. */
export type KeyRecord = Record<string, unknown>

/**
 * Whether a key can make model requests now.
 * @param key - the key as the site describes it.
 * @param now - Unix milliseconds the expiry is compared with.
 * @returns true for an enabled key that has not expired and has quota left.
 */
export function keyUsable(key: KeyRecord, now: number): boolean {
  const { status, expired_time: expiry, unlimited_quota: unlimited, remain_quota: remaining } = key
  return status === 1
    && (expiry === -1 || (typeof expiry === 'number' && expiry * 1000 > now))
    && (unlimited === true || (typeof remaining === 'number' && remaining > 0))
}

/** What decides the key used by default. */
export interface DefaultKeyRule {
  /** Group a key must carry. An empty string selects no key. */
  group: string
  /** Name of this installation's own key, used only when the group holds no other usable key. */
  own: string
  /** Unix milliseconds the expiry is compared with. */
  now: number
}

/**
 * The key used when the person selected none.
 * @param keys - the account's keys in the site's order.
 * @param rule - the group, this installation's key name and the current time.
 * @returns a usable key of the group: the first in the site's order that this installation did not create,
 * otherwise this installation's own key. Undefined when the account has no such key.
 */
export function defaultKey(keys: readonly KeyRecord[], rule: DefaultKeyRule): KeyRecord | undefined {
  if (rule.group === '') return undefined
  const usable = keys.filter(key => typeof key.id === 'number' && key.group === rule.group && keyUsable(key, rule.now))
  return usable.find(key => key.name !== rule.own) ?? usable[0]
}
