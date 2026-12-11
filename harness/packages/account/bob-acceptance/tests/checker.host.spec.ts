/**
 * The checker on its own, with a scripted model call: which turns it checks, what the request shows, how answers,
 * failures, spending caps, closed Sessions, and shutdown end a check.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createAssistantMessage, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk, ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionSeq, type Session, type SessionId } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { CHECK_TIMEOUT_CODE, DeliveryChecker, type CheckDependencies, type CheckSettings } from '../src/checker.ts'
import { acceptanceSystemPrompt } from '../src/prompt.ts'
import type { BobAcceptanceRequestEventData, BobAcceptanceResultEventData } from '../src/types.ts'

type Answer = (options: GenerateOptions) => AsyncIterable<StreamChunk>

const ROUTE = { provider: 'mock', model: 'mock' }
const SETTINGS: CheckSettings = {
  enabled: () => true, delayMs: 0, maxFiles: 20, maxFileBytes: 4_096, maxTotalBytes: 16_384, maxMessageChars: 1_000,
  maxEarlierRequests: 2, maxChecks: 12, maxTextChars: 1_000, maxOutputTokens: 512, timeoutMs: 60_000,
}
const VERDICT = { verdict: 'pass', summary: '周报已完成', checks: [{ requirement: '有表格', result: 'met', evidence: '第 1 行', sources: ['report.md:1'] }] }

let dir: string
let checker: DeliveryChecker | undefined
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'bob-acceptance-checker-'))
  await writeFile(join(dir, 'report.md'), '| 任务 | 状态 |\n')
})
afterEach(async () => {
  await checker?.close()
  checker = undefined
  await rm(dir, { recursive: true, force: true })
})

const answering = (text: string): Answer => async function* () { yield* textResponse(text) }

function setup(answer: Answer, settings: Partial<CheckSettings> = {}, deps: Partial<CheckDependencies> = {}) {
  const ctx = new Context()
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  const prepareCall = vi.fn((config: { provider: string; model: string; maxTokens: number }, _signal: AbortSignal) =>
    Promise.resolve({ config, stream: answer }))
  ctx.provide('llm', { prepareCall } as never)
  const requests: BobAcceptanceRequestEventData[] = []
  const results: BobAcceptanceResultEventData[] = []
  checker = new DeliveryChecker({
    ctx, settings: { ...SETTINGS, ...settings }, cwdOf: () => dir,
    recordRequest: (_session, data) => { requests.push(data) },
    recordResult: (_session, data) => { results.push(data) },
    ...deps,
  })
  return { checker, warn, prepareCall, requests, results }
}

let sessions = 0
function session(origin: 'user' | 'subagent' = 'user', route: { provider: string; model: string } | null = ROUTE): Session {
  return { id: brandString<SessionId>(`check-${String(++sessions)}`), header: { origin }, requestHeader: () => route === null ? undefined : { config: route } } as Session
}

let seq = 0
const next = () => SessionSeq(++seq)
const turnStart = (turn = 1): SessionEvent<'turn/start'> => ({ type: 'turn/start', seq: next(), time: 0, data: { turn } })
const turnEnd = (turn = 1, kind: 'completed' | 'blocked' = 'completed'): SessionEvent<'turn/end'> => ({ type: 'turn/end', seq: next(), time: 0, data: { turn, reason: { kind } } })
const user = (text: string, fromUser = true): SessionEvent<'user/message'> => ({
  type: 'user/message', seq: next(), time: 0, surfaceOp: 'append',
  data: fromUser
    ? createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
    : createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'bob-acceptance' } }),
})
const assistant = (text: string): SessionEvent<'assistant/message'> => ({
  type: 'assistant/message', seq: next(), time: 0, surfaceOp: 'append',
  data: { turn: 1, step: 1, stream: [], message: createAssistantMessage({ content: text === '' ? [] : [{ type: 'text', text }], source: ROUTE }) },
})
const call = (id: string, name: string, args: string): SessionEvent<'tool/call'> => ({
  type: 'tool/call', seq: next(), time: 0, data: { turn: 1, step: 1, callId: brandString<ToolCallId>(id), name, arguments: args },
})
const result = (id: string, isError = false, meta?: JsonValue): SessionEvent<'tool/result'> => ({
  type: 'tool/result', seq: next(), time: 0, surfaceOp: 'append',
  data: { turn: 1, step: 1, message: createToolResultMessage({ callId: brandString<ToolCallId>(id), content: [{ type: 'text', text: 'ok' }], isError }), ...meta === undefined ? {} : { meta } },
})
const presented = (paths: string[], turn = 1): SessionEvent<'deliverables/presented'> => ({
  type: 'deliverables/presented', seq: next(), time: 0, data: { turn, callId: brandString<ToolCallId>('present'), files: paths.map(path => ({ path })) },
})
const changes = (turn = 1): SessionEvent<'workspace/changes'> => ({ type: 'workspace/changes', seq: next(), time: 0, data: { turn } })

/** One completed turn that asked for a report and presented it. */
function deliver(target: DeliveryChecker, on: Session, request = '写一份周报，用表格'): void {
  target.observe(on, turnStart())
  target.observe(on, user(request))
  target.observe(on, assistant('已写好 report.md'))
  target.observe(on, presented(['report.md']))
  target.observe(on, assistant(''))
  target.observe(on, turnEnd())
}

