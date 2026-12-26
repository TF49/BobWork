/**
 * The usage service over the real agent loop with a scripted model and a stand-in Bob account: site reads, CSV
 * files, task costs recorded from answered requests and matched with the log, and the spending caps asked about
 * before a model step.
 */
import { mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { createTestAgent, mountAgentLoopTestDependencies, provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { BobUsageContext, BobUsagePath, BobUsageRead } from '@deepseek-ai/dsh-bob-account/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { PiAiResponseRecord } from '@deepseek-ai/dsh-llm-pi-ai'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { PeerId, RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import type { AskUserQuestionAnswer, AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions/types'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import BobUsage from '../src/index.ts'
import { CAP_OPTIONS } from '../src/limits.ts'
import type { BobTaskCost, Config } from '../src/index.ts'
import { localDate } from '../src/site.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    /** Test-only non-owner caller of the usage Remote methods. */
    'bob-usage-test-guest': { readonly kind: 'bob-usage-test-guest' }
  }
}

type Query = Record<string, string | number | undefined>
type Reader = (path: BobUsagePath, query: Query) => BobUsageRead | Promise<BobUsageRead>
type Asker = (request: { readonly questions: AskUserQuestionItem[]; readonly signal?: AbortSignal }) => Promise<AskUserQuestionAnswer>

/** The account before Bob Work's key exists. */
const KEYLESS: BobUsageContext = {
  origin: 'https://bob.example', quotaPerUnit: 500_000, currency: 'CNY', rate: 7,
  prices: { 'deepseek-v4': { currency: 'CNY', unit: 'million-tokens', input: 2, output: 8 } },
}
const CONTEXT: BobUsageContext = { ...KEYLESS, key: { name: 'Bob Work', id: 3 } }
const LOG_COLUMNS = ['时间', '模型', 'Key', '输入', '输出', '费用', '耗时', '请求 ID']
const DAILY_COLUMNS = ['日期', '模型', '请求数', 'Token', '费用']
const NO_LOGS = { status: 'answered', httpStatus: 200, body: { success: true, data: { items: [], total: 0 } } } as const

const answered = (body: unknown, httpStatus = 200): BobUsageRead => ({ status: 'answered', httpStatus, body })
const ok = (data: unknown): BobUsageRead => answered({ success: true, data })
const log = (id: number, requestId: string, quota: number, model = 'deepseek-v4') => ({
  id, created_at: 1_765_000_000 + id, model_name: model, token_name: 'Bob Work', prompt_tokens: 10, completion_tokens: 5, quota,
  request_id: requestId, use_time: 1,
})
const answer = (selected: string[], custom?: string): AskUserQuestionAnswer => ({ answers: [{ id: 'cap', selected, ...custom === undefined ? {} : { custom } }] })

let base: string
let project: string
let root: string
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'bob-usage-service-')))
  project = join(base, 'app')
  root = join(base, 'usage')
  await mkdir(project)
})
afterEach(async () => { await rm(base, { recursive: true, force: true }) })

interface Options {
  readonly config?: Partial<Config>
  readonly script?: ConstructorParameters<typeof MockAdapter>[0]
  readonly ask?: Asker
}

let sessions = 0
async function setup(read: Reader = () => NO_LOGS, options: Options = {}) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  provideWorkingDirectoryFixture(ctx, project)
  await mountAgentLoopTestDependencies(ctx)
  const site = {
    context: CONTEXT as BobUsageContext | 'signed-out' | 'unavailable',
    reads: [] as { path: BobUsagePath; query: Query }[],
    /** Holds every read of the account's usage settings until it settles. */
    gate: undefined as Promise<void> | undefined,
  }
  ctx.provide('bobAccount', {
    routeProviders: new Set(['bob-test']),
    usageContext: async () => {
      await site.gate
      return site.context
    },
    readUsage: async (path: BobUsagePath, query: Query) => {
      site.reads.push({ path, query })
      return await read(path, query)
    },
  } as never)
  const asked: AskUserQuestionItem[] = []
  if (options.ask !== undefined) {
    const ask = options.ask
    ctx.provide('userQuestions', {
      ask: (request: Parameters<Asker>[0]) => {
        asked.push(...request.questions)
        return ask(request)
      },
    } as never)
  }
  const fiber = await ctx.plugin(BobUsage, { root, matchDelayMs: 0, ...options.config })
  await ctx.plugin(AgentLoop, {})
  const adapter = new MockAdapter(options.script ?? [])
  ctx.llm.registerAdapter(['bob-test', 'other'], adapter)
  // The service logs through its own Context.
  const logger = ctx.bobUsage['ctx'].logger
  const logs = { warn: vi.spyOn(logger, 'warn'), info: vi.spyOn(logger, 'info') }
  return { ctx, fiber, site, adapter, asked, logs }
}

type Setup = Awaited<ReturnType<typeof setup>>

async function newAgent(ctx: Context, provider = 'bob-test'): Promise<Agent> {
  return await createTestAgent(ctx, brandString<SessionId>(`usage-session-${String(++sessions)}`), { provider, model: 'deepseek-v4' }, { cwd: project })
}

async function newSubagent(ctx: Context, parent: Agent): Promise<Agent> {
  const { agent } = await ctx.agents.create({
    sessionId: brandString<SessionId>(`usage-child-${String(++sessions)}`),
    agentOptions: { provider: 'bob-test', model: 'deepseek-v4' },
    meta: { cwd: project, parentSession: parent.session.header.id, origin: 'subagent' },
  })
  return agent
}

async function turn(agent: Agent, text = 'go'): Promise<void> {
  agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
  await agent.whenIdle()
}

/** Texts of the user's messages in the conversation. */
function userTexts(agent: Agent): string[] {
  return agent.session.snapshotEvents().flatMap(event => event.type === 'user/message' && event.data.source.kind === 'user'
    ? event.data.content.flatMap(block => block.type === 'text' ? [block.text] : []) : [])
}

/** How each turn ended. */
function endings(agent: Agent) {
  return agent.session.snapshotEvents().flatMap(event => event.type === 'turn/end' ? [event.data.reason] : [])
}

