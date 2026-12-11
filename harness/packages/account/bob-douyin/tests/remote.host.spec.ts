/** The Douyin service's Remote methods: the owner-only rule, input checks, the overview stream, and each operation. */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { DouyinOverview } from '../src/types.ts'
import { asGuest, setup, until } from './fixtures/harness.ts'
import type { Harness, HarnessOptions } from './fixtures/harness.ts'
import { sessionCookie } from './fixtures/site-browser.ts'
import { analysis, awemeId, CREATOR_URL, fullWork, SEC_UID } from './fixtures/works.ts'

const CREATOR_ID = createHash('sha256').update(SEC_UID).digest('hex').slice(0, 16)
const signal = (): AbortSignal => new AbortController().signal
/** The stand-in converters and file manager command are POSIX shell scripts. */
const WINDOWS = process.platform === 'win32'

describe('callers', () => {
  it.each<[string, (ctx: Context) => Promise<unknown>]>([
    ['follow', async ctx => await ctx.bobDouyin.follow(signal())[Symbol.asyncIterator]().next()],
    ['works', async ctx => await ctx.bobDouyin.works({ limit: 10, offset: 0 })],
    ['work', async ctx => await ctx.bobDouyin.work(awemeId(1))],
    ['analyze', async ctx => await ctx.bobDouyin.analyze(awemeId(1), signal())],
    ['retry', async ctx => await ctx.bobDouyin.retry(awemeId(1), true)],
    ['cancel', async ctx => await ctx.bobDouyin.cancel(awemeId(1))],
    ['removeWork', async ctx => await ctx.bobDouyin.removeWork(awemeId(1))],
    ['markdown', async ctx => await ctx.bobDouyin.markdown(awemeId(1))],
    ['reveal', async ctx => await ctx.bobDouyin.reveal(awemeId(1))],
    ['addCreator', async ctx => await ctx.bobDouyin.addCreator(CREATOR_URL, 6, 5)],
    ['updateCreator', async ctx => await ctx.bobDouyin.updateCreator(CREATOR_ID, { enabled: false })],
    ['removeCreator', async ctx => await ctx.bobDouyin.removeCreator(CREATOR_ID)],
    ['checkNow', async ctx => await ctx.bobDouyin.checkNow(CREATOR_ID)],
    ['openDouyin', async ctx => await ctx.bobDouyin.openDouyin()],
    ['signOut', async ctx => await ctx.bobDouyin.signOut()],
  ])('refuses %s to a caller who is not the owner', async (_name, call) => {
    const h = await setup()
    await expect(call(asGuest(h.ctx))).rejects.toMatchObject({ code: 'bobDouyin/owner-only' })
    expect(h.browser.shown).toEqual([])
    expect(h.browser.cleared).toEqual([])
  })

  it.each<[string, (ctx: Context) => Promise<unknown>]>([
    ['a malformed work id', async ctx => await ctx.bobDouyin.work('abc')],
    ['a work id in a query', async ctx => await ctx.bobDouyin.markdown(`${awemeId(1)}?x`)],
    ['a malformed creator id', async ctx => await ctx.bobDouyin.removeCreator('XYZ')],
    ['a share text that is not text', async ctx => await ctx.bobDouyin.analyze(42 as never, signal())],
    ['a share text that is too long', async ctx => await ctx.bobDouyin.analyze('x'.repeat(5_001), signal())],
    ['a creator page that is not text', async ctx => await ctx.bobDouyin.addCreator(7 as never, 6, 5)],
    ['a creator page that is too long', async ctx => await ctx.bobDouyin.addCreator('x'.repeat(2_001), 6, 5)],
    ['an interval that is not offered', async ctx => await ctx.bobDouyin.addCreator(CREATOR_URL, 5, 5)],
    ['a fractional work count', async ctx => await ctx.bobDouyin.addCreator(CREATOR_URL, 6, 1.5)],
    ['a work count below one', async ctx => await ctx.bobDouyin.addCreator(CREATOR_URL, 6, 0)],
    ['a work count above the limit', async ctx => await ctx.bobDouyin.addCreator(CREATOR_URL, 6, 31)],
    ['a query without a limit', async ctx => await ctx.bobDouyin.works({ offset: 0 } as never)],
    ['a query with an unknown status', async ctx => await ctx.bobDouyin.works({ limit: 10, offset: 0, status: 'paused' as never })],
    ['a creator interval that is not offered', async ctx => await ctx.bobDouyin.updateCreator(CREATOR_ID, { intervalHours: 5 })],
    ['a creator work count above the limit', async ctx => await ctx.bobDouyin.updateCreator(CREATOR_ID, { maxPerCheck: 31 })],
  ])('refuses %s', async (_name, call) => {
    const h = await setup()
    const failure = await call(h.ctx).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(RemoteError)
    expect(failure).toMatchObject({ code: 'bobDouyin/invalid' })
  })
})

