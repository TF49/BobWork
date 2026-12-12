/**
 * Creator monitoring in the Douyin service: when checks run, what each kind of creator page leads to, sign-in and
 * verification handling, and how the built-in browser coming and going affects the schedule.
 */
import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import type { SiteCapture } from '@deepseek-ai/dsh-site-browser'
import type { DouyinCreator, DouyinWorkRow } from '../src/types.ts'
import { HANG, loggedRuns, setup, tamper, until } from './fixtures/harness.ts'
import type { Harness } from './fixtures/harness.ts'
import { captured, sessionCookie } from './fixtures/site-browser.ts'
import { aweme, awemeId, CREATOR_URL, fullWork, OTHER_SEC_UID, SEC_UID, videoUrl } from './fixtures/works.ts'

const HOUR = 3_600_000
const OTHER_URL = `https://www.douyin.com/user/${OTHER_SEC_UID}`
const idOf = (secUid: string): string => createHash('sha256').update(secUid).digest('hex').slice(0, 16)
const MONITORED = { id: idOf(SEC_UID), url: CREATOR_URL, secUid: SEC_UID, intervalHours: 6, maxPerCheck: 5, enabled: true }

async function creator(h: Harness, id = idOf(SEC_UID)): Promise<DouyinCreator> {
  const found = h.ctx.bobDouyin['library']().creator(id)
  if (found === undefined) throw new Error(`no creator ${id}`)
  return found
}

async function add(h: Harness, url = CREATOR_URL, intervalHours = 6, maxPerCheck = 5): Promise<DouyinCreator> {
  const added = await h.ctx.bobDouyin.addCreator(url, intervalHours, maxPerCheck)
  if (!('secUid' in added)) throw new Error(`not added: ${JSON.stringify(added)}`)
  return added
}

function signIn(h: Harness): void {
  h.browser.cookieList = [sessionCookie()]
}

describe('checks', () => {
  it('checks a new creator at once and queues their newest unknown works', async () => {
    const known = awemeId(4)
    const h = await setup({ prepare: (store) => { store.upsertWork(fullWork(known), { source: 'link' }, 1_000) } })
    signIn(h)
    h.model.fallback = HANG
    for (const n of [1, 2, 3]) h.douyin.media.set(videoUrl(awemeId(n)), new Uint8Array(4))
    const list = [[awemeId(1), 100], [awemeId(3), 300], [awemeId(2), 200], [known, 400]] as const
    h.browser.pages.set(CREATOR_URL, captured([{ aweme_list: list.map(([id, createTime]) => aweme(id, { createTime })) }]))
    const started = Date.now()
    const added = await add(h, CREATOR_URL, 6, 2)
    expect(added).toMatchObject({ id: idOf(SEC_UID), url: CREATOR_URL, secUid: SEC_UID, intervalHours: 6, maxPerCheck: 2, enabled: true })
    await until(() => loggedRuns(h.root).length === 1)
    expect(loggedRuns(h.root)).toEqual([{ creatorId: idOf(SEC_UID), result: 'works', found: 4, queued: 2, message: null }])
    expect(h.browser.captures[0]).toMatchObject({ profile: 'douyin', url: CREATOR_URL, patterns: ['/aweme/v1/web/aweme/post/'], scrolls: 1, maxResponses: 4 })
    const checked = await creator(h)
    expect(checked).toMatchObject({ state: 'ok', nickname: '咖啡博主', avatar: 'https://p3.douyinpic.com/avatar.jpeg', works: 2 })
    expect(checked.lastNewAt).toBeGreaterThanOrEqual(started)
    expect(checked.nextCheckAt).toBe((checked.lastCheckAt ?? 0) + 6 * HOUR)
    const page = h.ctx.bobDouyin['library']().list({ limit: 10, offset: 0, creatorId: idOf(SEC_UID) })
    expect(page.works.map((work: DouyinWorkRow) => work.awemeId).sort()).toEqual([awemeId(2), awemeId(3)])
    expect(page.works.every((work: DouyinWorkRow) => work.source === 'monitor')).toBe(true)
    await until(() => h.model.requests.length === 1)
  })

  it('records a check that found only known works without new finds', async () => {
    const h = await setup({ prepare: (store) => { store.upsertWork(fullWork(awemeId(5)), { source: 'link' }, 1_000) } })
    signIn(h)
    h.browser.pages.set(CREATOR_URL, captured([{ aweme_list: [aweme(awemeId(5))] }]))
    await add(h)
    await until(() => loggedRuns(h.root).length === 1)
    expect(loggedRuns(h.root)[0]).toMatchObject({ result: 'works', found: 1, queued: 0 })
    expect((await creator(h)).lastNewAt).toBeUndefined()
  })

  it('reads work ids from the page when it shows no work list', async () => {
    const h = await setup()
    signIn(h)
    h.douyin.details.set(awemeId(10), {})
    h.douyin.media.set(videoUrl(awemeId(10)), new Uint8Array(4))
    h.browser.pages.set(CREATOR_URL, captured([], `<a href="/video/${awemeId(10)}">一</a><a href="/video/${awemeId(11)}">二</a>`))
    await add(h)
    await until(() => loggedRuns(h.root).length === 1)
    const [run] = loggedRuns(h.root)
    expect(run).toMatchObject({ result: 'ids', found: 2, queued: 1 })
    expect(run?.message).toMatch(/^解析失败（unavailable）：/u)
    expect(await creator(h)).toMatchObject({ state: 'ok', message: run?.message, works: 1 })
    await until(async () => {
      const work = await h.ctx.bobDouyin.work(awemeId(10))
      return 'canonicalUrl' in work && work.status === 'done'
    })
  })

  it('records ids that are all known without a message', async () => {
    const h = await setup({ prepare: (store) => { store.upsertWork(fullWork(awemeId(12)), { source: 'link' }, 1_000) } })
    signIn(h)
    h.browser.pages.set(CREATOR_URL, captured([], `<a href="/video/${awemeId(12)}">一</a>`))
    await add(h)
    await until(() => loggedRuns(h.root).length === 1)
    expect(loggedRuns(h.root)).toEqual([{ creatorId: idOf(SEC_UID), result: 'ids', found: 1, queued: 0, message: null }])
  })

  it('records a page without works', async () => {
    const h = await setup()
    signIn(h)
    await add(h)
    await until(() => loggedRuns(h.root).length === 1)
    expect(loggedRuns(h.root)[0]).toMatchObject({ result: 'empty', found: 0, queued: 0, message: '主页没有读到作品' })
    expect(await creator(h)).toMatchObject({ state: 'ok', message: '主页没有读到作品' })
  })

  it('records a check that failed', async () => {
    const h = await setup()
    signIn(h)
    h.browser.pages.set(CREATOR_URL, new Error('the window closed'))
    await add(h)
    await until(() => loggedRuns(h.root).length === 1)
    expect(loggedRuns(h.root)[0]).toMatchObject({ result: 'error', message: 'the window closed' })
    const checked = await creator(h)
    expect(checked).toMatchObject({ state: 'error', message: 'the window closed' })
    expect(checked.nextCheckAt).toBe((checked.lastCheckAt ?? 0) + 6 * HOUR)
  })
})

