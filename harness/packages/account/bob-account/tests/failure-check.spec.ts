/**
 * What a turn ends with after the site refuses its model request: the real agent loop, retry policy and pi-ai adapter
 * against a loopback site whose key, groups and models change while the application runs.
 */
import { createServer } from 'node:http'
import type { IncomingHttpHeaders, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { createTestAgent, mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { credentialKey, credentialRef } from '@deepseek-ai/dsh-credentials'
import type { AccountClientMetadata } from '@deepseek-ai/dsh-deepseek-account'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { LlmFailure } from '@deepseek-ai/dsh-llm'
import * as LlmPiAi from '@deepseek-ai/dsh-llm-pi-ai'
import * as LlmRetry from '@deepseek-ai/dsh-llm-retry'
import type { SessionId, UserMessage } from '@deepseek-ai/dsh-session'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { BobAccount } from '../src/index.ts'
import type { Config } from '../src/index.ts'

const USER_ID = 7
const KEY_ID = 21
const KEY = 'sk-test-model-key'
/** The endpoint types that put a model on each of the three routes. */
const ENDPOINTS: Readonly<Record<string, string[]>> = {
  'claude-sonnet-4-5': ['anthropic', 'openai'], 'gpt-5': ['openai-response', 'openai'], 'deepseek-chat': ['openai'], 'glm-4.6': ['openai'],
}

function json(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  response.writeHead(status, { 'content-type': 'application/json', ...headers })
  response.end(JSON.stringify(body))
}

/** A signed-in account with one key, whose site answers as `state` says. */
async function startSite() {
  const state = {
    key: { group: 'vip', status: 1 },
    groups: ['default', 'vip', 'auto'],
    models: Object.keys(ENDPOINTS),
    /** Answer of the next model requests; undefined completes them. */
    refusal: undefined as { status: number; message: string; headers?: Record<string, string> } | undefined,
    /** Whether the site refuses to renew the account's session. */
    sessionRevoked: false,
    /** Paths the site takes and never answers. */
    silent: new Set<string>(),
  }
  const requests: string[] = []
  /** Every model request with its headers and body. */
  const sent: { path: string; headers: IncomingHttpHeaders; body: Record<string, unknown> }[] = []
  const count = (line: string): number => requests.filter(item => item === line).length
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://site').pathname
    requests.push(`${String(request.method)} ${path}`)
    if (request.method === 'POST' && path.startsWith('/v1/')) {
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => { chunks.push(chunk) })
      request.on('end', () => {
        sent.push({ path, headers: request.headers, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown> })
      })
    } else request.resume()
    if (state.silent.has(path)) return
    const seconds = Math.floor(Date.now() / 1000)
    const record = { id: KEY_ID, name: 'mine', expired_time: -1, unlimited_quota: true, remain_quota: 0, ...state.key }
    if (state.sessionRevoked && path === '/api/user/auth/refresh') json(response, 401, { success: false, code: 'AUTH_SESSION_REVOKED', message: 'revoked' })
    else if (path === '/api/user/auth/refresh') {
      json(response, 200, {
        success: true,
        data: {
          access_token: 'access', token_type: 'Bearer', access_expires_at: seconds + 900,
          user: { id: USER_ID, username: 'demo', display_name: 'Demo' }, session: { sid: 'sid-1', expires_at: seconds + 86_400 },
        },
      }, { 'set-cookie': 'new_api_refresh=sid-1.next; Path=/api/user/auth; Max-Age=86400' })
    } else if (path === '/api/status') json(response, 200, { success: true, data: { quota_per_unit: 500_000 } })
    else if (path === `/api/token/${String(KEY_ID)}`) json(response, 200, { success: true, data: record })
    else if (path === `/api/token/${String(KEY_ID)}/key`) json(response, 200, { success: true, data: { key: KEY } })
    else if (path === '/api/user/self/groups') json(response, 200, { success: true, data: Object.fromEntries(state.groups.map(group => [group, { ratio: 1 }])) })
    else if (path === '/api/user/self/models') {
      json(response, 200, { success: true, data: { user_group: 'default', models: Object.keys(ENDPOINTS).map(id => ({ id, auto_group: 'default', group_prices: {} })) } })
    } else if (path.startsWith('/v1/')) {
      if (request.headers.authorization !== `Bearer ${KEY}` && request.headers['x-api-key'] !== KEY) json(response, 401, { error: { message: `invalid key ${KEY.slice(0, 7)}` } })
      else if (state.key.status !== 1) json(response, 401, { error: { message: 'the key is disabled' } })
      else if (!state.groups.includes(state.key.group)) json(response, 403, { error: { message: `无权访问 ${state.key.group} 分组` } })
      else if (path === '/v1/models') json(response, 200, { data: state.models.map(id => ({ id, supported_endpoint_types: ENDPOINTS[id] })) })
      else if (state.refusal !== undefined) {
        json(response, state.refusal.status, { error: { message: state.refusal.message } }, state.refusal.headers)
      }
      else {
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        const chunk = (delta: object, finish: string | null) => `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: seconds, model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
        response.end(`${chunk({ role: 'assistant', content: 'done' }, null)}${chunk({}, 'stop')}data: [DONE]\n\n`)
      }
    } else json(response, 404, { success: false, message: 'not found' })
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  onTestFinished(() => new Promise<void>((resolve) => {
    server.close(() => { resolve() })
    server.closeAllConnections()
  }))
  return { origin: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`, state, requests, sent, count }
}

let sessions = 0
async function setup(config: Config = {}, before: (site: Awaited<ReturnType<typeof startSite>>) => void = () => undefined) {
  const site = await startSite()
  before(site)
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
  await store('keys', { keys: { [`${site.origin}|${String(USER_ID)}`]: { name: 'mine', tokenId: KEY_ID, chosen: true } } })
  await ctx.plugin(LlmPiAi, {})
  await ctx.plugin(LlmRetry)
  await ctx.plugin(BobAccount, { siteOrigin: site.origin, allowLoopbackHttp: true, ...config })
  await ctx.plugin(AgentLoop, {})
  await vi.waitFor(() => { expect(ctx.bobAccount.getModelAccess().status).not.toBe('preparing') })
  site.requests.length = 0
  const agent = (provider: string, model: string): Promise<Agent> =>
    createTestAgent(ctx, brandString<SessionId>(`failure-check-${String(++sessions)}`), { provider, model })
  return { ...site, ctx, agent, access: () => ctx.bobAccount.getModelAccess() }
}

/** Run one turn and give the failure it ended with; undefined for a turn that completed. */
async function turn(agent: Agent): Promise<LlmFailure | undefined> {
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } }))
  await agent.whenIdle()
  const end = agent.session.snapshotEvents().filter(event => event.type === 'turn/end').at(-1)
  if (end?.data.reason.kind === 'error') return end.data.reason.error
  expect(end?.data.reason).toEqual({ kind: 'completed' })
  return undefined
}

