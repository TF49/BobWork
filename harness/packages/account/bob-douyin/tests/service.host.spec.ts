/**
 * The Douyin service on the real tool, LLM and speech services: config checks, the tools it registers, the approval
 * of `douyin_monitor_add`, the install checks with their repairs, and what disposal takes away.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { PreToolDecision } from '@deepseek-ai/dsh-tools'
import BobDouyin from '../src/index.ts'
import type { ConfigInput } from '../src/index.ts'
import { douyinTools, MONITOR_ADD_TOOL, SEARCH_TOOL } from '../src/tools.ts'
import { DouyinStore } from '../src/store.ts'
import { HANG, runTool, setup, until } from './fixtures/harness.ts'
import { sessionCookie } from './fixtures/site-browser.ts'
import { analysis, awemeId, CREATOR_URL, fullWork, SEC_UID } from './fixtures/works.ts'

describe('config', () => {
  it('refuses an analysis provider without a model', async () => {
    const h = await setup({ model: false, config: { analysisProvider: 'mock' }, deferred: true })
    await expect(h.mount()).rejects.toThrow('bob-douyin: analysisProvider and analysisModel must be set together')
  })

  it.each<[Partial<ConfigInput>, string]>([
    [{ root: 'relative' }, 'bob-douyin: root must be an absolute directory, got "relative"'],
    [{ mediaDir: 'media' }, 'bob-douyin: mediaDir must be empty or an absolute directory'],
    [{ intervals: [1, 24], defaultIntervalHours: 6 }, 'bob-douyin: intervals must include defaultIntervalHours'],
    [{ defaultMaxPerCheck: 10, maxPerCheckLimit: 5 }, 'bob-douyin: defaultMaxPerCheck exceeds maxPerCheckLimit'],
    [{ feedUrls: [] }, 'bob-douyin: feedUrls, mediaHosts and shareHosts must not be empty'],
    [{ mediaHosts: [] }, 'bob-douyin: feedUrls, mediaHosts and shareHosts must not be empty'],
    [{ shareHosts: [] }, 'bob-douyin: feedUrls, mediaHosts and shareHosts must not be empty'],
  ])('refuses %o', async (config, message) => {
    const h = await setup({ config, deferred: true })
    await expect(h.mount()).rejects.toThrow(message)
  })

  it('answers tools that run before the library is open with an error', async () => {
    const h = await setup({ deferred: true })
    const gate = Promise.withResolvers<undefined>()
    const open = DouyinStore.open.bind(DouyinStore)
    const spy = vi.spyOn(DouyinStore, 'open').mockImplementation(async (root) => {
      await gate.promise
      return await open(root)
    })
    onTestFinished(() => { spy.mockRestore() })
    const mounted = h.mount()
    await until(() => spy.mock.calls.length === 1)
    expect(await runTool(h.ctx, SEARCH_TOOL, { query: '' })).toEqual({ isError: true, text: expect.stringContaining('bob-douyin: the library is not open') as string })
    gate.resolve(undefined)
    await mounted
    expect(await runTool(h.ctx, SEARCH_TOOL, { query: '' })).toEqual({ isError: false, text: 'No work in the Douyin library matches.' })
  })

  it('closes the library when it is disposed while the library opens', async () => {
    const h = await setup({ deferred: true })
    const gate = Promise.withResolvers<undefined>()
    const opened: DouyinStore[] = []
    const open = DouyinStore.open.bind(DouyinStore)
    const spy = vi.spyOn(DouyinStore, 'open').mockImplementation(async (root) => {
      await gate.promise
      const store = await open(root)
      opened.push(store)
      return store
    })
    onTestFinished(() => { spy.mockRestore() })
    const fiber = h.ctx.plugin(BobDouyin, h.config)
    await until(() => spy.mock.calls.length === 1)
    const disposing = fiber.dispose()
    await new Promise(resolve => setTimeout(resolve, 20))
    gate.resolve(undefined)
    await disposing
    await until(() => opened.length === 1)
    expect(() => opened[0]?.creators()).toThrow('database is not open')
    expect(existsSync(join(h.root, 'douyin.sqlite-wal'))).toBe(false)
  })
})

describe('tools', () => {
  it('searches, reads and lists the library through the tools', async () => {
    const h = await setup({
      prepare: (store) => {
        store.upsertWork(fullWork(awemeId(1), { desc: '手冲咖啡入门' }), { source: 'link' }, 1_000)
        store.addAnalysis(awemeId(1), analysis('手冲的三个要点'), 1)
        store.setStatus(awemeId(1), 'done', undefined, 1_000)
        store.addCreator({ id: '0123456789abcdef', url: CREATOR_URL, secUid: SEC_UID, intervalHours: 6, maxPerCheck: 5, enabled: false }, 1_000)
      },
    })
    expect(await runTool(h.ctx, SEARCH_TOOL, { query: '手冲' })).toMatchObject({ isError: false, text: expect.stringContaining(awemeId(1)) as string })
    expect(await runTool(h.ctx, 'douyin_get', { id: awemeId(1) })).toMatchObject({ isError: false, text: expect.stringContaining('手冲的三个要点') as string })
    expect(await runTool(h.ctx, 'douyin_monitor_list', {})).toMatchObject({ isError: false, text: expect.stringContaining(CREATOR_URL) as string })
  })

  it('asks the user before a creator is monitored and adds the creator once approved', async () => {
    const h = await setup()
    const seen: { readonly name: string; readonly decision: PreToolDecision }[] = []
    let approve = false
    h.ctx.on('tools/pre-execute', async (exec, next) => {
      const decision = await next()
      seen.push({ name: exec.name, decision })
      return approve && decision.kind === 'ask' ? { kind: 'allow' } : decision
    }, { prepend: true })
    const denied = await runTool(h.ctx, MONITOR_ADD_TOOL, { url: CREATOR_URL })
    expect(denied).toMatchObject({ isError: true, text: expect.stringContaining('monitoring a Douyin creator needs the user\'s approval') as string })
    expect(h.ctx.bobDouyin['library']().creators()).toEqual([])
    approve = true
    expect(await runTool(h.ctx, MONITOR_ADD_TOOL, { url: CREATOR_URL, interval_hours: 24 })).toMatchObject({ isError: false })
    expect(h.ctx.bobDouyin['library']().creators()).toMatchObject([{ secUid: SEC_UID, intervalHours: 24, maxPerCheck: 5 }])
    await runTool(h.ctx, SEARCH_TOOL, { query: '咖啡' })
    expect(seen).toEqual([
      {
        name: MONITOR_ADD_TOOL,
        decision: {
          kind: 'ask', reason: 'monitoring a Douyin creator needs the user\'s approval',
          displayReason: { en: 'Monitor this Douyin creator on a schedule with your Douyin sign-in?', zh: '要用你的抖音登录状态定时监控这位博主吗？' },
        },
      },
      { name: MONITOR_ADD_TOOL, decision: expect.objectContaining({ kind: 'ask' }) as PreToolDecision },
      { name: SEARCH_TOOL, decision: { kind: 'allow' } },
    ])
  })

  it('keeps a decision other than allow for douyin_monitor_add', async () => {
    const h = await setup()
    h.ctx.on('tools/pre-execute', async (exec, next) => exec.name === MONITOR_ADD_TOOL ? { kind: 'deny', reason: 'monitoring is off here' } : next())
    expect(await runTool(h.ctx, MONITOR_ADD_TOOL, { url: CREATOR_URL })).toMatchObject({ isError: true, text: expect.stringContaining('monitoring is off here') as string })
  })

  it('analyzes a shared link and answers with the finished work', async () => {
    const h = await setup()
    h.douyin.details.set(awemeId(2), {})
    h.douyin.media.set(`https://v3-web.douyinvod.com/video/${awemeId(2)}.mp4`, new Uint8Array(64))
    const result = await runTool(h.ctx, 'douyin_analyze', { share: `看看这个 https://www.douyin.com/video/${awemeId(2)}` })
    expect(result).toMatchObject({ isError: false, text: expect.stringContaining('教你用三个技巧冲出更好喝的咖啡') as string })
  })
})

describe('install checks', () => {
  const run = async (h: Awaited<ReturnType<typeof setup>>, id: string) => {
    const check = h.checks.get(`douyin-monitor/${id}`)
    if (check === undefined) throw new Error(`no check ${id}`)
    return await check.run(new AbortController().signal)
  }

  it('registers the same checks for each library skill that installs the plugin', async () => {
    const h = await setup()
    const rows = (skill: string) => [
      [skill, 'speech', '本地语音识别', '下载语音模型'],
      [skill, 'audio', '音频提取（afconvert）', undefined],
      [skill, 'browser', '内置浏览器', undefined],
      [skill, 'network', '连接抖音', undefined],
      [skill, 'login', '抖音登录', '登录抖音'],
    ]
    expect([...h.checks.values()].map(check => [check.skill, check.id, check.title, check.repair?.label])).toEqual([
      ...rows('douyin-monitor'), ...rows('douyin-fetch'),
    ])
  })

  it('checks speech recognition by recognizing a second of silence', async () => {
    const h = await setup()
    expect(await run(h, 'speech')).toEqual({ status: 'ok' })
    expect(h.speech.calls).toEqual([{ bytes: 32_044, language: 'auto' }])
    h.speech.phase = 'standby'
    expect(await run(h, 'speech')).toEqual({ status: 'ok' })
    h.speech.phase = 'unprepared'
    expect(await run(h, 'speech')).toEqual({ status: 'warn', detail: '语音模型状态：unprepared' })
    await h.checks.get('douyin-monitor/speech')?.repair?.run()
    expect(h.speech.prepared).toBe(1)
  })

  it('fails the speech check without the configured recognizer', async () => {
    const h = await setup({ config: { speechProvider: 'cloud-asr' } })
    expect(await run(h, 'speech')).toEqual({ status: 'fail', detail: '没有 cloud-asr 语音识别' })
  })

  it('fails the speech check without speech recognition, and the repair does nothing', async () => {
    const h = await setup({ speech: false })
    expect(await run(h, 'speech')).toEqual({ status: 'fail', detail: '语音识别插件没有加载' })
    await expect(h.checks.get('douyin-monitor/speech')?.repair?.run()).resolves.toBeUndefined()
  })

  it('fails the speech check when speech recognition ends without a state', async () => {
    const h = await setup({ speech: false, deferred: true })
    h.ctx.provide('speechToText', { follow: async function* () {} } as never)
    await h.mount()
    expect(await run(h, 'speech')).toEqual({ status: 'fail', detail: '语音识别没有响应' })
  })

  it('checks that afconvert is there', async () => {
    const h = await setup()
    expect(await run(h, 'audio')).toEqual({ status: 'fail', detail: '这台电脑没有 afconvert；目前只支持 macOS' })
    const there = await setup({ config: { afconvert: process.execPath } })
    expect(await run(there, 'audio')).toEqual({ status: 'ok' })
    const missing = await setup({ config: { afconvert: '/nonexistent/afconvert' } })
    expect(await run(missing, 'audio')).toEqual({ status: 'fail', detail: '这台电脑没有 afconvert；目前只支持 macOS' })
  })

  it('checks the built-in browser', async () => {
    const h = await setup()
    expect(await run(h, 'browser')).toEqual({ status: 'ok' })
    await h.withdrawBrowser()
    expect(await run(h, 'browser')).toEqual({ status: 'fail', detail: '需要 Bob Work 桌面版' })
  })

  it('checks the connection to douyin.com', async () => {
    const h = await setup()
    expect(await run(h, 'network')).toEqual({ status: 'ok' })
    expect(h.douyin.requests.at(-1)).toMatchObject({ url: 'https://www.douyin.com/', method: 'HEAD' })
    h.douyin.home = 503
    expect(await run(h, 'network')).toEqual({ status: 'warn', detail: 'douyin.com 返回 503' })
    h.douyin.broken.add('www.douyin.com')
    expect(await run(h, 'network')).toEqual({ status: 'warn', detail: '连不上 douyin.com：fetch failed' })
  })

  it('checks the Douyin sign-in and repairs it by opening Douyin', async () => {
    const h = await setup()
    expect(await run(h, 'login')).toEqual({ status: 'warn', detail: '未登录；读取博主主页需要登录，单条链接不需要' })
    h.browser.onShow = () => { h.browser.cookieList = [sessionCookie()] }
    await h.checks.get('douyin-monitor/login')?.repair?.run()
    expect(h.browser.shown).toEqual([{ profile: 'douyin', url: 'https://www.douyin.com/', allowedHosts: ['douyin.com', 'iesdouyin.com'] }])
    expect(await run(h, 'login')).toEqual({ status: 'ok' })
    await h.withdrawBrowser()
    expect(await run(h, 'login')).toEqual({ status: 'warn', detail: '需要 Bob Work 桌面版' })
  })
})

describe('disposal', () => {
  it('takes away the tools, the install checks and the approval rule', async () => {
    const h = await setup()
    expect(h.ctx.tools.getAll().map(tool => tool.name)).toEqual(expect.arrayContaining([SEARCH_TOOL, MONITOR_ADD_TOOL]))
    expect(h.checks.size).toBe(10)
    await h.fiber().dispose()
    expect(h.ctx.tools.getAll().filter(tool => tool.name.startsWith('douyin_'))).toEqual([])
    expect(h.checks.size).toBe(0)
    const add = douyinTools({
      analyze: async () => ({ status: 'not-found' }), fetch: async () => ({ status: 'not-found' }), fetchCreator: async () => [],
      search: () => ({ status: 'listed', total: 0, works: [] }), get: () => undefined,
      creators: () => [], maxResults: 5, maxFetch: 30, defaultFetch: 5, maxTranscriptChars: 10, intervals: [6], defaultIntervalHours: 6,
      addCreator: async (url, intervalHours) => ({
        id: '0123456789abcdef', url, secUid: SEC_UID, intervalHours, maxPerCheck: 5, enabled: true, state: 'ok', works: 0,
      }),
    }).find(tool => tool.name === MONITOR_ADD_TOOL)
    if (add === undefined) throw new Error('no douyin_monitor_add')
    h.ctx.tools.register(add)
    expect(await runTool(h.ctx, MONITOR_ADD_TOOL, { url: CREATOR_URL })).toMatchObject({ isError: false })
  })

  it('stops a running work without marking it failed', async () => {
    const h = await setup()
    h.model.fallback = HANG
    h.douyin.details.set(awemeId(3), {})
    h.douyin.media.set(`https://v3-web.douyinvod.com/video/${awemeId(3)}.mp4`, new Uint8Array(8))
    await h.ctx.bobDouyin.analyze(awemeId(3), new AbortController().signal)
    await until(() => h.model.requests.length === 1)
    const warn = vi.spyOn(h.ctx.bobDouyin['ctx'].logger, 'warn')
    await h.fiber().dispose()
    expect(warn).not.toHaveBeenCalled()
    const store = await DouyinStore.open(h.root)
    expect(store.detail(awemeId(3))).toMatchObject({ status: 'analyzing' })
    store.close()
  })
})