/** Report an answered call; `usage: null` reports one without usage. */
function respond(ctx: Context, sessionId: SessionId | undefined, requestId: string | undefined,
  overrides: Partial<Omit<PiAiResponseRecord, 'usage'>> & { readonly usage?: PiAiResponseRecord['usage'] | null } = {}): void {
  const { usage = { inputTokens: 1000, outputTokens: 500 }, ...rest } = overrides
  ctx.emit('llm-pi-ai/response', {
    provider: 'bob-test', model: 'deepseek-v4', baseURL: 'https://bob.example/v1', status: 200,
    headers: { 'content-type': 'text/event-stream', ...requestId === undefined ? {} : { 'x-oneapi-request-id': requestId } },
    ...usage === null ? {} : { usage },
    ...sessionId === undefined ? {} : { sessionId },
    ...rest,
  })
}

/** Record one answered request, ¥0.006 unless overridden, for a session and wait until its task file holds it. */
async function spend(test: Setup, agent: Agent, requestId: string, overrides: Partial<PiAiResponseRecord> = {}): Promise<void> {
  const task = test.ctx.bobUsage.taskOf(agent.session.header.id)
  const before = (await test.ctx.bobUsage.ledger.records(task)).length
  respond(test.ctx, agent.session.header.id, requestId, overrides)
  await vi.waitFor(async () => { expect(await test.ctx.bobUsage.ledger.records(task)).toHaveLength(before + 1) })
}

function guest(ctx: Context): Context {
  const signal = new AbortController().signal
  const invocation = {
    request: { namespace: 'bobUsage', method: 'logs', args: {} },
    service: 'bobUsage',
    peer: { id: brandString<PeerId>('guest'), ctx, principal: { kind: 'bob-usage-test-guest' }, interactions: 'answer', signal, dispose: async () => {} },
    signal,
    uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
  } satisfies RemoteInvocation
  return ctx.extend({ invocation })
}

const signal = (): AbortSignal => new AbortController().signal

describe('loading', () => {
  it('refuses a root that is not absolute', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    ctx.provide('bobAccount', { routeProviders: new Set() } as never)
    await expect(ctx.plugin(BobUsage, { root: 'relative' })).rejects.toThrow('bob-usage: root must be an absolute directory, got "relative"')
  })

  it('removes task files older than the retention when it starts', async () => {
    await mkdir(join(root, 'tasks'), { recursive: true })
    await writeFile(join(root, 'tasks', 'old.json'), '{}')
    const old = new Date(Date.now() - 3 * 86_400_000)
    await utimes(join(root, 'tasks', 'old.json'), old, old)
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    ctx.provide('bobAccount', { routeProviders: new Set() } as never)
    const info = vi.spyOn(ctx.logger, 'info')
    await ctx.plugin(BobUsage, { root, taskRetentionDays: 1 })
    await vi.waitFor(() => { expect(info).toHaveBeenCalledWith('bob-usage: removed %d task request files older than %d days', 1, 1) })
  })
})

describe('owner checks', () => {
  it('serves only the owner', async () => {
    const { ctx } = await setup()
    const other = guest(ctx)
    const query = { page: 1, start: 0, end: 1, onlyBobWork: false }
    const daily = { days: 7, utcOffsetMinutes: 0, onlyBobWork: false }
    const refusal = { code: 'bobUsage/owner-only' }
    await expect(other.bobUsage.logs(query, signal())).rejects.toMatchObject(refusal)
    await expect(other.bobUsage.daily(daily, signal())).rejects.toMatchObject(refusal)
    await expect(other.bobUsage.exportLogs({ start: 0, end: 1, onlyBobWork: false, utcOffsetMinutes: 0 }, LOG_COLUMNS, signal()))
      .rejects.toMatchObject(refusal)
    await expect(other.bobUsage.exportDaily(daily, DAILY_COLUMNS, signal())).rejects.toMatchObject(refusal)
    await expect(other.bobUsage.limits()).rejects.toMatchObject(refusal)
    await expect(other.bobUsage.setLimits({ task: 1, daily: null, currency: 'CNY' })).rejects.toMatchObject(refusal)
    await expect(other.bobUsage.watchTask(brandString<SessionId>('any'), signal())[Symbol.asyncIterator]().next()).rejects.toMatchObject(refusal)
  })
})

describe('request log', () => {
  it('reads a page of Bob Work requests within a month of the period end', async () => {
    const { ctx, site } = await setup(() => ok({ items: [log(1, 'a', 50_000), { id: 'bad' }], total: 1 }))
    const page = await ctx.bobUsage.logs({ page: 2, model: 'deepseek-v4', start: 0, end: 10_000_000, onlyBobWork: true }, signal())
    expect(page).toEqual({
      status: 'listed', currency: 'CNY', page: 2, pageSize: 100, total: 1, keyName: 'Bob Work',
      rows: [{ id: 1, at: 1_765_000_001, model: 'deepseek-v4', keyName: 'Bob Work', inputTokens: 10, outputTokens: 5, cost: 0.7, requestId: 'a', seconds: 1 }],
    })
    expect(site.reads).toEqual([{
      path: '/api/log/self',
      query: { p: 2, page_size: 100, type: 2, start_timestamp: 10_000_000 - 31 * 86_400, end_timestamp: 10_000_000, model_name: 'deepseek-v4', token_name: 'Bob Work' },
    }])
  })

  it('reads the whole account, and takes a reversed period as its start', async () => {
    const { ctx, site } = await setup()
    expect(await ctx.bobUsage.logs({ page: 1, start: 2_000, end: 1_000, onlyBobWork: false }, signal()))
      .toMatchObject({ rows: [], total: 0 })
    expect(site.reads[0]?.query)
      .toMatchObject({ start_timestamp: 2_000, end_timestamp: 2_000, token_name: undefined, model_name: undefined })
  })

  it('lists nothing for Bob Work before it has a key, and reports why a page is missing', async () => {
    const replies: BobUsageRead[] = [
      { status: 'unavailable' }, answered({ success: false, message: '令牌无效' }, 401), answered('down', 502), ok({ rows: [] }),
    ]
    const { ctx, site } = await setup(() => replies.shift() ?? NO_LOGS)
    const query = { page: 1, start: 0, end: 1, onlyBobWork: false }
    site.context = KEYLESS
    expect(await ctx.bobUsage.logs({ ...query, onlyBobWork: true }, signal())).toMatchObject({ status: 'listed', rows: [], total: 0 })
    expect(site.reads).toEqual([])
    site.context = 'signed-out'
    expect(await ctx.bobUsage.logs(query, signal())).toEqual({ status: 'signed-out' })
    site.context = CONTEXT
    expect(await ctx.bobUsage.logs(query, signal())).toEqual({ status: 'unavailable' })
    expect(await ctx.bobUsage.logs(query, signal())).toEqual({ status: 'refused', message: '令牌无效' })
    expect(await ctx.bobUsage.logs(query, signal())).toEqual({ status: 'refused', message: 'HTTP 502' })
    expect(await ctx.bobUsage.logs(query, signal())).toEqual({ status: 'refused', message: 'unexpected log listing' })
  })

  it('refuses a malformed query', async () => {
    const { ctx } = await setup()
    await expect(ctx.bobUsage.logs({ page: 0, start: 0, end: 1, onlyBobWork: false }, signal())).rejects.toMatchObject({ code: 'bobUsage/invalid' })
  })
})

