/**
 * Douyin test data: resolved works for the library, web `aweme_list` / `aweme_detail` items that `workFromAweme`
 * accepts, WAV audio, and model answers in the analysis format.
 */
import type { DouyinWork } from '../../src/resolve.ts'
import type { DouyinAnalysis } from '../../src/types.ts'

/** A creator's sec_uid that `creatorPage` accepts. */
export const SEC_UID = 'MS4wLjABAAAAcreator0001'
/** Another creator's sec_uid. */
export const OTHER_SEC_UID = 'MS4wLjABAAAAcreator0002'
/** The creator's page. */
export const CREATOR_URL = `https://www.douyin.com/user/${SEC_UID}`

/** Media hosts the fixtures serve from. */
export const MEDIA_HOSTS = ['douyinvod.com', 'douyinpic.com']

/**
 * A 19-digit aweme id.
 * @param n - a small number that makes the id unique.
 * @returns the id.
 */
export function awemeId(n: number): string {
  return `74000000000000${String(n).padStart(5, '0')}`
}

/**
 * The video address of a fixture work.
 * @param id - the work.
 * @returns an address on an allowed media host.
 */
export function videoUrl(id: string): string {
  return `https://v3-web.douyinvod.com/video/${id}.mp4`
}

/**
 * A resolved work with every optional field.
 * @param id - the aweme id.
 * @param overrides - fields to replace.
 * @returns the work.
 */
export function fullWork(id: string, overrides: Partial<DouyinWork> = {}): DouyinWork {
  return {
    awemeId: id,
    kind: 'video',
    desc: '三个技巧让你的咖啡更好喝 #咖啡',
    author: { nickname: '咖啡博主', secUid: SEC_UID, uid: '1001', avatar: 'https://p3.douyinpic.com/avatar.jpeg' },
    createTime: 1_765_000_000,
    durationMs: 30_000,
    cover: 'https://p3.douyinpic.com/cover.jpeg',
    stats: { digg: 10, comment: 2, share: 1, collect: 3, play: 100 },
    hashtags: ['咖啡'],
    video: { urls: [videoUrl(id)], width: 720, height: 1280, bytes: 1_000 },
    music: '原声',
    route: 'detail',
    resolvedAt: Date.now(),
    ...overrides,
  }
}

/**
 * A resolved work without any optional field.
 * @param id - the aweme id.
 * @param overrides - fields to replace.
 * @returns the work.
 */
export function bareWork(id: string, overrides: Partial<DouyinWork> = {}): DouyinWork {
  return { awemeId: id, kind: 'video', desc: '', author: { nickname: '' }, stats: {}, hashtags: [], route: 'feed', resolvedAt: Date.now(), ...overrides }
}

/** Fields of a web aweme item. */
export interface AwemeOptions {
  readonly desc?: string
  readonly secUid?: string | null
  readonly nickname?: string
  readonly avatar?: boolean
  readonly createTime?: number
  readonly video?: string
}

/**
 * A web `aweme_list` or `aweme_detail` item that `workFromAweme` accepts.
 * @param id - the aweme id.
 * @param options - fields to change; `secUid: null` leaves the author's sec_uid out.
 * @returns the item.
 */
export function aweme(id: string, options: AwemeOptions = {}): Record<string, unknown> {
  return {
    aweme_id: id,
    desc: options.desc ?? `作品 ${id}`,
    create_time: options.createTime ?? 1_765_000_000,
    author: {
      nickname: options.nickname ?? '咖啡博主',
      ...options.secUid === null ? {} : { sec_uid: options.secUid ?? SEC_UID },
      ...options.avatar === false ? {} : { avatar_thumb: { url_list: ['https://p3.douyinpic.com/avatar.jpeg'] } },
    },
    video: {
      duration: 30_000,
      play_addr: { url_list: [options.video ?? videoUrl(id)] },
      cover: { url_list: ['https://p3.douyinpic.com/cover.jpeg'] },
    },
    statistics: { digg_count: 1, comment_count: 0, share_count: 0, collect_count: 0, play_count: 9 },
    text_extra: [{ hashtag_name: '咖啡' }],
  }
}

/**
 * The answer body of Douyin's app `detail` endpoint for a work.
 * @param id - the aweme id.
 * @param options - item fields.
 * @returns the JSON text.
 */
export function detailAnswer(id: string, options: AwemeOptions = {}): string {
  return JSON.stringify({ status_code: 0, aweme_detail: aweme(id, options) })
}

/**
 * 16-bit mono PCM samples: a tone with a silent gap.
 * @param seconds - length.
 * @param sampleRate - samples per second.
 * @param silentAt - seconds at which a 0.2 s silence starts, if any.
 * @returns the samples.
 */
export function tone(seconds: number, sampleRate: number, silentAt?: number): Int16Array {
  const samples = new Int16Array(Math.round(seconds * sampleRate))
  for (let index = 0; index < samples.length; index++) {
    const at = index / sampleRate
    const silent = silentAt !== undefined && at >= silentAt && at < silentAt + 0.2
    samples[index] = silent ? 0 : Math.round(Math.sin(index / 5) * 8_000)
  }
  return samples
}

/** An analysis answer in the format the prompt asks for. */
export const ANSWER = {
  summary: '教你用三个技巧冲出更好喝的咖啡',
  hook: { text: '你的咖啡为什么总是苦？', score: 4 },
  structure: [
    { at: '00:00', part: '开头钩子', text: '抛出咖啡苦的问题' },
    { at: '1:05', part: '干货', text: '讲水温和研磨度' },
    { part: '行动号召', text: '关注看下一期' },
    { at: 'later', part: '结尾', text: '总结' },
  ],
  quotes: ['水温决定一切'],
  emotion: '轻松',
  audience: '咖啡新手',
  topics: ['手冲入门'],
  tags: ['咖啡', '手冲'],
} as const

/**
 * A stored analysis.
 * @param summary - its summary.
 * @param overrides - fields to replace.
 * @returns the analysis.
 */
export function analysis(summary: string, overrides: Partial<DouyinAnalysis> = {}): DouyinAnalysis {
  return {
    summary, hook: { text: '开头提问', score: 3 }, structure: [{ atMs: 0, part: '开头', text: '提问' }], quotes: ['金句一'],
    emotion: '平静', audience: '新手', topics: ['拿铁拉花'], tags: ['拉花'], model: 'mock/mock', createdAt: 1_000, ...overrides,
  }
}