describe('sign-in and verification', () => {
  it('waits for sign-in, tells the user once, and checks again once signed in', async () => {
    const h = await setup()
    await add(h)
    await add(h, OTHER_URL)
    await until(() => loggedRuns(h.root).length === 2)
    expect(loggedRuns(h.root).map(run => run.result)).toEqual(['login-required', 'login-required'])
    expect(await creator(h)).toMatchObject({ state: 'login-required', message: '抖音未登录' })
    await until(() => h.notes.length === 1)
    expect(h.notes).toEqual([{ title: '抖音内容监控需要登录', body: '请在 Bob Work 的抖音监控页点「登录抖音」，扫码登录后会继续检查。' }])
    h.browser.onShow = () => { signIn(h) }
    expect(await h.ctx.bobDouyin.openDouyin()).toMatchObject({ status: 'signed-in', expiresAt: expect.any(Number) as number })
    await until(() => loggedRuns(h.root).length === 4)
    expect(loggedRuns(h.root).slice(2).map(run => run.result)).toEqual(['empty', 'empty'])
    expect(await h.ctx.bobDouyin.signOut()).toEqual({ status: 'signed-out' })
    await h.ctx.bobDouyin.checkNow(idOf(SEC_UID))
    await until(() => loggedRuns(h.root).length === 5)
    await until(() => h.notes.length === 2)
  })

  it('keeps waiting when the user closes the window without signing in', async () => {
    const h = await setup()
    await add(h)
    await until(() => loggedRuns(h.root).length === 1)
    expect(await h.ctx.bobDouyin.openDouyin()).toEqual({ status: 'signed-out' })
    expect(await creator(h)).toMatchObject({ state: 'login-required' })
    expect(loggedRuns(h.root)).toHaveLength(1)
  })

  it('pauses a creator after Douyin asked for a verification', async () => {
    const h = await setup({ config: { verifyCooldownMs: 2 * HOUR } })
    signIn(h)
    h.browser.pages.set('*', captured([], '<div class="captcha">安全验证</div>'))
    await add(h)
    await until(() => loggedRuns(h.root).length === 1)
    const paused = await creator(h)
    expect(paused).toMatchObject({ state: 'verify-required', message: '抖音要求安全验证' })
    expect(paused.nextCheckAt).toBe((paused.lastCheckAt ?? 0) + 2 * HOUR)
    await until(() => h.notes.length === 1)
    expect(h.notes[0]).toEqual({ title: '抖音要求安全验证', body: `检查 ${CREATOR_URL} 时抖音要求验证，请在抖音监控页打开窗口处理。` })
    h.ctx.bobDouyin['library']().setProfile(paused.id, { nickname: '咖啡博主' })
    await h.ctx.bobDouyin.checkNow(paused.id)
    await until(() => h.notes.length === 2)
    expect(h.notes[1]?.body).toBe('检查 咖啡博主 时抖音要求验证，请在抖音监控页打开窗口处理。')
  })
})

