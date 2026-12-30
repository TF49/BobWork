/**
 * Bob API usage (`ctx.bobUsage`, Remote namespace `bobUsage`): the account's request log, daily usage and CSV files
 * read from the site with the sign-in session; the cost of each task, recorded from the request id Bob API answers
 * every model request with and matched later with the site's log; and spending caps checked before each model step.
 * @module @deepseek-ai/dsh-bob-usage
 */
import { isAbsolute, join } from 'node:path'
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { z as zod } from 'zod'
import type { PreStepDecision } from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent/types'
import type {} from '@deepseek-ai/dsh-bob-account'
import type { BobUsageContext, BobUsagePath } from '@deepseek-ai/dsh-bob-account/types'
import type { LlmFailure } from '@deepseek-ai/dsh-llm/types'
import type { PiAiResponseRecord } from '@deepseek-ai/dsh-llm-pi-ai'
import type {} from '@deepseek-ai/dsh-session'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { principalOf, Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-user-questions'
import { TaskLedger } from './ledger.ts'
import type { LedgerRecord } from './ledger.ts'
import { capAnswerOf, capFailureOf, capQuestion, LimitsFile, limitsSchema, raisedLimit } from './limits.ts'
import type { CapKind } from './limits.ts'
import { amountOf, convert, estimateOf, tidy } from './money.ts'
import {
  CONSUME_LOG, csvOf, dailyOf, dailySlicesOf, hourlySlicesOf, localDateTime, logPageOf, logRowOf, messageOf, periodOf, quotasOf,
  statQuotaOf, succeeded,
} from './site.ts'
import type {
  BobSpendingLimits, BobTaskCost, BobUsageDaily, BobUsageDailyQuery, BobUsageExport, BobUsageExportQuery, BobUsageFailure,
  BobUsageLogPage, BobUsageLogQuery, BobUsageLogRow,
} from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Bob API usage, task costs and spending caps. */
    bobUsage: BobUsageService
  }
}

export type * from './types.ts'
export type { LedgerRecord } from './ledger.ts'
export type { CapAnswer, CapKind } from './limits.ts'

/** Deployment settings of the usage service. */
export interface Config {
  /** Absolute directory of the task request files and the spending caps. */
  root: string
  /** Days a task's request file is kept after its last request. */
  taskRetentionDays: number
  /** Most rows one CSV file holds. */
  maxExportRows: number
  /** Milliseconds today's spending total from the site is reused by the daily cap before it is read again. */
  todayMaxAgeMs: number
  /** Milliseconds after a task's cost is shown before its requests are matched with the site's log. */
  matchDelayMs: number
  /** Milliseconds between further matches while requests of the last ten minutes stay unmatched. */
  matchRetryMs: number
  /** Milliseconds a site without the daily-usage endpoint is not asked for it again. */
  dailyEndpointRetryMs: number
}

/** Config as written in a Loader row: `root` is required and every other field has a default. */
export type ConfigInput = Pick<Config, 'root'> & Partial<Omit<Config, 'root'>>

/** Rows of one log page; the site serves at most this many. */
const PAGE_SIZE = 100
/** Pages one match of a task's requests with the site's log reads at most. */
const MATCH_PAGES = 20
/** Seconds around a task's requests the match searches, for clocks that differ. */
const MATCH_MARGIN_SECONDS = 300
/** Age past which an unmatched request no longer schedules another match. */
const MATCH_RETRY_WINDOW_MS = 600_000
/** Longest period one log query or export may cover. */
const MAX_RANGE_SECONDS = 31 * 86_400
/** Subagent levels walked up to find a request's task. */
const MAX_TASK_DEPTH = 16
const LOG_COLUMNS = ['Time', 'Model', 'Key', 'Input tokens', 'Output tokens', 'Cost', 'Seconds', 'Request ID'] as const
const DAILY_COLUMNS = ['Date', 'Model', 'Requests', 'Tokens', 'Cost'] as const

