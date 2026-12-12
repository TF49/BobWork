/**
 * Fetching without analysis through `douyin_fetch`: one shared work, or the newest works of a creator's page read once,
 * queued like any other work, processed up to the transcript, and analyzed later only when asked to.
 */
import { describe, expect, it } from 'vitest'
import type { PreToolDecision } from '@deepseek-ai/dsh-tools'
import type { DouyinWorkDetail } from '../src/types.ts'
import { FETCH_TOOL, SEARCH_TOOL } from '../src/tools.ts'
import { writesWav } from './fixtures/converters.ts'
import { loggedRuns, runTool, setup, until } from './fixtures/harness.ts'
import type { Harness, HarnessOptions } from './fixtures/harness.ts'
import { captured, sessionCookie } from './fixtures/site-browser.ts'
import { ANSWER, aweme, awemeId, CREATOR_URL, fullWork, OTHER_SEC_UID, videoUrl } from './fixtures/works.ts'

/** The stand-in converters are POSIX shell scripts. */
const WINDOWS = process.platform === 'win32'
const signal = (): AbortSignal => new AbortController().signal

/** A harness whose converter writes a 12-second recording, signed in to Douyin. */
async function signedIn(options: HarnessOptions = {}): Promise<Harness> {
  const h = await setup({ programs: { afconvert: writesWav(12) }, ...options })
  h.browser.cookieList = [sessionCookie()]
  return h
}

function serve(h: Harness, id: string): void {
  h.douyin.details.set(id, {})
  h.douyin.media.set(videoUrl(id), new Uint8Array(1_024).fill(7))
}

async function detail(h: Harness, id: string): Promise<DouyinWorkDetail | undefined> {
  const work = await h.ctx.bobDouyin.work(id)
  return 'canonicalUrl' in work ? work : undefined
}

/** Read a creator's page through the service, as an approved `douyin_fetch` does. */
function fetchCreator(
  h: Harness, url: string, limit: number, abort = signal(),
): Promise<readonly DouyinWorkDetail[] | { readonly status: string }> {
  return h.ctx.bobDouyin['fetchCreator'](url, limit, abort)
}

describe('fetching a shared work', () => {
  it.skipIf(WINDOWS)('downloads and transcribes it without an analysis, and analyzes it once asked', async () => {
    const h = await signedIn()
    const id = awemeId(1)
    serve(h, id)
    const fetched = await runTool(h.ctx, FETCH_TOOL, { share: `复制打开抖音 https://www.douyin.com/video/${id} 看看` })
    expect(fetched.isError).toBe(false)
    expect(fetched.text).toContain('status: done')
    expect(fetched.text).toContain('<transcript>\n第1段\n第2段\n第3段\n</transcript>\n\nNo analysis yet.')
    expect(await detail(h, id)).toMatchObject({ status: 'done', source: 'link', transcript: '第1段\n第2段\n第3段' })
    expect((await detail(h, id))?.analysis).toBeUndefined()
    expect(h.model.requests).toEqual([])
    // A work fetched before is answered from the library.
    expect(await runTool(h.ctx, FETCH_TOOL, { share: id })).toMatchObject({ isError: false, text: expect.stringContaining('No analysis yet.') as string })
    const analyzed = await runTool(h.ctx, 'douyin_analyze', { share: id })
    expect(analyzed.text).toContain(ANSWER.summary)
    expect(h.model.requests).toHaveLength(1)
    expect(h.speech.calls).toHaveLength(3)
  })

  it.skipIf(WINDOWS)('analyzes a fetched work when the page asks to analyze it', async () => {
    const h = await signedIn()
    const id = awemeId(2)
    serve(h, id)
    await runTool(h.ctx, FETCH_TOOL, { share: id })
    expect(await h.ctx.bobDouyin.retry(id, true)).toEqual({ status: 'queued' })
    await until(async () => (await detail(h, id))?.analysis !== undefined)
    expect(await detail(h, id)).toMatchObject({ status: 'done', summary: ANSWER.summary })
  })

  it.skipIf(WINDOWS)('fetches a failed work again without analyzing it', async () => {
    const id = awemeId(3)
    const h = await signedIn({
      prepare: (store) => {
        store.upsertWork(fullWork(id), { source: 'link', analyze: false }, 1_000)
        store.setStatus(id, 'failed', '下载失败', 1_000)
      },
    })
    serve(h, id)
    expect(await runTool(h.ctx, FETCH_TOOL, { share: id })).toMatchObject({ isError: false, text: expect.stringContaining('status: done') as string })
    expect(h.model.requests).toEqual([])
  })
})