describe('schedule', () => {
  it('leaves the minimum gap between two checks', async () => {
    const h = await setup({ config: { minCheckGapMs: 300 } })
    signIn(h)
    const times: number[] = []
    h.browser.pages.set('*', async () => {
      times.push(Date.now())
      return captured([])
    })
    await add(h)
    await add(h, OTHER_URL)
    await until(() => times.length === 2)
    expect((times[1] ?? 0) - (times[0] ?? 0)).toBeGreaterThanOrEqual(290)
  })

  it('does not check a paused creator until it is resumed', async () => {
    const h = await setup({
      prepare: (store) => {
        store.addCreator({ ...MONITORED, enabled: false }, Date.now())
      },
    })
    signIn(h)
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(h.browser.captures).toEqual([])
    await h.ctx.bobDouyin.updateCreator(idOf(SEC_UID), { enabled: true })
    await until(() => loggedRuns(h.root).length === 1)
  })

  it('waits for the built-in browser and checks once it is there', async () => {
    const h = await setup({
      browser: false,
      prepare: (store) => {
        store.addCreator(MONITORED, Date.now())
      },
    })
    signIn(h)
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(loggedRuns(h.root)).toEqual([])
    await h.provideBrowser()
    await until(() => loggedRuns(h.root).length === 1)
  })

  it('skips a due check while the built-in browser is away', async () => {
    const h = await setup({
      prepare: (store) => {
        store.addCreator(MONITORED, Date.now() + 200)
      },
    })
    signIn(h)
    await h.withdrawBrowser()
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(loggedRuns(h.root)).toEqual([])
    expect((await creator(h)).lastCheckAt).toBeUndefined()
    await h.provideBrowser()
    await until(() => loggedRuns(h.root).length === 1)
  })

  it('checks a creator without a recorded next check at once', async () => {
    const h = await setup({
      prepare: (store, root) => {
        store.addCreator(MONITORED, Date.now() + HOUR)
        tamper(root, 'UPDATE creators SET next_check_at = NULL')
      },
    })
    signIn(h)
    await until(() => loggedRuns(h.root).length === 1)
  })

  it('waits again when the clock was set back before a check', async () => {
    const h = await setup({
      browser: false,
      prepare: (store) => {
        store.addCreator(MONITORED, Date.now() + 100)
      },
    })
    signIn(h)
    await h.provideBrowser()
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(Date.now() - HOUR)
      await new Promise(resolve => setTimeout(resolve, 250))
      expect(h.browser.captures).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('schedules a creator added during a check after that check', async () => {
    const h = await setup()
    signIn(h)
    const release = Promise.withResolvers<SiteCapture>()
    h.browser.pages.set(CREATOR_URL, async () => await release.promise)
    await add(h)
    await until(() => h.browser.captures.length === 1)
    await add(h, OTHER_URL)
    release.resolve(captured([]))
    await until(() => loggedRuns(h.root).length === 2)
    expect(loggedRuns(h.root).map(run => run.creatorId)).toEqual([idOf(SEC_UID), idOf(OTHER_SEC_UID)])
  })

  it('stops a check when the service is disposed', async () => {
    const h = await setup()
    signIn(h)
    h.browser.pages.set('*', async (_request, signal) => await new Promise<never>((_resolve, reject) => {
      signal?.addEventListener('abort', () => { reject(new Error('the window closed')) }, { once: true })
    }))
    await add(h)
    await until(() => h.browser.captures.length === 1)
    await h.fiber().dispose()
    expect(loggedRuns(h.root)).toEqual([])
  })

  it('stops resolving found ids when the service is disposed', async () => {
    const h = await setup()
    signIn(h)
    h.browser.pages.set(CREATOR_URL, captured([], `<a href="/video/${awemeId(20)}">一</a>`))
    const resolving = h.douyin.hold(`aweme_id=${awemeId(20)}`)
    await add(h)
    await resolving
    await h.fiber().dispose()
    expect(loggedRuns(h.root)).toEqual([])
  })
})
