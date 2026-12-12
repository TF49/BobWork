/**
 * Douyin content monitoring (`ctx.bobDouyin`, Remote namespace `bobDouyin`), the plugin of the 抖音内容监控 library
 * skill. It keeps a Douyin video library on this computer; checks monitored creators' pages on a schedule in Bob Work's
 * built-in browser with the user's own Douyin sign-in; and processes each new work, or a link the user or the model
 * gives, one at a time in the background: download, audio extraction, local speech recognition, and analysis by a
 * model. It registers the `douyin_*` tools and the skill's install checks.
 * @module @deepseek-ai/dsh-bob-douyin
 */

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    'bob-douyin-analysis': true
  }
}

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { z as zod } from 'zod'
import { BlockAssembler, createUserMessage, LlmError } from '@deepseek-ai/dsh-llm'
import type { ContextFormed, GenerateOptions } from '@deepseek-ai/dsh-llm'
import type { PreToolDecision } from '@deepseek-ai/dsh-tools'
import { principalOf, Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-bob-notify/types'
import type { BobSkillCheck } from '@deepseek-ai/dsh-bob-skills'
import type {} from '@deepseek-ai/dsh-site-browser'
import type { SpeechProviderId } from '@deepseek-ai/dsh-experimental-speech-to-text'
import { analysisInput, analysisMarkdown, parseAnalysis, PROMPT_VERSION, SYSTEM_PROMPT } from './analysis.ts'
import { chunkAudio, download, DownloadError, extractAudio, readPcm, wavOf } from './media.ts'
import { checkCreator, creatorPage, DOUYIN_HOME, DOUYIN_HOSTS, DOUYIN_PROFILE, followShare, readWorkPage, signedIn } from './monitor.ts'
import type { MonitorOptions } from './monitor.ts'
import { awemeIdOf, DEFAULT_RESOLVE_CONFIG, findShare, resolveWork, ResolveError } from './resolve.ts'
import type { DouyinWork, ResolveConfig } from './resolve.ts'
import { canonicalUrl, DouyinStore } from './store.ts'
import { douyinTools, FETCH_TOOL, MONITOR_ADD_TOOL } from './tools.ts'
import type {
  DouyinAnalysis, DouyinCreator, DouyinCreatorPatch, DouyinFailure, DouyinLogin, DouyinOverview, DouyinSegment,
  DouyinWorkDetail, DouyinWorkPage, DouyinWorkQuery, DouyinWorkStatus,
} from './types.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** The text of one work's analysis request. */
    'bob-douyin-analysis': { kind: 'bob-douyin-analysis' } & ContextFormed
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** The Douyin video library and creator monitoring. */
    bobDouyin: BobDouyinService
  }
}

export type * from './types.ts'
export type { DouyinWork, ResolveConfig } from './resolve.ts'

/** Ids of the library skills that install this plugin; each gets the same install checks. */
const SKILL_IDS = ['douyin-monitor', 'douyin-fetch'] as const

/** Deployment settings of the Douyin service. */
export interface Config {
  /** Absolute directory of the library database and, unless `mediaDir` is set, the videos. */
  root: string
  /** Absolute directory of downloaded videos; empty means `<root>/media`. */
  mediaDir: string
  /** Most bytes of videos kept; the oldest works' videos are deleted beyond it, their text and analyses stay. */
  maxMediaBytes: number
  /** Most bytes of one video. */
  maxVideoBytes: number
  /** Time limit of one video download, in milliseconds. */
  downloadTimeoutMs: number
  /** Milliseconds a resolved media address is used before the work is resolved again. */
  mediaFreshMs: number
  /** Referer header of media downloads. */
  referer: string
  /** Douyin's public work detail endpoint. */
  detailUrl: string
  /** Douyin's public feed endpoints, tried in order. */
  feedUrls: string[]
  /** User-Agent of detail requests and downloads. */
  mobileUserAgent: string
  /** User-Agent of feed requests. */
  appUserAgent: string
  /** Time limit of the detail request, in milliseconds. */
  detailTimeoutMs: number
  /** Time limit of each feed request, in milliseconds. */
  feedTimeoutMs: number
  /** Milliseconds after the detail request that the feed requests start, unless the detail request fails first. */
  feedDelayMs: number
  /** Time limit of resolving one work, in milliseconds. */
  resolveBudgetMs: number
  /** Hosts a share link and its redirects may use. */
  shareHosts: string[]
  /** Host suffixes media may be downloaded from. */
  mediaHosts: string[]
  /** Most redirects of a share link followed. */
  maxRedirects: number
  /** URL substrings of a creator page's work list requests. */
  postPatterns: string[]
  /** URL substrings of a work page's detail requests. */
  detailPatterns: string[]
  /** Time limit of reading one page in the built-in browser, in milliseconds. */
  pageTimeoutMs: number
  /** Scrolls of a creator's page before it is read. */
  pageScrolls: number
  /** Most bytes of one captured page answer. */
  maxCaptureBytes: number
  /** Hours between a creator's checks the user may choose. */
  intervals: number[]
  /** Hours between checks of a newly added creator. */
  defaultIntervalHours: number
  /** Most new works one check of a newly added creator queues. */
  defaultMaxPerCheck: number
  /** Highest `maxPerCheck` a creator may use. */
  maxPerCheckLimit: number
  /** Random spread of each check's time, as a fraction of the interval. */
  jitter: number
  /** Least milliseconds between two creator checks. */
  minCheckGapMs: number
  /** Milliseconds a creator waits after Douyin showed a verification. */
  verifyCooldownMs: number
  /** Delays before the retries of a failed work, in milliseconds; their count is the number of retries. */
  retryDelaysMs: number[]
  /** Longest audio stretch sent to speech recognition at once, in milliseconds. */
  maxChunkMs: number
  /** Speech recognition provider. */
  speechProvider: string
  /** Speech language hint, such as `zh`; absent uses the user's speech setting. */
  speechLanguage?: string
  /** `afconvert`, or empty where the platform has none. */
  afconvert: string
  /** `avconvert`, or empty where the platform has none. */
  avconvert: string
  /** Program that shows a file in the file manager given `-R` and the file, such as macOS `open`; empty where there is none. */
  revealCommand: string
  /** Provider of analysis requests; set together with `analysisModel`. Absent: the default model of new conversations. */
  analysisProvider?: string
  /** Model of analysis requests. */
  analysisModel?: string
  /** Output-token cap of an analysis request. */
  analysisMaxTokens: number
  /** Time limit of one analysis request, in milliseconds. */
  analysisTimeoutMs: number
  /** Most transcript characters sent for analysis and returned by a tool. */
  maxTranscriptChars: number
  /** Most milliseconds `douyin_analyze` waits for a work. */
  toolWaitMs: number
  /** Most works one `douyin_search` call returns. */
  maxSearchResults: number
  /** Whether finished monitor works and sign-in problems show a system notification. */
  notify: boolean
}

/** Config as written in a Loader row: `root` is required and every other field has a default. */
export type ConfigInput = Pick<Config, 'root'> & Partial<Omit<Config, 'root'>>

const DARWIN = process.platform === 'darwin'
const MS = (description: string, fallback: number, max = 86_400_000): z<number> =>
  z.number().step(1).min(1).max(max).default(fallback).description(description)

