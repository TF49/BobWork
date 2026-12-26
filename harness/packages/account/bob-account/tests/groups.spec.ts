import { describe, expect, it } from 'vitest'
import { groupMayExplain, judgeFailure, judgeKey, parseGroupNames } from '../src/groups.ts'
import type { KeyEvidence } from '../src/groups.ts'

const usable = { usable: true, group: 'claude' }
const groups = new Set(['default', 'claude'])
const models = new Set(['claude-sonnet-4-5'])

describe('judgeFailure', () => {
  it.each<[string, KeyEvidence, ReturnType<typeof judgeFailure>]>([
    ['a disabled key', { key: { usable: false, group: 'claude' }, groups, models }, 'key'],
    ['a key the site does not accept', { key: usable, groups: new Set(['default']), models: 'key-refused' }, 'key'],
    ['a refused key whose group left the listing', { key: usable, groups: new Set(['default']), models: 'group-refused' }, 'group-unavailable'],
    ['a refused key whose group is listed', { key: usable, groups, models: 'group-refused' }, 'key'],
    ['a refused key without a group', { key: { usable: true, group: '' }, groups, models: 'group-refused' }, 'key'],
    ['a refused key while the groups were not read', { key: usable, models: 'group-refused' }, 'unknown'],
    ['a refused key whose record was not read', { groups, models: 'group-refused' }, 'unknown'],
    ['models that were not read', { key: usable, groups }, 'unknown'],
    ['a model the key does not list', { key: usable, groups, models: new Set(['gpt-5']) }, 'model-not-offered'],
    ['a model the key lists', { key: usable, groups, models }, 'group-failing'],
    // Such a key is served in the account's own group, so its listing decides.
    ['a listed model of a key whose group left the listing', { key: usable, groups: new Set(['default']), models }, 'group-failing'],
  ])('judges %s', (_name, evidence, cause) => {
    expect(judgeFailure(evidence, 'claude-sonnet-4-5')).toBe(cause)
  })
})

it('gives the offered models of a key without a problem', () => {
  expect(judgeKey({ key: usable, groups, models })).toBe(models)
})

describe('groupMayExplain', () => {
  it.each([
    ['AUTH', 401], ['AUTH', 403], ['RATE_LIMIT', 429], ['SERVER', 503], ['PI_AI_ERROR', 404],
  ])('checks the group after %s with HTTP %d', (code, status) => {
    expect(groupMayExplain({ code, status, message: 'refused' })).toBe(true)
  })

  it.each([
    ['QUOTA', 403], ['ACCOUNT_QUOTA', 403], ['INVALID_REQUEST', 400], ['CONTEXT_WINDOW_EXCEEDED', 400],
    ['TRANSPORT', undefined], ['TIMEOUT', undefined], ['STREAM_CLOSED', undefined], ['SERVER', undefined],
  ])('leaves %s with HTTP %s to its own cause', (code, status) => {
    expect(groupMayExplain({ code, message: 'refused', ...status === undefined ? {} : { status } })).toBe(false)
  })
})

it('reads the group names and refuses any other body', () => {
  expect(parseGroupNames({ success: true, data: { default: { ratio: 1 }, auto: { ratio: '自动' } } })).toEqual(new Set(['default', 'auto']))
  expect(parseGroupNames({ success: false, message: 'refused' })).toBeUndefined()
  expect(parseGroupNames({ success: true, data: ['default'] })).toBeUndefined()
  expect(parseGroupNames(undefined)).toBeUndefined()
})