describe('daily usage', () => {
  const today = () => localDate(Math.floor(Date.now() / 1000), 480)

  it('reads the site\'s daily usage for Bob Work\'s key', async () => {
    const { ctx, site } = await setup(() => ok([{ date: today(), model_name: 'deepseek-v4', count: 3, token_used: 90, quota: 500_000 }]))
    const daily = await ctx.bobUsage.daily({ days: 7, utcOffsetMinutes: 480, onlyBobWork: true }, signal())
    expect(daily).toMatchObject({ status: 'listed', currency: 'CNY', onlyBobWork: true, models: [{ model: 'deepseek-v4', requests: 3, tokens: 90, cost: 7 }] })
    expect(daily.status === 'listed' && daily.days.at(-1)).toMatchObject({ date: today(), cost: 7 })
    expect(site.reads).toEqual([{ path: '/api/data/self/daily', query: { days: 7, tz_offset: 480, token_name: 'Bob Work' } }])
  })

  it('sums the hourly usage of the whole account on a site without daily usage, and asks for it again later', async () => {
    const now = Math.floor(Date.now() / 1000)
    const { ctx, site } = await setup((path) => {
      if (path === '/api/data/self/daily') return answered({ success: false, message: 'not found' }, 404)
      return ok([{ created_at: now - 60, model_name: 'deepseek-v4', count: 1, token_used: 9, quota: 50_000 }])
    }, { config: { dailyEndpointRetryMs: 3_600_000 } })
    const query = { days: 2, utcOffsetMinutes: 0, onlyBobWork: true }
    expect(await ctx.bobUsage.daily(query, signal())).toMatchObject({ status: 'listed', onlyBobWork: false, models: [{ model: 'deepseek-v4', cost: 0.7 }] })
    expect(await ctx.bobUsage.daily(query, signal())).toMatchObject({ status: 'listed', onlyBobWork: false })
    expect(site.reads.map(read => read.path)).toEqual(['/api/data/self/daily', '/api/data/self', '/api/data/self'])
    expect(site.reads[1]?.query).toMatchObject({ end_timestamp: expect.any(Number) as number })
  })

  it('lists empty days for Bob Work before it has a key, and reports why usage is missing', async () => {
    const replies: BobUsageRead[] = [
      { status: 'unavailable' }, answered({ success: false, message: '无权限' }, 403), answered({}, 500), answered({}, 404), { status: 'signed-out' },
    ]
    const { ctx, site } = await setup(() => replies.shift() ?? NO_LOGS, { config: { dailyEndpointRetryMs: 0 } })
    const query = { days: 3, utcOffsetMinutes: 0, onlyBobWork: false }
    site.context = KEYLESS
    const empty = await ctx.bobUsage.daily({ ...query, onlyBobWork: true }, signal())
    expect(empty).toMatchObject({ status: 'listed', onlyBobWork: true, models: [] })
    expect(empty.status === 'listed' && empty.days).toHaveLength(3)
    site.context = 'unavailable'
    expect(await ctx.bobUsage.daily(query, signal())).toEqual({ status: 'unavailable' })
    site.context = CONTEXT
    expect(await ctx.bobUsage.daily(query, signal())).toEqual({ status: 'unavailable' })
    expect(await ctx.bobUsage.daily(query, signal())).toEqual({ status: 'refused', message: '无权限' })
    expect(await ctx.bobUsage.daily(query, signal())).toEqual({ status: 'refused', message: 'HTTP 500' })
    expect(await ctx.bobUsage.daily(query, signal())).toEqual({ status: 'signed-out' })
  })

  it('refuses a malformed query', async () => {
    const { ctx } = await setup()
    await expect(ctx.bobUsage.daily({ days: 31, utcOffsetMinutes: 0, onlyBobWork: false }, signal())).rejects.toMatchObject({ code: 'bobUsage/invalid' })
  })
})