describe('follow', () => {
  async function next(stream: AsyncIterator<DouyinOverview>): Promise<DouyinOverview | undefined> {
    const step = await stream.next()
    return step.done === true ? undefined : step.value
  }

  it('sends the overview, then the overview after each change', async () => {
    const h = await setup({
      prepare: (store) => {
        store.upsertWork(fullWork(awemeId(1)), { source: 'link' }, 1_000)
        store.setVideo(awemeId(1), { path: '/library/video.mp4', bytes: 2_048 }, 1_000)
      },
      config: { maxMediaBytes: 200 * 1024 * 1024 },
    })
    const controller = new AbortController()
    const stream = h.ctx.bobDouyin.follow(controller.signal)[Symbol.asyncIterator]()
    const first = await next(stream)
    expect(first).toEqual({
      revision: 0, login: { status: 'signed-out' }, creators: [], jobs: [], media: { bytes: 2_048, maxBytes: 200 * 1024 * 1024 },
      choices: { intervals: [1, 3, 6, 12, 24], defaultIntervalHours: 6, defaultMaxPerCheck: 5, maxPerCheckLimit: 30, reveal: false },
    })
    const second = next(stream)
    h.browser.cookieList = [sessionCookie(null)]
    await h.ctx.bobDouyin.signOut()
    expect(await second).toMatchObject({ revision: 1, login: { status: 'signed-out' } })
    h.browser.cookieList = [sessionCookie(null)]
    const third = next(stream)
    await h.ctx.bobDouyin.addCreator(CREATOR_URL, 6, 5)
    expect(await third).toMatchObject({ login: { status: 'signed-in' }, creators: [{ id: CREATOR_ID }] })
    const ending = next(stream)
    controller.abort()
    expect(await ending).toBeUndefined()
    expect(h.ctx.bobDouyin['watchers'].size).toBe(0)
  })

  it('ends when the caller leaves while the overview is read', async () => {
    const h = await setup()
    const controller = new AbortController()
    const stream = h.ctx.bobDouyin.follow(controller.signal)[Symbol.asyncIterator]()
    const first = next(stream)
    controller.abort()
    expect(await first).toBeUndefined()
    expect(h.ctx.bobDouyin['watchers'].size).toBe(0)
  })

  it('ends when the service is disposed', async () => {
    const h = await setup()
    const service = h.ctx.bobDouyin
    const stream = service.follow(signal())[Symbol.asyncIterator]()
    await next(stream)
    const waiting = next(stream)
    await h.fiber().dispose()
    expect(await waiting).toBeUndefined()
    expect(service['watchers'].size).toBe(0)
  })

  it('ends when the service is disposed while the overview is read', async () => {
    const h = await setup()
    const service = h.ctx.bobDouyin
    const stream = service.follow(signal())[Symbol.asyncIterator]()
    const reading = next(stream)
    const disposed = h.fiber().dispose()
    expect(await reading).toBeUndefined()
    await disposed
  })
})

