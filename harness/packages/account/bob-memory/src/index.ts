/**
 * Long-term memory for each project (`ctx.bobMemory`, Remote namespace `bobMemory`). Memories are Markdown files on
 * this computer, one folder per project directory. The service registers the `memory_search`, `memory_save`, and
 * `memory_forget` tools, adds the project's memory index to the conversation before a step when the index is new,
 * changed, or no longer in context, reviews finished turns in the background to save new memories, and serves the
 * memory list to the Session panel.
 * @module @deepseek-ai/dsh-bob-memory
 */

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    'bob-memory-review': true
  }
}

import { createHash } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { z as zod } from 'zod'
import type { PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { principalOf, Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-working-directory'
import { renderMemoryIndex } from './index-text.ts'
import { MemoryReviewer } from './review.ts'
import type { BobMemoryReviewRequestEventData } from './review.ts'
import { BobMemoryError, BobMemoryStore } from './store.ts'
import { memoryTools } from './tools.ts'
import type { BobMemoryDraft, BobMemoryEdit, BobMemoryId, BobMemoryListing, BobMemoryProject, BobMemoryRecord } from './types.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** The project memory index added before a step. */
    'bob-memory': { kind: 'bob-memory' } & Extract<ContextFormed, { form: 'snapshot' }>
    /** The text of one background memory review request. */
    'bob-memory-review': { kind: 'bob-memory-review' } & ContextFormed
  }
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /** Log-only record of one background memory review request, written before it is sent. */
    'bob-memory/review-request': BobMemoryReviewRequestEventData
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Long-term memory of each project. */
    bobMemory: BobMemoryService
  }
}

export { BobMemoryError, BobMemoryStore } from './store.ts'
export type { BobMemoryErrorCode, BobMemoryLimits, BobMemorySaveResult, BobMemoryWriter } from './store.ts'
export { FORGET_TOOL, SAVE_TOOL, SEARCH_TOOL } from './tools.ts'
export { REVIEW_TIMEOUT_CODE } from './review.ts'
export type { BobMemoryReviewRequestEventData } from './review.ts'
export type {
  BobMemoryDraft, BobMemoryEdit, BobMemoryId, BobMemoryKind, BobMemoryListing, BobMemoryOrigin, BobMemoryProject, BobMemoryRecord,
} from './types.ts'

/** Deployment settings of the memory service. */
export interface Config {
  /** Absolute directory that holds one memory folder per project. */
  root: string
  /** Most active memories of one project. */
  maxMemories: number
  /** Most characters of a memory title. */
  maxTitleChars: number
  /** Most characters of a memory's text. */
  maxContentChars: number
  /** Most keywords of a memory. */
  maxKeywords: number
  /** Most characters of one keyword. */
  maxKeywordChars: number
  /** Most UTF-8 bytes of the memory index added to the conversation. */
  indexMaxBytes: number
  /** Most memories one `memory_search` call returns. */
  maxSearchResults: number
  /** Whether finished turns are reviewed in the background for new memories. */
  reviewEnabled: boolean
  /** Milliseconds without a new turn after a completed turn before the review runs. */
  reviewIdleMs: number
  /** Most UTF-8 bytes of one review request's text, existing memories included. */
  reviewMaxInputBytes: number
  /** Most characters kept of one message in a review request. */
  reviewMaxMessageChars: number
  /** Most memories one review saves. */
  reviewMaxMemories: number
  /** Output-token cap of a review request. */
  reviewMaxOutputTokens: number
  /** Time limit of one review request, in milliseconds. */
  reviewTimeoutMs: number
  /** Provider of review requests; set together with `reviewModel`. Absent: the route of the Session's latest request. */
  reviewProvider?: string
  /** Model of review requests; set together with `reviewProvider`. */
  reviewModel?: string
}

/** Config as written in a Loader row: `root` is required and every other field has a default. */
export type ConfigInput = Pick<Config, 'root'> & Partial<Omit<Config, 'root'>>

