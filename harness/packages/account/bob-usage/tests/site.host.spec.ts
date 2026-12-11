/** The site's usage answers read into rows, daily totals and CSV files. */
import { describe, expect, it } from 'vitest'
import {
  csvOf, dailyOf, dailySlicesOf, hourlySlicesOf, localDate, localDateTime, logPageOf, logRowOf, messageOf, periodOf, quotasOf,
  statQuotaOf, succeeded,
} from '../src/site.ts'

const SITE = { quotaPerUnit: 500_000, currency: 'USD', rate: 7 } as const
const LOG = {
  id: 7, created_at: 1_700_000_000, model_name: 'deepseek-v4', token_name: 'Bob Work', prompt_tokens: 1200, completion_tokens: 300,
  quota: 250_000, request_id: 'req-7', use_time: 3,
}

describe('site answers', () => {
  it('reads the site message and success envelope', () => {
    expect(messageOf({ message: 'no' })).toBe('no')
    expect(messageOf({ message: 3 })).toBe('')
    expect(messageOf(['no'])).toBe('')
    expect(messageOf(null)).toBe('')
    expect(succeeded(200, { success: true, data: [] })).toBe(true)
    expect(succeeded(200, { success: false })).toBe(false)
    expect(succeeded(199, { success: true })).toBe(false)
    expect(succeeded(300, { success: true })).toBe(false)
    expect(succeeded(200, 'ok')).toBe(false)
  })

  it('reads log rows and leaves out objects that are not logs', () => {
    expect(logRowOf(LOG, SITE)).toEqual({
      id: 7, at: 1_700_000_000, model: 'deepseek-v4', keyName: 'Bob Work', inputTokens: 1200, outputTokens: 300, cost: 0.5,
      requestId: 'req-7', seconds: 3,
    })
    expect(logRowOf({ id: 1, created_at: 2, prompt_tokens: -1, completion_tokens: Number.NaN, model_name: 4 }, SITE)).toEqual({
      id: 1, at: 2, model: '', keyName: '', inputTokens: 0, outputTokens: 0, cost: 0, requestId: '', seconds: 0,
    })
    expect(logRowOf({ id: '1', created_at: 2 }, SITE)).toBeUndefined()
    expect(logRowOf({ id: 1 }, SITE)).toBeUndefined()
    expect(logRowOf('log', SITE)).toBeUndefined()
  })

  it('reads a log page, counting at least the rows it holds', () => {
    expect(logPageOf({ items: [LOG, { id: 'x' }], total: 40 }, SITE)).toMatchObject({ total: 40, rows: [{ id: 7 }] })
    expect(logPageOf({ items: [LOG, { ...LOG, id: 8 }] }, SITE)?.total).toBe(2)
    expect(logPageOf({ items: 'none' }, SITE)).toBeUndefined()
    expect(logPageOf(undefined, SITE)).toBeUndefined()
  })

  it('reads the request ids and quotas of a page', () => {
    const read = quotasOf({ items: [LOG, { request_id: '', quota: 1 }, { request_id: 'b' }, { request_id: 'c', quota: 2 }, 'x'] })
    expect(read).toEqual({ quotas: new Map([['req-7', 250_000], ['c', 2]]), listed: 5 })
    expect(quotasOf({ items: {} })).toBeUndefined()
    expect(quotasOf(null)).toBeUndefined()
  })

  it('reads the quota sum of the stat answer', () => {
    expect(statQuotaOf({ quota: 12 })).toBe(12)
    expect(statQuotaOf({ quota: Number.POSITIVE_INFINITY })).toBeUndefined()
    expect(statQuotaOf({ quota: '12' })).toBeUndefined()
    expect(statQuotaOf([])).toBeUndefined()
  })

  it('reads hourly and daily usage, leaving out objects that are not usage', () => {
    expect(hourlySlicesOf([{ created_at: 3600, model_name: 'm', count: 2, token_used: 10, quota: 5 }, { model_name: 'n' }, 'x']))
      .toEqual([{ at: 3600, model: 'm', requests: 2, tokens: 10, quota: 5 }])
    expect(hourlySlicesOf({})).toEqual([])
    expect(dailySlicesOf([{ date: '2026-12-08', model_name: 'm', count: 1, token_used: 4, quota: 9 }, { date: '8 Dec' }, { date: 1 }]))
      .toEqual([{ date: '2026-12-08', model: 'm', requests: 1, tokens: 4, quota: 9 }])
    expect(dailySlicesOf('x')).toEqual([])
  })
})