describe('CSV export', () => {
  const query = { start: 0, end: 1_765_100_000, onlyBobWork: true, utcOffsetMinutes: 480 }

  it('writes the site\'s streamed export with the currency in the cost header', async () => {
    const { ctx, site } = await setup(() => ({
      status: 'answered', httpStatus: 200, body: undefined,
      lines: [log(1, 'a', 50_000), { id: 'bad' }, { success: true, data: { count: 2 } }],
    }))
    const file = await ctx.bobUsage.exportLogs(query, LOG_COLUMNS, signal())
    expect(file).toEqual({
      status: 'exported', rows: 1, truncated: false,
      csv: '﻿时间,模型,Key,输入,输出,费用 (CNY),耗时,请求 ID\r\n2025-12-06 13:46:41,deepseek-v4,Bob Work,10,5,0.7,1,a\r\n',
    })
    expect(site.reads).toEqual([{
      path: '/api/log/self/export',
      query: { type: 2, start_timestamp: 1_765_100_000 - 31 * 86_400, end_timestamp: 1_765_100_000, model_name: undefined, token_name: 'Bob Work' },
    }])
  })

  it('reads the log pages when the site does not stream, and stops at the row limit', async () => {
    const page = (start: number) => Array.from({ length: 100 }, (_, index) => log(start + index, `r${String(start + index)}`, 1))
    const { ctx, site } = await setup((path, read) => {
      if (path === '/api/log/self/export') return answered({ success: false, message: '导出已关闭' }, 403)
      return ok({ items: page(Number(read.p) * 100), total: 1_000 })
    }, { config: { maxExportRows: 150 } })
    const file = await ctx.bobUsage.exportLogs({ ...query, onlyBobWork: false }, LOG_COLUMNS, signal())
    expect(file).toMatchObject({ status: 'exported', rows: 150, truncated: true })
    expect(site.reads.map(read => [read.path, read.query.p])).toEqual([['/api/log/self/export', undefined], ['/api/log/self', 1], ['/api/log/self', 2]])
  })

  it('reads pages until the listing ends, after a stream cut short', async () => {
    const { ctx, site } = await setup((path, read) => {
      if (path === '/api/log/self/export') return { status: 'answered', httpStatus: 200, body: undefined, lines: [log(1, 'a', 1)] }
      return ok(read.p === 1 ? { items: Array.from({ length: 100 }, (_, index) => log(index, `p${String(index)}`, 1)), total: 101 } : { items: [log(500, 'last', 1)], total: 101 })
    })
    expect(await ctx.bobUsage.exportLogs(query, LOG_COLUMNS, signal())).toMatchObject({ status: 'exported', rows: 101, truncated: false })
    expect(site.reads).toHaveLength(3)
  })

  it('stops paging at the listing\'s total', async () => {
    const { ctx, site } = await setup((path) => {
      if (path === '/api/log/self/export') return answered({ success: true, data: [] })
      return ok({ items: Array.from({ length: 100 }, (_, index) => log(index, `p${String(index)}`, 1)), total: 100 })
    })
    expect(await ctx.bobUsage.exportLogs(query, LOG_COLUMNS, signal())).toMatchObject({ status: 'exported', rows: 100 })
    expect(site.reads).toHaveLength(2)
  })

  it('writes only the header for Bob Work before it has a key, and reports why rows are missing', async () => {
    const replies: BobUsageRead[] = [{ status: 'signed-out' }, answered({}, 404), { status: 'unavailable' }, answered({}, 404), ok({})]
    const { ctx, site } = await setup(() => replies.shift() ?? NO_LOGS)
    site.context = KEYLESS
    expect(await ctx.bobUsage.exportLogs(query, LOG_COLUMNS, signal())).toEqual({
      status: 'exported', rows: 0, truncated: false, csv: '﻿时间,模型,Key,输入,输出,费用 (CNY),耗时,请求 ID\r\n',
    })
    site.context = 'signed-out'
    expect(await ctx.bobUsage.exportLogs(query, LOG_COLUMNS, signal())).toEqual({ status: 'signed-out' })
    site.context = CONTEXT
    expect(await ctx.bobUsage.exportLogs(query, LOG_COLUMNS, signal())).toEqual({ status: 'signed-out' })
    expect(await ctx.bobUsage.exportLogs(query, LOG_COLUMNS, signal())).toEqual({ status: 'unavailable' })
    expect(await ctx.bobUsage.exportLogs(query, LOG_COLUMNS, signal())).toEqual({ status: 'refused', message: 'unexpected log listing' })
  })

  it('writes the daily usage per day and model', async () => {
    const day = localDate(Math.floor(Date.now() / 1000), 0)
    const { ctx, site } = await setup(() => ok([
      { date: day, model_name: 'deepseek-v4', count: 2, token_used: 30, quota: 500_000 },
      { date: day, model_name: 'glm-5', count: 1, token_used: 3, quota: 0 },
    ]))
    const file = await ctx.bobUsage.exportDaily({ days: 1, utcOffsetMinutes: 0, onlyBobWork: false }, DAILY_COLUMNS, signal())
    expect(file).toEqual({
      status: 'exported', rows: 2, truncated: false,
      csv: `﻿日期,模型,请求数,Token,费用 (CNY)\r\n${day},deepseek-v4,2,30,7\r\n${day},glm-5,1,3,0\r\n`,
    })
    site.context = 'signed-out'
    expect(await ctx.bobUsage.exportDaily({ days: 1, utcOffsetMinutes: 0, onlyBobWork: false }, DAILY_COLUMNS, signal())).toEqual({ status: 'signed-out' })
  })

  it('refuses malformed queries and column names', async () => {
    const { ctx } = await setup()
    const invalid = { code: 'bobUsage/invalid' }
    await expect(ctx.bobUsage.exportLogs({ ...query, utcOffsetMinutes: 900 }, LOG_COLUMNS, signal())).rejects.toMatchObject(invalid)
    await expect(ctx.bobUsage.exportLogs(query, LOG_COLUMNS.slice(1), signal())).rejects.toMatchObject(invalid)
    await expect(ctx.bobUsage.exportDaily({ days: 0, utcOffsetMinutes: 0, onlyBobWork: false }, DAILY_COLUMNS, signal()))
      .rejects.toMatchObject(invalid)
    await expect(ctx.bobUsage.exportDaily({ days: 1, utcOffsetMinutes: 0, onlyBobWork: false }, ['', 'b', 'c', 'd', 'e'], signal())).rejects.toMatchObject(invalid)
  })
})