describe('fetching from a creator page', () => {
  it.skipIf(WINDOWS)('queues the newest works once, without monitoring the creator, and returns them transcribed', async () => {
    const [fresh, done, failed, older] = [awemeId(10), awemeId(11), awemeId(12), awemeId(13)]
    const h = await signedIn({
      prepare: (store) => {
        store.upsertWork(fullWork(done), { source: 'link' }, 1_000)
        store.setStatus(done, 'done', undefined, 1_000)
        store.upsertWork(fullWork(failed), { source: 'link', analyze: false }, 1_000)
        store.setStatus(failed, 'failed', '下载失败', 1_000)
      },
    })
    for (const id of [fresh, failed, older]) serve(h, id)
    const list = [[fresh, 400], [done, 300], [failed, 200], [older, 100]] as const
    h.browser.pages.set(CREATOR_URL, captured([{ aweme_list: list.map(([id, createTime]) => aweme(id, { createTime })) }]))
    const works = await fetchCreator(h, CREATOR_URL, 3)
    if ('status' in works) throw new Error(JSON.stringify(works))
    expect(works.map(work => [work.awemeId, work.status])).toEqual([[fresh, 'done'], [done, 'done'], [failed, 'done']])
    expect(works[0]).toMatchObject({ source: 'link', transcript: '第1段\n第2段\n第3段' })
    expect(works[0]?.creatorId).toBeUndefined()
    expect(await detail(h, older)).toBeUndefined()
    expect(h.model.requests).toEqual([])
    expect(h.ctx.bobDouyin['library']().creators()).toEqual([])
    expect(loggedRuns(h.root)).toEqual([])
    expect(h.browser.captures).toMatchObject([{ profile: 'douyin', url: CREATOR_URL, patterns: ['/aweme/v1/web/aweme/post/'] }])
  })

  it.skipIf(WINDOWS)('resolves the work ids a page shows without a work list, skipping those that do not resolve', async () => {
    const [known, fresh, broken] = [awemeId(20), awemeId(21), awemeId(22)]
    const h = await signedIn({ prepare: (store) => { store.upsertWork(fullWork(known), { source: 'link', analyze: false }, 1_000) } })
    for (const id of [known, fresh]) serve(h, id)
    h.browser.pages.set(CREATOR_URL, captured([], [known, fresh, broken].map(id => `<a href="/video/${id}">作品</a>`).join('')))
    const works = await fetchCreator(h, CREATOR_URL, 5)
    if ('status' in works) throw new Error(JSON.stringify(works))
    expect(works.map(work => [work.awemeId, work.status])).toEqual([[known, 'done'], [fresh, 'done']])
    expect(await detail(h, broken)).toBeUndefined()
  })

  it('stops when the caller gives up while the page\'s works are resolved', async () => {
    const h = await signedIn()
    const abort = new AbortController()
    h.douyin.details.set(awemeId(30), {})
    h.browser.pages.set(CREATOR_URL, async () => {
      abort.abort(new Error('the user stopped it'))
      return captured([], `<a href="/video/${awemeId(30)}">作品</a>`)
    })
    await expect(fetchCreator(h, CREATOR_URL, 5, abort.signal)).rejects.toThrow('the user stopped it')
    expect(await detail(h, awemeId(30))).toBeUndefined()
    expect(h.ctx.bobDouyin['checking']).toBe(false)
  })

  it.each([
    ['Douyin asks for a sign-in', (h: Harness) => { h.browser.cookieList = [] }, '抖音未登录。请用户在 Bob Work 的「抖音监控」页点「登录抖音」'],
    ['Douyin asks for a verification', (h: Harness) => { h.browser.pages.set(CREATOR_URL, captured([], '<div class="verify-bar">安全验证</div>')) }, '抖音要求安全验证'],
    ['the page shows no work', () => undefined, '博主主页没有读到作品'],
  ])('says why nothing was fetched when %s', async (_case, arrange, message) => {
    const h = await signedIn()
    arrange(h)
    expect(await fetchCreator(h, CREATOR_URL, 5)).toEqual({ status: 'invalid', message: expect.stringContaining(message) as string })
    expect(h.ctx.bobDouyin['checking']).toBe(false)
  })

  it('refuses a text that names no creator, and reads no page while a scheduled check runs', async () => {
    const h = await signedIn()
    expect(await fetchCreator(h, '没有链接', 5)).toEqual({ status: 'invalid', message: expect.stringContaining('不是抖音博主主页链接') as string })
    h.ctx.bobDouyin['checking'] = true
    expect(await fetchCreator(h, `https://www.douyin.com/user/${OTHER_SEC_UID}`, 5)).toEqual({ status: 'invalid', message: '正在检查监控的博主，请稍后再试' })
    expect(h.browser.captures).toEqual([])
  })

  it('needs the built-in browser', async () => {
    const h = await setup({ browser: false })
    expect(await fetchCreator(h, CREATOR_URL, 5)).toEqual({ status: 'unavailable' })
  })

  it('asks the user before a creator page is read, and not before a shared work is fetched', async () => {
    const h = await signedIn()
    const seen: { readonly name: string; readonly decision: PreToolDecision }[] = []
    let approve = false
    h.ctx.on('tools/pre-execute', async (exec, next) => {
      const decision = await next()
      seen.push({ name: exec.name, decision })
      return approve && decision.kind === 'ask' ? { kind: 'allow' } : decision
    }, { prepend: true })
    expect(await runTool(h.ctx, FETCH_TOOL, { creator: CREATOR_URL })).toMatchObject({
      isError: true, text: expect.stringContaining('reading a Douyin creator\'s page needs the user\'s approval') as string,
    })
    expect(h.browser.captures).toEqual([])
    approve = true
    expect(await runTool(h.ctx, FETCH_TOOL, { creator: CREATOR_URL })).toMatchObject({ isError: true, text: expect.stringContaining('博主主页没有读到作品') as string })
    await runTool(h.ctx, FETCH_TOOL, { share: '没有链接' })
    await runTool(h.ctx, SEARCH_TOOL, { query: '咖啡' })
    expect(seen).toEqual([
      {
        name: FETCH_TOOL,
        decision: {
          kind: 'ask', reason: 'reading a Douyin creator\'s page needs the user\'s approval',
          displayReason: {
            en: 'Open this creator\'s Douyin page with your Douyin sign-in and fetch their newest videos?',
            zh: '要用你的抖音登录状态打开这位博主的主页，获取最近的视频吗？',
          },
        },
      },
      { name: FETCH_TOOL, decision: expect.objectContaining({ kind: 'ask' }) as PreToolDecision },
      { name: FETCH_TOOL, decision: { kind: 'allow' } },
      { name: SEARCH_TOOL, decision: { kind: 'allow' } },
    ])
  })
})
