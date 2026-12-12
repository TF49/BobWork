/** The six Douyin tools through the real tool pipeline, with the library operations stood in for. */
import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { ANALYZE_TOOL, douyinTools, FETCH_TOOL, GET_TOOL, MONITOR_ADD_TOOL, MONITOR_LIST_TOOL, SEARCH_TOOL } from '../src/tools.ts'
import type { DouyinToolDependencies } from '../src/tools.ts'
import type { DouyinCreator, DouyinWorkDetail, DouyinWorkRow } from '../src/types.ts'
import { analysis, awemeId, CREATOR_URL, SEC_UID } from './fixtures/works.ts'

const ROW: DouyinWorkRow = {
  awemeId: awemeId(1), source: 'link', kind: 'video', title: '咖啡技巧', author: '咖啡博主', hashtags: [], status: 'done', addedAt: 1, updatedAt: 2,
  summary: '三个技巧',
}
const DETAIL: DouyinWorkDetail = {
  ...ROW, canonicalUrl: `https://www.douyin.com/video/${awemeId(1)}`, stats: {}, segments: [], transcript: '第一句\n第二句',
  videoPath: '/media/1/video.mp4', analysis: analysis('三个技巧'),
}
/** A work only fetched: downloaded and transcribed, without an analysis. */
const FETCHED: DouyinWorkDetail = {
  awemeId: awemeId(1), source: 'link', kind: 'video', title: '咖啡技巧', author: '咖啡博主', hashtags: [], status: 'done', addedAt: 1, updatedAt: 2,
  createTime: 1_765_000_000, canonicalUrl: DETAIL.canonicalUrl, segments: [],
  stats: { digg: 1_200, comment: 30, share: 8, collect: 95, play: 50_000 },
  transcript: '第一句话',
}
const CREATOR: DouyinCreator = {
  id: 'abcdef0123456789', url: CREATOR_URL, secUid: SEC_UID, intervalHours: 6, maxPerCheck: 5, enabled: true, state: 'ok', works: 3,
}

async function setup(overrides: Partial<DouyinToolDependencies> = {}) {
  const calls: { readonly name: string; readonly args: readonly unknown[] }[] = []
  const deps: DouyinToolDependencies = {
    analyze: async (share, signal) => {
      calls.push({ name: 'analyze', args: [share, signal.aborted] })
      return DETAIL
    },
    fetch: async (share, signal) => {
      calls.push({ name: 'fetch', args: [share, signal.aborted] })
      return FETCHED
    },
    fetchCreator: async (url, limit, signal) => {
      calls.push({ name: 'fetchCreator', args: [url, limit, signal.aborted] })
      return [FETCHED, { ...FETCHED, awemeId: awemeId(2), transcript: '另一句话' }]
    },
    search: (text, limit) => {
      calls.push({ name: 'search', args: [text, limit] })
      return { status: 'listed', total: 2, works: [ROW, { awemeId: awemeId(2), source: 'link', kind: 'video', title: '', author: '咖啡博主', hashtags: [], status: 'done', addedAt: 1, updatedAt: 2 }] }
    },
    get: awemeId => awemeId === DETAIL.awemeId ? DETAIL : undefined,
    creators: () => [CREATOR],
    addCreator: async (url, intervalHours) => {
      calls.push({ name: 'addCreator', args: [url, intervalHours] })
      return { ...CREATOR, intervalHours }
    },
    maxResults: 20, maxFetch: 30, defaultFetch: 5, maxTranscriptChars: 4, intervals: [1, 6, 24], defaultIntervalHours: 6,
    ...overrides,
  }
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await mountAgentLoopTestDependencies(ctx)
  for (const tool of douyinTools(deps)) ctx.tools.register(tool)
  let ids = 0
  const run = async (name: string, args: object): Promise<{ readonly text: string; readonly isError: boolean }> => {
    const { results } = await ctx.tools.execute({
      calls: [{ type: 'tool-call', id: brandString<ToolCallId>(`call-${String(++ids)}`), name, arguments: JSON.stringify(args) }],
      signal: new AbortController().signal,
    })
    const result = results[0]?.result
    return { text: (result?.content ?? []).flatMap(block => block.type === 'text' ? [block.text] : []).join('\n'), isError: result?.isError === true }
  }
  return { ctx, calls, run }
}

