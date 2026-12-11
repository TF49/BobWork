/** The SQLite library: schema versions, works and their search, the queue, creators, monitor runs, and damaged rows. */
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { canonicalUrl, DouyinStore, SCHEMA_VERSION } from '../src/store.ts'
import { analysis, awemeId, bareWork, fullWork, SEC_UID, videoUrl } from './fixtures/works.ts'

let base: string
let root: string
let store: DouyinStore
const raw: DatabaseSync[] = []

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'bob-douyin-store-'))
  root = join(base, 'library')
  store = await DouyinStore.open(root)
})

afterEach(async () => {
  store.close()
  for (const db of raw.splice(0)) db.close()
  await rm(base, { recursive: true, force: true })
})

/** A second connection to the library file, for reading and damaging rows the store wrote. */
function database(): DatabaseSync {
  const db = new DatabaseSync(join(root, 'douyin.sqlite'))
  raw.push(db)
  return db
}

const ids = (works: readonly { readonly awemeId: string }[]): string[] => works.map(work => work.awemeId)
const page = { limit: 50, offset: 0 }

describe('opening', () => {
  it('creates an owner-only database at the current version and opens it again with its data', async () => {
    // Windows keeps no POSIX permission bits.
    if (process.platform !== 'win32') {
      expect((await stat(root)).mode & 0o777).toBe(0o700)
      expect((await stat(join(root, 'douyin.sqlite'))).mode & 0o777).toBe(0o600)
    }
    expect(database().prepare("SELECT value FROM meta WHERE key = 'schema'").get()).toEqual({ value: String(SCHEMA_VERSION) })
    store.upsertWork(fullWork(awemeId(1)), { source: 'link' }, 1)
    store.close()
    store.close()
    store = await DouyinStore.open(root)
    expect(store.detail(awemeId(1))?.title).toBe('三个技巧让你的咖啡更好喝 #咖啡')
  })

  it('refuses a database a newer version wrote, and closes it', async () => {
    store.close()
    database().prepare("UPDATE meta SET value = ? WHERE key = 'schema'").run(String(SCHEMA_VERSION + 1))
    await expect(DouyinStore.open(root)).rejects.toThrow(`is version ${String(SCHEMA_VERSION + 1)}, newer than ${String(SCHEMA_VERSION)}; update Bob Work`)
    store = await DouyinStore.open(join(base, 'other'))
  })
})

