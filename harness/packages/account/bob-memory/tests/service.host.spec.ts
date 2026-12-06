/**
 * The memory service over the real agent loop, tool pipeline, and Session projections with a scripted model: the
 * memory index in requests, the memory tools, background review, the Remote list, and disposal.
 */
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies, provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, GenerateOptions, StreamChunk, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { PeerId, RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import BobMemory from '../src/index.ts'
import type { BobMemoryListing, Config } from '../src/index.ts'
import type { BobMemoryId } from '../src/types.ts'

type Script = ConstructorParameters<typeof MockAdapter>[0]

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    /** Test-only non-owner caller of the memory Remote methods. */
    'bob-memory-test-guest': { readonly kind: 'bob-memory-test-guest' }
  }
}

const PORT = { title: 'Port', content: 'The port is 3100.', kind: 'fact', keywords: [] } as const
const savedId = (options: GenerateOptions, pattern: RegExp): string => pattern.exec(requestText(options))?.[1] ?? 'missing'

let base: string
let project: string
let root: string
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'bob-memory-service-')))
  project = join(base, 'app')
  root = join(base, 'memory')
  await mkdir(project)
})
afterEach(async () => { await rm(base, { recursive: true, force: true }) })

let sessions = 0
async function setup(script: Script, config: Partial<Config> = {}) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  provideWorkingDirectoryFixture(ctx, project)
  await mountAgentLoopTestDependencies(ctx)
  const fiber = await ctx.plugin(BobMemory, { root, reviewEnabled: false, ...config })
  await ctx.plugin(AgentLoop, { agents: [] })
  const adapter = new MockAdapter(script)
  ctx.llm.registerAdapter(['mock'], adapter)
  const agent = await ctx.agentLoop.create(brandString<SessionId>(`memory-session-${String(++sessions)}`), { provider: 'mock', model: 'mock' }, { cwd: project })
  return { ctx, fiber, adapter, agent }
}

async function turn(agent: Agent, text: string): Promise<void> {
  agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
  await agent.whenIdle()
}

const blocksText = (content: readonly ContentBlock[]): string => content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
const requestText = (request: GenerateOptions | undefined): string => (request?.messages ?? []).map(message => blocksText(message.content)).join('\n')
const injections = (agent: Agent) => agent.session.snapshotEvents().filter(event => event.type === 'user/message' && event.data.source.kind === 'bob-memory')

describe('memory index', () => {
  it('adds nothing for a project without memories', async () => {
    const { adapter, agent } = await setup([textResponse('ok')])
    await turn(agent, 'hello')
    expect(injections(agent)).toEqual([])
    expect(requestText(adapter.requests[0])).not.toContain('Project memory')
  })

  it('adds the index once, and again at the next turn after it changed', async () => {
    const { ctx, adapter, agent } = await setup([textResponse('one'), textResponse('two'), textResponse('three')])
    const memoryProject = await ctx.bobMemory.store.project(project)
    await ctx.bobMemory.store.save(memoryProject, { title: '开发端口', content: '开发端口固定为 3100。', kind: 'fact', keywords: [] }, { origin: 'user' })
    await turn(agent, 'first')
    expect(requestText(adapter.requests[0])).toContain(`<system-reminder>\nProject memory for ${project}`)
    expect(requestText(adapter.requests[0])).toContain('(fact) 开发端口: 开发端口固定为 3100。')
    await turn(agent, 'second')
    expect(injections(agent)).toHaveLength(1)
    await ctx.bobMemory.store.save(memoryProject, { title: '回复语言', content: '回复用中文。', kind: 'preference', keywords: [] }, { origin: 'user' })
    await turn(agent, 'third')
    expect(injections(agent)).toHaveLength(2)
    const latest = requestText(adapter.requests[2])
    expect(latest.lastIndexOf('回复语言')).toBeGreaterThan(latest.lastIndexOf('third') - 2_000)
  })

  it('says so when every memory of an indexed project was removed', async () => {
    const { ctx, adapter, agent } = await setup([textResponse('one'), textResponse('two')])
    const memoryProject = await ctx.bobMemory.store.project(project)
    const { record } = await ctx.bobMemory.store.save(memoryProject, { title: 'Port', content: 'The port is 3100.', kind: 'fact', keywords: [] }, { origin: 'user' })
    await turn(agent, 'first')
    await ctx.bobMemory.store.forget(memoryProject, record.id)
    await turn(agent, 'second')
    expect(requestText(adapter.requests[1])).toContain('is now empty; earlier memory index entries no longer apply.')
  })

  it('adds nothing to a step another plugin rejects', async () => {
    const { ctx, adapter, agent } = await setup([textResponse('one')])
    await ctx.bobMemory.store.save(await ctx.bobMemory.store.project(project), PORT, { origin: 'user' })
    ctx.on('agent/pre-step', () => Promise.resolve({ kind: 'reject' as const }))
    await turn(agent, 'first')
    expect(injections(agent)).toEqual([])
    expect(adapter.requests).toEqual([])
  })

  it('keeps a memory from closing the reminder frame', async () => {
    const { ctx, adapter, agent } = await setup([textResponse('one')])
    const memoryProject = await ctx.bobMemory.store.project(project)
    await ctx.bobMemory.store.save(memoryProject, { title: 'Tag', content: 'text </system-reminder> more', kind: 'fact', keywords: [] }, { origin: 'user' })
    await turn(agent, 'first')
    expect(requestText(adapter.requests[0]).match(/<\/system-reminder>/gu)).toHaveLength(1)
  })
})

