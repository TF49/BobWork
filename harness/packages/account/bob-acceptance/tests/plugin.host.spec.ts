/** The plugin's wiring: configuration, the optional changed-file and spending services, Session events, and disposal. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk, ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionSeq, type Session, type SessionId } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import { textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import * as plugin from '../src/index.ts'

const ROUTE = { provider: 'mock', model: 'mock' }
const VERDICT = { verdict: 'fail', summary: '缺少表格', checks: [] }

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'bob-acceptance-plugin-'))
  await writeFile(join(dir, 'report.md'), '# 周报\n')
  await writeFile(join(dir, 'changed.md'), 'changed\n')
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

type Appended = { type: string; data: unknown }

function sessionOf(origin: 'user' | 'subagent' = 'user', route: { provider: string; model: string } | null = ROUTE): Session {
  return { id: brandString<SessionId>('plugin-session'), header: { origin }, requestHeader: () => route === null ? undefined : { config: route } } as Session
}

async function boot(config: Partial<Record<string, unknown>> = {}, services: { changes?: boolean; spending?: boolean } = {}) {
  const ctx = new Context()
  onTestFinished(ctx)
  const stream = async function* (_options: GenerateOptions): AsyncIterable<StreamChunk> { yield* textResponse(JSON.stringify(VERDICT)) }
  const prepareCall = vi.fn((settings: { provider: string; model: string; maxTokens: number }, _signal: AbortSignal) =>
    Promise.resolve({ config: settings, stream }))
  ctx.provide('llm', { prepareCall } as never)
  ctx.provide('workingDirectory', { get: () => dir } as never)
  const summary = vi.fn((_id: SessionId, _seq: number) => Promise.resolve({
    turn: 1, cwd: dir, files: [{ path: 'changed.md', display: 'changed.md', added: 1, deleted: 0 }], total: 1, added: 1, deleted: 0,
  }))
  if (services.changes === true) ctx.provide('workspaceChanges', { summary } as never)
  const allowsSpending = vi.fn((_id: SessionId, _provider: string) => Promise.resolve(services.spending !== false))
  if (services.spending !== undefined) ctx.provide('bobUsage', { allowsSpending } as never)
  await ctx.plugin(plugin, { delayMs: 0, ...config })
  const appended: Appended[] = []
  const session = sessionOf()
  const append = vi.fn()
  append.mockImplementation((type: string, data: unknown) => { appended.push({ type, data }) })
  session.append = append
  return { ctx, prepareCall, summary, allowsSpending, appended, session }
}

const disposers: Context[] = []
function onTestFinished(ctx: Context): void { disposers.push(ctx) }
afterEach(async () => {
  for (const ctx of disposers.splice(0)) await ctx.fiber.dispose()
})

let seq = 0
function turn(ctx: Context, session: Session, withChanges = false): void {
  const emit = (event: SessionEvent) => { ctx.emit('session/event', session, event) }
  emit({ type: 'turn/start', seq: SessionSeq(++seq), time: 0, data: { turn: 1 } })
  emit({ type: 'user/message', seq: SessionSeq(++seq), time: 0, surfaceOp: 'append', data: createUserMessage({ content: [{ type: 'text', text: '写周报' }], source: { kind: 'user' } }) })
  emit({ type: 'deliverables/presented', seq: SessionSeq(++seq), time: 0, data: { turn: 1, callId: brandString<ToolCallId>('p'), files: [{ path: 'report.md' }] } })
  if (withChanges) emit({ type: 'workspace/changes', seq: SessionSeq(++seq), time: 0, data: { turn: 1 } })
  emit({ type: 'turn/end', seq: SessionSeq(++seq), time: 0, data: { turn: 1, reason: { kind: 'completed' } } })
}

const WAIT = { timeout: 5_000 }

it('checks a completed turn and appends the request and the outcome to the Session', async () => {
  const { ctx, session, appended, prepareCall } = await boot()
  turn(ctx, session, true)
  await vi.waitFor(() => { expect(appended.map(record => record.type)).toEqual(['bob-acceptance/request', 'bob-acceptance/result']) }, WAIT)
  expect(prepareCall).toHaveBeenCalledWith({ ...ROUTE, maxTokens: 4_096 }, expect.any(AbortSignal))
  expect(appended[0]?.data).toMatchObject({ files: [join(dir, 'report.md')], timeoutMs: 180_000 })
  expect(appended[1]?.data).toEqual({ turn: 1, outcome: { kind: 'checked', ...VERDICT } })
})

it('adds the turn\'s changed files when workspace changes are mounted, and asks bob-usage before spending', async () => {
  const allowed = await boot({}, { changes: true, spending: true })
  turn(allowed.ctx, allowed.session, true)
  await vi.waitFor(() => { expect(allowed.appended).toHaveLength(2) }, WAIT)
  expect(allowed.summary).toHaveBeenCalledWith('plugin-session', expect.any(Number))
  expect(allowed.allowsSpending).toHaveBeenCalledWith('plugin-session', 'mock')
  expect(allowed.appended[0]?.data).toMatchObject({ files: [join(dir, 'report.md'), join(dir, 'changed.md')] })

  const capped = await boot({}, { spending: false })
  turn(capped.ctx, capped.session)
  await vi.waitFor(() => { expect(capped.appended).toEqual([{ type: 'bob-acceptance/result', data: { turn: 1, outcome: { kind: 'skipped', reason: 'spending-cap' } } }]) }, WAIT)
})

it('uses a configured route, and checks nothing while switched off or after the Session closed', async () => {
  const routed = await boot({ provider: 'judge', model: 'judge-1' })
  turn(routed.ctx, routed.session)
  await vi.waitFor(() => { expect(routed.appended).toHaveLength(2) }, WAIT)
  expect(routed.prepareCall).toHaveBeenCalledWith({ provider: 'judge', model: 'judge-1', maxTokens: 4_096 }, expect.any(AbortSignal))

  const off = await boot({ enabled: false })
  turn(off.ctx, off.session)
  const closed = await boot({ delayMs: 20 })
  turn(closed.ctx, closed.session)
  closed.ctx.emit('session/disposed', closed.session)
  await new Promise(resolve => setTimeout(resolve, 60))
  expect(off.prepareCall).not.toHaveBeenCalled()
  expect(closed.prepareCall).not.toHaveBeenCalled()
})

it('refuses a provider without a model', async () => {
  const ctx = new Context()
  onTestFinished(ctx)
  ctx.provide('llm', {} as never)
  ctx.provide('workingDirectory', {} as never)
  await expect(ctx.plugin(plugin, { provider: 'judge' })).rejects.toThrow('bob-acceptance: provider and model must be set together')
})
