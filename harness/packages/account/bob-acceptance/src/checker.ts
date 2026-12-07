/**
 * Delivery acceptance: follows each ordinary Session's turns as their events are committed, and after a completed
 * turn that delivered files asks a model, in one auxiliary request with its own context, whether the files meet
 * the user's request. Turns committed before this process started are not checked.
 * @module dsh-bob-acceptance/checker
 */
import { isAbsolute, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { BlockAssembler, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, GenerateOptions, Message } from '@deepseek-ai/dsh-llm'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import { deadline, timeoutOf } from '@deepseek-ai/dsh-timeout'
import { deepFreeze } from '@deepseek-ai/dsh-util-values'
import { readDelivered } from './files.ts'
import { acceptanceSystemPrompt, clip, parseAcceptanceAnswer, renderAcceptanceInput } from './prompt.ts'
import type { BobAcceptanceOutcome, BobAcceptanceRequestEventData, BobAcceptanceResultEventData } from './types.ts'

/** Reason code of a check that ran past its time limit. */
export const CHECK_TIMEOUT_CODE = 'BOB_ACCEPTANCE_TIMEOUT'

/** Tools whose successful calls deliver the file they name, and the argument that names it. */
const MUTATION_PATH_ARGUMENTS: Readonly<Record<string, string>> = { write: 'file_path', edit: 'file_path', str_replace_editor: 'path' }

/** Settings of the checks. */
export interface CheckSettings {
  /** Whether completed turns are checked; read when a turn completes. */
  readonly enabled: () => boolean
  /** Milliseconds after a completed turn before it is checked. */
  readonly delayMs: number
  /** Most delivered files one request lists. */
  readonly maxFiles: number
  /** Most bytes read of one file. */
  readonly maxFileBytes: number
  /** Most bytes read of all files of one request. */
  readonly maxTotalBytes: number
  /** Most characters kept of the request, of each earlier request, and of the agent's report. */
  readonly maxMessageChars: number
  /** Most earlier user messages shown as context. */
  readonly maxEarlierRequests: number
  /** Most requirements one answer lists. */
  readonly maxChecks: number
  /** Most characters kept of the summary and of each text of a requirement. */
  readonly maxTextChars: number
  /** Output-token cap of a request. */
  readonly maxOutputTokens: number
  /** Time limit of one request, in milliseconds. */
  readonly timeoutMs: number
  /** Model route of the checks; when absent, the route of the Session's latest request. */
  readonly route?: { readonly provider: string; readonly model: string }
}

/** What the checker needs from the plugin. */
export interface CheckDependencies {
  readonly ctx: Context
  readonly settings: CheckSettings
  /** The Session's current working directory, which relative delivered paths resolve against. */
  readonly cwdOf: (session: Session) => string
  /** Absolute paths of the files a `workspace/changes` event announced; undefined when they are not kept. */
  readonly changedFiles?: (session: Session, seq: number) => Promise<string[] | undefined>
  /** Whether a request of `provider` for the Session may spend; absent, every request may. */
  readonly allowsSpending?: (session: Session, provider: string) => Promise<boolean>
  /** Appends the record of a request to the Session log; a failure stops the request before it is sent. */
  readonly recordRequest: (session: Session, data: BobAcceptanceRequestEventData) => void
  /** Appends the record of an outcome to the Session log. */
  readonly recordResult: (session: Session, data: BobAcceptanceResultEventData) => void
}

/** The facts of one completed turn that its check reads. */
interface CompletedTurn {
  readonly turn: number
  readonly request: string
  readonly earlier: readonly string[]
  readonly report: string
  /** Delivered paths as the events named them, presented files first. */
  readonly paths: readonly string[]
}

/** What one Session's current turn has shown so far. */
interface SessionTurns {
  requests: string[]
  earlier: string[]
  report: string
  presented: string[]
  produced: string[]
  calls: Map<string, string>
  /** Latest `workspace/changes` sequence of each turn. */
  changes: Map<number, number>
  timer: NodeJS.Timeout | undefined
}

function blockText(content: readonly ContentBlock[]): string {
  return content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n').trim()
}

/** The path a mutation call names, when its arguments are a JSON object with a non-blank string there. */
function mutationPath(name: string, args: string): string | undefined {
  const key = MUTATION_PATH_ARGUMENTS[name]
  if (key === undefined) return undefined
  let value: unknown
  try {
    value = JSON.parse(args)
  } catch (_notJson) {
    // A call with unreadable arguments did not deliver a file.
    return undefined
  }
  const path = typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined
  return typeof path === 'string' && path.trim() !== '' ? path : undefined
}

/**
 * Follows ordinary Sessions and runs one check at a time.
 */
export class DeliveryChecker {
  private readonly sessions = new Map<Session, SessionTurns>()
  private readonly closed = new WeakSet<Session>()
  private readonly lifetime = new AbortController()
  private queue: Promise<void> = Promise.resolve()

  constructor(private readonly deps: CheckDependencies) {}

  /**
   * Take in one committed Session event.
   * @param session - the Session.
   * @param event - the committed event.
   */
  observe(session: Session, event: SessionEvent): void {
    if (session.header.origin === 'subagent') return
    const turns = this.turnsOf(session)
    switch (event.type) {
      case 'turn/start':
        this.stopTimer(turns)
        turns.report = ''
        turns.presented = []
        turns.produced = []
        turns.calls.clear()
        return
      case 'user/message': {
        const text = blockText(event.data.content)
        if (event.data.source.kind === 'user' && text !== '') turns.requests.push(text)
        return
      }
      case 'assistant/message': {
        const text = blockText(event.data.message.content)
        if (text !== '') turns.report = text
        return
      }
      case 'tool/call': {
        const path = mutationPath(event.data.name, event.data.arguments)
        if (path !== undefined) turns.calls.set(String(event.data.callId), path)
        return
      }
      case 'tool/result': {
        const path = turns.calls.get(String(event.data.message.source.callId))
        if (path === undefined || event.data.message.isError === true) return
        const meta = event.data.meta
        const recorded = typeof meta === 'object' && meta !== null && !Array.isArray(meta) ? meta.path : undefined
        turns.produced.push(typeof recorded === 'string' && isAbsolute(recorded) ? recorded : path)
        return
      }
      case 'deliverables/presented':
        turns.presented.push(...event.data.files.map(file => file.path))
        return
      case 'workspace/changes':
        turns.changes.set(event.data.turn, event.seq)
        return
      case 'turn/end':
        this.turnEnded(session, turns, event.data.turn, event.data.reason.kind === 'completed')
        return
      default:
        return
    }
  }

  /**
   * Drop what was collected for a Session that closed; a check already running records nothing.
   * @param session - the closed Session.
   */
  forget(session: Session): void {
    const turns = this.sessions.get(session)
    if (turns !== undefined) this.stopTimer(turns)
    this.sessions.delete(session)
    this.closed.add(session)
  }

  /**
   * Stop the timers and the running check, and wait for it to end.
   * @returns when no check runs.
   */
  async close(): Promise<void> {
    this.lifetime.abort()
    for (const turns of this.sessions.values()) this.stopTimer(turns)
    this.sessions.clear()
    await this.queue
  }

  private turnsOf(session: Session): SessionTurns {
    let turns = this.sessions.get(session)
    if (turns === undefined) {
      turns = { requests: [], earlier: [], report: '', presented: [], produced: [], calls: new Map(), changes: new Map(), timer: undefined }
      this.sessions.set(session, turns)
    }
    return turns
  }

  private stopTimer(turns: SessionTurns): void {
    if (turns.timer === undefined) return
    clearTimeout(turns.timer)
    turns.timer = undefined
  }

  private turnEnded(session: Session, turns: SessionTurns, turn: number, completed: boolean): void {
    const { settings } = this.deps
    const requests = turns.requests
    const earlier = turns.earlier
    turns.requests = []
    turns.earlier = [...earlier, ...requests].slice(-settings.maxEarlierRequests)
    // A turn that answered no new message, such as a continuation, checks the latest one before it.
    const request = requests.length > 0 ? requests : earlier.slice(-1)
    const paths = [...new Set([...turns.presented, ...turns.produced])]
    if (!completed || request.length === 0 || this.lifetime.signal.aborted) return
    const done: CompletedTurn = {
      turn,
      request: request.map(text => clip(text, settings.maxMessageChars)).join('\n\n'),
      earlier: (requests.length > 0 ? earlier : earlier.slice(0, -1)).map(text => clip(text, settings.maxMessageChars)),
      report: clip(turns.report, settings.maxMessageChars),
      paths,
    }
    turns.timer = setTimeout(() => {
      turns.timer = undefined
      this.queue = this.queue.then(() => this.check(session, done)).catch((error: unknown) => {
        this.deps.ctx.logger.warn('bob-acceptance: check failed: %s', String(error))
      })
    }, settings.delayMs)
    turns.timer.unref()
  }

  /** Absolute delivered paths of a turn: presented and written files, then the turn's recorded changes. */
  private async deliveredPaths(session: Session, done: CompletedTurn): Promise<string[]> {
    const cwd = this.deps.cwdOf(session)
    const paths = done.paths.map(path => resolve(cwd, path))
    const seq = this.sessions.get(session)?.changes.get(done.turn)
    if (seq !== undefined && this.deps.changedFiles !== undefined) paths.push(...await this.deps.changedFiles(session, seq) ?? [])
    return [...new Set(paths)].slice(0, this.deps.settings.maxFiles)
  }

  private finish(session: Session, turn: number, outcome: BobAcceptanceOutcome): void {
    if (!this.closed.has(session)) this.deps.recordResult(session, { turn, outcome })
  }

  private async check(session: Session, done: CompletedTurn): Promise<void> {
    const { ctx, settings } = this.deps
    const signal = this.lifetime.signal
    if (signal.aborted || this.closed.has(session) || !settings.enabled()) return
    const header = session.requestHeader()?.config
    const route = settings.route ?? (header === undefined ? undefined : { provider: header.provider, model: header.model })
    if (route === undefined) return
    const paths = await this.deliveredPaths(session, done)
    if (paths.length === 0) return
    if (this.deps.allowsSpending !== undefined && !await this.deps.allowsSpending(session, route.provider)) {
      this.finish(session, done.turn, { kind: 'skipped', reason: 'spending-cap' })
      return
    }
    using limit = deadline(signal, settings.timeoutMs, CHECK_TIMEOUT_CODE)
    let outcome: BobAcceptanceOutcome
    try {
      outcome = await this.ask(session, done, paths, route, limit.signal)
    } catch (error) {
      // Shutdown during the request: the aborted lifetime, not the request, ended it.
      if (this.lifetime.signal.aborted) return
      const timedOut = timeoutOf(limit.signal, CHECK_TIMEOUT_CODE) !== undefined
      if (!timedOut) ctx.logger.warn('bob-acceptance: the check of session %s failed: %s', session.id, String(error))
      outcome = { kind: 'failed', reason: timedOut ? 'timeout' : 'request-failed' }
    }
    this.finish(session, done.turn, outcome)
  }

  private async ask(session: Session, done: CompletedTurn, paths: readonly string[], route: { provider: string; model: string },
    signal: AbortSignal): Promise<BobAcceptanceOutcome> {
    const { ctx, settings } = this.deps
    const files = await readDelivered(paths, { maxFileBytes: settings.maxFileBytes, maxTotalBytes: settings.maxTotalBytes }, signal)
    const input = renderAcceptanceInput({ request: done.request, earlier: done.earlier, report: done.report, files })
    const system = acceptanceSystemPrompt(settings.maxChecks)
    const messages: Message[] = [createUserMessage({ content: [{ type: 'text', text: input }], source: { kind: 'bob-acceptance' } })]
    const call = await ctx.llm.prepareCall({ ...route, maxTokens: settings.maxOutputTokens }, signal)
    const options: GenerateOptions = deepFreeze({
      ...call.config, messages, system, sessionId: session.id, purpose: 'bob-acceptance', signal,
    })
    if (this.closed.has(session)) return { kind: 'failed', reason: 'request-failed' }
    this.deps.recordRequest(session, {
      turn: done.turn, files: [...paths], route, system, messages, maxTokens: settings.maxOutputTokens, timeoutMs: settings.timeoutMs,
    })
    const assembler = new BlockAssembler()
    for await (const chunk of call.stream(options)) {
      signal.throwIfAborted()
      assembler.push(chunk)
    }
    signal.throwIfAborted()
    const outcome = parseAcceptanceAnswer(blockText(assembler.blocks()), settings.maxChecks, settings.maxTextChars)
    if (outcome !== undefined) return outcome
    ctx.logger.warn('bob-acceptance: the answer for session %s is not a valid verdict', session.id)
    return { kind: 'failed', reason: 'invalid-answer' }
  }
}