describe('task costs', () => {
  it('records answered Bob API requests toward the task, a subagent\'s toward the conversation that started it', async () => {
    const test = await setup()
    const { ctx } = test
    const parent = await newAgent(ctx)
    const child = await newSubagent(ctx, parent)
    const parentId = parent.session.header.id
    respond(ctx, parentId, 'other-provider', { provider: 'other' })
    respond(ctx, parentId, 'switching', { status: 101 })
    respond(ctx, parentId, 'redirect', { status: 302 })
    respond(ctx, undefined, 'no-session')
    respond(ctx, parentId, undefined)
    respond(ctx, parentId, '')
    respond(ctx, parentId, 'a', { usage: { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 2000, cacheWriteTokens: 100 } })
    respond(ctx, child.session.header.id, undefined, { headers: { 'X-Oneapi-Request-Id': 'b' }, usage: null, model: 'mystery' })
    await vi.waitFor(async () => { expect(await ctx.bobUsage.ledger.records(parentId)).toHaveLength(2) })
    expect(await ctx.bobUsage.ledger.records(parentId)).toMatchObject([
      { requestId: 'a', sessionId: parentId, input: 1000, output: 500, cacheRead: 2000, cacheWrite: 100 },
      { requestId: 'b', sessionId: child.session.header.id, model: 'mystery', input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    ])
    expect(await ctx.bobUsage.ledger.records(child.session.header.id)).toEqual([])
    expect(ctx.bobUsage.taskOf(brandString<SessionId>('unknown'))).toBe('unknown')
  })

  it('shows the estimated cost first and the billed cost once the log lists every request', async () => {
    const test = await setup(path => path === '/api/log/self' ? ok({ items: [log(1, 'a', 50_000), log(2, 'b', 5_000, 'mystery')], total: 2 }) : NO_LOGS)
    const { ctx } = test
    const agent = await newAgent(ctx)
    const empty = ctx.bobUsage.watchTask(agent.session.header.id, signal())[Symbol.asyncIterator]()
    expect((await empty.next()).value).toEqual({ status: 'ready', currency: 'CNY', requests: [], total: 0, estimated: false })
    await empty.return?.()
    respond(ctx, agent.session.header.id, 'a')
    respond(ctx, agent.session.header.id, 'b', { model: 'mystery' })
    await vi.waitFor(async () => { expect(await ctx.bobUsage.ledger.records(agent.session.header.id)).toHaveLength(2) })
    const controller = new AbortController()
    const stream = ctx.bobUsage.watchTask(agent.session.header.id, controller.signal)[Symbol.asyncIterator]()
    const first = (await stream.next()).value as BobTaskCost
    expect(first).toMatchObject({
      total: 0.006, estimated: true,
      requests: [{ requestId: 'a', cost: 0.006, estimated: true, inputTokens: 1000, outputTokens: 500 }, { requestId: 'b', estimated: true }],
    })
    expect(first.requests[1]).not.toHaveProperty('cost')
    // Requesting the next value schedules the match of the estimated requests.
    expect((await stream.next()).value).toMatchObject({
      total: 0.77, estimated: false, requests: [{ requestId: 'a', cost: 0.7, estimated: false }, { requestId: 'b', cost: 0.07, estimated: false }],
    })
    controller.abort()
    expect(await stream.next()).toEqual({ done: true, value: undefined })
  })

  it('says why a task cannot be priced and follows its requests anyway', async () => {
    const test = await setup()
    const agent = await newAgent(test.ctx)
    test.site.context = 'signed-out'
    const controller = new AbortController()
    const stream = test.ctx.bobUsage.watchTask(agent.session.header.id, controller.signal)[Symbol.asyncIterator]()
    expect((await stream.next()).value).toEqual({ status: 'signed-out' })
    const otherTask = new Promise<void>((resolve) => {
      const stop = test.ctx.bobUsage.ledger.onChange((task) => { if (task === 'another-task') { stop(); resolve() } })
    })
    respond(test.ctx, brandString<SessionId>('another-task'), 'z')
    await otherTask
    respond(test.ctx, agent.session.header.id, 'a')
    expect((await stream.next()).value).toEqual({ status: 'signed-out' })
    controller.abort()
    expect((await stream.next()).done).toBe(true)
  })

  it('ends a stream aborted while the site is read, and every stream when the service stops', async () => {
    const test = await setup()
    const agent = await newAgent(test.ctx)
    let release: (() => void) | undefined
    test.site.gate = new Promise<void>((resolve) => { release = resolve })
    const controller = new AbortController()
    const first = test.ctx.bobUsage.watchTask(agent.session.header.id, controller.signal)[Symbol.asyncIterator]().next()
    await sleep(10)
    controller.abort()
    release?.()
    expect(await first).toEqual({ done: true, value: undefined })
    const open = test.ctx.bobUsage.watchTask(agent.session.header.id, signal())[Symbol.asyncIterator]()
    await open.next()
    const waiting = open.next()
    await test.fiber.dispose()
    expect(await waiting).toEqual({ done: true, value: undefined })
  })

  it('says so when a task file cannot be written', async () => {
    await mkdir(root)
    await writeFile(join(root, 'tasks'), '')
    const test = await setup()
    const agent = await newAgent(test.ctx)
    respond(test.ctx, agent.session.header.id, 'a')
    await vi.waitFor(() => { expect(test.logs.warn).toHaveBeenCalledWith(expect.stringContaining('were not saved')) })
  })

  it('drops a scheduled match when the service stops', async () => {
    const test = await setup(undefined, { config: { matchDelayMs: 600_000 } })
    const agent = await newAgent(test.ctx)
    respond(test.ctx, agent.session.header.id, 'a')
    await vi.waitFor(async () => { expect(await test.ctx.bobUsage.ledger.records(agent.session.header.id)).toHaveLength(1) })
    const stream = test.ctx.bobUsage.watchTask(agent.session.header.id, signal())[Symbol.asyncIterator]()
    expect((await stream.next()).value).toMatchObject({ estimated: true })
    const waiting = stream.next()
    await test.fiber.dispose()
    expect((await waiting).done).toBe(true)
    expect(test.site.reads).toEqual([])
  })

  it('matches again while recent requests stay unlisted, and only while a stream follows the task', async () => {
    const test = await setup(undefined, { config: { matchRetryMs: 1_000 } })
    const agent = await newAgent(test.ctx)
    const controller = new AbortController()
    const stream = test.ctx.bobUsage.watchTask(agent.session.header.id, controller.signal)[Symbol.asyncIterator]()
    await stream.next()
    respond(test.ctx, agent.session.header.id, 'a')
    expect((await stream.next()).value).toMatchObject({ estimated: true })
    const waiting = stream.next()
    await vi.waitFor(() => { expect(test.site.reads).toHaveLength(2) }, { timeout: 4_000 })
    controller.abort()
    expect((await waiting).done).toBe(true)
    await sleep(1_200)
    expect(test.site.reads).toHaveLength(2)
  })

  it('schedules one match for streams that share a task, and none after they close', async () => {
    let release: (() => void) | undefined
    const listed = new Promise<void>((resolve) => { release = resolve })
    const test = await setup(async (path) => {
      if (path === '/api/log/self') await listed
      return NO_LOGS
    })
    const agent = await newAgent(test.ctx)
    respond(test.ctx, agent.session.header.id, 'a')
    await vi.waitFor(async () => { expect(await test.ctx.bobUsage.ledger.records(agent.session.header.id)).toHaveLength(1) })
    const controllers = [new AbortController(), new AbortController()]
    const streams = controllers
      .map(controller => test.ctx.bobUsage.watchTask(agent.session.header.id, controller.signal)[Symbol.asyncIterator]())
    for (const stream of streams) await stream.next()
    const waiting = streams.map(stream => stream.next())
    await vi.waitFor(() => { expect(test.site.reads).toHaveLength(1) })
    for (const controller of controllers) controller.abort()
    expect((await Promise.all(waiting)).map(next => next.done)).toEqual([true, true])
    release?.()
    await sleep(50)
    expect(test.site.reads).toHaveLength(1)
  })

  it('schedules no match after the service stopped during one', async () => {
    let release: (() => void) | undefined
    const listed = new Promise<void>((resolve) => { release = resolve })
    const test = await setup(async () => { await listed; return NO_LOGS })
    const agent = await newAgent(test.ctx)
    respond(test.ctx, agent.session.header.id, 'a')
    await vi.waitFor(async () => { expect(await test.ctx.bobUsage.ledger.records(agent.session.header.id)).toHaveLength(1) })
    const stream = test.ctx.bobUsage.watchTask(agent.session.header.id, signal())[Symbol.asyncIterator]()
    await stream.next()
    const waiting = stream.next()
    await vi.waitFor(() => { expect(test.site.reads).toHaveLength(1) })
    await test.fiber.dispose()
    expect((await waiting).done).toBe(true)
    release?.()
    await sleep(50)
    expect(test.site.reads).toHaveLength(1)
  })

  it('logs a match that failed', async () => {
    const test = await setup(() => { throw new Error('site broke') })
    const agent = await newAgent(test.ctx)
    respond(test.ctx, agent.session.header.id, 'a')
    await vi.waitFor(async () => { expect(await test.ctx.bobUsage.ledger.records(agent.session.header.id)).toHaveLength(1) })
    const controller = new AbortController()
    const stream = test.ctx.bobUsage.watchTask(agent.session.header.id, controller.signal)[Symbol.asyncIterator]()
    await stream.next()
    const waiting = stream.next()
    await vi.waitFor(() => {
      expect(test.logs.warn).toHaveBeenCalledWith('bob-usage: matching task %s failed: %s', agent.session.header.id, expect.objectContaining({ message: 'site broke' }))
    })
    controller.abort()
    await waiting
  })

  it('pages through the log around the requests\' times until every request is found', async () => {
    const pages: Record<number, unknown> = {
      1: { items: Array.from({ length: 100 }, (_, index) => log(index, `x${String(index)}`, 1)), total: 300 },
      2: { items: [log(200, 'a', 40)], total: 300 },
    }
    const test = await setup((_path, query) => ok(pages[Number(query.p)]))
    const agent = await newAgent(test.ctx)
    const task = agent.session.header.id
    expect(await test.ctx.bobUsage.match(task)).toBe(false)
    expect(test.site.reads).toEqual([])
    respond(test.ctx, task, 'a')
    await vi.waitFor(async () => { expect(await test.ctx.bobUsage.ledger.records(task)).toHaveLength(1) })
    const at = Math.floor(((await test.ctx.bobUsage.ledger.records(task))[0]?.at ?? 0) / 1000)
    expect(await test.ctx.bobUsage.match(task)).toBe(false)
    expect(test.site.reads.map(read => read.query.p)).toEqual([1, 2])
    expect(test.site.reads[0]?.query).toMatchObject({ type: 2, page_size: 100 })
    expect(Number(test.site.reads[0]?.query.start_timestamp)).toBeLessThanOrEqual(at - 300)
    expect(Number(test.site.reads[0]?.query.end_timestamp)).toBeGreaterThanOrEqual(at + 300)
    expect((await test.ctx.bobUsage.ledger.records(task))[0]?.quota).toBe(40)
  })

  it('stops matching at a refused page or after twenty full pages', async () => {
    let refuse = true
    const test = await setup(() => refuse
      ? answered({}, 500)
      : ok({ items: Array.from({ length: 100 }, (_, index) => log(index, `x${String(index)}`, 1)), total: 5_000 }))
    const agent = await newAgent(test.ctx)
    respond(test.ctx, agent.session.header.id, 'a')
    await vi.waitFor(async () => { expect(await test.ctx.bobUsage.ledger.records(agent.session.header.id)).toHaveLength(1) })
    expect(await test.ctx.bobUsage.match(agent.session.header.id)).toBe(true)
    expect(test.site.reads).toHaveLength(1)
    refuse = false
    expect(await test.ctx.bobUsage.match(agent.session.header.id)).toBe(true)
    expect(test.site.reads).toHaveLength(21)
  })
})

describe('spending caps', () => {
  it('reads and saves the caps in the site\'s currency', async () => {
    const test = await setup()
    expect(await test.ctx.bobUsage.limits()).toEqual({ task: null, daily: null, currency: 'CNY' })
    test.site.context = 'signed-out'
    expect(await test.ctx.bobUsage.limits()).toEqual({ task: null, daily: null, currency: 'CNY' })
    test.site.context = { ...CONTEXT, currency: 'USD' }
    expect(await test.ctx.bobUsage.limits()).toEqual({ task: null, daily: null, currency: 'USD' })
    expect(await test.ctx.bobUsage.setLimits({ task: 2, daily: 10, currency: 'USD' })).toEqual({ task: 2, daily: 10, currency: 'USD' })
    expect(await test.ctx.bobUsage.limits()).toEqual({ task: 2, daily: 10, currency: 'USD' })
    expect(JSON.parse(await readFile(join(root, 'limits.json'), 'utf8'))).toEqual({ task: 2, daily: 10, currency: 'USD' })
    await expect(test.ctx.bobUsage.setLimits({ task: 0, daily: null, currency: 'USD' })).rejects.toMatchObject({ code: 'bobUsage/invalid' })
  })

  it('stops a step at the task cap when the user says stop, and keeps its message for a later turn', async () => {
    const answers = [answer([CAP_OPTIONS.stop]), answer([CAP_OPTIONS.continue])]
    const test = await setup(undefined, { script: [textResponse('one')], ask: () => Promise.resolve(answers.shift() ?? answer([])) })
    const agent = await newAgent(test.ctx)
    await test.ctx.bobUsage.setLimits({ task: 0.005, daily: null, currency: 'CNY' })
    await spend(test, agent, 'unpriced', { model: 'mystery' })
    await spend(test, agent, 'a')
    await turn(agent, 'stopped at the cap')
    expect(test.adapter.requests).toEqual([])
    expect(test.asked).toMatchObject([{ id: 'bob-usage-task-limit', question: '这个任务已花费 ¥0.0060，达到上限 ¥0.0050。要继续吗？' }])
    expect(userTexts(agent)).toEqual(['stopped at the cap'])
    expect(endings(agent)).toEqual([{ kind: 'error', error: { code: 'SPENDING_LIMIT', message: '这个任务的花费已达到上限 ¥0.0050，这一步没有发送模型请求。' } }])

    await turn(agent, 'go on')
    expect(test.adapter.requests).toHaveLength(1)
    expect(JSON.stringify(test.adapter.requests[0]?.messages)).toContain('stopped at the cap')
    expect(endings(agent).at(-1)).toEqual({ kind: 'completed' })
  })

  it('names the daily cap when the user passes the task cap and stops at the daily one', async () => {
    const answers = [answer([CAP_OPTIONS.continue]), answer([CAP_OPTIONS.stop])]
    const test = await setup(() => answered({}, 500), { ask: () => Promise.resolve(answers.shift() ?? answer([])) })
    const agent = await newAgent(test.ctx)
    await test.ctx.bobUsage.setLimits({ task: 0.005, daily: 0.005, currency: 'CNY' })
    await spend(test, agent, 'a')
    await turn(agent)
    expect(test.asked).toMatchObject([{ id: 'bob-usage-task-limit' }, { id: 'bob-usage-daily-limit' }])
    expect(test.adapter.requests).toEqual([])
    expect(endings(agent)).toMatchObject([{ kind: 'error', error: { message: 'Bob Work 今天的花费已达到上限 ¥0.0050，这一步没有发送模型请求。' } }])
  })

  it('does not ask about a cap for a step that ends with a failure in place of its request', async () => {
    const test = await setup(undefined, { ask: () => Promise.resolve(answer([CAP_OPTIONS.stop])) })
    const agent = await newAgent(test.ctx)
    await test.ctx.bobUsage.setLimits({ task: 0.005, daily: null, currency: 'CNY' })
    await spend(test, agent, 'a')
    const failure = { code: 'ACCOUNT_SIGN_IN_REQUIRED', message: 'sign in first' }
    test.ctx.on('agent/pre-step', async (_payload, next) => {
      const decision = await next()
      return decision.kind === 'reject' ? decision : { ...decision, failure }
    })
    await turn(agent)
    expect(test.asked).toEqual([])
    expect(test.adapter.requests).toEqual([])
    expect(agent.session.snapshotEvents().filter(event => event.type === 'turn/end').at(-1)?.data.reason).toEqual({ kind: 'error', error: failure })
  })

  it('goes on past the task cap for the rest of the task when the user says continue', async () => {
    const test = await setup(undefined, { script: [textResponse('one'), textResponse('two')], ask: () => Promise.resolve(answer([CAP_OPTIONS.continue])) })
    const agent = await newAgent(test.ctx)
    await test.ctx.bobUsage.setLimits({ task: 0.005, daily: null, currency: 'CNY' })
    await spend(test, agent, 'a')
    await turn(agent)
    await turn(agent)
    expect(test.adapter.requests).toHaveLength(2)
    expect(test.asked).toHaveLength(1)
  })

  it('raises the cap to the offered or typed amount', async () => {
    const answers = [answer([CAP_OPTIONS.raise]), answer([], '¥1')]
    const test = await setup(undefined, { script: [textResponse('one'), textResponse('two')], ask: () => Promise.resolve(answers.shift() ?? answer([])) })
    const agent = await newAgent(test.ctx)
    await test.ctx.bobUsage.setLimits({ task: 0.005, daily: null, currency: 'CNY' })
    await spend(test, agent, 'a')
    await turn(agent)
    expect(await test.ctx.bobUsage.limits()).toEqual({ task: 0.01, daily: null, currency: 'CNY' })
    await spend(test, agent, 'b')
    await turn(agent)
    expect(await test.ctx.bobUsage.limits()).toEqual({ task: 1, daily: null, currency: 'CNY' })
    expect(test.adapter.requests).toHaveLength(2)
  })

  it('compares spending with caps in the caps\' currency', async () => {
    const test = await setup(undefined, { script: [textResponse('one')], ask: () => Promise.resolve(answer([CAP_OPTIONS.stop])) })
    const agent = await newAgent(test.ctx)
    await test.ctx.bobUsage.setLimits({ task: 0.001, daily: null, currency: 'USD' })
    await spend(test, agent, 'a')
    await turn(agent)
    expect(test.asked).toEqual([])
    expect(test.adapter.requests).toHaveLength(1)
  })

  it('stops at the daily cap from the site\'s total for today and the requests since', async () => {
    const test = await setup(() => ok({ quota: 25_000, rpm: 0, tpm: 0 }), {
      script: [textResponse('one'), textResponse('two')], ask: () => Promise.resolve(answer([CAP_OPTIONS.continue])),
    })
    const agent = await newAgent(test.ctx)
    await test.ctx.bobUsage.setLimits({ task: null, daily: 0.36, currency: 'CNY' })
    await turn(agent)
    expect(test.asked).toEqual([])
    await spend(test, agent, 'a')
    await spend(test, agent, 'b')
    await spend(test, agent, 'c', { model: 'mystery' })
    await turn(agent)
    expect(test.asked).toMatchObject([{ id: 'bob-usage-daily-limit', question: 'Bob Work 今天已花费 ¥0.36，达到上限 ¥0.36。要继续吗？' }])
    expect(test.site.reads.filter(read => read.path === '/api/log/self/stat')).toEqual([
      { path: '/api/log/self/stat', query: { type: 2, start_timestamp: expect.any(Number) as number, token_name: 'Bob Work' } },
    ])
    expect(test.adapter.requests).toHaveLength(2)
  })

  it('reads today\'s total again once it is older than the configured age, and counts requests alone without it', async () => {
    let refuse = false
    const test = await setup(() => refuse ? answered({}, 500) : ok({ quota: 0 }), {
      script: [textResponse('one'), textResponse('two'), textResponse('three')], ask: () => Promise.resolve(answer([CAP_OPTIONS.stop])),
      config: { todayMaxAgeMs: 0 },
    })
    const agent = await newAgent(test.ctx)
    await test.ctx.bobUsage.setLimits({ task: null, daily: 0.005, currency: 'CNY' })
    await turn(agent)
    await sleep(5)
    await turn(agent)
    expect(test.site.reads).toHaveLength(2)
    refuse = true
    await spend(test, agent, 'a')
    await sleep(5)
    await turn(agent)
    expect(test.asked).toHaveLength(1)
    expect(test.adapter.requests).toHaveLength(2)
  })

  it('counts today\'s requests alone while the site\'s total cannot be read', async () => {
    const test = await setup(() => answered({}, 500), { script: [textResponse('one')], ask: () => Promise.resolve(answer([CAP_OPTIONS.stop])) })
    const agent = await newAgent(test.ctx)
    await test.ctx.bobUsage.setLimits({ task: null, daily: 0.005, currency: 'CNY' })
    await spend(test, agent, 'a')
    await turn(agent)
    expect(test.asked).toMatchObject([{ question: 'Bob Work 今天已花费 ¥0.0060，达到上限 ¥0.0050。要继续吗？' }])
    expect(test.adapter.requests).toEqual([])
  })

  it('stops without asking in a subagent, or when nobody can be asked', async () => {
    const test = await setup(undefined, { script: [textResponse('one')], ask: () => Promise.resolve(answer([CAP_OPTIONS.continue])) })
    const parent = await newAgent(test.ctx)
    const child = await newSubagent(test.ctx, parent)
    await test.ctx.bobUsage.setLimits({ task: 0.005, daily: null, currency: 'CNY' })
    await spend(test, parent, 'a')
    await turn(child)
    expect(test.asked).toEqual([])
    expect(test.adapter.requests).toEqual([])
    expect(test.logs.info).toHaveBeenCalledWith('bob-usage: the %s cap stopped a step that cannot ask the user', 'task')

    const lone = await setup(undefined, { script: [textResponse('one')] })
    const agent = await newAgent(lone.ctx)
    await lone.ctx.bobUsage.setLimits({ task: 0.005, daily: null, currency: 'CNY' })
    await spend(lone, agent, 'a')
    await turn(agent)
    expect(lone.adapter.requests).toEqual([])
  })

  it('stops when the question fails, and logs it unless the step was cancelled', async () => {
    const test = await setup(undefined, { script: [textResponse('one')], ask: () => Promise.reject(new Error('no answerer')) })
    const agent = await newAgent(test.ctx)
    await test.ctx.bobUsage.setLimits({ task: 0.005, daily: null, currency: 'CNY' })
    await spend(test, agent, 'a')
    await turn(agent)
    expect(test.logs.warn).toHaveBeenCalledWith('bob-usage: the %s cap question failed: %s', 'task', expect.objectContaining({ message: 'no answerer' }))

    const cancelled = await setup(undefined, {
      script: [textResponse('one')],
      ask: request => new Promise((_resolve, reject) => {
        request.signal?.addEventListener('abort', () => { reject(new Error('cancelled')) }, { once: true })
      }),
    })
    const waiting = await newAgent(cancelled.ctx)
    await cancelled.ctx.bobUsage.setLimits({ task: 0.005, daily: null, currency: 'CNY' })
    await spend(cancelled, waiting, 'a')
    waiting.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await vi.waitFor(() => { expect(cancelled.asked).toHaveLength(1) })
    waiting.cancel({ kind: 'user' })
    await waiting.whenIdle()
    expect(cancelled.logs.warn).not.toHaveBeenCalledWith('bob-usage: the %s cap question failed: %s', 'task', expect.anything())
  })

  it('asks about the daily cap after the user continued past the task cap', async () => {
    const test = await setup(() => answered({}, 500), { script: [textResponse('one')], ask: () => Promise.resolve(answer([CAP_OPTIONS.continue])) })
    const agent = await newAgent(test.ctx)
    await test.ctx.bobUsage.setLimits({ task: 0.005, daily: 0.005, currency: 'CNY' })
    await spend(test, agent, 'a')
    await turn(agent)
    expect(test.asked).toMatchObject([{ id: 'bob-usage-task-limit' }, { id: 'bob-usage-daily-limit' }])
    expect(test.adapter.requests).toHaveLength(1)
  })

  it('tells a request outside the loop whether it may spend, without asking', async () => {
    const test = await setup(() => answered({}, 500), { script: [textResponse('one')], ask: () => Promise.resolve(answer([CAP_OPTIONS.continue])) })
    const agent = await newAgent(test.ctx)
    const child = await newSubagent(test.ctx, agent)
    const id = agent.session.header.id
    expect(await test.ctx.bobUsage.allowsSpending(id, 'bob-test')).toBe(true)
    await test.ctx.bobUsage.setLimits({ task: 0.005, daily: null, currency: 'CNY' })
    expect(await test.ctx.bobUsage.allowsSpending(id, 'bob-test')).toBe(true)
    await spend(test, agent, 'a')
    expect(await test.ctx.bobUsage.allowsSpending(id, 'bob-test')).toBe(false)
    expect(await test.ctx.bobUsage.allowsSpending(child.session.header.id, 'bob-test')).toBe(false)
    expect(await test.ctx.bobUsage.allowsSpending(id, 'other')).toBe(true)
    test.site.context = 'signed-out'
    expect(await test.ctx.bobUsage.allowsSpending(id, 'bob-test')).toBe(true)
    test.site.context = CONTEXT
    await turn(agent)
    expect(await test.ctx.bobUsage.allowsSpending(id, 'bob-test')).toBe(true)
    await test.ctx.bobUsage.setLimits({ task: null, daily: 0.005, currency: 'CNY' })
    expect(await test.ctx.bobUsage.allowsSpending(id, 'bob-test')).toBe(false)
    expect(test.asked).toHaveLength(1)
  })

  it('checks only Bob API routes without caps reached, signed in, and steps no other plugin refused', async () => {
    const test = await setup(undefined, { script: [textResponse('one'), textResponse('two'), textResponse('three')], ask: () => Promise.resolve(answer([CAP_OPTIONS.stop])) })
    const other = await newAgent(test.ctx, 'other')
    await turn(other)
    const agent = await newAgent(test.ctx)
    await turn(agent)
    await test.ctx.bobUsage.setLimits({ task: 0.005, daily: null, currency: 'CNY' })
    await spend(test, agent, 'a')
    test.site.context = 'signed-out'
    await turn(agent)
    test.site.context = CONTEXT
    const stop = test.ctx.on('agent/pre-step', () => Promise.resolve({ kind: 'reject' as const }))
    await turn(agent)
    stop()
    expect(test.asked).toEqual([])
    expect(test.adapter.requests).toHaveLength(3)
  })
})
