/**
 * The background reviewer on its own, with a scripted model call: which text it collects, when it reviews, how it
 * saves proposals, and how failures, closed Sessions, and shutdown end a review.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, GenerateOptions, StreamChunk, ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionSeq, type Session, type SessionId } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import { textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryReviewer, type BobMemoryReviewRequestEventData, type ReviewSettings } from '../src/review.ts'
import { BobMemoryStore } from '../src/store.ts'
import type { BobMemoryProject } from '../src/types.ts'

type Answer = (options: GenerateOptions) => AsyncIterable<StreamChunk>

const ROUTE = { provider: 'mock', model: 'mock' }
const SETTINGS: ReviewSettings = {
  idleMs: 0, maxInputBytes: 4_096, maxMessageChars: 1_000, maxMemories: 3, maxOutputTokens: 512, timeoutMs: 60_000,
}

let base: string
let store: BobMemoryStore
let project: BobMemoryProject
let reviewer: MemoryReviewer | undefined
beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'bob-memory-review-'))
  store = new BobMemoryStore(join(base, 'memory'), { maxMemories: 20, maxTitleChars: 80, maxContentChars: 600, maxKeywords: 8, maxKeywordChars: 40 })
  project = await store.project(base)
})
afterEach(async () => {
  await reviewer?.close()
  reviewer = undefined
  store.close()
  await rm(base, { recursive: true, force: true })
})

const answering = (text: string): Answer => async function* () { yield* textResponse(text) }

function setup(answer: Answer, settings: Partial<ReviewSettings> = {}) {
  const ctx = new Context()
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  const info = vi.spyOn(ctx.logger, 'info').mockImplementation(() => {})
  const prepareCall = vi.fn((config: { provider: string; model: string; maxTokens: number }, _signal: AbortSignal) =>
    Promise.resolve({ config, stream: answer }))
  ctx.provide('llm', { prepareCall } as never)
  const recorded: BobMemoryReviewRequestEventData[] = []
  const projectOf = vi.fn((_session: Session) => Promise.resolve(project))
  reviewer = new MemoryReviewer({
    ctx, store, settings: { ...SETTINGS, ...settings }, projectOf, record: (_session, data) => { recorded.push(data) },
  })
  return { reviewer, warn, info, prepareCall, projectOf, recorded }
}

let sessions = 0
function session(origin: 'user' | 'subagent' = 'user', route: { provider: string; model: string } | null = ROUTE): Session {
  return { id: brandString<SessionId>(`review-${String(++sessions)}`), header: { origin }, requestHeader: () => route === null ? undefined : { config: route } } as Session
}

let seq = 0
const next = () => SessionSeq(++seq)
const user = (text: string): SessionEvent<'user/message'> => ({
  type: 'user/message', seq: next(), time: 0, surfaceOp: 'append', data: createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }),
})
const assistant = (content: ContentBlock[]): SessionEvent<'assistant/message'> => ({
  type: 'assistant/message', seq: next(), time: 0, surfaceOp: 'append',
  data: { turn: 1, step: 1, stream: [], message: createAssistantMessage({ content, source: { provider: 'mock', model: 'mock' } }) },
})
const turnStart = (): SessionEvent<'turn/start'> => ({ type: 'turn/start', seq: next(), time: 0, data: { turn: 1 } })
const turnEnd = (kind: 'completed' | 'blocked' = 'completed'): SessionEvent<'turn/end'> => ({ type: 'turn/end', seq: next(), time: 0, data: { turn: 1, reason: { kind } } })

function converse(target: MemoryReviewer, on: Session, text = '记住：开发端口是 3100', reply = 'noted'): void {
  target.observe(on, user(text))
  target.observe(on, assistant([{ type: 'text', text: reply }]))
  target.observe(on, turnEnd())
}

/** A short real wait after which a review that should not run would have started. */
const settle = () => new Promise(resolve => setTimeout(resolve, 30))
/** Room for file and index work on a loaded machine. */
const WAIT = { timeout: 5_000 }

it('saves what a review proposes, replacing only active memories, and skips equal and refused ones', async () => {
  const old = await store.save(project, { title: 'Port', content: 'The port is 3000.', kind: 'fact', keywords: [] }, { origin: 'agent' })
  const proposals = [
    { title: 'Port', content: 'The port is 3100.', kind: 'fact', replaces: [old.record.id, 'mem_zz_00000000'] },
    { title: 'Port', content: 'The port is 3100.', kind: 'fact' },
    { title: 'Key', content: 'Use sk-abcdefghijklmnopqrstuvwx in tests.', kind: 'fact' },
  ]
  const { reviewer, warn, info, prepareCall, recorded } = setup(answering(JSON.stringify({ memories: proposals })))
  const on = session()
  const saved = new Promise<void>((resolve) => { const stop = store.onChange(() => { stop(); resolve() }) })
  reviewer.observe(on, user('端口改成 3100 了'))
  reviewer.observe(on, assistant([{ type: 'tool-call', id: brandString<ToolCallId>('call-1'), name: 'memory_search', arguments: '{}' }]))
  reviewer.observe(on, assistant([{ type: 'text', text: 'noted' }]))
  reviewer.observe(on, turnEnd())
  await saved
  await vi.waitFor(() => { expect(warn).toHaveBeenCalledOnce() }, WAIT)
  expect(prepareCall).toHaveBeenCalledWith({ ...ROUTE, maxTokens: 512 }, expect.any(AbortSignal))
  const input = recorded[0]?.messages[0]?.content[0]
  expect(input?.type === 'text' ? input.text : '').toContain('[user]\n端口改成 3100 了\n\n[assistant]\nnoted')
  expect((await store.list(project)).memories.map(memory => [memory.content, memory.origin])).toEqual([['The port is 3100.', 'extracted']])
  expect(info).toHaveBeenCalledOnce()
  expect(warn).toHaveBeenCalledWith('bob-memory: a reviewed memory of session %s was not saved: %s', on.id, expect.stringContaining('API key'))
})