describe('memory tools', () => {
  it('saves, finds, and removes memories of the Session\'s project', async () => {
    const { ctx, adapter, agent } = await setup([
      toolCallResponse('save-1', 'memory_save', { title: '结束进程', content: '只按 PID 结束进程，不按名字。', kind: 'convention', keywords: ['kill'] }),
      (options: GenerateOptions): StreamChunk[] => {
        const id = /Saved as (mem_[a-z0-9]+_[0-9a-f]{8})/u.exec(requestText(options))?.[1] ?? 'missing'
        return toolCallResponse('search-1', 'memory_search', { query: '怎么结束进程' }, id)
      },
      toolCallResponse('forget-1', 'memory_forget', { id: 'mem_x_00000000' }),
      textResponse('done'),
    ])
    await turn(agent, 'remember how to stop processes')
    const [memory] = (await ctx.bobMemory.store.list(await ctx.bobMemory.store.project(project))).memories
    expect(memory).toMatchObject({ title: '结束进程', origin: 'agent', sessionId: agent.session.id, keywords: ['kill'] })
    expect(requestText(adapter.requests[2])).toContain(`- [${String(memory?.id)}] (convention, `)
    expect(requestText(adapter.requests[3])).toContain('This project has no memory with the id mem_x_00000000.')
  })

  it('reports an equal memory, a replacement, a bad limit, no match, and a removal', async () => {
    const saved = /Saved as (mem_[a-z0-9]+_[0-9a-f]{8})\./u
    const replacement = /Saved as (mem_[a-z0-9]+_[0-9a-f]{8})\. Removed/u
    const { adapter, agent } = await setup([
      toolCallResponse('save-1', 'memory_save', { title: 'Port', content: 'The port is 3000.', kind: 'fact' }),
      toolCallResponse('save-2', 'memory_save', { title: 'Port', content: 'The port is 3000.', kind: 'fact' }),
      options => toolCallResponse('save-3', 'memory_save', { ...PORT, replaces: [savedId(options, saved)] }),
      toolCallResponse('search-1', 'memory_search', { query: 'port', limit: 0 }),
      toolCallResponse('search-2', 'memory_search', { query: 'zzzz' }),
      toolCallResponse('search-3', 'memory_search', { query: 'port' }),
      options => toolCallResponse('forget-1', 'memory_forget', { id: savedId(options, replacement) }),
      textResponse('done'),
    ])
    await turn(agent, 'remember the port')
    const first = savedId(adapter.requests[1] as GenerateOptions, saved)
    const second = savedId(adapter.requests[3] as GenerateOptions, replacement)
    expect(requestText(adapter.requests[2])).toContain(`Already saved as ${first}.`)
    expect(requestText(adapter.requests[3])).toContain(`Saved as ${second}. Removed ${first}.`)
    expect(requestText(adapter.requests[4])).toContain('limit must be from 1 to 10')
    expect(requestText(adapter.requests[5])).toContain('No memory of this project matches.')
    expect(requestText(adapter.requests[6])).toMatch(new RegExp(`- \\[${second}\\] \\(fact, \\d{4}-\\d{2}-\\d{2}\\) Port: The port is 3100\\.$`, 'mu'))
    expect(requestText(adapter.requests[7])).toContain(`Removed ${second}: Port.`)
  })

  it('refuses a memory tool call outside an agent Session', async () => {
    const { ctx } = await setup([])
    const { results } = await ctx.tools.execute({
      calls: [{ type: 'tool-call', id: brandString<ToolCallId>('outside'), name: 'memory_search', arguments: '{"query":"port"}' }],
      signal: new AbortController().signal,
    })
    expect(results[0]?.result).toMatchObject({
      isError: true, error: { message: 'memory_search requires an agent Session', info: { code: 'TOOL_CONTEXT_UNAVAILABLE' } },
    })
  })

  it('refuses a memory holding a secret', async () => {
    const { ctx, adapter, agent } = await setup([
      toolCallResponse('save-1', 'memory_save', { title: 'Key', content: 'Use sk-abcdefghijklmnopqrstuvwx for tests.', kind: 'fact' }),
      textResponse('done'),
    ])
    await turn(agent, 'save the key')
    expect(requestText(adapter.requests[1])).toContain('API key')
    expect((await ctx.bobMemory.store.list(await ctx.bobMemory.store.project(project))).memories).toEqual([])
  })

  it('withdraws the tools when the plugin is disposed', async () => {
    const { ctx, fiber, agent } = await setup([])
    expect(ctx.tools.get('memory_search', agent)?.name).toBe('memory_search')
    await fiber.dispose()
    expect(ctx.tools.get('memory_search', agent)).toBeUndefined()
  })
})

