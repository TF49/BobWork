/** Library, creator and overview values plus a page props builder shared by the Douyin page specs. */
import { vi, type Mock } from 'vitest'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { DouyinPageInjected, DouyinPageProps } from '../../src/client/DouyinPage.tsx'
import { zh } from '../../src/client/locales.ts'
import type { OverviewView } from '../../src/client/overview-source.ts'
import type {
  DouyinAnalysis, DouyinCreator, DouyinJob, DouyinOverview, DouyinWorkDetail, DouyinWorkPage, DouyinWorkRow,
} from '../../src/types.ts'

/** Fields to replace in a built value; a field given as `undefined` is left out. */
export type Over<T> = { readonly [K in keyof T]?: T[K] | undefined }

function merge<T extends object>(base: T, over: Over<T>): T {
  return Object.fromEntries(Object.entries({ ...base, ...over }).filter(([, value]) => value !== undefined)) as T
}

/** The page's copy in Chinese. */
export const t: DouyinPageProps['t'] = makeTranslate(zh)

/**
 * A promise with its resolver.
 * @returns the promise and the function settling it.
 */
export function deferred<T>() {
  let resolve: (value: T) => void = () => {}
  const promise = new Promise<T>((settle) => { resolve = settle })
  return { promise, resolve }
}

/**
 * A library row.
 * @param awemeId - the work's id.
 * @param over - fields to replace.
 * @returns the row.
 */
export function row(awemeId: string, over: Over<DouyinWorkRow> = {}): DouyinWorkRow {
  return merge<DouyinWorkRow>({
    awemeId, source: 'link', kind: 'video', title: `作品 ${awemeId}`, author: '小王', durationMs: 65_000,
    cover: `https://p3.douyinpic.com/${awemeId}.jpeg`, hashtags: [], status: 'done', summary: `${awemeId} 的概要`,
    addedAt: 1_765_000_000_000, updatedAt: 1_765_000_000_000,
  }, over)
}

/**
 * A page of the library.
 * @param works - the rows.
 * @param total - the count of every matching work.
 * @returns the page.
 */
export function listed(works: readonly DouyinWorkRow[], total = works.length): DouyinWorkPage {
  return { status: 'listed', total, works }
}

/** A complete analysis. */
export const ANALYSIS: DouyinAnalysis = {
  summary: '讲清楚为什么早起更容易坚持',
  hook: { text: '你每天闹钟响三次吗？', score: 4 },
  structure: [{ atMs: 0, part: '开头', text: '抛出问题' }, { part: '结尾', text: '给出方法' }],
  quotes: ['先睡够，再早起'],
  emotion: '轻松',
  audience: '上班族',
  topics: ['早起的三个误区'],
  tags: ['早起', '习惯'],
  model: 'deepseek/deepseek-v4',
  createdAt: 1_765_000_100_000,
}

/**
 * A work's detail.
 * @param over - fields to replace.
 * @returns the detail.
 */
export function detail(over: Over<DouyinWorkDetail> = {}): DouyinWorkDetail {
  return merge<DouyinWorkDetail>({
    ...row('7001', { hashtags: ['早起', '自律'], createTime: 1_764_900_000 }),
    canonicalUrl: 'https://www.douyin.com/video/7001',
    stats: { digg: 1200, comment: 30, play: 50_000 },
    videoPath: '/data/bob-douyin/media/7001/video.mp4',
    transcript: '大家好 今天聊早起',
    segments: [{ startMs: 0, endMs: 2000, text: '大家好' }, { startMs: 2000, endMs: 3000, text: '' }, { startMs: 65_000, endMs: 70_000, text: '今天聊早起' }],
    analysis: ANALYSIS,
  }, over)
}

/**
 * A monitored creator.
 * @param id - the creator's id.
 * @param over - fields to replace.
 * @returns the creator.
 */