describe('works', () => {
  it('adds a work with everything a resolution gave and keeps its state when it is refreshed', () => {
    const id = awemeId(1)
    expect(store.upsertWork(fullWork(id), { source: 'link', shareText: '复制打开抖音 https://v.douyin.com/abc/', shareUrl: 'https://v.douyin.com/abc/' }, 100)).toBe(true)
    store.setStatus(id, 'failed', 'boom', 150)
    expect(store.upsertWork(fullWork(id, { desc: '新标题', author: { nickname: '新名字', secUid: SEC_UID } }), { source: 'monitor', creatorId: 'c1' }, 200)).toBe(false)
    expect(store.detail(id)).toEqual({
      awemeId: id, source: 'link', creatorId: 'c1', kind: 'video', title: '新标题', author: '新名字', createTime: 1_765_000_000,
      durationMs: 30_000, cover: 'https://p3.douyinpic.com/cover.jpeg', hashtags: ['咖啡'], status: 'failed', error: 'boom',
      addedAt: 100, updatedAt: 200, shareText: '复制打开抖音 https://v.douyin.com/abc/', shareUrl: 'https://v.douyin.com/abc/',
      canonicalUrl: `https://www.douyin.com/video/${id}`, stats: { digg: 10, comment: 2, share: 1, collect: 3, play: 100 },
      mediaUrl: videoUrl(id), segments: [],
    })
    expect(store.media(id)).toMatchObject({ video: { urls: [videoUrl(id)] }, resolvedAt: expect.any(Number) as number })
  })

  it('adds and refreshes a work without optional fields, and keeps the first creator', () => {
    const id = awemeId(2)
    expect(store.upsertWork(bareWork(id, { kind: 'images', images: ['https://p3.douyinpic.com/1.jpeg'] }), { source: 'monitor', creatorId: 'c1' }, 5)).toBe(true)
    expect(store.upsertWork(bareWork(id), { source: 'link' }, 6)).toBe(false)
    const detail = store.detail(id)
    expect(detail).toEqual({
      awemeId: id, source: 'monitor', creatorId: 'c1', kind: 'images', title: '', author: '', hashtags: [], status: 'queued',
      addedAt: 5, updatedAt: 6, canonicalUrl: `https://www.douyin.com/note/${id}`, stats: {}, segments: [],
    })
    expect(store.media(id)).toEqual({ route: 'feed', resolvedAt: expect.any(Number) as number })
    expect(store.media(awemeId(99))).toBeUndefined()
    expect(store.detail(awemeId(99))).toBeUndefined()
  })

  it('says which ids it holds', () => {
    store.upsertWork(bareWork(awemeId(1)), { source: 'link' }, 1)
    expect(store.known([])).toEqual(new Set())
    expect(store.known([awemeId(1), awemeId(2)])).toEqual(new Set([awemeId(1)]))
  })

  it('records the video, the transcript without empty stretches, and the latest analysis', () => {
    const id = awemeId(1)
    store.upsertWork(fullWork(id), { source: 'link' }, 1)
    store.setVideo(id, { path: '/media/1/video.mp4', bytes: 42 }, 2)
    store.setTranscript(id, [{ startMs: 0, endMs: 1, text: '第一句' }, { startMs: 1, endMs: 2, text: '' }, { startMs: 2, endMs: 3, text: '第二句' }], 3)
    store.addAnalysis(id, analysis('旧的摘要'), 1)
    store.addAnalysis(id, analysis('新的摘要'), 1)
    store.setStatus(id, 'done', undefined, 4)
    const detail = store.detail(id)
    expect(detail).toMatchObject({ videoPath: '/media/1/video.mp4', transcript: '第一句\n第二句', summary: '新的摘要', status: 'done', updatedAt: 4 })
    expect(detail?.error).toBeUndefined()
    expect(detail?.segments).toHaveLength(3)
    expect(detail?.analysis?.summary).toBe('新的摘要')
    store.setVideo(id, undefined, 5)
    expect(store.detail(id)?.videoPath).toBeUndefined()
    // A transcript of a work the library does not hold changes nothing.
    store.setTranscript(awemeId(99), [{ startMs: 0, endMs: 1, text: 'x' }], 6)
    expect(store.detail(awemeId(99))).toBeUndefined()
  })

  it('removes a work with its analyses, job and index rows, and returns the video it kept', () => {
    store.upsertWork(fullWork(awemeId(1)), { source: 'link' }, 1)
    store.upsertWork(fullWork(awemeId(2)), { source: 'link' }, 2)
    store.setVideo(awemeId(1), { path: '/media/1/video.mp4', bytes: 42 }, 3)
    store.addAnalysis(awemeId(1), analysis('摘要'), 1)
    store.enqueue(awemeId(1), 0, 1)
    expect(store.remove(awemeId(1))).toEqual({ awemeId: awemeId(1), path: '/media/1/video.mp4', bytes: 42 })
    expect(store.remove(awemeId(2))).toBeUndefined()
    expect(store.remove(awemeId(2))).toBe(false)
    expect(store.list({ text: '咖啡', ...page }).total).toBe(0)
    expect(store.jobs()).toEqual([])
    expect(database().prepare('SELECT COUNT(*) AS n FROM analyses').get()).toEqual({ n: 0 })
  })

  it('lists kept videos oldest work first', () => {
    for (const n of [3, 1, 2]) {
      store.upsertWork(bareWork(awemeId(n)), { source: 'link' }, n)
      store.setVideo(awemeId(n), { path: `/media/${String(n)}`, bytes: n * 10 }, n)
    }
    store.upsertWork(bareWork(awemeId(4)), { source: 'link' }, 4)
    expect(store.videos()).toEqual([1, 2, 3].map(n => ({ awemeId: awemeId(n), path: `/media/${String(n)}`, bytes: n * 10 })))
  })
})