/** Wire validation of a memory draft from the Client. */
const draftSchema = zod.object({
  title: zod.string(),
  content: zod.string(),
  kind: zod.enum(['preference', 'convention', 'decision', 'fact']),
  keywords: zod.array(zod.string()),
})

/** Wire validation of a memory edit from the Client. */
const editSchema = zod.object({ title: zod.string(), content: zod.string() })

/** State of the latest memory index added to a Session: its event seq and a digest of its text. */
type InjectionState = { readonly seq: number; readonly digest: string } | null

const injectionStateSchema = zod.object({ seq: zod.number().int().nonnegative(), digest: zod.string() }).nullable()

/** Reminder frame of the memory index; a memory's text cannot close the frame early. */
function frame(text: string): string {
  return `<system-reminder>\n${text}\n</system-reminder>`
}

function digestOf(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16)
}

function remoteFailure(error: unknown): never {
  if (error instanceof BobMemoryError) throw new RemoteError('bobMemory/rejected', error.message, { reason: error.code })
  throw error
}

/** Per-project memory files, the memory tools, the memory index of each request, background review, and the Remote list. */
export default class BobMemoryService extends TypertRemoteService {
  static inject = ['agents', 'tools', 'llm', 'workingDirectory', 'sessionProjections']
  static Config: z<ConfigInput, Config> = z.object({
    root: z.string().required().description('Absolute directory that holds one memory folder per project.'),
    maxMemories: z.number().step(1).min(1).max(10_000).default(200).description('Most active memories of one project.'),
    maxTitleChars: z.number().step(1).min(8).max(1_000).default(80).description('Most characters of a memory title.'),
    maxContentChars: z.number().step(1).min(40).max(20_000).default(600).description('Most characters of a memory\'s text.'),
    maxKeywords: z.number().step(1).min(0).max(64).default(8).description('Most keywords of a memory.'),
    maxKeywordChars: z.number().step(1).min(1).max(200).default(40).description('Most characters of one keyword.'),
    indexMaxBytes: z.number().step(1).min(512).max(65_536).default(4_096).description('Most UTF-8 bytes of the memory index added to the conversation.'),
    maxSearchResults: z.number().step(1).min(1).max(100).default(10).description('Most memories one memory_search call returns.'),
    reviewEnabled: z.boolean().default(true).description('Whether finished turns are reviewed in the background for new memories.'),
    reviewIdleMs: z.number().step(1).min(0).max(3_600_000).default(20_000).description('Milliseconds without a new turn after a completed turn before the review runs.'),
    reviewMaxInputBytes: z.number().step(1).min(1_024).max(1_048_576).default(32_768).description('Most UTF-8 bytes of one review request\'s text, existing memories included.'),
    reviewMaxMessageChars: z.number().step(1).min(100).max(100_000).default(4_000).description('Most characters kept of one message in a review request.'),
    reviewMaxMemories: z.number().step(1).min(1).max(20).default(3).description('Most memories one review saves.'),
    reviewMaxOutputTokens: z.number().step(1).min(256).max(65_536).default(4_096).description('Output-token cap of a review request.'),
    reviewTimeoutMs: z.number().step(1).min(1_000).max(900_000).default(120_000).description('Time limit of one review request, in milliseconds.'),
    reviewProvider: z.string().description('Provider of review requests; set together with reviewModel. Absent: the route of the Session\'s latest request.'),
    reviewModel: z.string().description('Model of review requests; set together with reviewProvider.'),
  })