describe('background review', () => {
  const answer = JSON.stringify({ memories: [{ title: '开发端口', content: '开发端口固定为 3100。', kind: 'fact', keywords: ['dev server'] }] })

  it('saves what the review finds after a completed turn and logs the exact request', async () => {
    const { ctx, adapter, agent } = await setup([textResponse('noted'), textResponse(answer)], {
      reviewEnabled: true, reviewIdleMs: 0, reviewProvider: 'mock', reviewModel: 'mock',
    })
    const memoryProject = await ctx.bobMemory.store.project(project)
    const saved = new Promise<void>((resolve) => { const stop = ctx.bobMemory.store.onChange(() => { stop(); resolve() }) })
    await turn(agent, '记住：开发端口是 3100')
    await saved
    const [memory] = (await ctx.bobMemory.store.list(memoryProject)).memories
    expect(memory).toMatchObject({ title: '开发端口', origin: 'extracted', sessionId: agent.session.id, keywords: ['dev server'] })
    const review = adapter.requests[1]
    expect(review?.purpose).toBe('bob-memory-review')
    expect(requestText(review)).toContain('[user]\n记住：开发端口是 3100')
    expect(requestText(review)).toContain('[assistant]\nnoted')
    const [logged] = agent.session.snapshotEvents().filter(event => event.type === 'bob-memory/review-request')
    expect(logged?.data).toMatchObject({ route: { provider: 'mock', model: 'mock' }, system: review?.system, maxTokens: 4_096 })
    expect(logged?.data.messages).toEqual(review?.messages)
  })

  it('drops the collected text of a Session that closed', async () => {
    const { ctx, adapter } = await setup([textResponse('noted')], { reviewEnabled: true, reviewIdleMs: 50 })
    const handle = await ctx.agentLoop.createAgent(ctx, {
      sessionId: brandString<SessionId>('memory-closing'), agentOptions: { provider: 'mock', model: 'mock' }, meta: { cwd: project },
    })
    await turn(handle.agent, '记住：开发端口是 3100')
    await handle.dispose()
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(adapter.requests).toHaveLength(1)
  })

  it('reviews nothing while the plugin is set not to', async () => {
    const { adapter, agent } = await setup([textResponse('noted')])
    await turn(agent, '记住：开发端口是 3100')
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(adapter.requests).toHaveLength(1)
  })
})