describe('listing and search', () => {
  beforeEach(() => {
    store.upsertWork(fullWork(awemeId(1), { desc: '手冲咖啡入门', hashtags: ['咖啡'] }), { source: 'monitor', creatorId: 'c1' }, 1)
    store.upsertWork(fullWork(awemeId(2), { desc: '拿铁拉花教程', hashtags: ['拉花'] }), { source: 'monitor', creatorId: 'c2' }, 2)
    store.upsertWork(bareWork(awemeId(3), { desc: 'Morning routine vlog', author: { nickname: 'Alice' } }), { source: 'link' }, 3)
    store.setStatus(awemeId(3), 'done', undefined, 4)
  })

  it('lists the newest first, by creator or status, a page at a time', () => {
    expect(store.list(page)).toMatchObject({ status: 'listed', total: 3 })
    expect(ids(store.list(page).works)).toEqual([awemeId(3), awemeId(2), awemeId(1)])
    expect(ids(store.list({ limit: 1, offset: 1 }).works)).toEqual([awemeId(2)])
    expect(ids(store.list({ ...page, text: '  ', creatorId: 'c1' }).works)).toEqual([awemeId(1)])
    expect(ids(store.list({ ...page, status: 'done' }).works)).toEqual([awemeId(3)])
    expect(store.list({ ...page, status: 'queued', creatorId: 'c2' })).toMatchObject({ total: 1, works: [{ awemeId: awemeId(2), source: 'monitor' }] })
  })

  it('finds Chinese words in titles, transcripts and analyses', () => {
    expect(ids(store.list({ ...page, text: '手冲' }).works)).toEqual([awemeId(1)])
    store.setTranscript(awemeId(2), [{ startMs: 0, endMs: 1, text: '今天教大家打奶泡' }], 5)
    expect(ids(store.list({ ...page, text: '奶泡' }).works)).toEqual([awemeId(2)])
    store.addAnalysis(awemeId(3), analysis('早晨的例行公事', { topics: ['晨间习惯'], tags: ['生活方式'] }), 1)
    expect(ids(store.list({ ...page, text: '晨间习惯' }).works)).toEqual([awemeId(3)])
    expect(ids(store.list({ ...page, text: '生活方式' }).works)).toEqual([awemeId(3)])
    expect(store.list({ ...page, text: '手冲' }).works[0]?.summary).toBeUndefined()
  })

  it('finds parts of Latin words and applies filters and pages to matches', () => {
    expect(ids(store.list({ ...page, text: 'routine' }).works)).toEqual([awemeId(3)])
    expect(ids(store.list({ ...page, text: 'outin' }).works)).toEqual([awemeId(3)])
    expect(ids(store.list({ ...page, text: 'alice' }).works)).toEqual([awemeId(3)])
    expect(store.list({ ...page, text: 'routine', status: 'queued' })).toEqual({ status: 'listed', total: 0, works: [] })
    expect(store.list({ ...page, text: '咖啡博主' }).total).toBe(2)
    expect(store.list({ limit: 1, offset: 1, text: '咖啡博主' }).works).toHaveLength(1)
  })

  it('matches nothing for a query without words', () => {
    expect(store.list({ ...page, text: '!!!' })).toEqual({ status: 'listed', total: 0, works: [] })
  })
})

