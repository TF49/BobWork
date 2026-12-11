/**
 * The Douyin service mounted on the real tool, LLM and speech services, with only the outside world stood in for:
 * Douyin's HTTP endpoints and media hosts (a global `fetch` stand-in), the built-in browser, the speech recognizer,
 * the model, system notifications and the skill check registry.
 */
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Fiber } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { BobSkillCheck } from '@deepseek-ai/dsh-bob-skills'
import type { SystemNotification } from '@deepseek-ai/dsh-bob-notify/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import SpeechToText from '@deepseek-ai/dsh-experimental-speech-to-text'
import type {
  SpeechInput, SpeechPreparation, SpeechPreparationState, SpeechProvider, SpeechProviderId, SpeechProviderInfo, Transcript,
} from '@deepseek-ai/dsh-experimental-speech-to-text'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { PeerId, RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import BobDouyin from '../../src/index.ts'
import type { ConfigInput } from '../../src/index.ts'
import { DouyinStore } from '../../src/store.ts'
import { writeConverter } from './converters.ts'
import { FakeSiteBrowser } from './site-browser.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    /** Test-only caller of the Douyin Remote methods who is not the owner. */
    'bob-douyin-test-guest': { readonly kind: 'bob-douyin-test-guest' }
  }
}
import { ANSWER, aweme } from './works.ts'
import type { AwemeOptions } from './works.ts'

/** A Douyin detail answer: an item built from these options, an HTTP status, or a raw JSON body. */
export type DetailAnswer = AwemeOptions | number | { readonly body: object }

/** Douyin's HTTP endpoints and media hosts, answered from maps the test fills. */
export class FakeDouyin {
  readonly requests: { readonly url: string; readonly method: string; readonly headers: Record<string, string> }[] = []
  /** Detail answers by aweme id; an array is used one entry per request, the last one again. */
  readonly details = new Map<string, DetailAnswer | DetailAnswer[]>()
  /** Media by address: the bytes, or an HTTP status. */
  readonly media = new Map<string, Uint8Array<ArrayBuffer> | number>()
  /** Redirects by address. */
  readonly redirects = new Map<string, string>()
  /** HTTP status of douyin.com's home page. */
  home = 200
  /** Address substrings whose requests fail as a network failure does. */
  readonly broken = new Set<string>()
  private readonly held = new Map<string, () => void>()

  /**
   * Count requests whose address contains `part`.
   * @param part - substring of the address.
   * @returns the count.
   */
  count(part: string): number {
    return this.requests.filter(request => request.url.includes(part)).length
  }

  /**
   * Hold the next request whose address contains `part` until its signal aborts.
   * @param part - substring of the address.
   * @returns a promise that settles once such a request arrived.
   */
  hold(part: string): Promise<undefined> {
    const arrived = Promise.withResolvers<undefined>()
    this.held.set(part, () => { arrived.resolve(undefined) })
    return arrived.promise
  }

  readonly fetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = String(input instanceof Request ? input.url : input)
    const headers = Object.fromEntries(new Headers(init.headers).entries())
    this.requests.push({ url, method: init.method ?? 'GET', headers })
    init.signal?.throwIfAborted()
    for (const [part, arrived] of this.held) {
      if (!url.includes(part)) continue
      this.held.delete(part)
      arrived()
      await new Promise<never>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          const reason: unknown = init.signal?.reason
          reject(reason instanceof Error ? reason : new Error('aborted'))
        }, { once: true })
      })
    }
    if ([...this.broken].some(part => url.includes(part))) throw new TypeError('fetch failed')
    const address = new URL(url)
    if (address.pathname === '/aweme/v1/aweme/detail/') return this.detail(address.searchParams.get('aweme_id') ?? '')
    const location = this.redirects.get(url)
    if (location !== undefined) return new Response(null, { status: 302, headers: { location } })
    if (url === 'https://www.douyin.com/' && init.method === 'HEAD') return new Response(null, { status: this.home })
    const media = this.media.get(url)
    if (media instanceof Uint8Array) {
      return new Response(media, { headers: { 'content-type': 'video/mp4', 'content-length': String(media.byteLength) } })
    }
    return new Response('not here', { status: media ?? 404 })
  }

  private detail(id: string): Response {
    const listed = this.details.get(id)
    const answer = Array.isArray(listed) ? (listed.length > 1 ? listed.shift() : listed[0]) : listed
    if (answer === undefined) return new Response('{}', { status: 404 })
    if (typeof answer === 'number') return new Response('{}', { status: answer })
    const body = 'body' in answer ? answer.body : { status_code: 0, aweme_detail: aweme(id, answer) }
    return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
  }
}

