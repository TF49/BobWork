// @vitest-environment jsdom
/** A work's detail: its facts, analysis and transcript, and the copy, export, reveal, retry, cancel and delete actions. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { formatTime } from '../src/client/format.ts'
import { zh } from '../src/client/locales.ts'
import { WorkDetail } from '../src/client/WorkDetail.tsx'
import type { DouyinWorkDetail } from '../src/types.ts'
import { ANALYSIS, deferred, detail, setup, t } from './fixtures/douyin.client.ts'

const clipboard = vi.hoisted(() => ({ write: vi.fn(async (_text: string) => true) }))
vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', async importOriginal => ({
  ...await importOriginal<typeof import('@deepseek-ai/dsh-client-ui-primitives/client')>(),
  writeClipboard: clipboard.write,
}))

beforeEach(() => {
  class Observer implements ResizeObserver {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  vi.stubGlobal('ResizeObserver', Observer)
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} })))
  vi.stubGlobal('CSS', { supports: () => false })
  clipboard.write.mockClear()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function show(work: DouyinWorkDetail = detail(), over: Parameters<typeof setup>[0] = {}, canReveal = true) {
  const { operations } = setup({ work: vi.fn(async () => work), ...over })
  const back = vi.fn()
  const view = render(<WorkDetail awemeId={work.awemeId} revision={1} canReveal={canReveal} back={back} t={t} {...operations} />)
  return { operations, back, view }
}

const button = (name: string) => screen.getByRole('button', { name })
const note = async (role: 'status' | 'alert') => (await screen.findByRole(role)).textContent

describe('facts, analysis and transcript', () => {
  it('shows the work with its counts, link, hashtags, every analysis section and the timed transcript', async () => {
    show()
    expect(screen.getByText(zh.loading).getAttribute('aria-busy')).toBe('true')
    expect(await screen.findByRole('heading', { name: '作品 7001', level: 2 })).toBeTruthy()
    expect(screen.getByText(`小王 · 发布于 ${formatTime(1_764_900_000_000)} · 01:05 · 收录于 ${formatTime(1_765_000_000_000)}`)).toBeTruthy()
    expect(screen.getByText(`播放 ${(50_000).toLocaleString()} · 点赞 ${(1200).toLocaleString()} · 评论 30`)).toBeTruthy()
    expect(screen.getByText(zh['status.done'])).toBeTruthy()
    const link = screen.getByRole('link', { name: zh['detail.openDouyin'] })
    expect(link.getAttribute('href')).toBe('https://www.douyin.com/video/7001')
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toBe('noreferrer')
    expect(screen.getByText('#早起')).toBeTruthy()
    expect(screen.getByText('#自律')).toBeTruthy()
    expect(document.querySelector('header img')?.getAttribute('referrerpolicy')).toBe('no-referrer')
    const section = (name: string) => screen.getByRole('heading', { name, level: 3 }).parentElement as HTMLElement
    expect(within(section(zh['analysis.summary'])).getByText(ANALYSIS.summary)).toBeTruthy()
    expect(section(zh['analysis.hook']).textContent).toBe(`${zh['analysis.hook']}你每天闹钟响三次吗？ 4 / 5 分`)
    expect(within(section(zh['analysis.structure'])).getAllByRole('listitem').map(item => item.textContent)).toEqual(['[00:00]开头抛出问题', '结尾给出方法'])
    expect(within(section(zh['analysis.quotes'])).getByText('先睡够，再早起')).toBeTruthy()
    expect(within(section(zh['analysis.emotion'])).getByText('轻松')).toBeTruthy()
    expect(within(section(zh['analysis.audience'])).getByText('上班族')).toBeTruthy()
    expect(within(section(zh['analysis.topics'])).getByText('早起的三个误区')).toBeTruthy()
    expect(within(section(zh['analysis.tags'])).getByText('习惯')).toBeTruthy()
    expect(screen.getByText(`由 deepseek/deepseek-v4 分析于 ${formatTime(1_765_000_100_000)}`)).toBeTruthy()
    const transcript = screen.getByRole('heading', { name: zh['transcript.title'] }).parentElement as HTMLElement
    expect(within(transcript).getAllByRole('listitem').map(item => item.textContent)).toEqual(['[00:00]大家好', '[01:05]今天聊早起'])
    expect(screen.queryByRole('button', { name: zh['detail.cancel'] })).toBeNull()
    expect(screen.queryByRole('button', { name: zh['detail.retry'] })).toBeNull()
  })

  it('leaves out what a sparse work lacks and falls back to the plain transcript', async () => {
    show(detail({
      title: '', createTime: undefined, durationMs: undefined, stats: {}, hashtags: [], cover: undefined, segments: [],
      analysis: { ...ANALYSIS, structure: [], quotes: [], topics: [], tags: [] },
    }))
    expect(await screen.findByRole('heading', { name: zh['library.untitled'], level: 2 })).toBeTruthy()
    expect(screen.getByText(`小王 · 收录于 ${formatTime(1_765_000_000_000)}`)).toBeTruthy()
    expect(screen.queryByText(/播放/)).toBeNull()
    expect(document.querySelector('header [data-picture="video"]')).not.toBeNull()
    for (const name of [zh['analysis.structure'], zh['analysis.quotes'], zh['analysis.topics'], zh['analysis.tags']]) {
      expect(screen.queryByRole('heading', { name, level: 3 })).toBeNull()
    }
    expect(screen.getByText('大家好 今天聊早起')).toBeTruthy()
  })

  it('says a processed work has no speech, and an unprocessed one has neither analysis nor transcript yet', async () => {
    show(detail({ segments: [], transcript: '', analysis: undefined }))
    expect(await screen.findByText(zh['transcript.silent'])).toBeTruthy()
    expect(screen.getByText(zh['analysis.none'])).toBeTruthy()
    cleanup()
    show(detail({ status: 'analyzing', segments: [], transcript: undefined, analysis: undefined }))
    expect(await screen.findByText(zh['transcript.none'])).toBeTruthy()
  })

  it('shows why a work failed', async () => {
    show(detail({ status: 'failed', error: '下载失败', analysis: undefined }))
    expect(await screen.findByText('处理失败：下载失败')).toBeTruthy()
    cleanup()
    show(detail({ status: 'failed', analysis: undefined }))
    await screen.findByRole('button', { name: zh['detail.retry'] })
    expect(screen.queryByText(/处理失败：/)).toBeNull()
  })

  it('reports a missing work without retry, and retries a failed read', async () => {
    const { operations } = setup({ work: vi.fn(async () => ({ status: 'not-found' as const })) })
    render(<WorkDetail awemeId="7404" revision={1} canReveal back={vi.fn()} t={t} {...operations} />)
    const missing = await screen.findByRole('alert')
    expect(missing.textContent).toBe(zh['detail.notFound'])
    expect(within(missing).queryByRole('button')).toBeNull()
    cleanup()
    const failing = show(detail(), { work: vi.fn(async () => ({ status: 'error' as const })) })
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(zh['failure.error'])
    failing.operations.work.mockResolvedValueOnce(detail())
    fireEvent.click(within(alert).getByRole('button', { name: zh.retry }))
    expect(await screen.findByRole('heading', { name: '作品 7001', level: 2 })).toBeTruthy()
  })

  it('reads the work again on a new revision and ignores an answer for an earlier one', async () => {
    const stale = deferred<DouyinWorkDetail>()
    const { operations } = setup()
    operations.work.mockReturnValueOnce(stale.promise).mockResolvedValueOnce(detail({ title: '新标题' }))
    const { rerender } = render(<WorkDetail awemeId="7001" revision={1} canReveal back={vi.fn()} t={t} {...operations} />)
    rerender(<WorkDetail awemeId="7001" revision={2} canReveal back={vi.fn()} t={t} {...operations} />)
    expect(await screen.findByRole('heading', { name: '新标题', level: 2 })).toBeTruthy()
    await act(async () => { stale.resolve(detail()) })
    expect(screen.getByRole('heading', { name: '新标题', level: 2 })).toBeTruthy()
  })
})

describe('actions', () => {
  it('copies the Markdown, or says why it could not', async () => {
    const { operations } = show()
    fireEvent.click(await screen.findByRole('button', { name: zh['detail.copy'] }))
    expect(button(zh['detail.copy']).hasAttribute('disabled')).toBe(true)
    expect(await note('status')).toBe(zh['detail.copied'])
    expect(operations.markdown).toHaveBeenCalledWith('7001')
    expect(clipboard.write).toHaveBeenCalledWith('# 作品 7001')
    clipboard.write.mockResolvedValueOnce(false)
    fireEvent.click(button(zh['detail.copy']))
    expect(await note('alert')).toBe(zh['detail.copyFailed'])
    operations.markdown.mockResolvedValueOnce({ status: 'error' })
    fireEvent.click(button(zh['detail.copy']))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(zh['failure.error']) })
  })

  it('exports the Markdown under the work id, staying quiet when the user cancels', async () => {
    const { operations } = show()
    fireEvent.click(await screen.findByRole('button', { name: zh['detail.export'] }))
    expect(await note('status')).toBe(zh['detail.exported'])
    expect(operations.saveMarkdown).toHaveBeenCalledWith('# 作品 7001', 'douyin-7001.md')
    operations.saveMarkdown.mockResolvedValueOnce('cancelled')
    fireEvent.click(button(zh['detail.export']))
    await waitFor(() => { expect(screen.queryByRole('status')).toBeNull() })
    await waitFor(() => { expect(button(zh['detail.export']).hasAttribute('disabled')).toBe(false) })
    operations.saveMarkdown.mockResolvedValueOnce('failed')
    fireEvent.click(button(zh['detail.export']))
    expect(await note('alert')).toBe(zh['detail.exportFailed'])
    operations.markdown.mockResolvedValueOnce({ status: 'unavailable' })
    fireEvent.click(button(zh['detail.export']))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(zh['failure.unavailable']) })
  })

  it('shows the video in Finder, saying when the file is gone or the app cannot', async () => {
    const { operations } = show()
    fireEvent.click(await screen.findByRole('button', { name: zh['detail.reveal'] }))
    expect(operations.reveal).toHaveBeenCalledWith('7001')
    await waitFor(() => { expect(button(zh['detail.reveal']).hasAttribute('disabled')).toBe(false) })
    expect(screen.queryByRole('alert')).toBeNull()
    operations.reveal.mockResolvedValueOnce({ status: 'not-found' })
    fireEvent.click(button(zh['detail.reveal']))
    expect(await note('alert')).toBe(zh['detail.revealMissing'])
    operations.reveal.mockResolvedValueOnce({ status: 'unavailable' })
    fireEvent.click(button(zh['detail.reveal']))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(zh['failure.unavailable']) })
    cleanup()
    show(detail({ videoPath: undefined }))
    await screen.findByRole('button', { name: zh['detail.copy'] })
    expect(screen.queryByRole('button', { name: zh['detail.reveal'] })).toBeNull()
    cleanup()
    show(detail(), {}, false)
    await screen.findByRole('button', { name: zh['detail.copy'] })
    expect(screen.queryByRole('button', { name: zh['detail.reveal'] })).toBeNull()
  })

  it('analyzes a processed work again and retries a failed one', async () => {
    const { operations } = show()
    fireEvent.click(await screen.findByRole('button', { name: zh['detail.reanalyze'] }))
    expect(operations.retry).toHaveBeenCalledWith('7001', true)
    expect(await note('status')).toBe(zh['detail.queued'])
    operations.retry.mockResolvedValueOnce({ status: 'not-found' })
    fireEvent.click(button(zh['detail.reanalyze']))
    expect(await note('alert')).toBe(zh['failure.not-found'])
    cleanup()
    const failed = show(detail({ status: 'failed', analysis: undefined }))
    fireEvent.click(await screen.findByRole('button', { name: zh['detail.retry'] }))
    expect(failed.operations.retry).toHaveBeenCalledWith('7001', false)
    expect(await note('status')).toBe(zh['detail.queued'])
    expect(screen.queryByRole('button', { name: zh['detail.reanalyze'] })).toBeNull()
  })

  it('offers to analyze a work that was only fetched', async () => {
    const { operations } = show(detail({ analysis: undefined }))
    fireEvent.click(await screen.findByRole('button', { name: zh['detail.analyze'] }))
    expect(operations.retry).toHaveBeenCalledWith('7001', true)
    expect(screen.queryByRole('button', { name: zh['detail.reanalyze'] })).toBeNull()
  })

  it('cancels a work in progress', async () => {
    const { operations } = show(detail({ status: 'downloading', analysis: undefined }))
    fireEvent.click(await screen.findByRole('button', { name: zh['detail.cancel'] }))
    expect(operations.cancel).toHaveBeenCalledWith('7001')
    await waitFor(() => { expect(button(zh['detail.cancel']).hasAttribute('disabled')).toBe(false) })
    expect(screen.queryByRole('alert')).toBeNull()
    operations.cancel.mockResolvedValueOnce({ status: 'not-found' })
    fireEvent.click(button(zh['detail.cancel']))
    expect(await note('alert')).toBe(zh['failure.not-found'])
  })

  it('deletes the work only after the confirmation, then goes back', async () => {
    const { operations, back } = show()
    fireEvent.click(await screen.findByRole('button', { name: zh['detail.remove'] }))
    let dialog = screen.getByRole('dialog', { name: zh['detail.removeTitle'] })
    expect(within(dialog).getByText(zh['detail.removeDescription'])).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: zh.cancel }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(operations.removeWork).not.toHaveBeenCalled()
    fireEvent.click(button(zh['detail.remove']))
    dialog = screen.getByRole('dialog', { name: zh['detail.removeTitle'] })
    operations.removeWork.mockResolvedValueOnce({ status: 'error' })
    fireEvent.click(within(dialog).getByRole('button', { name: zh['detail.removeConfirm'] }))
    expect((await within(dialog).findByRole('alert')).textContent).toBe(zh['failure.error'])
    expect(back).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: zh['detail.removeConfirm'] }))
    await waitFor(() => { expect(back).toHaveBeenCalledOnce() })
    expect(operations.removeWork).toHaveBeenLastCalledWith('7001')
  })
})