describe('queue', () => {
  beforeEach(() => {
    for (const n of [1, 2, 3]) store.upsertWork(bareWork(awemeId(n), { desc: `作品${String(n)}` }), { source: 'link' }, n)
  })

  it('runs higher priority first, then the earliest, and moves a queued job ahead', () => {
    expect(store.nextJob(0)).toBeUndefined()
    expect(store.nextRunAt()).toBeUndefined()
    store.enqueue(awemeId(1), 0, 10)
    store.enqueue(awemeId(2), 0, 20)
    store.enqueue(awemeId(3), 0, 30)
    expect(store.nextJob(5)).toBeUndefined()
    expect(store.nextRunAt()).toBe(10)
    expect(store.nextJob(25)).toEqual({ awemeId: awemeId(1), attempts: 0 })
    store.enqueue(awemeId(2), 10, 40)
    expect(store.nextJob(25)).toEqual({ awemeId: awemeId(2), attempts: 0 })
    store.enqueue(awemeId(3), 0, 5)
    expect(store.nextRunAt()).toBe(5)
    expect(store.jobs().map(job => job.awemeId)).toEqual([awemeId(2), awemeId(3), awemeId(1)])
  })

  it('puts a failed job back with its attempts and error, and takes it off', () => {
    store.enqueue(awemeId(1), 0, 10)
    store.retryLater(awemeId(1), 1, 500, 'timeout')
    expect(store.nextJob(100)).toBeUndefined()
    expect(store.nextJob(500)).toEqual({ awemeId: awemeId(1), attempts: 1 })
    expect(store.jobs()).toEqual([{ awemeId: awemeId(1), title: '作品1', status: 'queued', attempts: 1, runAt: 500, error: 'timeout' }])
    store.dequeue(awemeId(1))
    expect(store.jobs()).toEqual([])
  })

  it('requeues interrupted jobs and fails interrupted works that left the queue', () => {
    store.enqueue(awemeId(1), 0, 1)
    store.setStatus(awemeId(1), 'transcribing', undefined, 1)
    store.setStatus(awemeId(2), 'downloading', undefined, 1)
    store.setStatus(awemeId(3), 'analyzing', 'earlier', 1)
    store.requeueInterrupted(9)
    expect(store.detail(awemeId(1))).toMatchObject({ status: 'queued', updatedAt: 9 })
    expect(store.detail(awemeId(2))).toMatchObject({ status: 'failed', error: 'interrupted' })
    expect(store.detail(awemeId(3))).toMatchObject({ status: 'failed', error: 'earlier' })
  })
})