const logQuerySchema = zod.object({
  page: zod.number().int().min(1).max(100_000),
  model: zod.string().max(128).optional(),
  start: zod.number().int().nonnegative(),
  end: zod.number().int().nonnegative(),
  onlyBobWork: zod.boolean(),
})

const dailyQuerySchema = zod.object({
  days: zod.number().int().min(1).max(30),
  utcOffsetMinutes: zod.number().int().min(-840).max(840),
  onlyBobWork: zod.boolean(),
})

const exportQuerySchema = logQuerySchema.omit({ page: true }).extend({ utcOffsetMinutes: dailyQuerySchema.shape.utcOffsetMinutes })

const headerSchema = (columns: number) => zod.array(zod.string().min(1).max(60)).length(columns)

type Answer = { readonly data: unknown }

/** A cap spending reached: which one, the amount spent in the caps' currency, and the caps. */
interface ReachedCap {
  readonly kind: CapKind
  readonly spent: number
  readonly limits: BobSpendingLimits
}

function header(headers: Readonly<Record<string, string>>, name: string): string | undefined {
  for (const [key, value] of Object.entries(headers)) if (key.toLowerCase() === name) return value
  return undefined
}

function invalid(error: zod.ZodError): never {
  throw new RemoteError('bobUsage/invalid', zod.prettifyError(error), {})
}

/** The Host's local midnight of a moment, Unix seconds. */
function localMidnight(now: number): number {
  const date = new Date(now)
  return Math.floor(new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime() / 1000)
}

/** The account's usage read from the site, task costs, and spending caps. */
export default class BobUsageService extends TypertRemoteService {
  static inject = ['bobAccount']
  static Config: z<ConfigInput, Config> = z.object({
    root: z.string().required().description('Absolute directory of the task request files and the spending caps.'),
    taskRetentionDays: z.number().step(1).min(1).max(3650).default(90).description('Days a task\'s request file is kept after its last request.'),
    maxExportRows: z.number().step(1).min(100).max(200_000).default(50_000).description('Most rows one CSV file holds.'),
    todayMaxAgeMs: z.number().step(1).min(0).max(3_600_000).default(60_000)
      .description('Milliseconds today\'s spending total from the site is reused by the daily cap before it is read again.'),
    matchDelayMs: z.number().step(1).min(0).max(600_000).default(5_000)
      .description('Milliseconds after a task\'s cost is shown before its requests are matched with the site\'s log.'),
    matchRetryMs: z.number().step(1).min(1_000).max(3_600_000).default(30_000)
      .description('Milliseconds between further matches while requests of the last ten minutes stay unmatched.'),
    dailyEndpointRetryMs: z.number().step(1).min(0).max(86_400_000).default(600_000)
      .description('Milliseconds a site without the daily-usage endpoint is not asked for it again.'),
  })