describe('douyin tools', () => {
  it('are defined in order with their names', () => {
    const names = douyinTools({
      analyze: async () => ({ status: 'not-found' }), fetch: async () => ({ status: 'not-found' }), fetchCreator: async () => [],
      search: () => ({ status: 'listed', total: 0, works: [] }), get: () => undefined, creators: () => [], addCreator: async () => ({ status: 'not-found' }),
      maxResults: 5, maxFetch: 30, defaultFetch: 5, maxTranscriptChars: 10, intervals: [6], defaultIntervalHours: 6,
    }).map(tool => tool.name)
    expect(names).toEqual([ANALYZE_TOOL, FETCH_TOOL, SEARCH_TOOL, GET_TOOL, MONITOR_LIST_TOOL, MONITOR_ADD_TOOL])
    expect(names).toEqual(['douyin_analyze', 'douyin_fetch', 'douyin_search', 'douyin_get', 'douyin_monitor_list', 'douyin_monitor_add'])
  })

  it('analyzes a shared link and returns the work with a cut transcript and the analysis', async () => {
    const { calls, run } = await setup()
    const result = await run(ANALYZE_TOOL, { share: '复制打开抖音 https://v.douyin.com/abc/' })
    expect(result.isError).toBe(false)
    expect(result.text).toContain(`id: ${awemeId(1)}\nlink: https://www.douyin.com/video/${awemeId(1)}\nauthor: 咖啡博主\ncaption: 咖啡技巧\nstatus: done\nvideo file: /media/1/video.mp4`)
    expect(result.text).toContain('<transcript>\n第一句\n\n(transcript truncated)\n</transcript>')
    expect(result.text).toContain('# 咖啡技巧\n\n作者：咖啡博主')
    expect(calls).toEqual([{ name: 'analyze', args: ['复制打开抖音 https://v.douyin.com/abc/', false] }])
  })

  it('shows a failed work without transcript or analysis', async () => {
    const failed: DouyinWorkDetail = { ...ROW, title: '', status: 'failed', error: '下载失败', canonicalUrl: 'https://www.douyin.com/video/1', stats: {}, segments: [] }
    const { run } = await setup({ analyze: async () => failed })
    const { text } = await run(ANALYZE_TOOL, { share: 'x' })
    expect(text).toBe(`id: ${awemeId(1)}\nlink: https://www.douyin.com/video/1\nauthor: 咖啡博主\nstatus: failed\nerror: 下载失败\n\n<transcript>\n(none)\n</transcript>\n\nNo analysis yet.`)
  })

  it.each([
    [{ status: 'invalid', message: '没有找到抖音作品链接或作品 ID' } as const, '没有找到抖音作品链接或作品 ID'],
    [{ status: 'not-found' } as const, 'No work or creator has that id.'],
    [{ status: 'unavailable' } as const, 'This needs the built-in browser of Bob Work desktop, which this app does not have.'],
    [{ status: 'exists' } as const, 'That creator is already monitored.'],
  ])('reports %o as a failed call', async (failure, message) => {
    const { run } = await setup({
      analyze: async () => failure, fetch: async () => failure, fetchCreator: async () => failure, addCreator: async () => failure,
    })
    for (const result of [
      await run(ANALYZE_TOOL, { share: 'x' }), await run(FETCH_TOOL, { share: 'x' }), await run(FETCH_TOOL, { creator: CREATOR_URL }),
      await run(MONITOR_ADD_TOOL, { url: CREATOR_URL }),
    ]) {
      expect(result.isError).toBe(true)
      expect(result.text).toContain(message)
    }
  })

  it('fetches a shared work without an analysis', async () => {
    const { calls, run } = await setup({ maxTranscriptChars: 100 })
    const result = await run(FETCH_TOOL, { share: '复制打开抖音 https://v.douyin.com/abc/' })
    expect(result).toEqual({
      isError: false,
      text: [
        `id: ${awemeId(1)}`, `link: https://www.douyin.com/video/${awemeId(1)}`, 'author: 咖啡博主', 'caption: 咖啡技巧', 'published: 2025-12-06T05:46:40.000Z',
        'counts: 1200 likes, 30 comments, 8 shares, 95 saves, 50000 plays', 'status: done', '', '<transcript>', '第一句话', '</transcript>', '', 'No analysis yet.',
      ].join('\n'),
    })
    expect(calls).toEqual([{ name: 'fetch', args: ['复制打开抖音 https://v.douyin.com/abc/', false] }])
  })

  it('fetches the newest works of a creator with the default or a given count, sharing the transcript budget', async () => {
    const { calls, run } = await setup({ maxTranscriptChars: 6 })
    const { text } = await run(FETCH_TOOL, { creator: CREATOR_URL })
    expect(text.startsWith(`2 works:\n\nid: ${awemeId(1)}\n`)).toBe(true)
    expect(text).toContain('<transcript>\n第一句\n(transcript truncated)\n</transcript>\n\nNo analysis yet.\n\n---\n\nid: ')
    expect(text).toContain('<transcript>\n另一句\n(transcript truncated)\n</transcript>')
    await run(FETCH_TOOL, { creator: CREATOR_URL, limit: 30 })
    expect(calls).toEqual([{ name: 'fetchCreator', args: [CREATOR_URL, 5, false] }, { name: 'fetchCreator', args: [CREATOR_URL, 30, false] }])
  })

  it('says when no work of a creator could be read', async () => {
    const { run } = await setup({ fetchCreator: async () => [] })
    expect(await run(FETCH_TOOL, { creator: CREATOR_URL })).toEqual({ isError: false, text: 'No work of that creator could be read.' })
  })

  it('refuses a fetch without exactly one of share and creator, a count with a share, and counts out of range', async () => {
    const { calls, run } = await setup()
    for (const args of [{}, { share: 'x', creator: CREATOR_URL }]) {
      expect(await run(FETCH_TOOL, args)).toMatchObject({ isError: true, text: expect.stringContaining('give either share or creator') as string })
    }
    expect(await run(FETCH_TOOL, { share: 'x', limit: 3 })).toMatchObject({ isError: true, text: expect.stringContaining('limit applies to creator only') as string })
    for (const limit of [0, 31]) {
      expect(await run(FETCH_TOOL, { creator: CREATOR_URL, limit })).toMatchObject({ isError: true, text: expect.stringContaining('limit must be from 1 to 30') as string })
    }
    expect(calls).toEqual([])
  })

  it('searches with the default and a given limit, and refuses limits out of range', async () => {
    const { calls, run } = await setup()
    expect((await run(SEARCH_TOOL, { query: '咖啡' })).text).toBe(`2 matching works:\n- [${awemeId(1)}] 咖啡技巧 · @咖啡博主 · done — 三个技巧\n- [${awemeId(2)}] (no caption) · @咖啡博主 · done`)
    await run(SEARCH_TOOL, { query: '', limit: 20 })
    expect(calls).toEqual([{ name: 'search', args: ['咖啡', 10] }, { name: 'search', args: ['', 20] }])
    for (const limit of [0, 21]) expect(await run(SEARCH_TOOL, { query: 'x', limit })).toMatchObject({ isError: true, text: expect.stringContaining('limit must be from 1 to 20') as string })
  })

  it('says when nothing matches, with a default limit no higher than the most results', async () => {
    const { calls, run } = await setup({ maxResults: 3, search: (text, limit) => {
      calls.push({ name: 'search', args: [text, limit] })
      return { status: 'listed', total: 0, works: [] }
    } })
    expect((await run(SEARCH_TOOL, { query: '不存在' })).text).toBe('No work in the Douyin library matches.')
    expect(calls).toEqual([{ name: 'search', args: ['不存在', 3] }])
  })

  it('reads one work, and refuses an unknown id', async () => {
    const { run } = await setup()
    expect((await run(GET_TOOL, { id: awemeId(1) })).text).toContain('## 摘要\n三个技巧')
    expect(await run(GET_TOOL, { id: '123' })).toMatchObject({ isError: true, text: expect.stringContaining('no work of id 123 is in the Douyin library') as string })
  })

  it('lists monitored creators with their state and next check', async () => {
    const { run } = await setup({ creators: () => [
      { ...CREATOR, nickname: '咖啡博主', nextCheckAt: Date.UTC(2026, 11, 10, 8) },
      { ...CREATOR, id: '0123456789abcdef', enabled: false, intervalHours: 24, works: 0, state: 'login-required' },
    ] })
    expect((await run(MONITOR_LIST_TOOL, {})).text).toBe([
      '- [abcdef0123456789] 咖啡博主 · every 6 h · ok · 3 works · next check 2026-12-10T08:00:00.000Z',
      `- [0123456789abcdef] ${CREATOR_URL} · every 24 h · paused · 0 works`,
    ].join('\n'))
  })

  it('says when no creator is monitored', async () => {
    const { run } = await setup({ creators: () => [] })
    expect((await run(MONITOR_LIST_TOOL, {})).text).toBe('No Douyin creator is monitored.')
  })

  it('adds a creator with the default or a configured interval, and refuses others', async () => {
    const { calls, run } = await setup()
    expect((await run(MONITOR_ADD_TOOL, { url: CREATOR_URL })).text).toBe(`Monitoring ${CREATOR_URL} every 6 hours; the first check runs now.`)
    expect((await run(MONITOR_ADD_TOOL, { url: CREATOR_URL, interval_hours: 24 })).text).toContain('every 24 hours')
    expect(await run(MONITOR_ADD_TOOL, { url: CREATOR_URL, interval_hours: 5 })).toMatchObject({ isError: true, text: expect.stringContaining('interval_hours must be one of 1, 6, 24') as string })
    expect(calls).toEqual([{ name: 'addCreator', args: [CREATOR_URL, 6] }, { name: 'addCreator', args: [CREATOR_URL, 24] }])
  })

  it('adds a creator with the configured default interval and tells the model that default', async () => {
    const { ctx, calls, run } = await setup({ intervals: [1, 12, 24], defaultIntervalHours: 12 })
    expect(JSON.stringify(ctx.tools.get(MONITOR_ADD_TOOL)?.parameters)).toContain('Hours between checks: 1, 12, 24; default 12.')
    expect((await run(MONITOR_ADD_TOOL, { url: CREATOR_URL })).text).toBe(`Monitoring ${CREATOR_URL} every 12 hours; the first check runs now.`)
    expect(calls).toEqual([{ name: 'addCreator', args: [CREATOR_URL, 12] }])
  })

  it('lets the reading tools run in parallel and keeps the others exclusive', async () => {
    const { ctx } = await setup()
    const safe = (name: string, args: object): boolean | undefined => ctx.tools.get(name)?.isConcurrencySafe?.(args)
    expect(safe(SEARCH_TOOL, { query: 'x' })).toBe(true)
    expect(safe(GET_TOOL, { id: '1' })).toBe(true)
    expect(safe(MONITOR_LIST_TOOL, {})).toBe(true)
    expect(safe(ANALYZE_TOOL, { share: 'x' })).toBeUndefined()
    expect(safe(FETCH_TOOL, { share: 'x' })).toBeUndefined()
    expect(safe(MONITOR_ADD_TOOL, { url: 'x' })).toBeUndefined()
  })
})
