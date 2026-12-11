/**
 * The Douyin processing queue on the real LLM and speech services: download, audio extraction, speech recognition and
 * analysis of each work, with retries, cancellation, removal, media eviction, and what a restart finds.
 */
import { existsSync } from 'node:fs'
import { mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { SYSTEM_PROMPT } from '../src/analysis.ts'
import type { DouyinJob, DouyinWorkDetail } from '../src/types.ts'
import { writesWav } from './fixtures/converters.ts'
import { HANG, runTool, setup, tamper, until } from './fixtures/harness.ts'
import type { Harness } from './fixtures/harness.ts'
import { captured, sessionCookie } from './fixtures/site-browser.ts'
import { analysis, ANSWER, aweme, awemeId, bareWork, fullWork, videoUrl } from './fixtures/works.ts'

const signal = (): AbortSignal => new AbortController().signal
/** The stand-in converters and file manager command are POSIX shell scripts. */
const WINDOWS = process.platform === 'win32'

/**
 * Serve a work's detail answer and its video.
 * @param h - the harness.
 * @param id - the work.
 * @param bytes - size of the video.
 */
function serve(h: Harness, id: string, bytes = 1_024): void {
  h.douyin.details.set(id, {})
  h.douyin.media.set(videoUrl(id), new Uint8Array(bytes).fill(7))
}

async function detail(h: Harness, id: string): Promise<DouyinWorkDetail | undefined> {
  const work = await h.ctx.bobDouyin.work(id)
  return 'canonicalUrl' in work ? work : undefined
}

/**
 * Wait until a work reaches one of `statuses`.
 * @param h - the harness.
 * @param id - the work.
 * @param statuses - statuses to wait for.
 * @returns the work.
 */
async function settled(h: Harness, id: string, statuses: readonly string[] = ['done', 'failed']): Promise<DouyinWorkDetail> {
  await until(async () => statuses.includes((await detail(h, id))?.status ?? ''))
  const work = await detail(h, id)
  if (work === undefined) throw new Error(`no work ${id}`)
  return work
}

async function add(h: Harness, share: string): Promise<string> {
  const added = await h.ctx.bobDouyin.analyze(share, signal())
  if (added.status !== 'queued') throw new Error(`not queued: ${JSON.stringify(added)}`)
  return added.awemeId
}

describe('processing', () => {
  it.skipIf(WINDOWS)('downloads, transcribes and analyzes a shared work', async () => {
    const h = await setup({ programs: { afconvert: writesWav(12) }, config: { speechLanguage: 'zh' } })
    const id = awemeId(1)
    serve(h, id)
    expect(await add(h, `复制打开抖音 https://www.douyin.com/video/${id} 看看`)).toBe(id)
    const work = await settled(h, id)
    expect(work).toMatchObject({
      status: 'done', source: 'link', shareUrl: `https://www.douyin.com/video/${id}`, videoPath: join(h.root, 'media', id, 'video.mp4'),
      transcript: '第1段\n第2段\n第3段', summary: ANSWER.summary, analysis: { summary: ANSWER.summary, model: 'mock/mock' },
    })
    expect(work.segments.map(segment => segment.text)).toEqual(['第1段', '第2段', '第3段'])
    expect(work.segments[0]?.startMs).toBe(0)
    expect(work.segments.at(-1)?.endMs).toBe(12_000)
    expect(h.speech.calls.map(call => call.language)).toEqual(['zh', 'zh', 'zh'])
    expect(existsSync(join(h.root, 'media', id, 'video.mp4'))).toBe(true)
    expect(existsSync(join(h.root, 'media', id, 'audio.wav'))).toBe(false)
    expect(h.douyin.requests.find(request => request.url === videoUrl(id))?.headers).toMatchObject({ referer: 'https://www.douyin.com/' })
    const request = h.model.requests[0]
    expect(request).toMatchObject({ purpose: 'bob-douyin-analysis', system: SYSTEM_PROMPT, maxTokens: 4_096, model: 'mock', provider: 'mock' })
    expect(JSON.stringify(request?.messages)).toContain('第2段')
  })

  it('keeps videos in the configured media directory', async () => {
    const media = join(await realpath(tmpdir()), `bob-douyin-media-${String(process.pid)}-${String(Date.now())}`)
    onTestFinished(async () => { await rm(media, { recursive: true, force: true }) })
    const h = await setup({ config: { mediaDir: media } })
    serve(h, awemeId(2))
    const id = await add(h, awemeId(2))
    expect(await settled(h, id)).toMatchObject({ status: 'done', videoPath: join(media, id, 'video.mp4') })
    expect(existsSync(join(media, id, 'video.mp4'))).toBe(true)
  })

  it('analyzes the caption alone when no audio can be extracted', async () => {
    const h = await setup()
    serve(h, awemeId(3))
    const warn = vi.spyOn(h.ctx.bobDouyin['ctx'].logger, 'warn')
    const id = await add(h, awemeId(3))
    expect(await settled(h, id)).toMatchObject({ status: 'done', transcript: '', segments: [] })
    expect(warn).toHaveBeenCalledWith('bob-douyin: no audio extracted from %s, analyzing the caption only: %s', id, 'audio extraction needs macOS afconvert on this version')
    expect(h.speech.calls).toEqual([])
  })

  it('analyzes an image post without a download', async () => {
    const h = await setup()
    const id = awemeId(4)
    const item = { ...aweme(id), images: [{ url_list: ['https://p3.douyinpic.com/image-1.jpeg'] }] }
    h.douyin.details.set(id, { body: { status_code: 0, aweme_detail: item } })
    await add(h, id)
    expect(await settled(h, id)).toMatchObject({ status: 'done', kind: 'images', canonicalUrl: `https://www.douyin.com/note/${id}` })
    expect(h.douyin.count('/video/')).toBe(0)
  })

  it('analyzes with the default model of new conversations', async () => {
    const h = await setup({ model: false, defaultModel: { provider: 'mock', model: 'mock-default' } })
    serve(h, awemeId(5))
    const id = await add(h, awemeId(5))
    expect(await settled(h, id)).toMatchObject({ status: 'done', analysis: { model: 'mock/mock-default' } })
  })

  it('fails at once without a model, whatever the retries', async () => {
    const h = await setup({ model: false, config: { retryDelaysMs: [60_000] } })
    serve(h, awemeId(6))
    const id = await add(h, awemeId(6))
    expect(await settled(h, id)).toMatchObject({ status: 'failed', error: '没有可用的模型：请先登录 Bob 账号或选择默认模型' })
    expect(h.ctx.bobDouyin['library']().jobs()).toEqual([])
  })

  it('asks the model once more when the analysis has the wrong format', async () => {
    const h = await setup()
    h.model.answers.push('这是一段话，不是 JSON')
    serve(h, awemeId(7))
    const id = await add(h, awemeId(7))
    expect(await settled(h, id)).toMatchObject({ status: 'done', summary: ANSWER.summary })
    expect(JSON.stringify(h.model.requests[1]?.messages)).toContain('你上一次的回答不符合要求：the answer has no JSON object')
  })

  it('fails a work whose analysis has the wrong format twice', async () => {
    const h = await setup()
    h.model.answers.push('不是 JSON', '{"summary": 1}')
    serve(h, awemeId(8))
    const id = await add(h, awemeId(8))
    const work = await settled(h, id)
    expect(work.status).toBe('failed')
    expect(work.error).toMatch(/^模型的分析不符合格式：/u)
  })

  it('retries a failed step after the configured delay, keeping what earlier steps made', async () => {
    const h = await setup({ config: { retryDelaysMs: [1_000] } })
    h.model.answers.push(new Error('the model is busy'))
    serve(h, awemeId(9))
    const id = await add(h, awemeId(9))
    await until(() => h.model.requests.length === 1)
    await until(() => h.ctx.bobDouyin['library']().jobs()[0]?.attempts === 1)
    const [job] = h.ctx.bobDouyin['library']().jobs()
    expect(job).toMatchObject({ awemeId: id, attempts: 1, error: 'the model is busy' })
    expect(job?.runAt).toBeGreaterThan(Date.now() + 500)
    expect((await detail(h, id))?.status).toBe('queued')
    const done = await settled(h, id)
    expect(done.status).toBe('done')
    expect(done.error).toBeUndefined()
    expect(h.douyin.count(videoUrl(id))).toBe(1)
  })

  it('fails a work once its retries are spent', async () => {
    const h = await setup()
    h.model.answers.push(new Error('the model is busy'))
    serve(h, awemeId(10))
    const id = await add(h, awemeId(10))
    expect(await settled(h, id)).toMatchObject({ status: 'failed', error: 'the model is busy' })
  })

  it.skipIf(WINDOWS)('fails transcription without speech recognition and removes the audio', async () => {
    const h = await setup({ speech: false, programs: { afconvert: writesWav(1) } })
    serve(h, awemeId(11))
    const id = await add(h, awemeId(11))
    expect(await settled(h, id)).toMatchObject({ status: 'failed', error: '语音识别没有安装：请在技能页重新安装「抖音内容监控」' })
    expect(existsSync(join(h.root, 'media', id, 'audio.wav'))).toBe(false)
  })

  it.skipIf(WINDOWS)('fails transcription when the recognizer fails', async () => {
    const h = await setup({ programs: { afconvert: writesWav(1) } })
    h.speech.failures.push(new Error('the recognizer crashed'), 'the recognizer stopped')
    serve(h, awemeId(12))
    serve(h, awemeId(13))
    const id = await add(h, awemeId(12))
    expect(await settled(h, id)).toMatchObject({ status: 'failed', error: 'the recognizer crashed' })
    const other = await add(h, awemeId(13))
    expect(await settled(h, other)).toMatchObject({ status: 'failed', error: 'the recognizer stopped' })
  })

  it('fails a work whose model call the provider stopped', async () => {
    const h = await setup()
    h.model.answers.push(new DOMException('the provider closed the stream', 'AbortError'))
    serve(h, awemeId(14))
    const id = await add(h, awemeId(14))
    expect(await settled(h, id)).toMatchObject({ status: 'failed', error: 'the provider closed the stream' })
  })
})

describe('downloads', () => {
  it('resolves the work again when its media address expired', async () => {
    const h = await setup()
    const id = awemeId(20)
    const old = 'https://v3-web.douyinvod.com/video/old.mp4'
    h.douyin.details.set(id, [{ video: old }, {}])
    h.douyin.media.set(old, 403)
    h.douyin.media.set(videoUrl(id), new Uint8Array(10))
    await add(h, id)
    expect(await settled(h, id)).toMatchObject({ status: 'done' })
    expect(h.douyin.count('/aweme/v1/aweme/detail/')).toBe(2)
    expect(h.douyin.count(old)).toBe(1)
  })

  it('fails when no address of the work downloads', async () => {
    const h = await setup()
    const id = awemeId(21)
    h.douyin.details.set(id, {})
    h.douyin.media.set(videoUrl(id), 410)
    await add(h, id)
    expect(await settled(h, id)).toMatchObject({ status: 'failed', error: 'the media address answered 410' })
  })

  it('resolves stale or missing media before a download', async () => {
    const stale = awemeId(22)
    const missing = awemeId(23)
    const h = await setup({
      prepare: (store) => {
        store.upsertWork(fullWork(stale, { resolvedAt: Date.now() - 3_600_000 }), { source: 'link' }, 1_000)
        store.upsertWork(bareWork(missing), { source: 'link' }, 2_000)
        store.enqueue(stale, 0, 1_000)
        store.enqueue(missing, 0, 2_000)
      },
      deferred: true,
    })
    serve(h, stale)
    serve(h, missing)
    await h.mount()
    expect(await settled(h, stale)).toMatchObject({ status: 'done' })
    expect(await settled(h, missing)).toMatchObject({ status: 'done' })
    expect(h.douyin.count('/aweme/v1/aweme/detail/')).toBe(2)
  })

  it('fails a video that turned into an image post', async () => {
    const id = awemeId(24)
    const h = await setup({
      prepare: (store) => {
        store.upsertWork(bareWork(id), { source: 'link' }, 1_000)
        store.enqueue(id, 0, 1_000)
      },
      deferred: true,
    })
    h.douyin.details.set(id, { body: { status_code: 0, aweme_detail: { ...aweme(id), images: [{ url_list: ['https://p3.douyinpic.com/i.jpeg'] }] } } })
    await h.mount()
    expect(await settled(h, id)).toMatchObject({ status: 'failed', error: '没有可下载的视频地址' })
  })

  it('uses a kept video instead of downloading it again', async () => {
    const id = awemeId(25)
    const h = await setup({
      prepare: async (store, root) => {
        const path = join(root, 'media', id, 'video.mp4')
        await mkdir(join(root, 'media', id), { recursive: true })
        await writeFile(path, 'video')
        store.upsertWork(fullWork(id), { source: 'link' }, 1_000)
        store.setVideo(id, { path, bytes: 5 }, 1_000)
        store.enqueue(id, 0, 1_000)
      },
    })
    expect(await settled(h, id)).toMatchObject({ status: 'done', videoPath: join(h.root, 'media', id, 'video.mp4') })
    expect(h.douyin.requests).toEqual([])
  })

  it('deletes the oldest videos beyond the media limit but never the new one', async () => {
    const [fresh, oldest, newer] = [awemeId(26), awemeId(27), awemeId(28)]
    const big = 60 * 1024 * 1024
    const h = await setup({
      prepare: async (store, root) => {
        store.upsertWork(fullWork(fresh), { source: 'link' }, 1_000)
        store.enqueue(fresh, 0, 1_000)
        for (const [id, at] of [[oldest, 2_000], [newer, 3_000]] as const) {
          const path = join(root, 'media', id, 'video.mp4')
          await mkdir(join(root, 'media', id), { recursive: true })
          await writeFile(path, 'video')
          store.upsertWork(fullWork(id), { source: 'link' }, at)
          store.setVideo(id, { path, bytes: big }, at)
          store.setStatus(id, 'done', undefined, at)
        }
      },
      config: { maxMediaBytes: 100 * 1024 * 1024 },
      deferred: true,
    })
    serve(h, fresh)
    await h.mount()
    expect(await settled(h, fresh)).toMatchObject({ status: 'done' })
    expect(existsSync(join(h.root, 'media', fresh, 'video.mp4'))).toBe(true)
    expect(existsSync(join(h.root, 'media', oldest))).toBe(false)
    expect(existsSync(join(h.root, 'media', newer, 'video.mp4'))).toBe(true)
    expect((await detail(h, oldest))?.videoPath).toBeUndefined()
    expect((await detail(h, newer))?.videoPath).toBeDefined()
  })
})

describe('adding links', () => {
  it('follows a short link to its work', async () => {
    const h = await setup()
    const id = awemeId(30)
    h.douyin.redirects.set('https://v.douyin.com/AbCdEf/', `https://www.iesdouyin.com/share/video/${id}/`)
    serve(h, id)
    expect(await h.ctx.bobDouyin.analyze('7.43 复制打开抖音 https://v.douyin.com/AbCdEf/ 咖啡', signal())).toEqual({ status: 'queued', awemeId: id })
    expect(await settled(h, id)).toMatchObject({ status: 'done', shareUrl: 'https://v.douyin.com/AbCdEf/', shareText: '7.43 复制打开抖音 https://v.douyin.com/AbCdEf/ 咖啡' })
  })

  it('refuses text without a work and links that do not resolve', async () => {
    const h = await setup()
    expect(await h.ctx.bobDouyin.analyze('今天天气不错', signal())).toEqual({ status: 'invalid', message: '没有找到抖音作品链接或作品 ID' })
    const creator = await h.ctx.bobDouyin.analyze('https://www.douyin.com/user/MS4wLjABAAAAcreator0001', signal())
    expect(creator).toMatchObject({ status: 'invalid', message: expect.stringMatching(/^解析失败（no-id）：/u) as string })
    const missing = await h.ctx.bobDouyin.analyze(awemeId(31), signal())
    expect(missing).toMatchObject({ status: 'invalid', message: expect.stringMatching(/^解析失败（unavailable）：/u) as string })
    expect(h.browser.captures).toEqual([])
  })

  it('reads a work from its page in the signed-in browser when the public endpoints refuse it', async () => {
    const h = await setup()
    const id = awemeId(32)
    h.douyin.media.set(videoUrl(id), new Uint8Array(4))
    h.browser.cookieList = [sessionCookie()]
    h.browser.pages.set(`https://www.douyin.com/video/${id}`, captured([{ aweme_detail: aweme(id) }]))
    expect(await add(h, id)).toBe(id)
    expect(await settled(h, id)).toMatchObject({ status: 'done' })
    expect(h.browser.captures[0]).toMatchObject({ url: `https://www.douyin.com/video/${id}`, patterns: ['/aweme/v1/web/aweme/detail/'], maxResponses: 2 })
    const empty = awemeId(33)
    h.browser.pages.set(`https://www.douyin.com/video/${empty}`, captured([]))
    expect(await h.ctx.bobDouyin.analyze(empty, signal())).toMatchObject({ status: 'invalid' })
  })

  it('does not read the page without the built-in browser', async () => {
    const h = await setup({ browser: false })
    expect(await h.ctx.bobDouyin.analyze(awemeId(34), signal())).toMatchObject({ status: 'invalid' })
  })

  it('queues a known work by its status', async () => {
    const [done, failed, queued] = [awemeId(35), awemeId(36), awemeId(37)]
    const h = await setup({
      prepare: (store) => {
        for (const id of [done, failed, queued]) store.upsertWork(fullWork(id), { source: 'monitor' }, 1_000)
        store.setStatus(done, 'done', undefined, 1_000)
        store.addAnalysis(done, analysis('已经分析过'), 1)
        store.setStatus(failed, 'failed', 'earlier', 1_000)
        store.enqueue(queued, 0, Date.now() + 3_600_000)
      },
    })
    h.model.fallback = HANG
    expect(await h.ctx.bobDouyin.analyze(done, signal())).toEqual({ status: 'queued', awemeId: done })
    expect((await detail(h, done))?.status).toBe('done')
    expect(await h.ctx.bobDouyin.analyze(failed, signal())).toEqual({ status: 'queued', awemeId: failed })
    expect(await h.ctx.bobDouyin.analyze(queued, signal())).toEqual({ status: 'queued', awemeId: queued })
    expect(h.ctx.bobDouyin['library']().jobs().map((job: DouyinJob) => job.awemeId).sort()).toEqual([failed, queued].sort())
    expect(h.douyin.count('/aweme/v1/aweme/detail/')).toBe(0)
  })

  it('stops resolving a link when the caller gives up', async () => {
    const h = await setup()
    const controller = new AbortController()
    const short = h.douyin.hold('v.douyin.com')
    const following = h.ctx.bobDouyin.analyze('https://v.douyin.com/Stop1/', controller.signal)
    await short
    controller.abort()
    await expect(following).rejects.toThrow()
    const id = awemeId(38)
    const detail = h.douyin.hold(`aweme_id=${id}`)
    const other = new AbortController()
    const resolving = h.ctx.bobDouyin.analyze(id, other.signal)
    await detail
    other.abort()
    await expect(resolving).rejects.toThrow()
    expect(h.ctx.bobDouyin['library']().list({ limit: 10, offset: 0 }).total).toBe(0)
  })
})

describe('waiting tools', () => {
  it('answers every caller waiting on the same work', async () => {
    const h = await setup()
    serve(h, awemeId(40))
    const [first, second] = await Promise.all([
      runTool(h.ctx, 'douyin_analyze', { share: awemeId(40) }),
      runTool(h.ctx, 'douyin_analyze', { share: awemeId(40) }),
    ])
    expect(first).toMatchObject({ isError: false, text: expect.stringContaining('status: done') as string })
    expect(second).toMatchObject({ isError: false, text: expect.stringContaining('status: done') as string })
    expect(h.ctx.bobDouyin['settled'].size).toBe(0)
  })

  it('answers with the work as it is when the wait runs out', async () => {
    const h = await setup({ config: { toolWaitMs: 200 } })
    h.model.fallback = HANG
    serve(h, awemeId(41))
    expect(await runTool(h.ctx, 'douyin_analyze', { share: awemeId(41) })).toMatchObject({ isError: false, text: expect.stringContaining('status: analyzing') as string })
    expect(h.ctx.bobDouyin['settled'].size).toBe(0)
  })

  it('says the work is gone when it is removed during the wait', async () => {
    const h = await setup()
    h.model.fallback = HANG
    serve(h, awemeId(42))
    const waiting = runTool(h.ctx, 'douyin_analyze', { share: awemeId(42) })
    await until(() => h.model.requests.length === 1)
    expect(await h.ctx.bobDouyin.removeWork(awemeId(42))).toEqual({ status: 'removed' })
    expect(await waiting).toEqual({ isError: true, text: expect.stringContaining('No work or creator has that id.') as string })
  })

  it('says why a link was refused', async () => {
    const h = await setup()
    expect(await runTool(h.ctx, 'douyin_analyze', { share: '没有链接' })).toMatchObject({ isError: true, text: expect.stringContaining('没有找到抖音作品链接或作品 ID') as string })
  })
})

describe('queue control', () => {
  it('cancels the running work, a waiting work, and nothing else', async () => {
    const h = await setup()
    h.model.fallback = HANG
    serve(h, awemeId(50))
    serve(h, awemeId(51))
    const running = await add(h, awemeId(50))
    const waiting = await add(h, awemeId(51))
    await until(() => h.model.requests.length === 1)
    expect(await h.ctx.bobDouyin.cancel(waiting)).toEqual({ status: 'cancelled' })
    expect(await detail(h, waiting)).toMatchObject({ status: 'failed', error: '已取消' })
    expect(await h.ctx.bobDouyin.cancel(running)).toEqual({ status: 'cancelled' })
    expect(await settled(h, running)).toMatchObject({ status: 'failed', error: '已取消' })
    expect(await h.ctx.bobDouyin.cancel(running)).toEqual({ status: 'not-found' })
    expect(h.ctx.bobDouyin['library']().jobs()).toEqual([])
  })

  it.skipIf(WINDOWS)('cancels a work while it resolves, downloads or extracts audio', async () => {
    const stale = awemeId(52)
    const h = await setup({
      programs: { afconvert: 'setTimeout(() => {}, 30_000)' },
      prepare: (store) => {
        store.upsertWork(fullWork(stale, { resolvedAt: 0 }), { source: 'link' }, 1_000)
        store.enqueue(stale, 0, 1_000)
      },
      deferred: true,
    })
    const resolving = h.douyin.hold(`aweme_id=${stale}`)
    await h.mount()
    await resolving
    await h.ctx.bobDouyin.cancel(stale)
    expect(await settled(h, stale)).toMatchObject({ status: 'failed', error: '已取消' })

    const downloading = awemeId(53)
    serve(h, downloading)
    const transfer = h.douyin.hold(videoUrl(downloading))
    await add(h, downloading)
    await transfer
    await h.ctx.bobDouyin.cancel(downloading)
    expect(await settled(h, downloading)).toMatchObject({ status: 'failed', error: '已取消' })

    const extracting = awemeId(54)
    serve(h, extracting)
    await add(h, extracting)
    await settled(h, extracting, ['transcribing'])
    await h.ctx.bobDouyin.cancel(extracting)
    expect(await settled(h, extracting)).toMatchObject({ status: 'failed', error: '已取消' })
  })

  it.skipIf(WINDOWS)('analyzes a finished work again only when asked to', async () => {
    const h = await setup({ programs: { afconvert: writesWav(1) } })
    serve(h, awemeId(55))
    const id = await add(h, awemeId(55))
    await settled(h, id)
    expect(await h.ctx.bobDouyin.retry(id, false)).toEqual({ status: 'queued' })
    expect(h.ctx.bobDouyin['library']().jobs()).toEqual([])
    h.model.answers.push(JSON.stringify({ ...ANSWER, summary: '第二次分析' }))
    expect(await h.ctx.bobDouyin.retry(id, true)).toEqual({ status: 'queued' })
    await until(async () => (await detail(h, id))?.summary === '第二次分析')
    expect(await detail(h, id)).toMatchObject({ status: 'done', transcript: '第1段' })
    expect(h.speech.calls).toHaveLength(1)
    expect(h.douyin.count(videoUrl(id))).toBe(1)
  })

  it('retries a failed work and leaves queued or unknown works alone', async () => {
    const h = await setup()
    h.model.answers.push(new Error('the model is busy'))
    serve(h, awemeId(56))
    const id = await add(h, awemeId(56))
    await settled(h, id)
    h.model.fallback = HANG
    expect(await h.ctx.bobDouyin.retry(id, false)).toEqual({ status: 'queued' })
    await settled(h, id, ['analyzing'])
    expect(await h.ctx.bobDouyin.retry(id, true)).toEqual({ status: 'queued' })
    expect(await h.ctx.bobDouyin.retry(awemeId(57), false)).toEqual({ status: 'not-found' })
  })

  it('removes a running work with its video', async () => {
    const h = await setup()
    h.model.fallback = HANG
    serve(h, awemeId(58))
    const id = await add(h, awemeId(58))
    await until(() => h.model.requests.length === 1)
    expect(existsSync(join(h.root, 'media', id))).toBe(true)
    expect(await h.ctx.bobDouyin.removeWork(id)).toEqual({ status: 'removed' })
    expect(existsSync(join(h.root, 'media', id))).toBe(false)
    expect(await h.ctx.bobDouyin.work(id)).toEqual({ status: 'not-found' })
    expect(await h.ctx.bobDouyin.removeWork(id)).toEqual({ status: 'not-found' })
    serve(h, awemeId(59))
    h.model.fallback = JSON.stringify(ANSWER)
    expect(await settled(h, await add(h, awemeId(59)))).toMatchObject({ status: 'done' })
  })
})

describe('restart', () => {
  it('requeues interrupted works and fails those that left the queue', async () => {
    const [interrupted, orphan] = [awemeId(60), awemeId(61)]
    const h = await setup({
      prepare: (store) => {
        store.upsertWork(fullWork(interrupted), { source: 'link' }, 1_000)
        store.upsertWork(fullWork(orphan), { source: 'link' }, 1_000)
        store.setStatus(interrupted, 'analyzing', undefined, 1_000)
        store.setStatus(orphan, 'downloading', undefined, 1_000)
        store.enqueue(interrupted, 0, 1_000)
      },
      deferred: true,
    })
    serve(h, interrupted)
    await h.mount()
    expect(await settled(h, interrupted)).toMatchObject({ status: 'done' })
    expect(await detail(h, orphan)).toMatchObject({ status: 'failed', error: 'interrupted' })
  })

  it('drops a queue entry whose work is no longer in the library file', async () => {
    const h = await setup({
      prepare: (_store, root) => {
        tamper(root, `PRAGMA foreign_keys = OFF; INSERT INTO queue (aweme_id, priority, attempts, run_at) VALUES ('${awemeId(62)}', 0, 0, 0)`)
      },
      config: { retryDelaysMs: [60_000] },
    })
    await until(() => h.ctx.bobDouyin['library']().nextRunAt() === undefined)
    serve(h, awemeId(63))
    expect(await settled(h, await add(h, awemeId(63)))).toMatchObject({ status: 'done' })
  })
})

describe('notifications', () => {
  async function monitored(options: Parameters<typeof setup>[0] = {}) {
    const id = awemeId(70)
    const h = await setup({
      ...options,
      prepare: (store) => {
        store.upsertWork(fullWork(id), { source: 'monitor', creatorId: '0123456789abcdef' }, 1_000)
        store.enqueue(id, 0, 1_000)
      },
      deferred: true,
    })
    serve(h, id)
    await h.mount()
    await settled(h, id)
    return h
  }

  it('tells the user when a monitored work is analyzed', async () => {
    const h = await monitored()
    await until(() => h.notes.length === 1)
    expect(h.notes).toEqual([{ title: '咖啡博主 有新视频分析好了', body: ANSWER.summary }])
  })

  it('stays quiet when notifications are off or missing, and survives a failing one', async () => {
    expect((await monitored({ config: { notify: false } })).notes).toEqual([])
    expect((await monitored({ notifier: false })).notes).toEqual([])
    const failing = await monitored({ notifier: 'fail' })
    await until(() => failing.notes.length === 1)
  })
})