/** A short real wait after which a check that should not run would have started. */
const settle = () => new Promise(resolve => setTimeout(resolve, 30))
const WAIT = { timeout: 5_000 }

it('checks a completed turn\'s delivered files in a request of its own, recorded before it is sent', async () => {
  const { checker, prepareCall, requests, results } = setup(answering(JSON.stringify(VERDICT)))
  const on = session()
  deliver(checker, on)
  await vi.waitFor(() => { expect(results).toHaveLength(1) }, WAIT)
  expect(prepareCall).toHaveBeenCalledWith({ ...ROUTE, maxTokens: 512 }, expect.any(AbortSignal))
  expect(requests).toEqual([{
    turn: 1, files: [join(dir, 'report.md')], route: ROUTE, system: acceptanceSystemPrompt(12), maxTokens: 512, timeoutMs: 60_000,
    messages: [expect.objectContaining({ role: 'user', source: { kind: 'bob-acceptance' } })],
  }])
  const input = requests[0]?.messages[0]?.content[0]
  expect(input?.type === 'text' ? input.text : '').toBe([
    '<request>\n写一份周报，用表格\n</request>',
    '<agent_report>\n已写好 report.md\n</agent_report>',
    `<deliverables>\n<file path=${JSON.stringify(join(dir, 'report.md'))} lines="1-1">\n1| | 任务 | 状态 |\n</file>\n</deliverables>`,
  ].join('\n\n'))
  expect(results).toEqual([{ turn: 1, outcome: { kind: 'checked', ...VERDICT } }])
})

it('lists written files and the turn\'s recorded changes after presented ones, each once, up to the cap', async () => {
  const changedFiles = vi.fn((_session: Session, _seq: number) => Promise.resolve([join(dir, 'changed.md'), join(dir, 'report.md')]))
  const { checker, requests } = setup(answering(JSON.stringify(VERDICT)), { maxFiles: 4 }, { changedFiles })
  const on = session()
  checker.observe(on, turnStart())
  checker.observe(on, user('改一下'))
  checker.observe(on, presented(['report.md']))
  const calling = assistant('')
  checker.observe(on, { ...calling, data: { ...calling.data, message: createAssistantMessage({ content: [{ type: 'tool-call', id: brandString<ToolCallId>('w1'), name: 'write', arguments: '{}' }], source: ROUTE }) } })
  checker.observe(on, call('w1', 'write', JSON.stringify({ file_path: 'notes.md', content: 'x' })))
  checker.observe(on, result('w1', false, { path: join(dir, 'written.md') }))
  checker.observe(on, call('w2', 'edit', JSON.stringify({ file_path: 'edited.md' })))
  checker.observe(on, result('w2', false, ['not', 'an', 'object']))
  checker.observe(on, call('w3', 'str_replace_editor', JSON.stringify({ path: 'failed.md' })))
  checker.observe(on, result('w3', true))
  checker.observe(on, call('w4', 'write', '{broken'))
  checker.observe(on, call('w5', 'write', JSON.stringify({ file_path: '  ' })))
  checker.observe(on, call('w6', 'read', JSON.stringify({ file_path: 'read.md' })))
  checker.observe(on, result('w6'))
  checker.observe(on, call('w7', 'write', 'null'))
  checker.observe(on, result('w-unknown'))
  checker.observe(on, changes())
  checker.observe(on, turnEnd())
  await vi.waitFor(() => { expect(requests).toHaveLength(1) }, WAIT)
  expect(changedFiles).toHaveBeenCalledWith(on, expect.any(Number))
  expect(requests[0]?.files).toEqual([join(dir, 'report.md'), join(dir, 'written.md'), join(dir, 'edited.md'), join(dir, 'changed.md')])
})

