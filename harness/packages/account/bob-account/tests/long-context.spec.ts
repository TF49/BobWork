/**
 * How a conversation stays within its model's first price tier: the real agent loop, compaction, token meter and pi-ai
 * adapter against a loopback site that bills GPT in tiers and reports the input length of every request.
 */
import { createServer } from 'node:http'
import type { ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { createTestAgent, mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import BasicCompactionEngine from '@deepseek-ai/dsh-compaction-basic'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { LlmFailure } from '@deepseek-ai/dsh-llm'
import * as LlmPiAi from '@deepseek-ai/dsh-llm-pi-ai'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { SpillLocator, SpillStore } from '@deepseek-ai/dsh-spill'
import type { SaveTextSpill } from '@deepseek-ai/dsh-spill'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { BobAccount } from '../src/index.ts'

const USER_ID = 7
const KEY_ID = 21
const LIMIT = 60_000
const GPT = { provider: 'bob-gpt', model: 'gpt-6-sol' }
const ENDPOINTS: Readonly<Record<string, string[]>> = {
  'claude-opus-5-6': ['anthropic'], 'gpt-6-sol': ['openai-response'], 'minimax-m3': ['openai'],
}
const TIERS = `len <= ${String(LIMIT)} ? tier("standard", p * 2 + c * 10 + cr * 0.2) : tier("long_context", p * 4 + c * 15 + cr * 0.4)`
const EXPRESSIONS: Readonly<Record<string, string>> = {
  'claude-opus-5-6': 'tier("base", p * 4 + c * 20)', 'gpt-6-sol': TIERS, 'minimax-m3': TIERS,
}

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(JSON.stringify(body))
}

/** Answer an OpenAI Responses request with one text and the given input length. */
function answer(response: ServerResponse, text: string, inputTokens: number): void {
  const item = { id: 'msg', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }
  const base = { id: 'resp', object: 'response', created_at: 1, model: 'gpt-6-sol', status: 'in_progress', output: [] }
  let sequence = 0
  const event = (type: string, data: object): void => {
    response.write(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: sequence++, ...data })}\n\n`)
  }
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  event('response.created', { response: base })
  event('response.output_item.added', { output_index: 0, item: { ...item, status: 'in_progress', content: [] } })
  event('response.content_part.added', { item_id: item.id, output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } })
  event('response.output_text.delta', { item_id: item.id, output_index: 0, content_index: 0, delta: text })
  event('response.output_text.done', { item_id: item.id, output_index: 0, content_index: 0, text })
  event('response.output_item.done', { output_index: 0, item })
  event('response.completed', { response: { ...base, status: 'completed', output: [item], usage: {
    input_tokens: inputTokens, output_tokens: 20, total_tokens: inputTokens + 20,
    input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 },
  } } })
  response.end()
}

async function startSite() {
  const state = {
    /** Input length the site reports for the next answers. */
    inputTokens: 5_000,
    /** How many of the next summary requests are refused. */
    refusedSummaries: 0,
    /** Input length reported for a summary request; undefined reports `inputTokens`. */
    summaryTokens: undefined as number | undefined,
    /** Whether the site gives its billing expressions. */
    pricing: true,
  }
  /** The model requests, as the last text each carried. */
  const sent: { summary: boolean; body: string }[] = []
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://site').pathname
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => { chunks.push(chunk) })
    request.on('end', () => {
      const seconds = Math.floor(Date.now() / 1000)
      const names = Object.keys(ENDPOINTS)
      if (path === '/api/user/auth/refresh') {
        response.setHeader('set-cookie', 'new_api_refresh=sid-1.next; Path=/api/user/auth; Max-Age=86400')
        json(response, 200, { success: true, data: {
          access_token: 'access', token_type: 'Bearer', access_expires_at: seconds + 900,
          user: { id: USER_ID, username: 'demo', display_name: 'Demo' }, session: { sid: 'sid-1', expires_at: seconds + 86_400 },
        } })
      } else if (path === '/api/status') json(response, 200, { success: true, data: { quota_per_unit: 500_000 } })
      else if (path === `/api/token/${String(KEY_ID)}/key`) json(response, 200, { success: true, data: { key: 'sk-test' } })
      else if (path === `/api/token/${String(KEY_ID)}`) {
        json(response, 200, { success: true, data: { id: KEY_ID, name: 'mine', status: 1, group: 'vip', expired_time: -1, unlimited_quota: true, remain_quota: 0 } })
      } else if (path === '/api/user/self/groups') json(response, 200, { success: true, data: { vip: { ratio: 1 } } })
      else if (path === '/api/user/self/models') {
        json(response, 200, { success: true, data: { user_group: 'vip', models: names.map(id => ({ id, groups: ['vip'], billing_mode: 'tiered_expr' })) } })
      } else if (path === '/api/pricing' && state.pricing) {
        json(response, 200, { success: true, group_ratio: { vip: 0.5 }, auto_groups: [], data: names.map(id => ({
          model_name: id, billing_mode: 'tiered_expr', billing_expr: EXPRESSIONS[id], enable_groups: ['vip'],
        })) })
      } else if (path === '/v1/models') json(response, 200, { data: names.map(id => ({ id, supported_endpoint_types: ENDPOINTS[id], context_length: 1_050_000 })) })
      else if (path === '/v1/responses') {
        const body = Buffer.concat(chunks).toString('utf8')
        const summary = body.includes('CONTEXT CHECKPOINT COMPACTION')
        sent.push({ summary, body })
        if (summary && state.refusedSummaries-- > 0) json(response, 400, { error: { message: 'no summaries today' } })
        else answer(response, summary ? 'what happened so far' : 'done', (summary ? state.summaryTokens : undefined) ?? state.inputTokens)
      } else json(response, 404, { success: false, message: 'not found' })
    })
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  onTestFinished(() => new Promise<void>((resolve) => {
    server.close(() => { resolve() })
    server.closeAllConnections()
  }))
  return { origin: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`, state, sent }
}

