/** The key used when the person selected none is a usable key of the configured group. */
import { describe, expect, it } from 'vitest'
import { defaultKey, keyUsable } from '../src/keys.ts'

const NOW = 1_800_000_000_000
const key = (id: number, name: string, group: string, fields: Record<string, unknown> = {}): Record<string, unknown> =>
  ({ id, name, group, status: 1, expired_time: -1, unlimited_quota: true, remain_quota: 0, ...fields })
const rule = { group: 'auto', own: 'BobWork-mac-0123', now: NOW }

describe('key usability', () => {
  it.each([
    ['an enabled key without expiry or quota limit', {}, true],
    ['a disabled key', { status: 2 }, false],
    ['a key that expires later', { expired_time: NOW / 1000 + 60 }, true],
    ['an expired key', { expired_time: NOW / 1000 - 60 }, false],
    ['a limited key with quota left', { unlimited_quota: false, remain_quota: 5 }, true],
    ['a limited key without quota', { unlimited_quota: false, remain_quota: 0 }, false],
  ] as const)('%s', (_label, fields, usable) => {
    expect(keyUsable(key(1, 'k', 'auto', fields), NOW)).toBe(usable)
  })
})

describe('default key', () => {
  it('uses the first usable key of the group in the site order', () => {
    const keys = [key(9, 'Claude only', 'claude'), key(8, 'Disabled', 'auto', { status: 2 }), key(7, 'Mine', 'auto'), key(6, 'Older', 'auto')]
    expect(defaultKey(keys, rule)?.id).toBe(7)
  })

  it('uses a key of the account before this installation\'s own key', () => {
    expect(defaultKey([key(9, rule.own, 'auto'), key(4, 'Mine', 'auto')], rule)?.id).toBe(4)
  })

  it('uses this installation\'s own key when the group holds no other usable key', () => {
    expect(defaultKey([key(9, rule.own, 'auto'), key(4, 'Mine', 'claude'), key(3, 'Disabled', 'auto', { status: 2 })], rule)?.id).toBe(9)
  })

  it('passes over this installation\'s own key when it is outside the group or unusable', () => {
    expect(defaultKey([key(4, rule.own, ''), key(3, 'Mine', 'auto')], rule)?.id).toBe(3)
    expect(defaultKey([key(4, rule.own, 'auto', { status: 2 }), key(3, 'Mine', 'auto')], rule)?.id).toBe(3)
  })

  it.each([
    ['no key', []],
    ['no key in the group', [key(1, 'Claude only', 'claude'), key(2, 'Ungrouped', '')]],
    ['only unusable keys in the group', [key(1, 'Expired', 'auto', { expired_time: 1 }), key(2, 'Empty', 'auto', { unlimited_quota: false })]],
    ['a record without an id', [{ name: 'Broken', group: 'auto', status: 1, expired_time: -1, unlimited_quota: true }]],
  ] as const)('selects nothing with %s', (_label, keys) => {
    expect(defaultKey(keys, rule)).toBeUndefined()
  })

  it('selects nothing when no group is configured', () => {
    expect(defaultKey([key(1, 'Ungrouped', ''), key(2, 'Mine', 'auto')], { ...rule, group: '' })).toBeUndefined()
  })
})