  /** The memory files of every project. */
  readonly store: BobMemoryStore
  private readonly reviewer: MemoryReviewer | undefined
  private injection!: ProjectionHandle<InjectionState>
  private closed = false

  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'bobMemory', { namespace: 'bobMemory' })
    if (!isAbsolute(config.root)) throw new Error(`bob-memory: root must be an absolute directory, got ${JSON.stringify(config.root)}`)
    if ((config.reviewProvider === undefined) !== (config.reviewModel === undefined)) {
      throw new Error('bob-memory: reviewProvider and reviewModel must be set together')
    }
    this.store = new BobMemoryStore(config.root, {
      maxMemories: config.maxMemories, maxTitleChars: config.maxTitleChars, maxContentChars: config.maxContentChars,
      maxKeywords: config.maxKeywords, maxKeywordChars: config.maxKeywordChars,
    })
    this.reviewer = config.reviewEnabled
      ? new MemoryReviewer({
        ctx,
        store: this.store,
        settings: {
          idleMs: config.reviewIdleMs, maxInputBytes: config.reviewMaxInputBytes, maxMessageChars: config.reviewMaxMessageChars,
          maxMemories: config.reviewMaxMemories, maxOutputTokens: config.reviewMaxOutputTokens, timeoutMs: config.reviewTimeoutMs,
          ...config.reviewProvider === undefined || config.reviewModel === undefined
            ? {}
            : { route: { provider: config.reviewProvider, model: config.reviewModel } },
        },
        projectOf: session => this.projectOf(session),
        record: (session, data) => { session.append('bob-memory/review-request', data) },
      })
      : undefined
    ctx.effect(() => () => {
      this.closed = true
      this.store.close()
    }, 'bob-memory: store')
    for (const tool of memoryTools({
      store: this.store,
      projectOf: agent => this.projectOf(agent.session),
      maxResults: config.maxSearchResults,
      maxTitleChars: config.maxTitleChars,
      maxContentChars: config.maxContentChars,
      maxKeywords: config.maxKeywords,
    })) ctx.effect(() => ctx.tools.register(tool), `bob-memory: ${tool.name}`)
    const reviewer = this.reviewer
    if (reviewer !== undefined) {
      ctx.effect(() => () => reviewer.close(), 'bob-memory: review')
      ctx.on('session/event', (session, event) => { reviewer.observe(session, event) })
      ctx.on('session/disposed', (session) => { reviewer.forget(session) })
    }
  }

  async [Service.init](): Promise<void> {
    this.injection = await this.ctx.sessionProjections.register({
      key: 'bobMemoryInjection',
      stateVersion: 1,
      stateSchema: injectionStateSchema,
      init: (): InjectionState => null,
      apply: (state: InjectionState, event): InjectionState => {
        if (event.type !== 'user/message' || event.data.source.kind !== 'bob-memory') return state
        return { seq: event.seq, digest: digestOf(event.data.source.sections.map(section => section.text).join('\n')) }
      },
    })
    this.ctx.on('agent/pre-step', async ({ agent, step, signal }, next): Promise<PreStepDecision> => {
      const decision = await next()
      if (decision.kind === 'reject' || signal.aborted || agent.session.header.origin === 'subagent') return decision
      const message = await this.indexMessage(agent.session, step)
      return message === undefined ? decision : { ...decision, messages: [...decision.messages, message] }
    }, { prepend: true })
  }

  /**
   * The project of a Session's current working directory.
   * @param session - the Session.
   * @returns its project.
   */
  projectOf(session: Session): Promise<BobMemoryProject> {
    return this.store.project(this.ctx.workingDirectory.get(session))
  }

  /**
   * The memory index message to add before a step: when no index is in the Session's context, or at the first step
   * of a turn when the index changed. An index that became empty is replaced by a note saying so.
   */
  private async indexMessage(session: Session, step: number): Promise<ReturnType<typeof createUserMessage> | undefined> {
    const last = this.injection.stateOf(session)
    const visible = last !== null && session.surface.nodes.some(seq => seq === last.seq)
    if (visible && step > 1) return undefined
    const project = await this.projectOf(session)
    const { memories } = await this.store.list(project)
    let text = renderMemoryIndex(project, memories, this.config.indexMaxBytes)
    if (text === undefined) {
      if (!visible) return undefined
      text = `Project memory for ${project.path} is now empty; earlier memory index entries no longer apply.`
    }
    // A memory cannot close the reminder frame early.
    text = text.replaceAll('</system-reminder>', '</system_reminder>')
    if (visible && last.digest === digestOf(text)) return undefined
    return createUserMessage({
      content: [{ type: 'text', text: frame(text) }],
      source: { kind: 'bob-memory', form: 'snapshot', sections: [{ name: 'bob-memory', text }] },
    })
  }

  private owner(): void {
    if (principalOf(this.ctx.invocation) !== undefined) throw new RemoteError('bobMemory/owner-only', 'only the owner may read or change memories', {})
  }

  private async remoteProject(directory: string): Promise<BobMemoryProject> {
    this.owner()
    if (typeof directory !== 'string' || !isAbsolute(directory)) {
      throw new RemoteError('bobMemory/rejected', 'the project directory must be an absolute path', { reason: 'MEMORY_INVALID' })
    }
    return await this.store.project(directory)
  }

  /**
   * Follow the memories of a project: the current list first, then the list after each change.
   * @param directory - absolute project directory, such as a Session's working directory.
   * @param signal - subscription lifetime; service disposal also ends it.
   * @returns the memory list after each change.
   * @throws {RemoteError} `bobMemory/owner-only` for a caller that is not the owner, `bobMemory/rejected` for a relative directory.
   */
  @Remote({ mode: 'stream' })
  async *watch(directory: string, signal: AbortSignal): AsyncIterable<BobMemoryListing> {
    const project = await this.remoteProject(directory)
    let pending = true
    let wake: (() => void) | undefined
    const stop = this.store.onChange((changed) => {
      if (changed.key !== project.key) return
      pending = true
      wake?.()
    })
    const abort = (): void => { wake?.() }
    signal.addEventListener('abort', abort, { once: true })
    try {
      while (!signal.aborted && !this.closed) {
        if (pending) {
          pending = false
          const listing = await this.store.list(project)
          // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- abort or disposal can occur during the read.
          if (signal.aborted || this.closed) break
          yield listing
          continue
        }
        await new Promise<void>((resolve) => { wake = resolve })
        wake = undefined
      }
    } finally {
      stop()
      signal.removeEventListener('abort', abort)
    }
  }

  /**
   * Save a memory the user wrote.
   * @param directory - absolute project directory.
   * @param draft - the memory.
   * @param signal - Client cancellation.
   * @returns the saved memory, or the equal memory saved before.
   * @throws {RemoteError} `bobMemory/rejected` with the store's reason when the memory is not accepted.
   */
  @Remote
  async save(directory: string, draft: BobMemoryDraft, signal: AbortSignal): Promise<BobMemoryRecord> {
    const project = await this.remoteProject(directory)
    const parsed = draftSchema.safeParse(draft)
    if (!parsed.success) throw new RemoteError('bobMemory/rejected', zod.prettifyError(parsed.error), { reason: 'MEMORY_INVALID' })
    signal.throwIfAborted()
    return await this.store.save(project, parsed.data, { origin: 'user' }).then(result => result.record, remoteFailure)
  }

  /**
   * Change the title and text of a memory.
   * @param directory - absolute project directory.
   * @param id - the memory.
   * @param edit - the new title and text.
   * @param signal - Client cancellation.
   * @returns the changed memory.
   * @throws {RemoteError} `bobMemory/rejected` with the store's reason when the change is not accepted.
   */
  @Remote
  async edit(directory: string, id: BobMemoryId, edit: BobMemoryEdit, signal: AbortSignal): Promise<BobMemoryRecord> {
    const project = await this.remoteProject(directory)
    const parsed = editSchema.safeParse(edit)
    if (!parsed.success) throw new RemoteError('bobMemory/rejected', zod.prettifyError(parsed.error), { reason: 'MEMORY_INVALID' })
    signal.throwIfAborted()
    return await this.store.edit(project, String(id), parsed.data, { origin: 'user' }).catch(remoteFailure)
  }

  /**
   * Move a memory to the project's archive.
   * @param directory - absolute project directory.
   * @param id - the memory.
   * @param signal - Client cancellation.
   * @throws {RemoteError} `bobMemory/rejected` with reason `MEMORY_NOT_FOUND` when no active memory has the id.
   */
  @Remote
  async forget(directory: string, id: BobMemoryId, signal: AbortSignal): Promise<void> {
    const project = await this.remoteProject(directory)
    signal.throwIfAborted()
    await this.store.forget(project, String(id)).catch(remoteFailure)
  }
}