/** A work after processing, as read when it started, and its new analysis; a work only fetched has none. */
interface ProcessedWork {
  readonly work: DouyinWorkDetail
  readonly analysis?: DouyinAnalysis
}

/** Why a pasted text names no creator. */
const NOT_A_CREATOR = '不是抖音博主主页链接，主页链接形如 https://www.douyin.com/user/…'

/** A failure that a retry will not change. */
class PermanentError extends Error {
  /** @param message - what went wrong, for the user. */
  constructor(message: string) {
    super(message)
    this.name = 'PermanentError'
  }
}

function errorText(error: unknown): string {
  if (error instanceof ResolveError) return `解析失败（${error.code}）：${error.message}`
  return error instanceof Error ? error.message : String(error)
}

const queryWire = zod.object({
  text: zod.string().max(200).optional(),
  creatorId: zod.string().max(64).optional(),
  status: zod.enum(['queued', 'downloading', 'transcribing', 'analyzing', 'done', 'failed']).optional(),
  limit: zod.number().int().min(1).max(200),
  offset: zod.number().int().min(0).max(1_000_000),
})
const idWire = zod.string().regex(/^\d{8,24}$/u)
const creatorIdWire = zod.string().regex(/^[a-f0-9]{16}$/u)

/** The Douyin library, the creator monitor, the processing queue, the tools, the install checks, and the Remote API. */
export default class BobDouyinService extends TypertRemoteService {
  static inject = ['tools', 'llm']
  static Config: z<ConfigInput, Config> = z.object({
    root: z.string().required().description('Absolute directory of the library database and, unless mediaDir is set, the videos.'),
    mediaDir: z.string().default('').description('Absolute directory of downloaded videos; empty means <root>/media.'),
    maxMediaBytes: z.number().step(1).min(100 * 1024 * 1024).default(10 * 1024 ** 3).description('Most bytes of videos kept.'),
    maxVideoBytes: z.number().step(1).min(1024 * 1024).default(1024 ** 3).description('Most bytes of one video.'),
    downloadTimeoutMs: MS('Time limit of one video download, in milliseconds.', 600_000),
    mediaFreshMs: MS('Milliseconds a resolved media address is used before the work is resolved again.', 240_000),
    referer: z.string().default('https://www.douyin.com/').description('Referer header of media downloads.'),
    detailUrl: z.string().default(DEFAULT_RESOLVE_CONFIG.detailUrl).description('Douyin\'s public work detail endpoint.'),
    feedUrls: z.array(z.string()).default([...DEFAULT_RESOLVE_CONFIG.feedUrls]).description('Douyin\'s public feed endpoints, tried in order.'),
    mobileUserAgent: z.string().default(DEFAULT_RESOLVE_CONFIG.mobileUserAgent).description('User-Agent of detail requests and downloads.'),
    appUserAgent: z.string().default(DEFAULT_RESOLVE_CONFIG.appUserAgent).description('User-Agent of feed requests.'),
    detailTimeoutMs: MS('Time limit of the detail request, in milliseconds.', DEFAULT_RESOLVE_CONFIG.detailTimeoutMs, 120_000),
    feedTimeoutMs: MS('Time limit of each feed request, in milliseconds.', DEFAULT_RESOLVE_CONFIG.feedTimeoutMs, 120_000),
    feedDelayMs: z.number().step(1).min(0).max(60_000).default(DEFAULT_RESOLVE_CONFIG.feedDelayMs).description('Delay of the feed requests after the detail request.'),
    resolveBudgetMs: MS('Time limit of resolving one work, in milliseconds.', DEFAULT_RESOLVE_CONFIG.budgetMs, 300_000),
    shareHosts: z.array(z.string()).default([...DEFAULT_RESOLVE_CONFIG.shareHosts]).description('Hosts a share link and its redirects may use.'),
    mediaHosts: z.array(z.string()).default([...DEFAULT_RESOLVE_CONFIG.mediaHosts]).description('Host suffixes media may be downloaded from.'),
    maxRedirects: z.number().step(1).min(0).max(20).default(DEFAULT_RESOLVE_CONFIG.maxRedirects).description('Most redirects of a share link followed.'),
    postPatterns: z.array(z.string()).default(['/aweme/v1/web/aweme/post/']).description('URL substrings of a creator page\'s work list requests.'),
    detailPatterns: z.array(z.string()).default(['/aweme/v1/web/aweme/detail/']).description('URL substrings of a work page\'s detail requests.'),
    pageTimeoutMs: MS('Time limit of reading one page in the built-in browser, in milliseconds.', 45_000, 120_000),
    pageScrolls: z.number().step(1).min(0).max(20).default(1).description('Scrolls of a creator\'s page before it is read.'),
    maxCaptureBytes: z.number().step(1).min(65_536).max(8 * 1024 * 1024).default(8 * 1024 * 1024).description('Most bytes of one captured page answer.'),
    intervals: z.array(z.number().step(1).min(1).max(168)).default([1, 3, 6, 12, 24]).description('Hours between a creator\'s checks the user may choose.'),
    defaultIntervalHours: z.number().step(1).min(1).max(168).default(6).description('Hours between checks of a newly added creator.'),
    defaultMaxPerCheck: z.number().step(1).min(1).max(100).default(5).description('Most new works one check of a newly added creator queues.'),
    maxPerCheckLimit: z.number().step(1).min(1).max(100).default(30).description('Highest maxPerCheck a creator may use.'),
    jitter: z.number().min(0).max(0.5).default(0.1).description('Random spread of each check\'s time, as a fraction of the interval.'),
    minCheckGapMs: MS('Least milliseconds between two creator checks.', 60_000),
    verifyCooldownMs: MS('Milliseconds a creator waits after Douyin showed a verification.', 3 * 3_600_000),
    retryDelaysMs: z.array(z.number().step(1).min(1_000).max(86_400_000)).default([60_000, 300_000, 1_800_000]).description('Delays before the retries of a failed work.'),
    maxChunkMs: z.number().step(1).min(5_000).max(120_000).default(30_000).description('Longest audio stretch sent to speech recognition at once.'),
    speechProvider: z.string().default('sensevoice-local').description('Speech recognition provider.'),
    speechLanguage: z.string().description('Speech language hint, such as zh; absent uses the user\'s speech setting.'),
    /* v8 ignore start -- one default per platform; each platform's lane covers its own. */
    afconvert: z.string().default(DARWIN ? '/usr/bin/afconvert' : '').description('afconvert, or empty where the platform has none.'),
    avconvert: z.string().default(DARWIN ? '/usr/bin/avconvert' : '').description('avconvert, or empty where the platform has none.'),
    revealCommand: z.string().default(DARWIN ? '/usr/bin/open' : '').description('Program that shows a file in the file manager with -R, such as macOS open; empty where the platform has none.'),
    /* v8 ignore stop */
    analysisProvider: z.string().description('Provider of analysis requests; set together with analysisModel.'),
    analysisModel: z.string().description('Model of analysis requests; set together with analysisProvider.'),
    analysisMaxTokens: z.number().step(1).min(512).max(65_536).default(4_096).description('Output-token cap of an analysis request.'),
    analysisTimeoutMs: MS('Time limit of one analysis request, in milliseconds.', 240_000, 900_000),
    maxTranscriptChars: z.number().step(1).min(500).max(200_000).default(12_000).description('Most transcript characters sent for analysis and returned by a tool.'),
    toolWaitMs: MS('Most milliseconds douyin_analyze waits for a work.', 900_000, 3_600_000),
    maxSearchResults: z.number().step(1).min(1).max(100).default(20).description('Most works one douyin_search call returns.'),
    notify: z.boolean().default(true).description('Whether finished monitor works and sign-in problems show a system notification.'),
  })