/** A model answer that never comes: the request waits until it is aborted. */
export const HANG: unique symbol = Symbol('hang')

/** What the stand-in model answers next: text, an error, or no answer until the request is aborted. */
export type ModelAnswer = string | Error | typeof HANG

/** The model of analysis requests: a reasoning block, then the answer text, split into two deltas. */
export class AnalysisAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  readonly answers: ModelAnswer[] = []
  /** Answer once `answers` is empty. */
  fallback: ModelAnswer = JSON.stringify(ANSWER)

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const answer = this.answers.shift() ?? this.fallback
    if (answer instanceof Error) throw answer
    if (answer === HANG) {
      await new Promise<never>((_resolve, reject) => {
        options.signal?.addEventListener('abort', () => { reject(new Error('aborted')) }, { once: true })
      })
      return
    }
    const half = Math.floor(answer.length / 2)
    yield { type: 'block-start', index: 0, blockType: 'reasoning' }
    yield { type: 'reasoning-delta', index: 0, text: '想一想' }
    yield { type: 'block-end', index: 0, block: { type: 'reasoning', text: '想一想' } }
    yield { type: 'block-start', index: 1, blockType: 'text' }
    yield { type: 'text-delta', index: 1, text: answer.slice(0, half) }
    yield { type: 'text-delta', index: 1, text: answer.slice(half) }
    yield { type: 'block-end', index: 1, block: { type: 'text', text: answer } }
    yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 10 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

/** A local speech recognizer that names each stretch it hears in order. */
export class FakeSpeech implements SpeechProvider {
  readonly info: SpeechProviderInfo = { id: brandString<SpeechProviderId>('sensevoice-local'), name: 'Fake recognizer', location: 'host-local', languages: ['auto', 'zh'] }
  readonly calls: { readonly bytes: number; readonly language: string }[] = []
  /** Values the next recognitions throw, in order. */
  readonly failures: unknown[] = []
  phase: 'ready' | 'standby' | 'unprepared' = 'ready'
  prepared = 0
  /** Runs before each recognition answers. */
  before: ((signal: AbortSignal) => Promise<void>) | undefined
  readonly preparation: SpeechPreparation = {
    snapshot: (): SpeechPreparationState => ({ phase: this.phase }),
    subscribe: () => () => {},
    prepare: () => { this.prepared++ },
    cancel: async () => {},
  }

  async transcribe(input: SpeechInput, signal: AbortSignal): Promise<Transcript> {
    this.calls.push({ bytes: input.audio.byteLength, language: input.language })
    await this.before?.(signal)
    if (this.failures.length > 0) throw this.failures.shift()
    return { text: ` 第${String(this.calls.length)}段 `, audioSeconds: 1, inferenceSeconds: 0.1 }
  }
}