it('leaves out subagent Sessions, other message sources, empty text, and turns that did not complete', async () => {
  const { reviewer, prepareCall } = setup(answering('{"memories": []}'))
  const helper = session('subagent')
  converse(reviewer, helper)
  const on = session()
  reviewer.observe(on, { ...user('ignored'), data: createUserMessage({ content: [{ type: 'text', text: 'index' }], source: { kind: 'bob-memory', form: 'snapshot', sections: [] } }) })
  reviewer.observe(on, user('  '))
  reviewer.observe(on, turnEnd())
  reviewer.observe(on, user('记住：端口是 3100'))
  reviewer.observe(on, turnEnd('blocked'))
  reviewer.observe(on, { type: 'step/start', seq: next(), time: 0, data: { turn: 1, step: 1 } })
  await settle()
  expect(prepareCall).not.toHaveBeenCalled()
})

it('keeps only the newest text one request can carry and reviews nothing without a user message', async () => {
  const { reviewer, prepareCall } = setup(answering('{"memories": []}'), { maxInputBytes: 100 })
  converse(reviewer, session(), 'u'.repeat(80), 'a'.repeat(80))
  await settle()
  expect(prepareCall).not.toHaveBeenCalled()
})

it('restarts the quiet period at a new turn and drops the text of a closed Session', async () => {
  const { reviewer, prepareCall } = setup(answering('{"memories": []}'), { idleMs: 20 })
  const first = session()
  converse(reviewer, first)
  reviewer.observe(first, turnStart())
  const second = session()
  converse(reviewer, second)
  reviewer.forget(second)
  await settle()
  expect(prepareCall).not.toHaveBeenCalled()
  reviewer.observe(first, turnEnd())
  await vi.waitFor(() => { expect(prepareCall).toHaveBeenCalledOnce() }, WAIT)
})

it('uses the configured route, and skips a Session without one', async () => {
  const configured = setup(answering('{"memories": []}'), { route: { provider: 'review', model: 'small' } })
  converse(configured.reviewer, session('user', null))
  await vi.waitFor(() => { expect(configured.prepareCall).toHaveBeenCalledWith({ provider: 'review', model: 'small', maxTokens: 512 }, expect.any(AbortSignal)) }, WAIT)
  await configured.reviewer.close()
  const plain = setup(answering('{"memories": []}'))
  converse(plain.reviewer, session('user', null))
  await settle()
  expect(plain.projectOf).not.toHaveBeenCalled()
})

it('skips a review when the existing memories leave no room for the conversation', async () => {
  await store.save(project, { title: 'Long', content: '长'.repeat(400), kind: 'fact', keywords: [] }, { origin: 'user' })
  const { reviewer, projectOf, prepareCall } = setup(answering('{"memories": []}'), { maxInputBytes: 1_100 })
  converse(reviewer, session())
  await vi.waitFor(() => { expect(projectOf).toHaveBeenCalledOnce() }, WAIT)
  await settle()
  expect(prepareCall).not.toHaveBeenCalled()
})

it('logs an answer it cannot read and a review that fails', async () => {
  const { reviewer, warn } = setup(answering('nothing to save'))
  const on = session()
  converse(reviewer, on)
  await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith('bob-memory: review answer of session %s ignored: %s', on.id, 'the answer holds no JSON object') }, WAIT)
  await reviewer.close()
  const failing = setup(async function* () {
    store.close()
    yield* textResponse(JSON.stringify({ memories: [{ title: 'Port', content: 'The port is 3100.', kind: 'fact' }] }))
  })
  converse(failing.reviewer, session())
  await vi.waitFor(() => { expect(failing.warn).toHaveBeenCalledWith('bob-memory: review failed: %s', 'Error: bob-memory: the memory store is closed') }, WAIT)
})

it('ends the running review at close, skips queued ones, and schedules nothing after', async () => {
  const started = Promise.withResolvers<undefined>()
  const { reviewer, prepareCall, warn } = setup(async function* (options) {
    started.resolve(undefined)
    await new Promise((_resolve, reject) => { options.signal?.addEventListener('abort', () => { reject(new Error('review aborted')) }) })
  })
  converse(reviewer, session())
  await started.promise
  const queued = session()
  converse(reviewer, queued)
  await settle()
  await reviewer.close()
  expect(warn).toHaveBeenCalledWith('bob-memory: review failed: %s', 'Error: review aborted')
  converse(reviewer, session())
  await settle()
  expect(prepareCall).toHaveBeenCalledOnce()
})