  private store: DouyinStore | undefined
  private readonly resolveConfig: ResolveConfig
  private readonly mediaDir: string
  private readonly lifetime = new AbortController()
  private revision = 0
  private readonly watchers = new Set<() => void>()
  private readonly settled = new Map<string, Set<() => void>>()
  private wakeWorker: (() => void) | undefined
  private running: { readonly awemeId: string; readonly abort: AbortController } | undefined
  private timer: NodeJS.Timeout | undefined
  private checking = false
  private lastCheckAt = 0
  private loginNotified = false

  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'bobDouyin', { namespace: 'bobDouyin' })
    if (!isAbsolute(config.root)) throw new Error(`bob-douyin: root must be an absolute directory, got ${JSON.stringify(config.root)}`)
    if (config.mediaDir !== '' && !isAbsolute(config.mediaDir)) throw new Error('bob-douyin: mediaDir must be empty or an absolute directory')
    if ((config.analysisProvider === undefined) !== (config.analysisModel === undefined)) {
      throw new Error('bob-douyin: analysisProvider and analysisModel must be set together')
    }
    if (!config.intervals.includes(config.defaultIntervalHours)) throw new Error('bob-douyin: intervals must include defaultIntervalHours')
    if (config.defaultMaxPerCheck > config.maxPerCheckLimit) throw new Error('bob-douyin: defaultMaxPerCheck exceeds maxPerCheckLimit')
    if (config.feedUrls.length === 0 || config.mediaHosts.length === 0 || config.shareHosts.length === 0) {
      throw new Error('bob-douyin: feedUrls, mediaHosts and shareHosts must not be empty')
    }
    this.mediaDir = config.mediaDir === '' ? join(config.root, 'media') : config.mediaDir
    this.resolveConfig = {
      detailUrl: config.detailUrl, feedUrls: config.feedUrls, mobileUserAgent: config.mobileUserAgent, appUserAgent: config.appUserAgent,
      detailTimeoutMs: config.detailTimeoutMs, feedTimeoutMs: config.feedTimeoutMs, feedDelayMs: config.feedDelayMs,
      budgetMs: config.resolveBudgetMs, shareHosts: config.shareHosts, mediaHosts: config.mediaHosts, maxRedirects: config.maxRedirects,
    }
    for (const tool of douyinTools({
      analyze: (share, signal) => this.addAndWait(share, true, signal),
      fetch: (share, signal) => this.addAndWait(share, false, signal),
      fetchCreator: (url, limit, signal) => this.fetchCreator(url, limit, signal),
      search: (text, limit) => this.library().list({ text, limit, offset: 0 }),
      get: awemeId => this.library().detail(awemeId),
      creators: () => this.library().creators(),
      addCreator: (url, intervalHours) => this.addCreatorFrom(url, intervalHours, config.defaultMaxPerCheck),
      maxResults: config.maxSearchResults,
      maxFetch: config.maxPerCheckLimit,
      defaultFetch: config.defaultMaxPerCheck,
      maxTranscriptChars: config.maxTranscriptChars,
      intervals: config.intervals,
      defaultIntervalHours: config.defaultIntervalHours,
    })) ctx.effect(() => ctx.tools.register(tool), `bob-douyin: ${tool.name}`)
    ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
      const decision = await next()
      if (decision.kind !== 'allow') return decision
      if (exec.name === MONITOR_ADD_TOOL) {
        return {
          kind: 'ask',
          reason: 'monitoring a Douyin creator needs the user\'s approval',
          displayReason: { en: 'Monitor this Douyin creator on a schedule with your Douyin sign-in?', zh: '要用你的抖音登录状态定时监控这位博主吗？' },
        }
      }
      if (exec.name !== FETCH_TOOL || (exec.arguments as { readonly creator?: unknown }).creator === undefined) return decision
      return {
        kind: 'ask',
        reason: 'reading a Douyin creator\'s page needs the user\'s approval',
        displayReason: { en: 'Open this creator\'s Douyin page with your Douyin sign-in and fetch their newest videos?', zh: '要用你的抖音登录状态打开这位博主的主页，获取最近的视频吗？' },
      }
    })
    ctx.inject(['bobSkills'], (scope) => {
      for (const skill of SKILL_IDS) {
        for (const check of this.checks(skill)) scope.effect(() => scope.bobSkills.registerCheck(check), `bob-douyin: check ${skill}/${check.id}`)
      }
    })
    // The Desktop Host provides the built-in browser after the composed plugins start, so checks are scheduled again then.
    ctx.inject(['siteBrowser'], () => { this.schedule() })
    ctx.effect(() => () => {
      this.lifetime.abort()
      clearTimeout(this.timer)
      this.wakeWorker?.()
      for (const wake of this.watchers) wake()
      this.store?.close()
    }, 'bob-douyin: library')
  }

  // Cordis runs the fiber's disposers only after this settles, so a library opened here is closed with them.
  async [Service.init](): Promise<void> {
    const store = await DouyinStore.open(this.config.root)
    this.store = store
    store.requeueInterrupted(Date.now())
    void this.runQueue()
    this.schedule()
  }

  private library(): DouyinStore {
    if (this.store === undefined) throw new Error('bob-douyin: the library is not open')
    return this.store
  }

  private changed(): void {
    this.revision++
    for (const wake of this.watchers) wake()
  }

  private async notify(title: string, body: string): Promise<void> {
    const notifier = this.ctx.get('systemNotifier')
    if (!this.config.notify || notifier === undefined) return
    try {
      await notifier.notify({ title, body })
    } catch (error: unknown) {
      this.ctx.logger.warn('bob-douyin: a system notification failed: %s', String(error))
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Queue

  private kick(): void {
    this.wakeWorker?.()
  }

  private async runQueue(): Promise<void> {
    const signal = this.lifetime.signal
    while (!signal.aborted) {
      const store = this.library()
      const now = Date.now()
      const job = store.nextJob(now)
      if (job === undefined) {
        const at = store.nextRunAt()
        await new Promise<void>((resolve) => {
          const timer = at === undefined ? undefined : setTimeout(resolve, Math.min(Math.max(0, at - now), 2 ** 31 - 1))
          this.wakeWorker = () => {
            clearTimeout(timer)
            resolve()
          }
        })
        this.wakeWorker = undefined
        continue
      }
      await this.process(job.awemeId, job.attempts)
    }
  }

  private setStatus(awemeId: string, status: DouyinWorkStatus, error?: string): void {
    this.library().setStatus(awemeId, status, error, Date.now())
    this.changed()
  }

  private async process(awemeId: string, attempts: number): Promise<void> {
    const store = this.library()
    const abort = new AbortController()
    this.running = { awemeId, abort }
    const signal = AbortSignal.any([this.lifetime.signal, abort.signal])
    try {
      const { work, analysis } = await this.runSteps(awemeId, signal)
      store.dequeue(awemeId)
      this.setStatus(awemeId, 'done')
      if (work.source === 'monitor' && analysis !== undefined) void this.notify(`${work.author} 有新视频分析好了`, analysis.summary)
    } catch (error) {
      if (this.lifetime.signal.aborted) return
      if (abort.signal.aborted) {
        store.dequeue(awemeId)
        this.setStatus(awemeId, 'failed', '已取消')
        return
      }
      const message = errorText(error)
      this.ctx.logger.warn('bob-douyin: work %s failed: %s', awemeId, message)
      const delay = error instanceof PermanentError ? undefined : this.config.retryDelaysMs[attempts]
      if (delay === undefined) {
        store.dequeue(awemeId)
        this.setStatus(awemeId, 'failed', message)
      } else {
        store.retryLater(awemeId, attempts + 1, Date.now() + delay, message)
        this.setStatus(awemeId, 'queued', message)
      }
    } finally {
      this.running = undefined
      for (const wake of this.settled.get(awemeId) ?? []) wake()
    }
  }

  private async runSteps(awemeId: string, signal: AbortSignal): Promise<ProcessedWork> {
    const store = this.library()
    const work = store.detail(awemeId)
    if (work === undefined) throw new PermanentError('作品已从视频库删除')
    let segments: readonly DouyinSegment[] = work.segments
    if (work.kind === 'video' && work.transcript === undefined) {
      let video = work.videoPath
      if (video === undefined || !existsSync(video)) {
        this.setStatus(awemeId, 'downloading')
        video = await this.downloadVideo(awemeId, signal)
      }
      this.setStatus(awemeId, 'transcribing')
      segments = await this.transcribe(awemeId, video, signal)
      store.setTranscript(awemeId, segments, Date.now())
    }
    if (!store.wantsAnalysis(awemeId)) return { work }
    this.setStatus(awemeId, 'analyzing')
    const analysis = await this.analyzeWork({ title: work.title, author: work.author, segments }, signal)
    store.addAnalysis(awemeId, analysis, PROMPT_VERSION)
    return { work, analysis }
  }

  private async resolveFresh(awemeId: string, signal: AbortSignal): Promise<DouyinWork> {
    try {
      return await resolveWork(awemeId, this.resolveConfig, (input, init) => fetch(input, init), signal)
    } catch (error) {
      if (signal.aborted) throw error
      const browser = this.ctx.get('siteBrowser')
      if (browser === undefined || await signedIn(browser, Date.now()) === false) throw error
      const work = await readWorkPage(browser, awemeId, canonicalUrl(awemeId, 'video'), {
        detailPatterns: this.config.detailPatterns, timeoutMs: this.config.pageTimeoutMs, maxBodyBytes: this.config.maxCaptureBytes,
      }, this.resolveConfig, signal)
      if (work === undefined) throw error
      return work
    }
  }

  private async downloadVideo(awemeId: string, signal: AbortSignal): Promise<string> {
    const store = this.library()
    const target = join(this.mediaDir, awemeId, 'video.mp4')
    const options = {
      mediaHosts: this.config.mediaHosts, userAgent: this.config.mobileUserAgent, referer: this.config.referer,
      maxBytes: this.config.maxVideoBytes, timeoutMs: this.config.downloadTimeoutMs,
    }
    let media = store.media(awemeId)
    let failure: unknown = new Error('没有可下载的视频地址')
    for (let round = 0; round < 2; round++) {
      if (round === 1 || media?.video === undefined || Date.now() - media.resolvedAt > this.config.mediaFreshMs) {
        const work = await this.resolveFresh(awemeId, signal)
        store.upsertWork(work, { source: 'link' }, Date.now())
        media = work
      }
      for (const url of media.video?.urls ?? []) {
        try {
          const bytes = await download(url, target, options, signal)
          store.setVideo(awemeId, { path: target, bytes }, Date.now())
          await this.evict(awemeId)
          return target
        } catch (error) {
          if (!(error instanceof DownloadError) || signal.aborted) throw error
          failure = error
        }
      }
    }
    throw failure
  }

  private async evict(keep: string): Promise<void> {
    const store = this.library()
    const videos = store.videos()
    let total = videos.reduce((sum, video) => sum + video.bytes, 0)
    for (const video of videos) {
      if (total <= this.config.maxMediaBytes) break
      if (video.awemeId === keep) continue
      await rm(dirname(video.path), { recursive: true, force: true })
      store.setVideo(video.awemeId, undefined, Date.now())
      total -= video.bytes
    }
  }

  private async transcribe(awemeId: string, video: string, signal: AbortSignal): Promise<DouyinSegment[]> {
    const wav = join(dirname(video), 'audio.wav')
    try {
      await extractAudio(video, wav, { afconvert: this.config.afconvert, avconvert: this.config.avconvert }, signal)
    } catch (error) {
      if (signal.aborted) throw error
      this.ctx.logger.warn('bob-douyin: no audio extracted from %s, analyzing the caption only: %s', awemeId, errorText(error))
      return []
    }
    try {
      const speech = this.ctx.get('speechToText')
      if (speech === undefined) throw new Error('语音识别没有安装：请在技能页重新安装「抖音内容监控」')
      const pcm = await readPcm(wav)
      const segments: DouyinSegment[] = []
      for (const chunk of chunkAudio(pcm, this.config.maxChunkMs)) {
        const spec = speech.resolve({
          audio: wavOf(chunk.samples, pcm.sampleRate), providerId: this.config.speechProvider as SpeechProviderId,
          ...this.config.speechLanguage === undefined ? {} : { language: this.config.speechLanguage },
        })
        const transcript = await speech.transcribe(spec, signal)
        segments.push({ startMs: chunk.startMs, endMs: chunk.endMs, text: transcript.text.trim() })
      }
      return segments
    } finally {
      await rm(wav, { force: true })
    }
  }

  private route(): { readonly provider: string; readonly model: string } | undefined {
    if (this.config.analysisProvider !== undefined && this.config.analysisModel !== undefined) {
      return { provider: this.config.analysisProvider, model: this.config.analysisModel }
    }
    const selection = this.ctx.get('agentDefaultModel')?.currentSelection()
    return selection === undefined ? undefined : { provider: selection.provider, model: selection.model }
  }

  private async analyzeWork(
    work: { readonly title: string; readonly author: string; readonly segments: readonly DouyinSegment[] }, signal: AbortSignal,
  ): Promise<DouyinAnalysis> {
    const route = this.route()
    if (route === undefined) throw new PermanentError('没有可用的模型：请先登录 Bob 账号或选择默认模型')
    const input = analysisInput(work, this.config.maxTranscriptChars)
    let text = input
    for (let attempt = 0; ; attempt++) {
      const answer = await this.complete(route, text, signal)
      const parsed = parseAnalysis(answer, `${route.provider}/${route.model}`, Date.now())
      if (!('error' in parsed)) return parsed
      if (attempt > 0) throw new Error(`模型的分析不符合格式：${parsed.error}`)
      text = `${input}\n\n你上一次的回答不符合要求：${parsed.error}\n请重新只输出一个符合要求的 JSON 对象。`
    }
  }

  private async complete(route: { readonly provider: string; readonly model: string }, text: string, signal: AbortSignal): Promise<string> {
    const limit = AbortSignal.any([signal, AbortSignal.timeout(this.config.analysisTimeoutMs)])
    const call = await this.ctx.llm.prepareCall({ ...route, maxTokens: this.config.analysisMaxTokens }, limit)
    const options: GenerateOptions = {
      ...call.config, system: SYSTEM_PROMPT, purpose: 'bob-douyin-analysis', signal: limit,
      messages: [createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'bob-douyin-analysis' } })],
    }
    const assembler = new BlockAssembler()
    for await (const chunk of call.stream(options)) {
      limit.throwIfAborted()
      assembler.push(chunk)
    }
    limit.throwIfAborted()
    // The runtime ends a failed call with a finish chunk instead of throwing.
    const finish = assembler.finish
    if (finish.kind === 'error' || finish.kind === 'aborted') throw LlmError.fromFailure(finish.failure)
    return assembler.blocks().flatMap(block => block.type === 'text' ? [block.text] : []).join('')
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Adding works

  /** Resolve a share text and queue its work ahead of monitor finds; `analyze` false only fetches the video and transcript. */
  private async addLink(share: string, signal: AbortSignal, analyze = true): Promise<{ readonly awemeId: string } | DouyinFailure> {
    const found = findShare(share)
    if (found === undefined) return { status: 'invalid', message: '没有找到抖音作品链接或作品 ID' }
    const fetcher = (input: string, init: RequestInit): Promise<Response> => fetch(input, init)
    let awemeId: string
    try {
      awemeId = 'awemeId' in found ? found.awemeId : await awemeIdOf(found.url, this.resolveConfig, fetcher, signal)
    } catch (error) {
      if (signal.aborted) throw error
      return { status: 'invalid', message: errorText(error) }
    }
    const store = this.library()
    const now = Date.now()
    const known = store.detail(awemeId)
    if (known === undefined) {
      const work = await this.resolveFresh(awemeId, signal).catch((error: unknown) => {
        if (signal.aborted) throw error
        return { error: errorText(error) }
      })
      if ('error' in work) return { status: 'invalid', message: work.error }
      store.upsertWork(work, { source: 'link', analyze, shareText: share.slice(0, 2_000), ...'url' in found ? { shareUrl: found.url } : {} }, now)
    } else {
      if (analyze) store.wantAnalysis(awemeId)
      // A processed work is analyzed again only through `retry` with `reanalyze`; one only fetched is analyzed when asked to.
      if (known.status === 'done' && (!analyze || known.analysis !== undefined)) return { awemeId }
      if (known.status === 'done' || known.status === 'failed') store.setStatus(awemeId, 'queued', undefined, now)
    }
    // A queued or running work keeps its status and moves ahead of monitor finds.
    store.enqueue(awemeId, 10, now)
    this.changed()
    this.kick()
    return { awemeId }
  }

  private async addAndWait(share: string, analyze: boolean, signal: AbortSignal): Promise<DouyinWorkDetail | DouyinFailure> {
    const added = await this.addLink(share, signal, analyze)
    if (!('awemeId' in added)) return added
    const [work] = await this.settle([added.awemeId], signal)
    return work ?? { status: 'not-found' }
  }

  /**
   * Wait until each work is done or failed, `signal` ends, or the tools' wait runs out.
   * @returns the works as they stand then; one removed meanwhile is left out.
   */
  private async settle(ids: readonly string[], signal: AbortSignal): Promise<DouyinWorkDetail[]> {
    const wait = AbortSignal.any([signal, this.lifetime.signal, AbortSignal.timeout(this.config.toolWaitMs)])
    const store = this.library()
    for (;;) {
      const works = ids.map(id => store.detail(id)).filter(work => work !== undefined)
      const pending = works.find(work => work.status !== 'done' && work.status !== 'failed')
      if (pending === undefined || wait.aborted) {
        signal.throwIfAborted()
        return works
      }
      const id = pending.awemeId
      await new Promise<void>((resolve) => {
        const set = this.settled.get(id) ?? new Set()
        this.settled.set(id, set)
        const wake = (): void => {
          set.delete(wake)
          if (set.size === 0) this.settled.delete(id)
          wait.removeEventListener('abort', wake)
          resolve()
        }
        set.add(wake)
        wait.addEventListener('abort', wake, { once: true })
      })
    }
  }

  /**
   * Fetch the newest works on a creator's page once, without monitoring the creator or analyzing the works.
   * @returns the works as they stand when processed or when the tools' wait runs out, or why none were queued.
   */
  private async fetchCreator(input: string, limit: number, signal: AbortSignal): Promise<readonly DouyinWorkDetail[] | DouyinFailure> {
    const browser = this.ctx.get('siteBrowser')
    if (browser === undefined) return { status: 'unavailable' }
    const page = await this.creatorPageOf(input)
    if (page === undefined) return { status: 'invalid', message: NOT_A_CREATOR }
    // One page of Douyin is read at a time, the scheduled checks included.
    if (this.checking) return { status: 'invalid', message: '正在检查监控的博主，请稍后再试' }
    this.checking = true
    clearTimeout(this.timer)
    const store = this.library()
    const ids: string[] = []
    try {
      const outcome = await checkCreator(browser, page, this.monitorOptions(), this.resolveConfig, signal)
      switch (outcome.status) {
        case 'login-required': return { status: 'invalid', message: '抖音未登录。请用户在 Bob Work 的「抖音监控」页点「登录抖音」，自己扫码登录后再试' }
        case 'verify-required': return { status: 'invalid', message: '抖音要求安全验证。请用户在「抖音监控」页打开抖音窗口自己处理后再试' }
        case 'empty': return { status: 'invalid', message: '博主主页没有读到作品' }
        case 'works':
          for (const work of outcome.works.slice(0, limit)) {
            store.upsertWork(work, { source: 'link', analyze: false }, Date.now())
            ids.push(work.awemeId)
          }
          break
        case 'ids':
          for (const awemeId of outcome.ids.slice(0, limit)) {
            if (store.detail(awemeId) === undefined) {
              const work = await this.resolveFresh(awemeId, signal).catch((error: unknown) => {
                if (signal.aborted) throw error
                this.ctx.logger.warn('bob-douyin: work %s of a creator page was not resolved: %s', awemeId, errorText(error))
                return undefined
              })
              if (work === undefined) continue
              store.upsertWork(work, { source: 'link', analyze: false }, Date.now())
            }
            ids.push(awemeId)
          }
          break
      }
    } finally {
      this.checking = false
      this.lastCheckAt = Date.now()
      this.schedule()
    }
    const now = Date.now()
    for (const awemeId of ids) {
      const status = store.detail(awemeId)?.status
      if (status === 'done') continue
      if (status === 'failed') store.setStatus(awemeId, 'queued', undefined, now)
      store.enqueue(awemeId, 10, now)
    }
    this.changed()
    this.kick()
    return await this.settle(ids, signal)
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Creators

  /** The creator page a pasted page or share link leads to. */
  private async creatorPageOf(input: string): Promise<{ readonly url: string; readonly secUid: string } | undefined> {
    const page = creatorPage(input)
    if (page !== undefined) return page
    const share = findShare(input)
    if (share === undefined || !('url' in share)) return undefined
    const final = await followShare(
      share.url, this.config.shareHosts, this.config.maxRedirects, fetch, AbortSignal.timeout(this.config.detailTimeoutMs),
    )
      .catch((error: unknown) => {
        this.ctx.logger.warn('bob-douyin: a creator share link was not followed: %s', String(error))
        return undefined
      })
    return final === undefined ? undefined : creatorPage(final)
  }

  private async addCreatorFrom(input: string, intervalHours: number, maxPerCheck: number): Promise<DouyinCreator | DouyinFailure> {
    if (this.ctx.get('siteBrowser') === undefined) return { status: 'unavailable' }
    const page = await this.creatorPageOf(input)
    if (page === undefined) return { status: 'invalid', message: NOT_A_CREATOR }
    const id = createHashId(page.secUid)
    const creator = { id, url: page.url, secUid: page.secUid, intervalHours, maxPerCheck, enabled: true }
    const added = this.library().addCreator(creator, Date.now())
    if (added === 'exists') return { status: 'exists' }
    this.changed()
    this.schedule()
    return added
  }

  private monitorOptions(): MonitorOptions {
    return {
      postPatterns: this.config.postPatterns, timeoutMs: this.config.pageTimeoutMs, scrolls: this.config.pageScrolls,
      maxBodyBytes: this.config.maxCaptureBytes,
    }
  }

  private schedule(): void {
    clearTimeout(this.timer)
    if (this.lifetime.signal.aborted || this.checking || this.store === undefined || this.ctx.get('siteBrowser') === undefined) return
    const now = Date.now()
    const due = this.store.creators().filter(creator => creator.enabled).map(creator => dueAt(creator, now))
    if (due.length === 0) return
    const at = Math.max(Math.min(...due), this.lastCheckAt + this.config.minCheckGapMs)
    this.timer = setTimeout(() => { void this.checkDue() }, Math.min(Math.max(0, at - now), 2 ** 31 - 1))
  }

  private async checkDue(): Promise<void> {
    const now = Date.now()
    const creator = this.library().creators()
      .filter(item => item.enabled && dueAt(item, now) <= now)
      .sort((left, right) => dueAt(left, now) - dueAt(right, now))[0]
    if (creator === undefined) {
      this.schedule()
      return
    }
    this.checking = true
    try {
      await this.check(creator)
    } finally {
      this.checking = false
      this.lastCheckAt = Date.now()
      this.changed()
      this.schedule()
    }
  }

  private nextAt(from: number, ms: number): number {
    return from + Math.round(ms * (1 + (Math.random() * 2 - 1) * this.config.jitter))
  }

  private async check(creator: DouyinCreator): Promise<void> {
    const store = this.library()
    const browser = this.ctx.get('siteBrowser')
    if (browser === undefined) return
    const started = Date.now()
    const interval = creator.intervalHours * 3_600_000
    let found = 0
    let queued = 0
    let result: string
    let message: string | undefined
    try {
      const outcome = await checkCreator(browser, creator, this.monitorOptions(), this.resolveConfig, this.lifetime.signal)
      result = outcome.status
      switch (outcome.status) {
        case 'login-required':
          message = '抖音未登录'
          store.checked(creator.id, { state: 'login-required', message, nextCheckAt: this.nextAt(started, interval), foundNew: false }, started)
          if (!this.loginNotified) {
            this.loginNotified = true
            void this.notify('抖音内容监控需要登录', '请在 Bob Work 的抖音监控页点「登录抖音」，扫码登录后会继续检查。')
          }
          break
        case 'verify-required':
          message = '抖音要求安全验证'
          store.checked(creator.id, { state: 'verify-required', message, nextCheckAt: this.nextAt(started, this.config.verifyCooldownMs), foundNew: false }, started)
          void this.notify('抖音要求安全验证', `检查 ${creator.nickname ?? creator.url} 时抖音要求验证，请在抖音监控页打开窗口处理。`)
          break
        case 'works': {
          this.loginNotified = false
          store.setProfile(creator.id, outcome.profile)
          found = outcome.works.length
          const known = store.known(outcome.works.map(work => work.awemeId))
          for (const work of outcome.works.filter(item => !known.has(item.awemeId)).slice(0, creator.maxPerCheck)) {
            store.upsertWork(work, { source: 'monitor', creatorId: creator.id }, Date.now())
            store.enqueue(work.awemeId, 0, Date.now())
            queued++
          }
          store.checked(creator.id, { state: 'ok', nextCheckAt: this.nextAt(started, interval), foundNew: queued > 0 }, started)
          break
        }
        case 'ids': {
          this.loginNotified = false
          found = outcome.ids.length
          const known = store.known(outcome.ids)
          for (const awemeId of outcome.ids.filter(id => !known.has(id)).slice(0, creator.maxPerCheck)) {
            try {
              const work = await this.resolveFresh(awemeId, this.lifetime.signal)
              store.upsertWork(work, { source: 'monitor', creatorId: creator.id }, Date.now())
              store.enqueue(awemeId, 0, Date.now())
              queued++
            } catch (error) {
              if (this.lifetime.signal.aborted) throw error
              message = errorText(error)
            }
          }
          store.checked(creator.id, { state: 'ok', ...message === undefined ? {} : { message }, nextCheckAt: this.nextAt(started, interval), foundNew: queued > 0 }, started)
          break
        }
        case 'empty':
          this.loginNotified = false
          message = '主页没有读到作品'
          store.checked(creator.id, { state: 'ok', message, nextCheckAt: this.nextAt(started, interval), foundNew: false }, started)
          break
      }
    } catch (error) {
      if (this.lifetime.signal.aborted) return
      result = 'error'
      message = errorText(error)
      store.checked(creator.id, { state: 'error', message, nextCheckAt: this.nextAt(started, interval), foundNew: false }, started)
    }
    const run = { creatorId: creator.id, startedAt: started, ms: Date.now() - started, result, found, queued }
    store.logRun({ ...run, ...message === undefined ? {} : { message } })
    if (queued > 0) this.kick()
  }

  private async login(): Promise<DouyinLogin> {
    const browser = this.ctx.get('siteBrowser')
    if (browser === undefined) return { status: 'unavailable' }
    const signed = await signedIn(browser, Date.now())
    if (signed === false) return { status: 'signed-out' }
    return typeof signed === 'number' ? { status: 'signed-in', expiresAt: signed } : { status: 'signed-in' }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Install checks

  private checks(skill: string): BobSkillCheck[] {
    const ok = { status: 'ok' } as const
    return [
      {
        skill, id: 'speech', title: '本地语音识别',
        run: async (signal) => {
          const speech = this.ctx.get('speechToText')
          if (speech === undefined) return { status: 'fail', detail: '语音识别插件没有加载' }
          for await (const snapshot of speech.follow(signal)) {
            const view = snapshot.providers.find(item => item.id === this.config.speechProvider)
            if (view === undefined) return { status: 'fail', detail: `没有 ${this.config.speechProvider} 语音识别` }
            const phase = view.preparation.phase
            if (phase !== 'ready' && phase !== 'standby') return { status: 'warn', detail: `语音模型状态：${phase}` }
            const spec = speech.resolve({ audio: wavOf(new Int16Array(16_000), 16_000), providerId: view.id })
            await speech.transcribe(spec, signal)
            return ok
          }
          return { status: 'fail', detail: '语音识别没有响应' }
        },
        repair: {
          label: '下载语音模型',
          run: () => {
            this.ctx.get('speechToText')?.prepare(this.config.speechProvider as SpeechProviderId)
            return Promise.resolve()
          },
        },
      },
      {
        skill, id: 'audio', title: '音频提取（afconvert）',
        run: () => Promise.resolve(this.config.afconvert !== '' && existsSync(this.config.afconvert)
          ? ok
          : { status: 'fail', detail: '这台电脑没有 afconvert；目前只支持 macOS' }),
      },
      {
        skill, id: 'browser', title: '内置浏览器',
        run: () => Promise.resolve(this.ctx.get('siteBrowser') === undefined ? { status: 'fail', detail: '需要 Bob Work 桌面版' } : ok),
      },
      {
        skill, id: 'network', title: '连接抖音',
        run: async (signal) => {
          try {
            const response = await fetch(DOUYIN_HOME, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]) })
            return response.status < 500 ? ok : { status: 'warn', detail: `douyin.com 返回 ${String(response.status)}` }
          } catch (error) {
            return { status: 'warn', detail: `连不上 douyin.com：${errorText(error)}` }
          }
        },
      },
      {
        skill, id: 'login', title: '抖音登录',
        run: async () => {
          const login = await this.login()
          if (login.status === 'signed-in') return ok
          return { status: 'warn', detail: login.status === 'unavailable' ? '需要 Bob Work 桌面版' : '未登录；读取博主主页需要登录，单条链接不需要' }
        },
        repair: { label: '登录抖音', run: async () => { await this.openLogin() } },
      },
    ]
  }

  private async openLogin(): Promise<DouyinLogin> {
    const browser = this.ctx.get('siteBrowser')
    if (browser === undefined) return { status: 'unavailable' }
    await browser.show({ profile: DOUYIN_PROFILE, url: DOUYIN_HOME, allowedHosts: [...DOUYIN_HOSTS] })
    const login = await this.login()
    if (login.status === 'signed-in') {
      this.loginNotified = false
      const store = this.library()
      const now = Date.now()
      for (const creator of store.creators()) if (creator.state === 'login-required') store.scheduleCreator(creator.id, now)
      this.schedule()
    }
    this.changed()
    return login
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Remote API

  /* oxlint-disable typescript/require-await -- async keeps a refused or invalid request a rejection, as Remote callers expect */

  private owner(): void {
    if (principalOf(this.ctx.invocation) !== undefined) throw new RemoteError('bobDouyin/owner-only', 'only the owner may use the Douyin library', {})
  }

  private awemeId(value: string): string {
    this.owner()
    const parsed = idWire.safeParse(value)
    if (!parsed.success) throw new RemoteError('bobDouyin/invalid', 'the work id is malformed', {})
    return parsed.data
  }

  private creatorId(value: string): string {
    this.owner()
    const parsed = creatorIdWire.safeParse(value)
    if (!parsed.success) throw new RemoteError('bobDouyin/invalid', 'the creator id is malformed', {})
    return parsed.data
  }

  // The library is read before the sign-in, which waits for the browser: disposal during that wait closes the library.
  private async overview(): Promise<DouyinOverview> {
    const store = this.library()
    const library = {
      revision: this.revision, creators: store.creators(), jobs: store.jobs(),
      media: { bytes: store.videos().reduce((sum, video) => sum + video.bytes, 0), maxBytes: this.config.maxMediaBytes },
      choices: {
        intervals: this.config.intervals, defaultIntervalHours: this.config.defaultIntervalHours,
        defaultMaxPerCheck: this.config.defaultMaxPerCheck, maxPerCheckLimit: this.config.maxPerCheckLimit,
        reveal: this.config.revealCommand !== '',
      },
    }
    return { ...library, login: await this.login() }
  }

  /**
   * Follow the sign-in, the creators and the queue: the current state first, then the state after each change.
   * @param signal - subscription lifetime; service disposal also ends it.
   * @returns the overview after each change.
   * @throws {RemoteError} `bobDouyin/owner-only` for a caller that is not the owner.
   */
  @Remote({ mode: 'stream' })
  async *follow(signal: AbortSignal): AsyncIterable<DouyinOverview> {
    this.owner()
    let pending = true
    let wake: (() => void) | undefined
    const watcher = (): void => {
      pending = true
      wake?.()
    }
    this.watchers.add(watcher)
    const abort = (): void => { wake?.() }
    signal.addEventListener('abort', abort, { once: true })
    try {
      while (!signal.aborted && !this.lifetime.signal.aborted) {
        if (pending) {
          pending = false
          const overview = await this.overview()
          // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- abort or disposal can occur during the read.
          if (signal.aborted || this.lifetime.signal.aborted) break
          yield overview
          continue
        }
        await new Promise<void>((resolve) => { wake = resolve })
        wake = undefined
      }
    } finally {
      this.watchers.delete(watcher)
      signal.removeEventListener('abort', abort)
    }
  }

  /**
   * List works of the library.
   * @param query - search text, filters and page.
   * @returns the page.
   * @throws {RemoteError} `bobDouyin/invalid` for a malformed query.
   */
  @Remote
  async works(query: DouyinWorkQuery): Promise<DouyinWorkPage> {
    this.owner()
    const parsed = queryWire.safeParse(query)
    if (!parsed.success) throw new RemoteError('bobDouyin/invalid', zod.prettifyError(parsed.error), {})
    const { text, creatorId, status, limit, offset } = parsed.data
    return this.library().list({
      limit,
      offset,
      ...text === undefined ? {} : { text },
      ...creatorId === undefined ? {} : { creatorId },
      ...status === undefined ? {} : { status },
    })
  }

  /**
   * Everything the library keeps about a work.
   * @param awemeId - the work.
   * @returns the work, or `not-found`.
   */
  @Remote
  async work(awemeId: string): Promise<DouyinWorkDetail | DouyinFailure> {
    return this.library().detail(this.awemeId(awemeId)) ?? { status: 'not-found' }
  }

  /**
   * Add a work from a share text or link and queue it ahead of monitor finds.
   * @param share - the pasted text.
   * @param signal - Client cancellation.
   * @returns the work's id, or why it was not added.
   */
  @Remote
  async analyze(share: string, signal: AbortSignal): Promise<{ readonly status: 'queued'; readonly awemeId: string } | DouyinFailure> {
    this.owner()
    if (typeof share !== 'string' || share.length > 5_000) throw new RemoteError('bobDouyin/invalid', 'the share text is malformed', {})
    const added = await this.addLink(share, signal)
    return 'awemeId' in added ? { status: 'queued', awemeId: added.awemeId } : added
  }

  /**
   * Process a work again from its first missing step, or analyze it again when `reanalyze` is set.
   * @param awemeId - the work.
   * @param reanalyze - whether to write a new analysis of a processed work.
   * @returns `queued`, or `not-found`.
   */
  @Remote
  async retry(awemeId: string, reanalyze: boolean): Promise<{ readonly status: 'queued' } | DouyinFailure> {
    const id = this.awemeId(awemeId)
    const store = this.library()
    const work = store.detail(id)
    if (work === undefined) return { status: 'not-found' }
    if (work.status !== 'done' && work.status !== 'failed') return { status: 'queued' }
    if (work.status === 'done' && !reanalyze) return { status: 'queued' }
    if (reanalyze) store.wantAnalysis(id)
    const now = Date.now()
    store.setStatus(id, 'queued', undefined, now)
    store.enqueue(id, 10, now)
    this.changed()
    this.kick()
    return { status: 'queued' }
  }

  /**
   * Take a work off the queue, stopping it when it runs.
   * @param awemeId - the work.
   * @returns `cancelled`, or `not-found` when it is not queued.
   */
  @Remote
  async cancel(awemeId: string): Promise<{ readonly status: 'cancelled' } | DouyinFailure> {
    const id = this.awemeId(awemeId)
    if (this.running?.awemeId === id) {
      this.running.abort.abort()
      return { status: 'cancelled' }
    }
    const store = this.library()
    if (!store.jobs().some(job => job.awemeId === id)) return { status: 'not-found' }
    store.dequeue(id)
    this.setStatus(id, 'failed', '已取消')
    return { status: 'cancelled' }
  }

  /**
   * Delete a work, its analyses and its video.
   * @param awemeId - the work.
   * @returns `removed`, or `not-found`.
   */
  @Remote
  async removeWork(awemeId: string): Promise<{ readonly status: 'removed' } | DouyinFailure> {
    const id = this.awemeId(awemeId)
    if (this.running?.awemeId === id) this.running.abort.abort()
    const removed = this.library().remove(id)
    if (removed === false) return { status: 'not-found' }
    await rm(join(this.mediaDir, id), { recursive: true, force: true })
    this.changed()
    return { status: 'removed' }
  }

  /**
   * A work's transcript and analysis as Markdown.
   * @param awemeId - the work.
   * @returns the text, or `not-found`.
   */
  @Remote
  async markdown(awemeId: string): Promise<{ readonly status: 'markdown'; readonly text: string } | DouyinFailure> {
    const work = this.library().detail(this.awemeId(awemeId))
    if (work === undefined) return { status: 'not-found' }
    const transcript = work.segments.filter(segment => segment.text !== '').map(segment => segment.text).join('\n')
    const analysis = work.analysis === undefined ? `# ${work.title}\n\n${work.canonicalUrl}` : analysisMarkdown({ title: work.title, author: work.author, url: work.canonicalUrl }, work.analysis)
    return { status: 'markdown', text: `${analysis}\n\n## 语音文案\n${transcript === '' ? '（没有语音）' : transcript}\n` }
  }

  /**
   * Show a work's downloaded video in the file manager with `revealCommand`.
   * @param awemeId - the work.
   * @returns `shown`; `unavailable` when `revealCommand` is empty; `not-found` when no video is kept.
   */
  @Remote
  async reveal(awemeId: string): Promise<{ readonly status: 'shown' } | DouyinFailure> {
    const work = this.library().detail(this.awemeId(awemeId))
    const command = this.config.revealCommand
    if (command === '') return { status: 'unavailable' }
    if (work?.videoPath === undefined || !existsSync(work.videoPath)) return { status: 'not-found' }
    const child = spawn(command, ['-R', work.videoPath], { stdio: 'ignore', detached: true })
    child.once('error', (error) => { this.ctx.logger.warn('bob-douyin: %s did not start: %s', command, String(error)) })
    child.unref()
    return { status: 'shown' }
  }

  /**
   * Monitor a creator.
   * @param input - the creator's page or a share link of it.
   * @param intervalHours - hours between checks; one of the configured intervals.
   * @param maxPerCheck - most new works one check queues.
   * @returns the creator, or why it was not added.
   */
  @Remote
  async addCreator(input: string, intervalHours: number, maxPerCheck: number): Promise<DouyinCreator | DouyinFailure> {
    this.owner()
    if (typeof input !== 'string' || input.length > 2_000 || !this.config.intervals.includes(intervalHours)
      || !Number.isInteger(maxPerCheck) || maxPerCheck < 1 || maxPerCheck > this.config.maxPerCheckLimit) {
      throw new RemoteError('bobDouyin/invalid', 'the creator settings are malformed', {})
    }
    return await this.addCreatorFrom(input, intervalHours, maxPerCheck)
  }

  /**
   * Change a creator's settings.
   * @param id - the creator.
   * @param patch - the settings to change.
   * @returns the creator, or `not-found`.
   */
  @Remote
  async updateCreator(id: string, patch: DouyinCreatorPatch): Promise<DouyinCreator | DouyinFailure> {
    const creatorId = this.creatorId(id)
    const parsed = zod.object({
      intervalHours: zod.number().refine(value => this.config.intervals.includes(value)).optional(),
      maxPerCheck: zod.number().int().min(1).max(this.config.maxPerCheckLimit).optional(),
      enabled: zod.boolean().optional(),
    }).safeParse(patch)
    if (!parsed.success) throw new RemoteError('bobDouyin/invalid', zod.prettifyError(parsed.error), {})
    const { intervalHours, maxPerCheck, enabled } = parsed.data
    const creator = this.library().updateCreator(creatorId, {
      ...intervalHours === undefined ? {} : { intervalHours }, ...maxPerCheck === undefined ? {} : { maxPerCheck },
      ...enabled === undefined ? {} : { enabled },
    })
    if (creator === undefined) return { status: 'not-found' }
    this.changed()
    this.schedule()
    return creator
  }

  /**
   * Stop monitoring a creator; their works stay in the library.
   * @param id - the creator.
   * @returns `removed`, or `not-found`.
   */
  @Remote
  async removeCreator(id: string): Promise<{ readonly status: 'removed' } | DouyinFailure> {
    if (!this.library().removeCreator(this.creatorId(id))) return { status: 'not-found' }
    this.changed()
    this.schedule()
    return { status: 'removed' }
  }

  /**
   * Check a creator as soon as the gap between checks allows.
   * @param id - the creator.
   * @returns `scheduled`, or `not-found`.
   */
  @Remote
  async checkNow(id: string): Promise<{ readonly status: 'scheduled' } | DouyinFailure> {
    const creatorId = this.creatorId(id)
    const store = this.library()
    if (store.creator(creatorId) === undefined) return { status: 'not-found' }
    store.scheduleCreator(creatorId, Date.now())
    this.changed()
    this.schedule()
    return { status: 'scheduled' }
  }

  /**
   * Open Douyin in a visible window of the built-in browser so the user signs in or passes a verification themself.
   * @returns the sign-in state once the window is closed.
   */
  @Remote
  async openDouyin(): Promise<DouyinLogin> {
    this.owner()
    return await this.openLogin()
  }

  /**
   * Sign the built-in browser out of Douyin.
   * @returns the sign-in state afterwards.
   */
  @Remote
  async signOut(): Promise<DouyinLogin> {
    this.owner()
    const browser = this.ctx.get('siteBrowser')
    if (browser === undefined) return { status: 'unavailable' }
    await browser.clear({ profile: DOUYIN_PROFILE })
    this.changed()
    return await this.login()
  }
  /* oxlint-enable typescript/require-await */
}

/** When a creator's next check is due; a creator without a recorded next check is due `now`. */
function dueAt(creator: DouyinCreator, now: number): number {
  return creator.nextCheckAt ?? now
}

/** Short stable id of a creator from their sec_uid. */
function createHashId(secUid: string): string {
  return createHash('sha256').update(secUid).digest('hex').slice(0, 16)
}