  /** The requests of every task. */
  readonly ledger: TaskLedger
  private readonly limitsFile: LimitsFile
  /** Requests of the last day, for the part of today's spending the site's total does not count yet. */
  private recent: LedgerRecord[] = []
  private today: { readonly day: number; readonly at: number; readonly quota: number } | undefined
  /** Tasks whose cap the user chose to go past. */
  private readonly continued = new Set<string>()
  /** The local day whose cap the user chose to go past, Unix seconds of its midnight. */
  private dayContinued: number | undefined
  private dailyEndpointMissing = 0
  /** Open {@link watchTask} streams per task; matching runs only while a task has one. */
  private readonly watchers = new Map<string, { count: number }>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  /** Wakes each open {@link watchTask} stream, so disposal ends it. */
  private readonly wakers = new Set<() => void>()
  private closed = false

  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'bobUsage', { namespace: 'bobUsage' })
    if (!isAbsolute(config.root)) throw new Error(`bob-usage: root must be an absolute directory, got ${JSON.stringify(config.root)}`)
    this.ledger = new TaskLedger(join(config.root, 'tasks'), (message) => { ctx.logger.warn(message) })
    this.limitsFile = new LimitsFile(join(config.root, 'limits.json'))
    ctx.on('llm-pi-ai/response', (record) => { this.observe(record) })
    ctx.on('agent/pre-step', async (payload, next): Promise<PreStepDecision> => {
      const decision = await next()
      // A step that already carries a failure sends no request, so it spends nothing.
      if (decision.kind === 'reject' || decision.failure !== undefined) return decision
      const failure = await this.capFailure(payload.agent, payload.modelSelection.provider, payload.signal)
      // A stopped step ends with the failure in place of its request, so its messages stay in the conversation.
      return failure === undefined ? decision : { ...decision, failure }
    }, { prepend: true })
    ctx.effect(() => () => {
      this.closed = true
      for (const timer of this.timers.values()) clearTimeout(timer)
      this.timers.clear()
      for (const wake of this.wakers) wake()
    }, 'bob-usage: matches')
  }

  async [Service.init](): Promise<void> {
    const removed = await this.ledger.prune(this.config.taskRetentionDays * 86_400_000)
    if (removed > 0) this.ctx.logger.info('bob-usage: removed %d task request files older than %d days', removed, this.config.taskRetentionDays)
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Site reads

  private owner(): void {
    if (principalOf(this.ctx.invocation) !== undefined) throw new RemoteError('bobUsage/owner-only', 'only the owner may read usage', {})
  }

  private async site(): Promise<BobUsageContext | BobUsageFailure> {
    const context = await this.ctx.bobAccount.usageContext()
    return typeof context === 'string' ? { status: context } : context
  }

  private async read(path: BobUsagePath, query: Record<string, string | number | undefined>,
    signal?: AbortSignal): Promise<Answer | BobUsageFailure> {
    const read = await this.ctx.bobAccount.readUsage(path, query, signal)
    if (read.status !== 'answered') return { status: read.status }
    if (!succeeded(read.httpStatus, read.body)) {
      return { status: 'refused', message: messageOf(read.body) || `HTTP ${String(read.httpStatus)}` }
    }
    return { data: read.body.data }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Request log, daily usage and export

  /**
   * Read one page of the account's billed requests, newest first.
   * @param query - page, period and filters.
   * @param signal - Client cancellation.
   * @returns the page, or why there is none.
   * @throws {RemoteError} `bobUsage/owner-only` for a caller that is not the owner, `bobUsage/invalid` for a malformed query.
   */
  @Remote
  async logs(query: BobUsageLogQuery, signal: AbortSignal): Promise<BobUsageLogPage | BobUsageFailure> {
    this.owner()
    const parsed = logQuerySchema.safeParse(query)
    if (!parsed.success) invalid(parsed.error)
    const site = await this.site()
    if ('status' in site) return site
    const keyName = parsed.data.onlyBobWork ? site.key?.name : undefined
    const empty: BobUsageLogPage = { status: 'listed', currency: site.currency, rows: [], total: 0, page: parsed.data.page, pageSize: PAGE_SIZE }
    if (parsed.data.onlyBobWork && keyName === undefined) return empty
    const { start, end } = this.range(parsed.data)
    const answer = await this.read('/api/log/self', {
      p: parsed.data.page, page_size: PAGE_SIZE, type: CONSUME_LOG, start_timestamp: start, end_timestamp: end,
      model_name: parsed.data.model, token_name: keyName,
    }, signal)
    if ('status' in answer) return answer
    const page = logPageOf(answer.data, site)
    if (page === undefined) return { status: 'refused', message: 'unexpected log listing' }
    return { ...empty, rows: page.rows, total: page.total, ...keyName === undefined ? {} : { keyName } }
  }

  /**
   * Read the account's usage per local day and model.
   * @param query - days, the user's time zone and the key filter.
   * @param signal - Client cancellation.
   * @returns every day of the period, or why there is none.
   * @throws {RemoteError} `bobUsage/owner-only` for a caller that is not the owner, `bobUsage/invalid` for a malformed query.
   */
  @Remote
  async daily(query: BobUsageDailyQuery, signal: AbortSignal): Promise<BobUsageDaily | BobUsageFailure> {
    this.owner()
    const parsed = dailyQuerySchema.safeParse(query)
    if (!parsed.success) invalid(parsed.error)
    return await this.readDaily(parsed.data, signal)
  }

  private async readDaily(query: BobUsageDailyQuery, signal: AbortSignal): Promise<BobUsageDaily | BobUsageFailure> {
    const site = await this.site()
    if ('status' in site) return site
    const now = Math.floor(Date.now() / 1000)
    const { dates, start } = periodOf(query.days, now, query.utcOffsetMinutes)
    const keyName = query.onlyBobWork ? site.key?.name : undefined
    if (query.onlyBobWork && keyName === undefined) return dailyOf([], dates, query.utcOffsetMinutes, site, true)
    if (Date.now() - this.dailyEndpointMissing > this.config.dailyEndpointRetryMs) {
      const read = await this.ctx.bobAccount.readUsage('/api/data/self/daily', {
        days: query.days, tz_offset: query.utcOffsetMinutes, token_name: keyName,
      }, signal)
      if (read.status !== 'answered') return { status: read.status }
      if (succeeded(read.httpStatus, read.body)) {
        return dailyOf(dailySlicesOf(read.body.data), dates, query.utcOffsetMinutes, site, keyName !== undefined)
      }
      // A site without the endpoint answers 404; the hourly data then serves, for the whole account.
      if (read.httpStatus !== 404) return { status: 'refused', message: messageOf(read.body) || `HTTP ${String(read.httpStatus)}` }
      this.dailyEndpointMissing = Date.now()
    }
    const answer = await this.read('/api/data/self', { start_timestamp: start, end_timestamp: now }, signal)
    if ('status' in answer) return answer
    return dailyOf(hourlySlicesOf(answer.data), dates, query.utcOffsetMinutes, site, false)
  }

  /**
   * Make a CSV file of the account's billed requests in a period, newest first.
   * @param query - period, filters and the user's time zone.
   * @param columns - the column names in the user's language: time, model, key, input tokens, output tokens, cost,
   *   seconds, request id. The cost column gets the currency appended.
   * @param signal - Client cancellation.
   * @returns the file, or why there is none.
   * @throws {RemoteError} `bobUsage/owner-only` for a caller that is not the owner, `bobUsage/invalid` for a malformed query.
   */
  @Remote
  async exportLogs(query: BobUsageExportQuery, columns: readonly string[], signal: AbortSignal): Promise<BobUsageExport | BobUsageFailure> {
    this.owner()
    const parsed = exportQuerySchema.safeParse(query)
    if (!parsed.success) invalid(parsed.error)
    const names = headerSchema(LOG_COLUMNS.length).safeParse(columns)
    if (!names.success) invalid(names.error)
    const site = await this.site()
    if ('status' in site) return site
    const keyName = parsed.data.onlyBobWork ? site.key?.name : undefined
    let rows: BobUsageLogRow[] = []
    let truncated = false
    if (!parsed.data.onlyBobWork || keyName !== undefined) {
      const filters = {
        type: CONSUME_LOG, ...this.rangeQuery(parsed.data), model_name: parsed.data.model, token_name: keyName,
      }
      const streamed = await this.exportStream(filters, site, signal)
      if (streamed !== undefined && 'status' in streamed) return streamed
      const listed = streamed ?? await this.exportPages(filters, site, signal)
      if ('status' in listed) return listed
      truncated = listed.length > this.config.maxExportRows
      rows = listed.slice(0, this.config.maxExportRows)
    }
    const cost = `${names.data[5] as string} (${site.currency})`
    const csv = csvOf(names.data.map((name, index) => index === 5 ? cost : name), rows.map(row => [
      localDateTime(row.at, parsed.data.utcOffsetMinutes), row.model, row.keyName, row.inputTokens, row.outputTokens, row.cost,
      row.seconds, row.requestId,
    ]))
    return { status: 'exported', csv, rows: rows.length, truncated }
  }

  /** The site's NDJSON export; undefined when the site does not serve it, so the pages serve instead. */
  private async exportStream(filters: Record<string, string | number | undefined>, site: BobUsageContext,
    signal: AbortSignal): Promise<BobUsageLogRow[] | BobUsageFailure | undefined> {
    const read = await this.ctx.bobAccount.readUsage('/api/log/self/export', filters, signal)
    if (read.status !== 'answered') return { status: read.status }
    const lines = read.lines
    const last = lines?.at(-1)
    // The last line reports whether every log was written; a refusal or a cut stream reads the pages instead.
    if (lines === undefined || !succeeded(read.httpStatus, last)) return undefined
    return lines.slice(0, -1).map(line => logRowOf(line, site)).filter(row => row !== undefined)
  }

  private async exportPages(filters: Record<string, string | number | undefined>, site: BobUsageContext,
    signal: AbortSignal): Promise<BobUsageLogRow[] | BobUsageFailure> {
    const rows: BobUsageLogRow[] = []
    for (let page = 1; rows.length <= this.config.maxExportRows; page++) {
      const answer = await this.read('/api/log/self', { ...filters, p: page, page_size: PAGE_SIZE }, signal)
      if ('status' in answer) return answer
      const listed = logPageOf(answer.data, site)
      if (listed === undefined) return { status: 'refused', message: 'unexpected log listing' }
      rows.push(...listed.rows)
      if (listed.rows.length < PAGE_SIZE || rows.length >= listed.total) break
    }
    return rows
  }

  /**
   * Make a CSV file of the account's usage per local day and model.
   * @param query - days, the user's time zone and the key filter.
   * @param columns - the column names in the user's language: date, model, requests, tokens, cost. The cost column
   *   gets the currency appended.
   * @param signal - Client cancellation.
   * @returns the file, or why there is none.
   * @throws {RemoteError} `bobUsage/owner-only` for a caller that is not the owner, `bobUsage/invalid` for a malformed query.
   */
  @Remote
  async exportDaily(query: BobUsageDailyQuery, columns: readonly string[], signal: AbortSignal): Promise<BobUsageExport | BobUsageFailure> {
    this.owner()
    const parsed = dailyQuerySchema.safeParse(query)
    if (!parsed.success) invalid(parsed.error)
    const names = headerSchema(DAILY_COLUMNS.length).safeParse(columns)
    if (!names.success) invalid(names.error)
    const daily = await this.readDaily(parsed.data, signal)
    if (daily.status !== 'listed') return daily
    const rows = daily.days.flatMap(day => day.models.map(model => [day.date, model.model, model.requests, model.tokens, model.cost]))
    const cost = `${names.data[4] as string} (${daily.currency})`
    return { status: 'exported', csv: csvOf(names.data.map((name, index) => index === 4 ? cost : name), rows), rows: rows.length, truncated: false }
  }

  private range(query: { readonly start: number; readonly end: number }): { start: number; end: number } {
    const end = Math.max(query.start, query.end)
    return { start: Math.max(query.start, end - MAX_RANGE_SECONDS), end }
  }

  private rangeQuery(query: { readonly start: number; readonly end: number }): { start_timestamp: number; end_timestamp: number } {
    const { start, end } = this.range(query)
    return { start_timestamp: start, end_timestamp: end }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Task costs

  /**
   * The task a conversation's requests count toward: the conversation itself, or for a subagent the conversation
   * that started it.
   * @param sessionId - the conversation.
   * @returns the task's conversation id.
   */
  taskOf(sessionId: SessionId): SessionId {
    const sessions = this.ctx.get('sessions')
    let id = sessionId
    for (let depth = 0; depth < MAX_TASK_DEPTH; depth++) {
      const header = sessions?.get(id)?.header
      const parent = header?.origin === 'subagent' ? header.parentSession : undefined
      if (parent === undefined) break
      id = parent
    }
    return id
  }

  private observe(record: PiAiResponseRecord): void {
    if (record.status < 200 || record.status >= 300 || record.sessionId === undefined) return
    if (!this.ctx.bobAccount.routeProviders.has(record.provider)) return
    const requestId = header(record.headers, 'x-oneapi-request-id')
    if (requestId === undefined || requestId === '') return
    const entry: LedgerRecord = {
      requestId, at: Date.now(), sessionId: record.sessionId, provider: record.provider, model: record.model,
      input: record.usage?.inputTokens ?? 0, output: record.usage?.outputTokens ?? 0,
      cacheRead: record.usage?.cacheReadTokens ?? 0, cacheWrite: record.usage?.cacheWriteTokens ?? 0,
    }
    this.recent = [...this.recent.filter(item => entry.at - item.at < 86_400_000), entry]
    void this.ledger.append(this.taskOf(record.sessionId), entry)
  }

  private costOf(record: LedgerRecord, site: BobUsageContext): number | undefined {
    if (record.quota !== undefined) return amountOf(record.quota, site)
    const price = site.prices[record.model]
    if (price === undefined) return undefined
    return estimateOf({ input: record.input, output: record.output, cacheRead: record.cacheRead, cacheWrite: record.cacheWrite }, price)
  }

  private async taskCost(task: string, site: BobUsageContext): Promise<BobTaskCost> {
    const records = await this.ledger.records(task)
    const requests = records.map((record) => {
      const cost = this.costOf(record, site)
      return {
        requestId: record.requestId, sessionId: record.sessionId, at: record.at, model: record.model,
        inputTokens: record.input + record.cacheRead + record.cacheWrite, outputTokens: record.output,
        ...cost === undefined ? {} : { cost }, estimated: record.quota === undefined,
      }
    }).sort((left, right) => left.at - right.at)
    return {
      status: 'ready', currency: site.currency, requests,
      total: tidy(requests.reduce((sum, request) => sum + (request.cost ?? 0), 0)),
      estimated: requests.some(request => request.estimated),
    }
  }

  /**
   * Follow what a task has spent: the current cost first, then the cost after each recorded or matched request.
   * @param sessionId - the task's conversation, or one of its subagents.
   * @param signal - subscription lifetime; service disposal also ends it.
   * @returns the cost after each change, or why it cannot be priced.
   * @throws {RemoteError} `bobUsage/owner-only` for a caller that is not the owner.
   */
  @Remote({ mode: 'stream' })
  async *watchTask(sessionId: SessionId, signal: AbortSignal): AsyncIterable<BobTaskCost | BobUsageFailure> {
    this.owner()
    const task = this.taskOf(sessionId)
    let pending = true
    let wake: (() => void) | undefined
    const stop = this.ledger.onChange((changed) => {
      if (changed !== task) return
      pending = true
      wake?.()
    })
    const abort = (): void => { wake?.() }
    signal.addEventListener('abort', abort, { once: true })
    this.wakers.add(abort)
    const watching = this.watchers.get(task) ?? { count: 0 }
    watching.count++
    this.watchers.set(task, watching)
    try {
      while (!this.stopped(signal)) {
        if (pending) {
          pending = false
          const site = await this.site()
          // Abort or disposal can happen while the site is read.
          if (this.stopped(signal)) break
          if ('status' in site) {
            yield site
            continue
          }
          const cost = await this.taskCost(task, site)
          yield cost
          if (cost.estimated) this.scheduleMatch(task, this.config.matchDelayMs)
          continue
        }
        await new Promise<void>((resolve) => { wake = resolve })
        wake = undefined
      }
    } finally {
      stop()
      signal.removeEventListener('abort', abort)
      this.wakers.delete(abort)
      watching.count--
      if (watching.count === 0) {
        this.watchers.delete(task)
        clearTimeout(this.timers.get(task))
        this.timers.delete(task)
      }
    }
  }

  private stopped(signal: AbortSignal): boolean {
    return signal.aborted || this.closed
  }

  private scheduleMatch(task: string, delay: number): void {
    if (this.closed || this.timers.has(task) || !this.watchers.has(task)) return
    this.timers.set(task, setTimeout(() => {
      this.timers.delete(task)
      void this.match(task).then(async (open) => {
        const records = await this.ledger.records(task)
        if (open && records.some(record => record.quota === undefined && Date.now() - record.at < MATCH_RETRY_WINDOW_MS)) {
          this.scheduleMatch(task, this.config.matchRetryMs)
        }
      }, (error: unknown) => { this.ctx.logger.warn('bob-usage: matching task %s failed: %s', task, error) })
    }, delay))
  }

  /**
   * Match a task's unmatched requests with the site's log.
   * @param task - the task's conversation id.
   * @returns whether requests stay unmatched.
   */
  async match(task: string): Promise<boolean> {
    const open = (await this.ledger.records(task)).filter(record => record.quota === undefined)
    if (open.length === 0) return false
    const times = open.map(record => record.at / 1000)
    const wanted = new Set(open.map(record => record.requestId))
    const quotas = new Map<string, number>()
    for (let page = 1; page <= MATCH_PAGES && quotas.size < wanted.size; page++) {
      const answer = await this.read('/api/log/self', {
        p: page, page_size: PAGE_SIZE, type: CONSUME_LOG,
        start_timestamp: Math.floor(Math.min(...times)) - MATCH_MARGIN_SECONDS,
        end_timestamp: Math.ceil(Math.max(...times)) + MATCH_MARGIN_SECONDS,
      })
      const listed = 'status' in answer ? undefined : quotasOf(answer.data)
      if (listed === undefined) break
      for (const [requestId, quota] of listed.quotas) if (wanted.has(requestId)) quotas.set(requestId, quota)
      if (listed.listed < PAGE_SIZE) break
    }
    if (quotas.size > 0) await this.ledger.match(task, quotas)
    return quotas.size < wanted.size
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Spending caps

  /**
   * Read the spending caps.
   * @returns the caps; both off when none were saved, in the site's currency when it is known.
   * @throws {RemoteError} `bobUsage/owner-only` for a caller that is not the owner.
   */
  @Remote
  async limits(): Promise<BobSpendingLimits> {
    this.owner()
    return await this.currentLimits()
  }

  private async currentLimits(): Promise<BobSpendingLimits> {
    const saved = await this.limitsFile.read()
    if (saved !== undefined) return saved
    const site = await this.ctx.bobAccount.usageContext()
    return { task: null, daily: null, currency: typeof site === 'string' ? 'CNY' : site.currency }
  }

  /**
   * Save the spending caps.
   * @param limits - the caps; null turns one off.
   * @returns the saved caps.
   * @throws {RemoteError} `bobUsage/owner-only` for a caller that is not the owner, `bobUsage/invalid` for caps that
   *   are not positive amounts of at most a million.
   */
  @Remote
  async setLimits(limits: BobSpendingLimits): Promise<BobSpendingLimits> {
    this.owner()
    const parsed = limitsSchema.safeParse(limits)
    if (!parsed.success) invalid(parsed.error)
    await this.limitsFile.write(parsed.data)
    return parsed.data
  }

  private async taskSpent(task: string, site: BobUsageContext): Promise<number> {
    const records = await this.ledger.records(task)
    return tidy(records.reduce((sum, record) => sum + (this.costOf(record, site) ?? 0), 0))
  }

  /** What Bob Work spent today: the site's total for its key, read at most once a minute, and the requests since. */
  private async todaySpent(site: BobUsageContext): Promise<number> {
    const now = Date.now()
    const day = localMidnight(now)
    if (this.today?.day !== day || now - this.today.at > this.config.todayMaxAgeMs) {
      const answer = await this.read('/api/log/self/stat', { type: CONSUME_LOG, start_timestamp: day, token_name: site.key?.name })
      const quota = 'status' in answer ? undefined : statQuotaOf(answer.data)
      if (quota !== undefined) this.today = { day, at: now, quota }
    }
    const counted = this.today?.day === day ? this.today : undefined
    const since = Math.max(day * 1000, counted?.at ?? 0)
    // A request answered in the millisecond the total was read may be missing from it; a cap counts it.
    const local = this.recent.filter(record => record.at >= since).reduce((sum, record) => sum + (this.costOf(record, site) ?? 0), 0)
    return tidy((counted === undefined ? 0 : amountOf(counted.quota, site)) + local)
  }

  /**
   * Whether a request outside the agent loop, such as a background check, may spend under the caps. It never asks
   * the user: a reached cap the user has not continued past for this task or today refuses the request.
   * @param sessionId - the conversation the request is made for; it counts toward that conversation's task.
   * @param provider - the request's provider.
   * @returns false when the provider is a Bob API route and spending reached a cap; otherwise true.
   */
  async allowsSpending(sessionId: SessionId, provider: string): Promise<boolean> {
    return await this.reachedCap(this.taskOf(sessionId), provider) === undefined
  }

  /**
   * The first cap a request of `provider` for `task` would pass, unless the user continued past it; `only` limits the
   * check to one cap.
   */
  private async reachedCap(task: SessionId, provider: string, only?: CapKind): Promise<ReachedCap | undefined> {
    if (!this.ctx.bobAccount.routeProviders.has(provider)) return undefined
    const limits = await this.currentLimits()
    if (limits.task === null && limits.daily === null) return undefined
    const site = await this.site()
    if ('status' in site) return undefined
    if (only !== 'daily' && limits.task !== null && !this.continued.has(task)) {
      const spent = convert(await this.taskSpent(task, site), site.currency, limits.currency, site.rate)
      if (spent >= limits.task) return { kind: 'task', spent, limits }
    }
    if (limits.daily !== null && this.dayContinued !== localMidnight(Date.now())) {
      const spent = convert(await this.todaySpent(site), site.currency, limits.currency, site.rate)
      if (spent >= limits.daily) return { kind: 'daily', spent, limits }
    }
    return undefined
  }

  /** Whether a model step of a Bob API route may go on under the caps, asking the user for each cap spending reached. */
  /** The failure that ends a step at a cap the user did not agree to pass; undefined when the step may go on. */
  private async capFailure(agent: Agent, provider: string, signal: AbortSignal): Promise<LlmFailure | undefined> {
    const task = this.taskOf(agent.session.header.id)
    const first = await this.reachedCap(task, provider)
    if (first === undefined) return undefined
    if (!await this.askCap(first.kind, first.spent, first.limits, agent, task, signal)) return capFailureOf(first.kind, first.limits)
    if (first.kind === 'daily') return undefined
    const daily = await this.reachedCap(task, provider, 'daily')
    if (daily === undefined || await this.askCap(daily.kind, daily.spent, daily.limits, agent, task, signal)) return undefined
    return capFailureOf(daily.kind, daily.limits)
  }

  private async askCap(kind: CapKind, spent: number, limits: BobSpendingLimits, agent: Agent, task: string,
    signal: AbortSignal): Promise<boolean> {
    const limit = limits[kind] as number
    const questions = this.ctx.get('userQuestions')
    // A subagent cannot ask; it stops, and the conversation that started it asks at its own next step.
    if (agent.session.header.origin === 'subagent' || questions === undefined) {
      this.ctx.logger.info('bob-usage: the %s cap stopped a step that cannot ask the user', kind)
      return false
    }
    const raised = raisedLimit(limit, spent)
    let answer
    try {
      answer = await questions.ask({ agent, signal, questions: [capQuestion(kind, spent, limit, raised, limits.currency)] })
    } catch (error) {
      if (!signal.aborted) this.ctx.logger.warn('bob-usage: the %s cap question failed: %s', kind, error)
      return false
    }
    const choice = capAnswerOf(answer, raised)
    if (choice.action === 'stop') return false
    if (choice.action === 'continue') {
      if (kind === 'task') this.continued.add(task)
      else this.dayContinued = localMidnight(Date.now())
      return true
    }
    await this.limitsFile.write({ ...await this.currentLimits(), [kind]: choice.limit })
    return true
  }
}