export function creator(id: string, over: Over<DouyinCreator> = {}): DouyinCreator {
  return merge<DouyinCreator>({
    id, url: `https://www.douyin.com/user/${id}`, secUid: id, nickname: `博主${id}`, avatar: `https://p3.douyinpic.com/${id}.jpeg`,
    intervalHours: 6, maxPerCheck: 5, enabled: true, state: 'ok', lastCheckAt: 1_765_000_000_000, nextCheckAt: 1_765_020_000_000,
    works: 12,
  }, over)
}

/**
 * A job of the queue.
 * @param awemeId - the work's id.
 * @param over - fields to replace.
 * @returns the job.
 */
export function job(awemeId: string, over: Over<DouyinJob> = {}): DouyinJob {
  return merge<DouyinJob>({ awemeId, title: `作品 ${awemeId}`, status: 'downloading', attempts: 0, runAt: 0 }, over)
}

/**
 * An overview.
 * @param over - fields to replace.
 * @returns the overview.
 */
export function overview(over: Over<DouyinOverview> = {}): DouyinOverview {
  return merge<DouyinOverview>({
    revision: 1, login: { status: 'signed-in' }, creators: [creator('a')], jobs: [],
    media: { bytes: 5 * 1024 * 1024, maxBytes: 2 * 1024 * 1024 * 1024 },
    choices: { intervals: [1, 3, 6, 12, 24], defaultIntervalHours: 6, defaultMaxPerCheck: 5, maxPerCheckLimit: 30, reveal: true },
  }, over)
}

/** Each operation of the page as a mock, typed by the operation it stands for. */
export type Operations = { [K in keyof Omit<DouyinPageInjected, 'hooks'>]: Mock<DouyinPageInjected[K]> }

/** What {@link setup} builds for one page. */
export interface PageSetup {
  /** The page's operations as mocks. */
  readonly operations: Operations
  /** The overview the page reads; settable by a test. */
  readonly state: SnapshotStore<OverviewView>
  /** Called when the page releases its overview watch. */
  readonly release: Mock<() => void>
  /** The props of the page component. */
  readonly props: DouyinPageProps
}

/**
 * Page props over mocked operations and a settable overview.
 * @param over - operations to replace.
 * @param view - the overview view the page starts with.
 * @returns the operations, the overview store, the watch release and the props.
 */
export function setup(over: Partial<Operations> = {}, view: OverviewView = { state: 'ready', overview: overview() }): PageSetup {
  const state: SnapshotStore<OverviewView> = createSnapshotStore<OverviewView>(view, { flush: 'sync' })
  const release = vi.fn<() => void>()
  const operations: Operations = {
    watch: vi.fn(() => release),
    works: vi.fn(async () => listed([row('7001'), row('7002', { status: 'failed', error: '下载失败', summary: undefined, cover: undefined, durationMs: undefined, title: '', author: '' })], 45)),
    work: vi.fn(async () => detail()),
    analyze: vi.fn(async () => ({ status: 'queued' as const, awemeId: '7009' })),
    retry: vi.fn(async () => ({ status: 'queued' as const })),
    cancel: vi.fn(async () => ({ status: 'cancelled' as const })),
    removeWork: vi.fn(async () => ({ status: 'removed' as const })),
    markdown: vi.fn(async () => ({ status: 'markdown' as const, text: '# 作品 7001' })),
    reveal: vi.fn(async () => ({ status: 'shown' as const })),
    addCreator: vi.fn(async () => creator('b')),
    updateCreator: vi.fn(async () => creator('a')),
    removeCreator: vi.fn(async () => ({ status: 'removed' as const })),
    checkNow: vi.fn(async () => ({ status: 'scheduled' as const })),
    openDouyin: vi.fn(async () => ({ status: 'signed-in' as const })),
    signOut: vi.fn(async () => ({ status: 'signed-out' as const })),
    saveMarkdown: vi.fn(async () => 'saved' as const),
    ...over,
  }
  const props = { t, useBobDouyinOverview: bindSnapshotSelector(state), ...operations } as Pick<DouyinPageProps, 't' | 'useBobDouyinOverview'>
    & Omit<DouyinPageInjected, 'hooks'> as DouyinPageProps
  return { operations, state, release, props }
}