/** Keeps the stored texts in memory. */
class MemorySpill extends SpillStore {
  readonly saved: SaveTextSpill[] = []

  override saveText(input: SaveTextSpill) {
    this.saved.push(input)
    return Promise.resolve({ locator: SpillLocator('/spill/message.txt'), bytes: Buffer.byteLength(input.content), retrievalHint: 'Use read.' })
  }
}

let sessions = 0
async function setup({ storage = true, storedLimits, before }: {
  storage?: boolean
  storedLimits?: Record<string, number | null>
  before?: (site: Awaited<ReturnType<typeof startSite>>) => void
} = {}) {
  const site = await startSite()
  before?.(site)
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(MemoryCredentials)
  const store = async (name: string, payload: object): Promise<void> => {
    await ctx.credentials.modifyRecord(credentialKey('bob-account', name), () => Promise.resolve({ kind: 'grant', payload: { version: 1, ...payload } }))
  }
  await store('session', {
    issuer: site.origin, userId: USER_ID, username: 'demo', displayName: 'Demo', sid: 'sid-1',
    refresh: { value: 'sid-1.first', path: '/api/user/auth' }, sessionExpiresAt: Date.now() + 86_400_000,
  })
  const binding = `${site.origin}|${String(USER_ID)}`
  await store('keys', { keys: { [binding]: { name: 'mine', tokenId: KEY_ID, chosen: true, ...storedLimits === undefined ? {} : { inputLimits: storedLimits } } } })
  await ctx.plugin(LlmPiAi, {})
  await ctx.plugin(TokenMeter)
  await ctx.plugin(BasicCompactionEngine, {})
  if (storage) await ctx.plugin(MemorySpill)
  await ctx.plugin(BobAccount, { siteOrigin: site.origin, allowLoopbackHttp: true, longInputCompactionRetryDelayMs: 0 })
  await ctx.plugin(AgentLoop, {})
  await vi.waitFor(() => {
    expect(ctx.bobAccount.getModelAccess().status).toBe('ready')
    if (site.state.pricing) expect(ctx.bobAccount.getModelAccess().tiers?.['gpt-6-sol']?.price).toBeDefined()
  })
  const agent = (route = GPT): Promise<Agent> => createTestAgent(ctx, brandString<SessionId>(`long-context-${String(++sessions)}`), route)
  const storedBinding = async (): Promise<Record<string, unknown>> => {
    const record = await ctx.credentials.readRecord(credentialKey('bob-account', 'keys'))
    return ((record as { payload: { keys: Record<string, Record<string, unknown>> } }).payload.keys)[binding] as Record<string, unknown>
  }
  const spill: unknown = ctx.get('spillStore')
  return { ...site, ctx, agent, storedBinding, saved: spill instanceof MemorySpill ? spill.saved : [] }
}

