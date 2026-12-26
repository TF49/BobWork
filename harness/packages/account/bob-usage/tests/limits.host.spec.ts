/** Spending caps: the caps file, the question asked at a cap, and what an answer means. */
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CAP_OPTIONS, capAnswerOf, capFailureOf, capQuestion, LimitsFile, MAX_LIMIT, money, raisedLimit } from '../src/limits.ts'

let base: string
beforeEach(async () => { base = await realpath(await mkdtemp(join(tmpdir(), 'bob-usage-limits-'))) })
afterEach(async () => { await rm(base, { recursive: true, force: true }) })

const answer = (selected: string[], custom?: string) => ({ answers: [{ id: 'bob-usage-task-limit', selected, ...custom === undefined ? {} : { custom } }] })

describe('caps file', () => {
  it('saves caps and reads them back', async () => {
    const file = new LimitsFile(join(base, 'caps', 'limits.json'))
    expect(await file.read()).toBeUndefined()
    await file.write({ task: 5, daily: null, currency: 'CNY' })
    expect(await file.read()).toEqual({ task: 5, daily: null, currency: 'CNY' })
  })

  it('treats a damaged or invalid file as no caps', async () => {
    await writeFile(join(base, 'broken.json'), '{')
    await writeFile(join(base, 'invalid.json'), JSON.stringify({ task: -1, daily: null, currency: 'CNY' }))
    expect(await new LimitsFile(join(base, 'broken.json')).read()).toBeUndefined()
    expect(await new LimitsFile(join(base, 'invalid.json')).read()).toBeUndefined()
  })
})

describe('cap question', () => {
  it('names the cap that stopped a step', () => {
    const limits = { task: 5, daily: 20, currency: 'CNY' as const }
    expect(capFailureOf('task', limits)).toEqual({ code: 'SPENDING_LIMIT', message: '这个任务的花费已达到上限 ¥5.00，这一步没有发送模型请求。' })
    expect(capFailureOf('daily', limits)).toEqual({ code: 'SPENDING_LIMIT', message: 'Bob Work 今天的花费已达到上限 ¥20.00，这一步没有发送模型请求。' })
  })

  it('shows amounts the way the site does', () => {
    expect(money(0.52, 'CNY')).toBe('¥0.52')
    expect(money(0.0042, 'USD')).toBe('$0.0042')
    expect(money(0, 'USD')).toBe('$0.00')
  })

  it('offers twice the cap and at least half again the spending, at two significant digits', () => {
    expect(raisedLimit(10, 5)).toBe(20)
    expect(raisedLimit(10, 31)).toBe(47)
    expect(raisedLimit(0.01, 0.02)).toBe(0.03)
    expect(raisedLimit(900_000, 1)).toBe(MAX_LIMIT)
  })

  it('asks about the task cap or the daily cap', () => {
    const task = capQuestion('task', 5.5, 5, 10, 'CNY')
    expect(task).toMatchObject({ id: 'bob-usage-task-limit', header: '单任务花费上限', question: '这个任务已花费 ¥5.50，达到上限 ¥5.00。要继续吗？' })
    expect(task.options?.map(option => option.label)).toEqual([CAP_OPTIONS.continue, CAP_OPTIONS.raise, CAP_OPTIONS.stop])
    expect(task.options?.[1]?.description).toBe('把上限提高到 ¥10.00')
    const daily = capQuestion('daily', 2, 1, 3, 'USD')
    expect(daily).toMatchObject({ id: 'bob-usage-daily-limit', header: '每日花费上限', question: 'Bob Work 今天已花费 $2.00，达到上限 $1.00。要继续吗？' })
    expect(daily.options?.[0]?.description).toBe('今天不再因为上限询问')
  })

  it('reads the answer, a typed amount setting the cap and anything unclear stopping', () => {
    expect(capAnswerOf(answer([CAP_OPTIONS.continue]), 10)).toEqual({ action: 'continue' })
    expect(capAnswerOf(answer([CAP_OPTIONS.raise]), 10)).toEqual({ action: 'raise', limit: 10 })
    expect(capAnswerOf(answer([CAP_OPTIONS.stop]), 10)).toEqual({ action: 'stop' })
    expect(capAnswerOf(answer([], ' ¥25 '), 10)).toEqual({ action: 'raise', limit: 25 })
    expect(capAnswerOf(answer([], '￥3.5'), 10)).toEqual({ action: 'raise', limit: 3.5 })
    expect(capAnswerOf(answer([], 'lots'), 10)).toEqual({ action: 'stop' })
    expect(capAnswerOf(answer([], '0'), 10)).toEqual({ action: 'stop' })
    expect(capAnswerOf(answer([], String(MAX_LIMIT * 2)), 10)).toEqual({ action: 'stop' })
    expect(capAnswerOf(answer([CAP_OPTIONS.continue], '  '), 10)).toEqual({ action: 'continue' })
    expect(capAnswerOf(answer(['maybe']), 10)).toEqual({ action: 'stop' })
    expect(capAnswerOf({ answers: [] }, 10)).toEqual({ action: 'stop' })
  })
})