/** The texts the user wrote that the conversation holds, and those still queued. */
const written = (agent: Agent): string[] => textsOf(agent.session.snapshotEvents().flatMap(event => event.type === 'user/message' && event.data.source.kind === 'user' ? [event.data] : []))
const queued = (agent: Agent): string[] => textsOf(agent.inbox.nextTurn)
function textsOf(messages: readonly UserMessage[]): string[] {
  return messages.flatMap(message => message.content.flatMap(block => block.type === 'text' ? [block.text] : []))
}

const CLIENT: AccountClientMetadata = { version: '1.2.3', locale: 'en', timezoneOffsetSeconds: 0 }
const CHECK = ['GET /api/token/21', 'GET /api/user/self/groups', 'GET /api/user/self/models', 'GET /v1/models']
const writes = (requests: readonly string[]): string[] => requests.filter(line => !line.startsWith('GET ') && !line.startsWith('POST /v1/') && line !== 'POST /api/user/auth/refresh')

it.each([
  ['bob', 'deepseek-chat', '/v1/chat/completions'],
  ['bob-claude', 'claude-sonnet-4-5', '/v1/messages'],
  ['bob-gpt', 'gpt-5', '/v1/responses'],
])('names the group when the site refuses a key whose group is gone, on route %s', async (provider, model, path) => {
  const f = await setup()
  f.state.groups = ['default']
  const failure = await turn(await f.agent(provider, model))
  expect(failure).toMatchObject({ code: 'MODEL_GROUP_UNAVAILABLE', status: 403, modelGroup: { name: 'vip' } })
  expect(f.count(`POST ${path}`)).toBe(1)
  expect(f.access()).toMatchObject({ status: 'needs-attention', reason: 'group-unavailable', keyName: 'mine' })
})