describe('local days', () => {
  it('finds the local date and the days of a period ending today', () => {
    const now = Date.parse('2026-12-08T20:30:00Z') / 1000
    expect(localDate(now, 0)).toBe('2026-12-08')
    expect(localDate(now, 480)).toBe('2026-12-09')
    expect(periodOf(3, now, 480)).toEqual({ dates: ['2026-12-07', '2026-12-08', '2026-12-09'], start: Date.parse('2026-12-06T16:00:00Z') / 1000 })
    expect(periodOf(2, now, -300)).toEqual({ dates: ['2026-12-07', '2026-12-08'], start: Date.parse('2026-12-07T05:00:00Z') / 1000 })
  })

  it('sums slices into local days and models, most expensive first', () => {
    const dates = ['2026-12-07', '2026-12-08']
    const at = (iso: string) => Date.parse(iso) / 1000
    const daily = dailyOf([
      { at: at('2026-12-07T15:00:00Z'), model: 'a', requests: 1, tokens: 10, quota: 500_000 },
      { at: at('2026-12-07T17:00:00Z'), model: 'a', requests: 2, tokens: 20, quota: 500_000 },
      { date: '2026-12-08', model: 'c', requests: 4, tokens: 40, quota: 0 },
      { date: '2026-12-08', model: 'b', requests: 4, tokens: 40, quota: 0 },
      { date: '2026-12-08', model: 'd', requests: 9, tokens: 1, quota: 0 },
      { date: '2026-11-01', model: 'old', requests: 1, tokens: 1, quota: 1 },
      { model: 'undated', requests: 1, tokens: 1, quota: 1 },
    ], dates, 480, SITE, true)
    expect(daily.days).toEqual([
      { date: '2026-12-07', requests: 1, tokens: 10, cost: 1, models: [{ model: 'a', requests: 1, tokens: 10, cost: 1 }] },
      {
        date: '2026-12-08', requests: 19, tokens: 101, cost: 1, models: [
          { model: 'a', requests: 2, tokens: 20, cost: 1 },
          { model: 'd', requests: 9, tokens: 1, cost: 0 },
          { model: 'b', requests: 4, tokens: 40, cost: 0 },
          { model: 'c', requests: 4, tokens: 40, cost: 0 },
        ],
      },
    ])
    expect(daily.models.map(model => model.model)).toEqual(['a', 'd', 'b', 'c'])
    expect(daily).toMatchObject({ status: 'listed', currency: 'USD', onlyBobWork: true })
  })
})

describe('CSV files', () => {
  it('writes a byte-order mark, CRLF line ends, quoted cells and neutralized formulas', () => {
    const csv = csvOf(['Time', 'Model'], [['=SUM(A1)', -3], ['say "hi", then\nleave', '@x'], ['+1', '-1'], ['\tx', 'plain']])
    expect(csv).toBe('﻿Time,Model\r\n\'=SUM(A1),-3\r\n"say ""hi"", then\nleave",\'@x\r\n\'+1,\'-1\r\n\'\tx,plain\r\n')
  })

  it('shows a local date-time', () => {
    expect(localDateTime(Date.parse('2026-12-08T20:30:05Z') / 1000, 480)).toBe('2026-12-09 04:30:05')
  })
})