/** What a harness mounts besides the Douyin service. */
export interface HarnessOptions {
  /** Service config beyond the harness defaults. */
  readonly config?: Partial<ConfigInput>
  /** Whether the config names the analysis model (`mock`/`mock`); default true. */
  readonly model?: boolean
  /** Whether the built-in browser is there at start. */
  readonly browser?: boolean
  /** Whether the speech service is mounted. */
  readonly speech?: boolean
  /** Whether system notifications are available; `fail` makes each one throw. */
  readonly notifier?: boolean | 'fail'
  /** Whether the skill check registry is there. */
  readonly skills?: boolean
  /** The default model of new conversations, when there is one. */
  readonly defaultModel?: { readonly provider: string; readonly model: string }
  /** Fills the library before the service opens it. */
  readonly prepare?: (store: DouyinStore, root: string) => void | Promise<void>
  /** Leave the service unmounted; `mount` starts it. */
  readonly deferred?: boolean
  /** Stand-in programs written before the service starts, by config field: JavaScript run with the program's arguments as `args`. */
  readonly programs?: Partial<Record<'afconvert' | 'avconvert' | 'revealCommand', string>>
}

/** A mounted Douyin service and its stand-ins. */
export interface Harness {
  readonly ctx: Context
  readonly base: string
  readonly root: string
  readonly config: ConfigInput
  readonly douyin: FakeDouyin
  readonly browser: FakeSiteBrowser
  readonly speech: FakeSpeech
  readonly model: AnalysisAdapter
  readonly notes: SystemNotification[]
  readonly checks: Map<string, BobSkillCheck>
  /** Mount the service, unless it is mounted. */
  mount(): Promise<Fiber>
  /** The service's plugin fiber once mounted. */
  fiber(): Fiber
  /** Provide the built-in browser, unless it is provided. */
  provideBrowser(): Promise<void>
  /** Withdraw the built-in browser. */
  withdrawBrowser(): Promise<void>
}

/**
 * Mount the Douyin service with its stand-ins; the test's end disposes everything and removes its files.
 * @param options - what to mount and the config.
 * @returns the harness.
 */
export async function setup(options: HarnessOptions = {}): Promise<Harness> {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'bob-douyin-service-')))
  const ctx = new Context()
  const douyin = new FakeDouyin()
  vi.stubGlobal('fetch', douyin.fetch)
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    vi.unstubAllGlobals()
    await rm(base, { recursive: true, force: true })
  })
  await mountAgentLoopTestDependencies(ctx)
  const model = new AnalysisAdapter()
  ctx.llm.registerAdapter(['mock'], model)
  const speech = new FakeSpeech()
  if (options.speech !== false) {
    await ctx.plugin(SpeechToText, { defaultProvider: 'sensevoice-local', language: 'auto' })
    ctx.speechToText.register(speech)
  }
  const notes: SystemNotification[] = []
  if (options.notifier !== false) {
    ctx.provide('systemNotifier', {
      notify: async (note: SystemNotification) => {
        notes.push(note)
        if (options.notifier === 'fail') throw new Error('notifications are off')
        return true
      },
    })
  }
  const checks = new Map<string, BobSkillCheck>()
  if (options.skills !== false) {
    ctx.provide('bobSkills', {
      registerCheck: (check: BobSkillCheck) => {
        checks.set(`${check.skill}/${check.id}`, check)
        return () => { checks.delete(`${check.skill}/${check.id}`) }
      },
    } as never)
  }
  if (options.defaultModel !== undefined) {
    const selection = options.defaultModel
    ctx.provide('agentDefaultModel', { currentSelection: () => selection } as never)
  }
  const browser = new FakeSiteBrowser()
  let browserFiber: Fiber | undefined
  const provideBrowser = async (): Promise<void> => {
    browserFiber ??= await ctx.plugin({ name: 'fake-site-browser', apply: (scope: Context) => { scope.provide('siteBrowser', browser) } })
  }
  if (options.browser !== false) await provideBrowser()
  const root = join(base, 'library')
  const programs: Partial<Record<'afconvert' | 'avconvert' | 'revealCommand', string>> = {}
  for (const [name, program] of Object.entries(options.programs ?? {})) {
    programs[name as keyof typeof programs] = await writeConverter(base, name, program)
  }
  if (options.prepare !== undefined) {
    const store = await DouyinStore.open(root)
    try {
      await options.prepare(store, root)
    } finally {
      store.close()
    }
  }
  const config: ConfigInput = {
    root, ...options.model === false ? {} : { analysisProvider: 'mock', analysisModel: 'mock' }, afconvert: '', avconvert: '', revealCommand: '', feedDelayMs: 2_000,
    detailTimeoutMs: 2_000, resolveBudgetMs: 5_000, retryDelaysMs: [], minCheckGapMs: 1, jitter: 0, maxChunkMs: 5_000,
    ...programs, ...options.config,
  }
  let fiber: Fiber | undefined
  const mount = async (): Promise<Fiber> => {
    fiber ??= await ctx.plugin(BobDouyin, config)
    return fiber
  }
  if (options.deferred !== true) await mount()
  return {
    ctx, base, root, config, douyin, browser, speech, model, notes, checks, mount,
    fiber: () => {
      if (fiber === undefined) throw new Error('the Douyin service is not mounted')
      return fiber
    },
    provideBrowser,
    withdrawBrowser: async () => {
      await browserFiber?.dispose()
      browserFiber = undefined
    },
  }
}