it('only reads after a failure, and keeps the key, its routes and the chosen model', async () => {
  const f = await setup()
  f.state.groups = ['default']
  await turn(await f.agent('bob', 'deepseek-chat'))
  expect(f.requests.filter(line => line.startsWith('GET ')).sort()).toEqual(CHECK)
  expect(writes(f.requests)).toEqual([])
  expect(await f.ctx.credentials.resolve(credentialRef('BOB_API_KEY'))).toMatchObject({ value: KEY })
  expect(f.ctx.llm.listProviders().map(provider => provider.id)).toEqual(expect.arrayContaining(['bob', 'bob-claude', 'bob-gpt']))
})

it('uses the key again without a restart once the group is back', async () => {
  const f = await setup()
  const agent = await f.agent('bob', 'deepseek-chat')
  f.state.groups = ['default']
  expect((await turn(agent))?.code).toBe('MODEL_GROUP_UNAVAILABLE')
  f.state.groups = ['default', 'vip']
  expect(await turn(agent)).toBeUndefined()
  await vi.waitFor(() => { expect(f.access().status).toBe('ready') })
})

it('keeps the refusal of an invalid key as it is', async () => {
  const f = await setup()
  f.state.key.status = 2
  const failure = await turn(await f.agent('bob', 'deepseek-chat'))
  expect(failure).toMatchObject({ code: 'AUTH', status: 401 })
  expect(failure).not.toHaveProperty('modelGroup')
  expect(f.access()).toMatchObject({ status: 'needs-attention', reason: 'key-unusable' })
})

it('stops retrying a server error once the group no longer offers the model, and stops offering it', async () => {
  const f = await setup()
  f.state.models = ['glm-4.6', 'gpt-5']
  f.state.refusal = { status: 503, message: 'no available channel' }
  const agent = await f.agent('bob', 'deepseek-chat')
  expect(await turn(agent)).toMatchObject({ code: 'MODEL_NOT_IN_GROUP', status: 503, modelGroup: { name: 'vip' } })
  expect(f.count('POST /v1/chat/completions')).toBe(1)
  expect(f.access()).toMatchObject({ status: 'ready', catalog: { claude: [], gpt: ['gpt-5'], chat: ['glm-4.6'] } })
  // The next turn ends before a request, because the model is known to be missing.
  expect(await turn(agent)).toMatchObject({ code: 'MODEL_NOT_IN_GROUP', modelGroup: { name: 'vip' } })
  expect(f.count('POST /v1/chat/completions')).toBe(1)
})

it('runs a missing model again as soon as the site offers it', async () => {
  const f = await setup()
  f.state.models = ['glm-4.6']
  f.state.refusal = { status: 503, message: 'no available channel' }
  const agent = await f.agent('bob', 'deepseek-chat')
  expect((await turn(agent))?.code).toBe('MODEL_NOT_IN_GROUP')
  f.state.models = Object.keys(ENDPOINTS)
  f.state.refusal = undefined
  expect(await turn(agent)).toBeUndefined()
})

it('keeps the site answer and names the group that serves an automatic key when the group fails', async () => {
  const f = await setup({}, (site) => { site.state.key.group = 'auto' })
  f.state.refusal = { status: 503, message: 'upstream is busy', headers: { 'retry-after-ms': '1' } }
  const failure = await turn(await f.agent('bob', 'deepseek-chat'))
  expect(failure).toMatchObject({ code: 'SERVER', status: 503, modelGroup: { name: 'auto', chosen: 'default' } })
  expect(failure?.message).toContain('upstream is busy')
  // The retry policy still decides how often the request is sent.
  expect(f.count('POST /v1/chat/completions')).toBe(6)
  expect(f.count('GET /v1/models')).toBe(1)
  expect(f.access().status).toBe('ready')
})

it('names no serving group for an automatic key that the site refuses or that lacks the model', async () => {
  const f = await setup({ failureCheckReuseMs: 0 }, (site) => { site.state.key.group = 'auto' })
  const agent = await f.agent('bob', 'deepseek-chat')
  f.state.groups = ['default', 'vip']
  const refused = await turn(agent)
  expect(refused?.code).toBe('MODEL_GROUP_UNAVAILABLE')
  expect(refused?.modelGroup).toEqual({ name: 'auto' })
  f.state.groups = ['auto']
  f.state.models = ['glm-4.6']
  f.state.refusal = { status: 503, message: 'no available channel' }
  const missing = await turn(agent)
  expect(missing?.code).toBe('MODEL_NOT_IN_GROUP')
  expect(missing?.modelGroup).toEqual({ name: 'auto' })
})