it('checks a continuation against the latest earlier request, with older ones as context', async () => {
  const { checker, requests } = setup(answering(JSON.stringify(VERDICT)))
  const on = session()
  checker.observe(on, user('第一件事'))
  checker.observe(on, turnEnd(1, 'blocked'))
  checker.observe(on, user('第二件事'))
  checker.observe(on, turnEnd(2, 'blocked'))
  checker.observe(on, user('第三件事'))
  checker.observe(on, turnEnd(3, 'blocked'))
  checker.observe(on, turnStart(4))
  checker.observe(on, presented(['report.md']))
  checker.observe(on, turnEnd(4))
  await vi.waitFor(() => { expect(requests).toHaveLength(1) }, WAIT)
  const input = requests[0]?.messages[0]?.content[0]
  const text = input?.type === 'text' ? input.text : ''
  expect(text).toContain('<request>\n第三件事\n</request>')
  expect(text).toContain('<earlier_requests>\n第二件事\n</earlier_requests>')
  expect(requests[0]?.turn).toBe(4)
})

it('leaves out subagents, other message sources, turns that did not complete, and turns that delivered nothing', async () => {
  const changedFiles = vi.fn(() => Promise.resolve(undefined))
  const { checker, prepareCall } = setup(answering(JSON.stringify(VERDICT)), {}, { changedFiles })
  deliver(checker, session('subagent'))
  const on = session()
  checker.observe(on, user('ignored', false))
  checker.observe(on, user('  '))
  checker.observe(on, presented(['report.md']))
  checker.observe(on, turnEnd())
  checker.observe(on, user('写周报'))
  checker.observe(on, presented(['report.md']))
  checker.observe(on, turnEnd(1, 'blocked'))
  checker.observe(on, turnStart(2))
  checker.observe(on, user('只是聊天'))
  checker.observe(on, changes(2))
  checker.observe(on, turnEnd(2))
  checker.observe(on, { type: 'step/start', seq: next(), time: 0, data: { turn: 2, step: 1 } })
  await settle()
  expect(changedFiles).toHaveBeenCalledOnce()
  expect(prepareCall).not.toHaveBeenCalled()
})

it('checks nothing while switched off or without a route, and uses a configured route', async () => {
  let enabled = false
  const off = setup(answering(JSON.stringify(VERDICT)), { enabled: () => enabled })
  deliver(off.checker, session())
  deliver(off.checker, session('user', null))
  await settle()
  expect(off.prepareCall).not.toHaveBeenCalled()
  enabled = true
  deliver(off.checker, session('user', null))
  await settle()
  expect(off.prepareCall).not.toHaveBeenCalled()
  await off.checker.close()

  const routed = setup(answering(JSON.stringify(VERDICT)), { route: { provider: 'checker', model: 'judge' } })
  deliver(routed.checker, session('user', null))
  await vi.waitFor(() => { expect(routed.requests).toHaveLength(1) }, WAIT)
  expect(routed.requests[0]?.route).toEqual({ provider: 'checker', model: 'judge' })
})

it('records a skipped check when spending reached a cap, without a request', async () => {
  const allowsSpending = vi.fn((_session: Session, _provider: string) => Promise.resolve(false))
  const { checker, prepareCall, results } = setup(answering(JSON.stringify(VERDICT)), {}, { allowsSpending })
  const on = session()
  deliver(checker, on)
  await vi.waitFor(() => { expect(results).toEqual([{ turn: 1, outcome: { kind: 'skipped', reason: 'spending-cap' } }]) }, WAIT)
  expect(allowsSpending).toHaveBeenCalledWith(on, 'mock')
  expect(prepareCall).not.toHaveBeenCalled()
})