/** Run one turn and give the failure it ended with; undefined for a turn that completed. */
async function turn(agent: Agent, text = 'hello'): Promise<LlmFailure | undefined> {
  agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
  await agent.whenIdle()
  const end = agent.session.snapshotEvents().filter(event => event.type === 'turn/end').at(-1)
  return end?.data.reason.kind === 'error' ? end.data.reason.error : undefined
}

const limits = (agent: Agent): (number | undefined)[] =>
  agent.session.snapshotEvents().flatMap(event => event.type === 'request/context' ? [event.data.inputLimit] : [])
const longContext = (ctx: Context, agent: Agent) => ctx.sessionProjections.getProjections(agent.session, new Set(['longContext'] as const)).values.longContext

it('limits GPT to its first tier and leaves the models without tiers, and other vendors, alone', async () => {
  const f = await setup()
  const dispatch = (agent: Agent, provider: string, model: string) => f.ctx.waterfall('agent/input-limit', { agent, provider, model }, () => undefined)
  const agent = await f.agent()
  expect(await turn(agent)).toBeUndefined()
  expect(limits(agent)).toEqual([LIMIT])
  expect(dispatch(agent, 'bob-claude', 'claude-opus-5-6')).toBeUndefined()
  expect(dispatch(agent, 'bob', 'minimax-m3')).toBeUndefined()
  expect(dispatch(agent, 'other', 'gpt-6-sol')).toBeUndefined()
  expect(f.ctx.bobAccount.getModelAccess().tiers).toEqual({
    'gpt-6-sol': { inputLimit: LIMIT, price: { currency: 'USD', unit: 'million-tokens', input: 1, output: 5, longInput: { above: LIMIT, input: 2, output: 7.5 } } },
  })
})

it('stores a message that alone passes the first tier, and goes on with its ends', async () => {
  const f = await setup()
  const agent = await f.agent()
  await turn(agent)
  // Four characters per token would put this text at 17,500 tokens.
  const text = `first ${'长'.repeat(70_000)} last`
  expect(await turn(agent, text)).toBeUndefined()
  expect(f.saved).toMatchObject([{ owner: { sessionId: agent.session.header.id }, source: { kind: 'message' }, content: text }])
  expect(f.sent.map(request => request.summary)).toEqual([false, false])
  const body = f.sent.at(-1)?.body ?? ''
  expect(body).toContain('全文已保存到 /spill/message.txt 。Use read.')
  expect(body.length).toBeLessThan(20_000)
  expect(limits(agent)).toEqual([LIMIT])
  expect(longContext(f.ctx, agent)).toEqual({ enabled: false, overruns: [] })
})

it('compacts before it shortens a message that fits by itself', async () => {
  const f = await setup()
  const agent = await f.agent()
  f.state.inputTokens = 30_000
  await turn(agent, 'history '.repeat(400))
  f.state.inputTokens = 5_000
  expect(await turn(agent, '长'.repeat(59_500))).toBeUndefined()
  expect(f.sent.map(request => request.summary)).toEqual([false, true, false])
  expect(f.saved).toHaveLength(1)
})

it('sends long input whole once the person opened long context, in that conversation only', async () => {
  const f = await setup()
  const agent = await f.agent()
  await f.ctx.bobAccount.setLongContext(agent, true)
  f.state.inputTokens = 75_000
  expect(await turn(agent, '长'.repeat(70_000))).toBeUndefined()
  expect(await turn(agent)).toBeUndefined()
  expect(f.sent.map(request => request.summary)).toEqual([false, false])
  expect(f.saved).toEqual([])
  expect(limits(agent)).toEqual([undefined])
  expect(longContext(f.ctx, agent)).toEqual({ enabled: true, overruns: [] })
  // Another conversation still has its limit.
  const other = await f.agent()
  f.state.inputTokens = 5_000
  await turn(other)
  expect(limits(other)).toEqual([LIMIT])
})

it('compacts at nine tenths of the first tier', async () => {
  const f = await setup()
  const agent = await f.agent()
  f.state.inputTokens = 55_000
  await turn(agent, 'history '.repeat(400))
  f.state.inputTokens = 9_000
  expect(await turn(agent)).toBeUndefined()
  expect(f.sent.map(request => request.summary)).toEqual([false, true, false])
  expect(f.saved).toEqual([])
})