describe('creators', () => {
  const base = { url: 'https://www.douyin.com/user/a', intervalHours: 6, maxPerCheck: 5, enabled: true }

  it('adds a creator once per sec_uid, due at once, and counts their works', () => {
    expect(store.addCreator({ ...base, id: 'c1', secUid: SEC_UID }, 100)).toEqual({
      id: 'c1', url: base.url, secUid: SEC_UID, intervalHours: 6, maxPerCheck: 5, enabled: true, state: 'ok', nextCheckAt: 100, works: 0,
    })
    expect(store.addCreator({ ...base, id: 'c2', secUid: SEC_UID }, 100)).toBe('exists')
    store.upsertWork(bareWork(awemeId(1)), { source: 'monitor', creatorId: 'c1' }, 1)
    expect(store.creator('c1')?.works).toBe(1)
    expect(store.creator('c9')).toBeUndefined()
  })

  it('orders creators by nickname, else by page', () => {
    store.addCreator({ ...base, id: 'c1', secUid: 's1', url: 'https://www.douyin.com/user/zzz' }, 1)
    store.addCreator({ ...base, id: 'c2', secUid: 's2', url: 'https://www.douyin.com/user/aaa' }, 1)
    store.addCreator({ ...base, id: 'c3', secUid: 's3', url: 'https://www.douyin.com/user/mmm' }, 1)
    store.setProfile('c1', { nickname: 'b-name', avatar: 'https://p3.douyinpic.com/a.jpeg' })
    store.setProfile('c1', {})
    expect(store.creators().map(creator => creator.id)).toEqual(['c1', 'c2', 'c3'])
    expect(store.creator('c1')).toMatchObject({ nickname: 'b-name', avatar: 'https://p3.douyinpic.com/a.jpeg' })
  })

  it('changes the settings a patch names', () => {
    store.addCreator({ ...base, id: 'c1', secUid: 's1' }, 1)
    expect(store.updateCreator('c1', {})).toMatchObject({ intervalHours: 6, maxPerCheck: 5, enabled: true })
    expect(store.updateCreator('c1', { intervalHours: 12, maxPerCheck: 2, enabled: false })).toMatchObject({ intervalHours: 12, maxPerCheck: 2, enabled: false })
    expect(store.updateCreator('c1', { enabled: true })?.enabled).toBe(true)
    expect(store.updateCreator('c9', { enabled: true })).toBeUndefined()
    expect(store.addCreator({ ...base, id: 'c2', secUid: 's2', enabled: false }, 1)).toMatchObject({ enabled: false })
  })

  it('records checks, moves the next one, and removes a creator without their works', () => {
    store.addCreator({ ...base, id: 'c1', secUid: 's1' }, 1)
    store.upsertWork(bareWork(awemeId(1)), { source: 'monitor', creatorId: 'c1' }, 1)
    store.checked('c1', { state: 'ok', nextCheckAt: 500, foundNew: true }, 100)
    expect(store.creator('c1')).toMatchObject({ state: 'ok', lastCheckAt: 100, nextCheckAt: 500, lastNewAt: 100 })
    store.checked('c1', { state: 'verify-required', message: '验证', nextCheckAt: 900, foundNew: false }, 200)
    expect(store.creator('c1')).toMatchObject({ state: 'verify-required', message: '验证', lastCheckAt: 200, nextCheckAt: 900, lastNewAt: 100 })
    store.scheduleCreator('c1', 300)
    expect(store.creator('c1')?.nextCheckAt).toBe(300)
    expect(store.removeCreator('c1')).toBe(true)
    expect(store.removeCreator('c1')).toBe(false)
    expect(store.detail(awemeId(1))?.creatorId).toBe('c1')
  })

  it('keeps the latest thousand monitor runs', () => {
    for (let n = 0; n < 1_002; n++) store.logRun({ creatorId: 'c1', startedAt: n, ms: 1, result: 'works', found: 1, queued: n % 2, ...n === 0 ? { message: 'first' } : {} })
    expect(database().prepare('SELECT COUNT(*) AS n, MIN(started_at) AS first FROM monitor_runs').get()).toEqual({ n: 1_000, first: 2 })
  })
})

describe('damaged rows', () => {
  it('reads malformed JSON, unknown states and non-text values as absent', () => {
    const id = awemeId(1)
    store.upsertWork(fullWork(id), { source: 'link' }, 1)
    store.setTranscript(id, [{ startMs: 0, endMs: 1, text: '一句' }], 1)
    store.addAnalysis(id, analysis('摘要'), 1)
    store.addCreator({ id: 'c1', url: 'u', secUid: 's1', intervalHours: 6, maxPerCheck: 5, enabled: true }, 1)
    const db = database()
    db.prepare("UPDATE works SET hashtags = '{', stats = '[', segments_json = 'x', media_json = 'y', status = 'paused', kind = 'live', title = X'00' WHERE aweme_id = ?").run(id)
    db.prepare("UPDATE analyses SET json = 'z'").run()
    db.prepare("UPDATE creators SET state = 'gone', interval_hours = X'00', max_per_check = X'00'").run()
    expect(store.detail(id)).toMatchObject({ kind: 'video', title: '', hashtags: [], stats: {}, segments: [], status: 'failed' })
    expect(store.detail(id)?.analysis).toBeUndefined()
    expect(store.media(id)).toBeUndefined()
    expect(store.creator('c1')).toMatchObject({ state: 'error', intervalHours: 6, maxPerCheck: 5 })
  })
})

describe('canonicalUrl', () => {
  it('links a video and an image post to their pages', () => {
    expect(canonicalUrl('1', 'video')).toBe('https://www.douyin.com/video/1')
    expect(canonicalUrl('1', 'images')).toBe('https://www.douyin.com/note/1')
  })
})