it('records an answer that is not a verdict, a failed request, and a timeout as failures', async () => {
  const invalid = setup(answering('looks fine to me'))
  deliver(invalid.checker, session())
  await vi.waitFor(() => { expect(invalid.results).toEqual([{ turn: 1, outcome: { kind: 'failed', reason: 'invalid-answer' } }]) }, WAIT)
  expect(invalid.warn).toHaveBeenCalledWith('bob-acceptance: the answer for session %s is not a valid verdict', expect.any(String))
  await invalid.checker.close()

  const failing = setup(async function* () { yield* []; throw new Error('upstream 502') })
  deliver(failing.checker, session())
  await vi.waitFor(() => { expect(failing.results).toEqual([{ turn: 1, outcome: { kind: 'failed', reason: 'request-failed' } }]) }, WAIT)
  expect(failing.warn).toHaveBeenCalledWith('bob-acceptance: the check of session %s failed: %s', expect.any(String), 'Error: upstream 502')
  await failing.checker.close()

  const slow = setup((options) => {
    const signal = options.signal as AbortSignal
    return (async function* () {
      await new Promise((resolve) => { signal.addEventListener('abort', resolve, { once: true }) })
      yield* textResponse('late')
    })()
  }, { timeoutMs: 20 })
  deliver(slow.checker, session())
  await vi.waitFor(() => { expect(slow.results).toEqual([{ turn: 1, outcome: { kind: 'failed', reason: 'timeout' } }]) }, WAIT)
  expect(slow.warn).not.toHaveBeenCalled()
  expect(CHECK_TIMEOUT_CODE).toBe('BOB_ACCEPTANCE_TIMEOUT')
})

it('stops a pending check when a new turn starts, and records nothing for a Session that closed', async () => {
  const late = setup(answering(JSON.stringify(VERDICT)), { delayMs: 20 })
  const first = session()
  deliver(late.checker, first)
  late.checker.observe(first, turnStart(2))
  const second = session()
  deliver(late.checker, second)
  late.checker.forget(second)
  late.checker.forget(session())
  await new Promise(resolve => setTimeout(resolve, 60))
  expect(late.prepareCall).not.toHaveBeenCalled()
  await late.checker.close()

  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => { release = resolve })
  const closing = setup(answering(JSON.stringify(VERDICT)))
  closing.prepareCall.mockImplementationOnce(async (config) => {
    await gate
    return { config, stream: answering(JSON.stringify(VERDICT)) }
  })
  const third = session()
  deliver(closing.checker, third)
  await vi.waitFor(() => { expect(closing.prepareCall).toHaveBeenCalled() }, WAIT)
  const queued = session()
  deliver(closing.checker, queued)
  await settle()
  closing.checker.forget(queued)
  closing.checker.forget(third)
  release()
  await settle()
  expect(closing.requests).toEqual([])
  expect(closing.results).toEqual([])
  await closing.checker.close()

  let answered: () => void = () => {}
  const answering2 = new Promise<void>((resolve) => { answered = resolve })
  const fourth = session()
  const midway = setup(async function* () { answered(); yield* textResponse(JSON.stringify(VERDICT)) })
  deliver(midway.checker, fourth)
  await answering2
  midway.checker.forget(fourth)
  await settle()
  expect(midway.requests).toHaveLength(1)
  expect(midway.results).toEqual([])
})

it('ends a running check and stops scheduling at close', async () => {
  const { checker, requests, results, warn } = setup((options) => {
    const signal = options.signal as AbortSignal
    return (async function* () {
      await new Promise((resolve) => { signal.addEventListener('abort', resolve, { once: true }) })
      yield* textResponse('late')
    })()
  })
  deliver(checker, session())
  await vi.waitFor(() => { expect(requests).toHaveLength(1) }, WAIT)
  deliver(checker, session())
  await settle()
  await checker.close()
  deliver(checker, session())
  await settle()
  expect(requests).toHaveLength(1)
  expect(results).toEqual([])
  expect(warn).not.toHaveBeenCalled()
})

it('reports a check whose outcome could not be recorded', async () => {
  const { checker, warn } = setup(answering(JSON.stringify(VERDICT)), {}, {
    recordResult: () => { throw new Error('closed log') },
  })
  deliver(checker, session())
  await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith('bob-acceptance: check failed: %s', 'Error: closed log') }, WAIT)
})