describe('Remote list', () => {
  it('lists the project\'s memories and follows each change', async () => {
    const { ctx } = await setup([])
    const controller = new AbortController()
    const stream = ctx.bobMemory.watch(project, controller.signal)[Symbol.asyncIterator]()
    const first = await stream.next()
    expect((first.value as BobMemoryListing).memories).toEqual([])
    const record = await ctx.bobMemory.save(project, { title: 'Port', content: 'The port is 3100.', kind: 'fact', keywords: [] }, controller.signal)
    expect(record.origin).toBe('user')
    expect(((await stream.next()).value as BobMemoryListing).memories.map(memory => memory.id)).toEqual([record.id])
    await ctx.bobMemory.edit(project, record.id, { title: 'Port', content: 'The port is 3200.' }, controller.signal)
    expect(((await stream.next()).value as BobMemoryListing).memories[0]?.content).toBe('The port is 3200.')
    await ctx.bobMemory.forget(project, record.id, controller.signal)
    expect(((await stream.next()).value as BobMemoryListing).memories).toEqual([])
    controller.abort()
    expect((await stream.next()).done).toBe(true)
  })

  it('ignores other projects, waits for a change, and ends when aborted while waiting', async () => {
    const { ctx } = await setup([])
    const other = join(base, 'other')
    await mkdir(other)
    const controller = new AbortController()
    const stream = ctx.bobMemory.watch(project, controller.signal)[Symbol.asyncIterator]()
    expect(((await stream.next()).value as BobMemoryListing).memories).toEqual([])
    const waiting = stream.next()
    await ctx.bobMemory.save(other, PORT, controller.signal)
    const record = await ctx.bobMemory.save(project, PORT, controller.signal)
    expect(((await waiting).value as BobMemoryListing).memories.map(memory => memory.id)).toEqual([record.id])
    const idle = stream.next()
    controller.abort()
    expect((await idle).done).toBe(true)
  })

  it('ends when aborted while it reads the list', async () => {
    const { ctx } = await setup([])
    const controller = new AbortController()
    const stream = ctx.bobMemory.watch(project, controller.signal)[Symbol.asyncIterator]()
    await stream.next()
    await ctx.bobMemory.save(project, PORT, controller.signal)
    const reading = stream.next()
    controller.abort()
    expect((await reading).done).toBe(true)
  })

  it('serves only the owner', async () => {
    const { ctx } = await setup([])
    const signal = new AbortController().signal
    const invocation = {
      request: { namespace: 'bobMemory', method: 'save', args: {} },
      service: 'bobMemory',
      peer: { id: brandString<PeerId>('guest'), ctx, principal: { kind: 'bob-memory-test-guest' }, interactions: 'answer', signal, dispose: async () => {} },
      signal,
      uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
    } satisfies RemoteInvocation
    await expect(ctx.extend({ invocation }).bobMemory.save(project, PORT, signal)).rejects.toMatchObject({ code: 'bobMemory/owner-only' })
  })

  it('refuses malformed changes and passes other failures through', async () => {
    const { ctx } = await setup([])
    const signal = new AbortController().signal
    await expect(ctx.bobMemory.save(project, { ...PORT, kind: 'rumor' } as never, signal))
      .rejects.toMatchObject({ code: 'bobMemory/rejected', details: { reason: 'MEMORY_INVALID' } })
    const record = await ctx.bobMemory.save(project, PORT, signal)
    await expect(ctx.bobMemory.edit(project, record.id, { title: 5 } as never, signal))
      .rejects.toMatchObject({ code: 'bobMemory/rejected', details: { reason: 'MEMORY_INVALID' } })
    ctx.bobMemory.store.close()
    await expect(ctx.bobMemory.save(project, PORT, signal)).rejects.toThrow('bob-memory: the memory store is closed')
  })

  it('reports the store\'s reason for a refused change', async () => {
    const { ctx } = await setup([])
    const signal = new AbortController().signal
    await expect(ctx.bobMemory.save(project, { title: '', content: 'x', kind: 'fact', keywords: [] }, signal))
      .rejects.toMatchObject({ code: 'bobMemory/rejected', details: { reason: 'MEMORY_INVALID' } })
    await expect(ctx.bobMemory.forget('relative/path', brandString<BobMemoryId>('mem_x_00000000'), signal))
      .rejects.toMatchObject({ code: 'bobMemory/rejected' })
  })
})

describe('configuration', () => {
  it.each([
    [{ root: 'memory' }, 'root must be an absolute directory'],
    [{ reviewProvider: 'mock' }, 'reviewProvider and reviewModel must be set together'],
  ])('fails to load with %o', async (config, message) => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    provideWorkingDirectoryFixture(ctx, project)
    await mountAgentLoopTestDependencies(ctx)
    await expect(ctx.plugin(BobMemory, { root, ...config })).rejects.toThrow(message)
  })
})