it('completes a turn whose retry succeeds', async () => {
  const f = await setup()
  f.state.refusal = { status: 503, message: 'upstream is busy', headers: { 'retry-after-ms': '50' } }
  const agent = await f.agent('bob', 'deepseek-chat')
  const running = turn(agent)
  await vi.waitFor(() => { expect(f.count('GET /v1/models')).toBe(1) })
  f.state.refusal = undefined
  expect(await running).toBeUndefined()
})

it('reads the site once for failures of several conversations', async () => {
  const f = await setup()
  f.state.refusal = { status: 403, message: 'refused' }
  const agents = await Promise.all([f.agent('bob', 'deepseek-chat'), f.agent('bob', 'glm-4.6'), f.agent('bob-claude', 'claude-sonnet-4-5')])
  const failures = await Promise.all(agents.map(turn))
  expect(failures.map(failure => failure?.modelGroup)).toEqual([{ name: 'vip' }, { name: 'vip' }, { name: 'vip' }])
  expect(f.requests.filter(line => line.startsWith('GET ')).sort()).toEqual(CHECK)
})

it('reads the site again when the person checks the key', async () => {
  const f = await setup()
  f.state.refusal = { status: 403, message: 'refused' }
  const agent = await f.agent('bob', 'deepseek-chat')
  await turn(agent)
  await f.ctx.bobAccount.retryModelAccess(false)
  f.requests.length = 0
  await turn(agent)
  expect(f.count('GET /api/user/self/groups')).toBe(1)
})

it.each([
  ['an exhausted balance', 403, 'insufficient_quota: the balance is exhausted'],
  ['an invalid request', 400, 'invalid request'],
])('reads nothing after %s', async (_name, status, message) => {
  const f = await setup()
  f.state.refusal = { status, message }
  const failure = await turn(await f.agent('bob', 'deepseek-chat'))
  expect(failure).toBeDefined()
  expect(failure).not.toHaveProperty('modelGroup')
  expect(f.requests.filter(line => line.startsWith('GET '))).toEqual([])
})

it('keeps the observed failure when the site does not answer the check in time', async () => {
  const f = await setup({ failureCheckTimeoutMs: 100 })
  f.state.refusal = { status: 403, message: 'refused' }
  f.state.silent.add('/v1/models')
  const failure = await turn(await f.agent('bob', 'deepseek-chat'))
  expect(failure).toMatchObject({ code: 'AUTH', status: 403 })
  expect(failure).not.toHaveProperty('modelGroup')
  expect(f.access().status).toBe('ready')
})

it('ends a cancelled turn without waiting for the check', async () => {
  const f = await setup()
  f.state.refusal = { status: 403, message: 'refused' }
  f.state.silent.add('/v1/models')
  const agent = await f.agent('bob', 'deepseek-chat')
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } }))
  await vi.waitFor(() => { expect(f.count('GET /v1/models')).toBe(1) })
  agent.cancel({ kind: 'user' })
  await agent.whenIdle()
  expect(agent.session.snapshotEvents().filter(event => event.type === 'turn/end').at(-1)?.data.reason).toMatchObject({ kind: 'aborted' })
})

it('reports a group that is already gone at the start, and keeps the key', async () => {
  const f = await setup({}, (site) => { site.state.groups = ['default'] })
  expect(f.access()).toMatchObject({ status: 'needs-attention', reason: 'group-unavailable' })
  expect(await f.ctx.credentials.resolve(credentialRef('BOB_API_KEY'))).toMatchObject({ value: KEY })
  // Without an earlier listing no route exists, so the turn ends before a request and still names the group.
  expect(await turn(await f.agent('bob', 'deepseek-chat'))).toMatchObject({ code: 'MODEL_GROUP_UNAVAILABLE', modelGroup: { name: 'vip' } })
  f.state.groups = ['default', 'vip']
  expect(await f.ctx.bobAccount.retryModelAccess(false)).toMatchObject({ status: 'ready' })
})

it('withdraws a key the site refuses at the start although its group is available', async () => {
  const f = await setup({}, (site) => { site.state.key.status = 2 })
  expect(f.access()).toMatchObject({ status: 'needs-attention', reason: 'key-unusable' })
  expect(await f.ctx.credentials.resolve(credentialRef('BOB_API_KEY'))).toBeUndefined()
})