it('compacts again when an attempt fails, without ending the turn', async () => {
  const f = await setup()
  const agent = await f.agent()
  f.state.inputTokens = 70_000
  // The turn's last answer compacts nothing, although the conversation is already past the limit.
  expect(await turn(agent, 'history '.repeat(400))).toBeUndefined()
  expect(f.sent).toHaveLength(1)
  expect(longContext(f.ctx, agent)).toEqual({ enabled: false, overruns: [{ turn: 1, tokens: 70_000, limit: LIMIT }] })
  // The usual compaction of the step fails first, then the first attempt before the request.
  f.state.refusedSummaries = 2
  f.state.inputTokens = 8_000
  expect(await turn(agent)).toBeUndefined()
  expect(f.sent.slice(1).map(request => request.summary)).toEqual([true, true, true, false])
  expect(limits(agent)).toEqual([LIMIT])
})

it('ends with the failure of the model service when no attempt works, and goes on from there', async () => {
  const f = await setup()
  const agent = await f.agent()
  f.state.inputTokens = 70_000
  await turn(agent, 'history '.repeat(400))
  f.state.refusedSummaries = 4
  expect((await turn(agent, 'next step'))?.message).toContain('no summaries today')
  expect(f.sent.slice(1).map(request => request.summary)).toEqual([true, true, true, true])
  // The message stays in the conversation, and the next turn sends it.
  expect(agent.session.deriveMessages().at(-1)).toMatchObject({ role: 'user', content: [{ type: 'text', text: 'next step' }] })
  f.state.inputTokens = 8_000
  expect(await turn(agent)).toBeUndefined()
  expect(f.sent.at(-1)?.body).toContain('next step')
})

it('compacts first after long context is closed', async () => {
  const f = await setup()
  const agent = await f.agent()
  await f.ctx.bobAccount.setLongContext(agent, true)
  f.state.inputTokens = 200_000
  await turn(agent, 'history '.repeat(400))
  await turn(agent, 'more')
  expect(f.sent.map(request => request.summary)).toEqual([false, false])
  await f.ctx.bobAccount.setLongContext(agent, false)
  await f.ctx.bobAccount.setLongContext(agent, false)
  expect(agent.session.snapshotEvents().filter(event => event.type === 'bob-account/long-context').map(event => event.data.enabled)).toEqual([true, false])
  f.state.summaryTokens = 200_000
  f.state.inputTokens = 9_000
  expect(await turn(agent)).toBeUndefined()
  expect(f.sent.slice(2).map(request => request.summary)).toEqual([true, false])
  expect(limits(agent)).toEqual([undefined, LIMIT])
  // The compaction still read the long conversation, at the second price.
  expect(longContext(f.ctx, agent)).toEqual({ enabled: false, overruns: [{ turn: 3, tokens: 200_000, limit: LIMIT }] })
})

it('sends nothing when a message is too long and its text cannot be stored', async () => {
  const f = await setup({ storage: false })
  const failure = await turn(await f.agent(), '长'.repeat(70_000))
  expect(failure?.code).toBe('LONG_CONTEXT_REQUIRED')
  expect(failure?.message).toMatch(/仍约 1?\d\dK token，超过 gpt-6-sol 第一档价格的上限 60K，没有发送/u)
  expect(f.sent).toEqual([])
})

it('keeps the limits the site gave, and falls back to the known ones', async () => {
  const f = await setup()
  await vi.waitFor(async () => {
    expect((await f.storedBinding())['inputLimits']).toEqual({ 'claude-opus-5-6': null, 'gpt-6-sol': LIMIT, 'minimax-m3': LIMIT })
  })
  const silent = (site: { state: { pricing: boolean } }): void => { site.state.pricing = false }
  const kept = await setup({ storedLimits: { 'gpt-6-sol': 50_000 }, before: silent })
  expect(kept.ctx.bobAccount.getModelAccess().tiers).toEqual({ 'gpt-6-sol': { inputLimit: 50_000 } })
  const fresh = await setup({ before: silent })
  expect(fresh.ctx.bobAccount.getModelAccess().tiers).toEqual({ 'gpt-6-sol': { inputLimit: 272_000 } })
})