describe('library', () => {
  async function library(): Promise<Harness> {
    return await setup({
      prepare: (store) => {
        store.upsertWork(fullWork(awemeId(1), { desc: '手冲咖啡入门' }), { source: 'monitor', creatorId: CREATOR_ID }, 1_000)
        store.setTranscript(awemeId(1), [
          { startMs: 0, endMs: 1_000, text: '先说水温' }, { startMs: 1_000, endMs: 2_000, text: '' }, { startMs: 2_000, endMs: 3_000, text: '再说研磨' },
        ], 1_000)
        store.addAnalysis(awemeId(1), analysis('手冲的两个要点'), 1)
        store.setStatus(awemeId(1), 'done', undefined, 1_000)
        store.upsertWork(fullWork(awemeId(2), { desc: '拿铁拉花' }), { source: 'link' }, 2_000)
        store.setStatus(awemeId(2), 'failed', 'the model is busy', 2_000)
      },
    })
  }

  it('lists works by text, creator and status', async () => {
    const h = await library()
    expect((await h.ctx.bobDouyin.works({ limit: 10, offset: 0 })).works.map(work => work.awemeId)).toEqual([awemeId(2), awemeId(1)])
    expect((await h.ctx.bobDouyin.works({ text: '研磨', limit: 10, offset: 0 })).works.map(work => work.awemeId)).toEqual([awemeId(1)])
    const mine = await h.ctx.bobDouyin.works({ creatorId: CREATOR_ID, limit: 10, offset: 0 })
    expect(mine.works.map(work => work.awemeId)).toEqual([awemeId(1)])
    expect(await h.ctx.bobDouyin.works({ status: 'failed', limit: 10, offset: 0 })).toMatchObject({ total: 1, works: [{ awemeId: awemeId(2), error: 'the model is busy' }] })
  })

  it('reads a work and its Markdown', async () => {
    const h = await library()
    expect(await h.ctx.bobDouyin.work(awemeId(1))).toMatchObject({ awemeId: awemeId(1), transcript: '先说水温\n再说研磨', summary: '手冲的两个要点' })
    expect(await h.ctx.bobDouyin.work(awemeId(3))).toEqual({ status: 'not-found' })
    const done = await h.ctx.bobDouyin.markdown(awemeId(1))
    expect(done).toMatchObject({ status: 'markdown' })
    expect('text' in done && done.text).toMatch(/^# 手冲咖啡入门\n[\s\S]*手冲的两个要点[\s\S]*\n\n## 语音文案\n先说水温\n再说研磨\n$/u)
    expect(await h.ctx.bobDouyin.markdown(awemeId(2))).toEqual({
      status: 'markdown', text: `# 拿铁拉花\n\nhttps://www.douyin.com/video/${awemeId(2)}\n\n## 语音文案\n（没有语音）\n`,
    })
    expect(await h.ctx.bobDouyin.markdown(awemeId(3))).toEqual({ status: 'not-found' })
  })

  it.skipIf(WINDOWS)('shows a kept video in the file manager', async () => {
    const id = awemeId(1)
    const h = await setup({
      programs: { revealCommand: 'writeFileSync(process.argv[1] + \'.args\', JSON.stringify(args))' },
      prepare: async (store, root) => {
        await mkdir(join(root, 'media', id), { recursive: true })
        await writeFile(join(root, 'media', id, 'video.mp4'), 'video')
        for (const n of [1, 2, 3]) store.upsertWork(fullWork(awemeId(n)), { source: 'link' }, 1_000)
        store.setVideo(id, { path: join(root, 'media', id, 'video.mp4'), bytes: 5 }, 1_000)
        store.setVideo(awemeId(2), { path: join(root, 'media', 'gone.mp4'), bytes: 5 }, 1_000)
      },
    })
    expect(await h.ctx.bobDouyin.reveal(id)).toEqual({ status: 'shown' })
    const args = join(h.base, 'revealCommand.mjs.args')
    await until(() => existsSync(args))
    expect(JSON.parse(await readFile(args, 'utf8'))).toEqual(['-R', join(h.root, 'media', id, 'video.mp4')])
    expect(await h.ctx.bobDouyin.reveal(awemeId(2))).toEqual({ status: 'not-found' })
    expect(await h.ctx.bobDouyin.reveal(awemeId(3))).toEqual({ status: 'not-found' })
    expect(await h.ctx.bobDouyin.reveal(awemeId(4))).toEqual({ status: 'not-found' })
  })

  it('shows nothing where the platform has no file manager command, and logs a command that does not start', async () => {
    const id = awemeId(1)
    const prepare: HarnessOptions['prepare'] = async (store, root) => {
      await mkdir(join(root, 'media', id), { recursive: true })
      await writeFile(join(root, 'media', id, 'video.mp4'), 'video')
      store.upsertWork(fullWork(id), { source: 'link' }, 1_000)
      store.setVideo(id, { path: join(root, 'media', id, 'video.mp4'), bytes: 5 }, 1_000)
    }
    const none = await setup({ prepare })
    expect(await none.ctx.bobDouyin.reveal(id)).toEqual({ status: 'unavailable' })
    const broken = await setup({ prepare, config: { revealCommand: '/nonexistent/open' } })
    const warn = vi.spyOn(broken.ctx.bobDouyin['ctx'].logger, 'warn')
    expect(await broken.ctx.bobDouyin.reveal(id)).toEqual({ status: 'shown' })
    await until(() => warn.mock.calls.length === 1)
    expect(warn.mock.calls[0]?.slice(0, 2)).toEqual(['bob-douyin: %s did not start: %s', '/nonexistent/open'])
  })
})

describe('creators', () => {
  it('adds a creator from their page or a share link of it', async () => {
    const h = await setup()
    expect(await h.ctx.bobDouyin.addCreator(`主页 ${CREATOR_URL}?from=share`, 12, 3)).toMatchObject({
      id: CREATOR_ID, url: CREATOR_URL, secUid: SEC_UID, intervalHours: 12, maxPerCheck: 3, enabled: true, state: 'ok', works: 0,
    })
    expect(await h.ctx.bobDouyin.addCreator(CREATOR_URL, 6, 5)).toEqual({ status: 'exists' })
    const other = 'MS4wLjABAAAAcreator0003'
    h.douyin.redirects.set('https://v.douyin.com/User1/', `https://www.iesdouyin.com/share/user/${other}?u=1`)
    expect(await h.ctx.bobDouyin.addCreator('看看这个博主 https://v.douyin.com/User1/', 6, 5)).toMatchObject({ secUid: other, url: `https://www.douyin.com/user/${other}` })
  })

  it('refuses links that do not lead to a creator', async () => {
    const h = await setup()
    const invalid = { status: 'invalid', message: '不是抖音博主主页链接，主页链接形如 https://www.douyin.com/user/…' }
    expect(await h.ctx.bobDouyin.addCreator('随便一段话', 6, 5)).toEqual(invalid)
    expect(await h.ctx.bobDouyin.addCreator(awemeId(1), 6, 5)).toEqual(invalid)
    h.douyin.redirects.set('https://v.douyin.com/Work1/', `https://www.iesdouyin.com/share/video/${awemeId(1)}/`)
    expect(await h.ctx.bobDouyin.addCreator('https://v.douyin.com/Work1/', 6, 5)).toEqual(invalid)
    h.douyin.redirects.set('https://v.douyin.com/Away1/', 'https://example.com/user/MS4wLjABAAAAcreator0004')
    expect(await h.ctx.bobDouyin.addCreator('https://v.douyin.com/Away1/', 6, 5)).toEqual(invalid)
    const warn = vi.spyOn(h.ctx.bobDouyin['ctx'].logger, 'warn')
    h.douyin.broken.add('v.douyin.com/Down1')
    expect(await h.ctx.bobDouyin.addCreator('https://v.douyin.com/Down1/', 6, 5)).toEqual(invalid)
    expect(warn).toHaveBeenCalledWith('bob-douyin: a creator share link was not followed: %s', 'TypeError: fetch failed')
    expect(h.ctx.bobDouyin['library']().creators()).toEqual([])
  })

  it('needs the built-in browser to monitor a creator', async () => {
    const h = await setup({ browser: false })
    expect(await h.ctx.bobDouyin.addCreator(CREATOR_URL, 6, 5)).toEqual({ status: 'unavailable' })
  })

  it('changes, schedules and removes a creator', async () => {
    const h = await setup()
    await h.ctx.bobDouyin.addCreator(CREATOR_URL, 6, 5)
    const changed = { intervalHours: 24, maxPerCheck: 30, enabled: false }
    expect(await h.ctx.bobDouyin.updateCreator(CREATOR_ID, changed)).toMatchObject(changed)
    expect(await h.ctx.bobDouyin.updateCreator(CREATOR_ID, {})).toMatchObject({ intervalHours: 24, maxPerCheck: 30, enabled: false })
    const before = Date.now()
    expect(await h.ctx.bobDouyin.checkNow(CREATOR_ID)).toEqual({ status: 'scheduled' })
    expect(h.ctx.bobDouyin['library']().creator(CREATOR_ID)?.nextCheckAt).toBeGreaterThanOrEqual(before)
    expect(await h.ctx.bobDouyin.removeCreator(CREATOR_ID)).toEqual({ status: 'removed' })
    expect(await h.ctx.bobDouyin.updateCreator(CREATOR_ID, { enabled: true })).toEqual({ status: 'not-found' })
    expect(await h.ctx.bobDouyin.checkNow(CREATOR_ID)).toEqual({ status: 'not-found' })
    expect(await h.ctx.bobDouyin.removeCreator(CREATOR_ID)).toEqual({ status: 'not-found' })
  })
})

describe('Douyin sign-in', () => {
  it('opens Douyin and reports the sign-in', async () => {
    const h = await setup({
      prepare: (store) => {
        store.addCreator({ id: CREATOR_ID, url: CREATOR_URL, secUid: SEC_UID, intervalHours: 6, maxPerCheck: 5, enabled: false }, 5_000)
      },
    })
    h.browser.onShow = () => { h.browser.cookieList = [sessionCookie(null, 'sessionid_ss')] }
    expect(await h.ctx.bobDouyin.openDouyin()).toEqual({ status: 'signed-in' })
    h.browser.onShow = () => { h.browser.cookieList = [sessionCookie(3_600)] }
    const login = await h.ctx.bobDouyin.openDouyin()
    expect(login).toMatchObject({ status: 'signed-in', expiresAt: expect.any(Number) as number })
    expect(h.browser.shown).toHaveLength(2)
    expect(h.ctx.bobDouyin['library']().creator(CREATOR_ID)).toMatchObject({ state: 'ok', nextCheckAt: 5_000 })
  })

  it('signs the built-in browser out of Douyin', async () => {
    const h = await setup()
    h.browser.cookieList = [sessionCookie()]
    expect(await h.ctx.bobDouyin.signOut()).toEqual({ status: 'signed-out' })
    expect(h.browser.cleared).toEqual([{ profile: 'douyin' }])
  })

  it('reports that sign-in needs the built-in browser', async () => {
    const h = await setup({ browser: false })
    expect(await h.ctx.bobDouyin.openDouyin()).toEqual({ status: 'unavailable' })
    expect(await h.ctx.bobDouyin.signOut()).toEqual({ status: 'unavailable' })
    const stream = h.ctx.bobDouyin.follow(signal())[Symbol.asyncIterator]()
    expect((await stream.next()).value).toMatchObject({ login: { status: 'unavailable' } })
    await stream.return?.()
  })
})