it('keeps the message in the conversation when the account cannot send a request', async () => {
  const f = await setup()
  f.state.models = ['glm-4.6']
  await f.ctx.bobAccount.retryModelAccess(false)
  const missing = await f.agent('bob', 'deepseek-chat')
  expect(await turn(missing)).toMatchObject({ code: 'MODEL_NOT_IN_GROUP', modelGroup: { name: 'vip' } })
  f.state.groups = ['default']
  await f.ctx.bobAccount.retryModelAccess(false)
  const grouped = await f.agent('bob', 'deepseek-chat')
  expect(await turn(grouped)).toMatchObject({ code: 'MODEL_GROUP_UNAVAILABLE', modelGroup: { name: 'vip' } })
  await f.ctx.bobAccount.signOut(CLIENT)
  const signedOut = await f.agent('bob', 'deepseek-chat')
  expect(await turn(signedOut)).toMatchObject({ code: 'ACCOUNT_SIGN_IN_REQUIRED' })
  for (const agent of [missing, grouped, signedOut]) {
    expect(written(agent)).toEqual(['hello'])
    expect(queued(agent)).toEqual([])
  }
  expect(f.count('POST /v1/chat/completions')).toBe(0)
})

it('keeps a message held since the session expired when the user signs out instead', async () => {
  const f = await setup()
  f.state.sessionRevoked = true
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 3_600_000 })
  onTestFinished(() => { vi.useRealTimers() })
  await f.ctx.bobAccount.getProfile(CLIENT)
  expect(f.access().status).toBe('signed-out')
  const agent = await f.agent('bob', 'deepseek-chat')
  const running = turn(agent)
  await vi.waitFor(() => { expect(agent.inbox.nextTurn).toEqual([]) })
  await f.ctx.bobAccount.signOut(CLIENT)
  expect(await running).toMatchObject({ code: 'ACCOUNT_SIGN_IN_REQUIRED' })
  expect(written(agent)).toEqual(['hello'])
  expect(queued(agent)).toEqual([])
})

it('returns the message to the queue and names the account when another listener fails too', async () => {
  const f = await setup()
  await f.ctx.bobAccount.signOut(CLIENT)
  f.ctx.on('agent/pre-step', () => { throw new Error('compaction failed') })
  const agent = await f.agent('bob', 'deepseek-chat')
  expect(await turn(agent)).toMatchObject({ code: 'ACCOUNT_SIGN_IN_REQUIRED' })
  expect(written(agent)).toEqual([])
  expect(queued(agent)).toEqual(['hello'])
})

it('names the conversation and this application on the requests of every route and of the model API', async () => {
  const f = await setup()
  const ask = async (provider: string, model: string, sessionId?: string): Promise<void> => {
    const call = await f.ctx.llm.prepareCall({ provider, model })
    // The fixture answers every route in one format; only what the site received matters here.
    for await (const chunk of call.stream({
      ...call.config, messages: [], ...sessionId === undefined ? {} : { sessionId: brandString<SessionId>(sessionId) },
    })) void chunk
  }
  await ask('bob-claude', 'claude-sonnet-4-5', 'session-1')
  await ask('bob-gpt', 'gpt-5', 'session-1')
  await ask('bob', 'glm-4.6', 'session-1')
  await ask('bob', 'glm-4.6')
  const options = { timeoutMs: 5_000 }
  await f.ctx.bobAccount.requestModelApi('/v1/images/generations', { model: 'image' }, { ...options, sessionId: 'session-1' })
  await f.ctx.bobAccount.requestModelApi('/v1/images/generations', { model: 'image' }, options)

  const [claude, gpt, chat, background, image, backgroundImage] = f.sent
  const named = { 'x-request-source': 'bob-work', 'session-id': 'session-1', 'thread-id': 'session-1' }
  expect(claude).toMatchObject({ path: '/v1/messages', headers: named, body: { metadata: { user_id: 'session-1' } } })
  expect(gpt).toMatchObject({ path: '/v1/responses', headers: { ...named, 'x-client-request-id': 'session-1' }, body: { prompt_cache_key: 'session-1' } })
  expect(chat).toMatchObject({ path: '/v1/chat/completions', headers: named, body: { prompt_cache_key: 'session-1' } })
  expect(image).toMatchObject({ path: '/v1/images/generations', headers: named, body: { model: 'image' } })
  // A request made outside any conversation names this launch in the headers only.
  const launch = background?.headers['session-id']
  expect(launch).toMatch(/^launch-[0-9a-f-]{36}$/u)
  expect(background?.headers).toMatchObject({ 'x-request-source': 'bob-work', 'thread-id': launch })
  expect(background?.body).not.toHaveProperty('prompt_cache_key')
  expect(backgroundImage?.headers).toMatchObject({ 'x-request-source': 'bob-work', 'session-id': launch, 'thread-id': launch })
})