/**
 * Wait until a condition holds, polling.
 * @param condition - the condition, which may throw while it does not hold.
 * @param timeout - most milliseconds to wait.
 */
export async function until(condition: () => unknown, timeout = 10_000): Promise<void> {
  await vi.waitFor(async () => {
    if (await condition() === false) throw new Error('not yet')
  }, { timeout, interval: 10 })
}

let calls = 0

/**
 * Run one tool through the tool pipeline.
 * @param ctx - the context with the tools.
 * @param name - the tool.
 * @param args - its arguments.
 * @returns the result's text and whether it is an error.
 */
export async function runTool(ctx: Context, name: string, args: object): Promise<{ readonly text: string; readonly isError: boolean }> {
  const { results } = await ctx.tools.execute({
    calls: [{ type: 'tool-call', id: brandString<ToolCallId>(`douyin-call-${String(++calls)}`), name, arguments: JSON.stringify(args) }],
    signal: new AbortController().signal,
  })
  const result = results[0]?.result
  return { text: (result?.content ?? []).flatMap(block => block.type === 'text' ? [block.text] : []).join('\n'), isError: result?.isError === true }
}

/**
 * The context as a Remote caller who is not the owner sees it.
 * @param ctx - the harness context.
 * @returns the context of the guest's invocation.
 */
export function asGuest(ctx: Context): Context {
  const signal = new AbortController().signal
  const invocation = {
    request: { namespace: 'bobDouyin', method: 'works', args: {} },
    service: 'bobDouyin',
    peer: { id: brandString<PeerId>('guest'), ctx, principal: { kind: 'bob-douyin-test-guest' }, interactions: 'answer', signal, dispose: async () => {} },
    signal,
    uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
  } satisfies RemoteInvocation
  return ctx.extend({ invocation })
}

/** One logged creator check. */
export interface LoggedRun {
  readonly creatorId: string
  readonly result: string
  readonly found: number
  readonly queued: number
  readonly message: string | null
}

/**
 * The creator checks the library logged, oldest first.
 * @param root - the library directory.
 * @returns the runs.
 */
export function loggedRuns(root: string): LoggedRun[] {
  const db = new DatabaseSync(join(root, 'douyin.sqlite'), { readOnly: true })
  try {
    return db.prepare('SELECT creator_id, result, found, queued, message FROM monitor_runs ORDER BY id').all().map(row => ({
      creatorId: String(row.creator_id), result: String(row.result), found: Number(row.found), queued: Number(row.queued),
      message: row.message === null ? null : String(row.message),
    }))
  } finally {
    db.close()
  }
}

/**
 * Change the library file directly, as another program or a damaged file would.
 * @param root - the library directory.
 * @param sql - the statements.
 */
export function tamper(root: string, sql: string): void {
  const db = new DatabaseSync(join(root, 'douyin.sqlite'))
  try {
    db.exec(sql)
  } finally {
    db.close()
  }
}
