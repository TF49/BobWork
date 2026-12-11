// @vitest-environment jsdom
/** The browser half: Remote mounting, the panel registrations, the page operations, and the overview stream. */
import assert from 'node:assert/strict'
import { Context, Service } from '@deepseek-ai/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { RemoteStreamCarrierError } from '@deepseek-ai/dsh-api-gateway/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { RemoteError, type TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { DouyinIcon } from '../src/client/DouyinIcon.tsx'
import type { DouyinPageInjected } from '../src/client/DouyinPage.tsx'
import { inject, mountDouyin, PANEL_ID } from '../src/client/mount.ts'
import type { DouyinOverview } from '../src/types.ts'
import { overview } from './fixtures/douyin.client.ts'

const contribution: TypertRemoteContribution = { package: '@deepseek-ai/dsh-bob-douyin', descriptors: [] }
const FAILED = { ok: false, error: new RemoteError('gateway/internal', 'connection lost', {}) }
const OVERVIEW: DouyinOverview = overview()

interface StreamOptions {
  readonly name: string
  readonly open: (signal: AbortSignal) => unknown
  readonly ended: () => Error
  readonly carrierFailed: () => void
}

/** One controllable overview stream, standing in for the Gateway-owned carrier. */
class FakeStream {
  readonly signal: AbortSignal
  accepted = 0
  private readonly controller = new AbortController()
  private readonly items: DouyinOverview[] = []
  private wake: (() => void) | undefined
  private done = false
  private failure: Error | undefined

  constructor(readonly options: StreamOptions) {
    this.signal = this.controller.signal
    options.open(this.signal)
  }

  push(item: DouyinOverview): void {
    this.items.push(item)
    this.wake?.()
  }

  fail(error: Error): void {
    this.failure = error
    this.wake?.()
  }

  async dispose(): Promise<void> {
    this.done = true
    this.controller.abort()
    this.wake?.()
  }

  async *[Symbol.asyncIterator](): AsyncIterator<{ readonly value: DouyinOverview; readonly accept: () => void }> {
    while (!this.done) {
      if (this.failure !== undefined) throw this.failure
      const value = this.items.shift()
      if (value === undefined) {
        await new Promise<void>((resolve) => { this.wake = resolve })
        continue
      }
      yield { value, accept: () => { this.accepted++ } }
    }
  }
}

const contexts: Context[] = []
afterEach(async () => {
  cleanup()
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  vi.doUnmock('@deepseek-ai/dsh-bob-douyin/remote')
})

const ok = (value: unknown) => () => Promise.resolve<unknown>({ ok: true, value })

async function fixture() {
  const ctx = new Context()
  contexts.push(ctx)
  const streams: FakeStream[] = []
  const unmount = vi.fn(() => Promise.resolve())
  class TestRemote extends Service {
    constructor() { super(ctx, 'remote') }
    $mount(value: TypertRemoteContribution) {
      expect(value).toBe(contribution)
      return Promise.resolve(unmount)
    }

    $stream(options: StreamOptions) {
      const stream = new FakeStream(options)
      streams.push(stream)
      return stream
    }
  }
  new TestRemote()
  const calls = {
    works: vi.fn(ok({ status: 'listed', total: 0, works: [] })),
    work: vi.fn(() => Promise.resolve<unknown>(FAILED)),
    analyze: vi.fn(ok({ status: 'queued', awemeId: '7001' })),
    retry: vi.fn(ok({ status: 'queued' })),
    cancel: vi.fn(ok({ status: 'cancelled' })),
    removeWork: vi.fn(ok({ status: 'removed' })),
    markdown: vi.fn(ok({ status: 'markdown', text: '# a' })),
    reveal: vi.fn(ok({ status: 'shown' })),
    addCreator: vi.fn(ok({ status: 'unavailable' })),
    updateCreator: vi.fn(ok({ status: 'not-found' })),
    removeCreator: vi.fn(ok({ status: 'removed' })),
    checkNow: vi.fn(ok({ status: 'scheduled' })),
    openDouyin: vi.fn(ok({ status: 'signed-in' })),
    signOut: vi.fn(ok({ status: 'signed-out' })),
    follow: vi.fn((_signal: AbortSignal) => ({})),
  }
  ctx.provide('remote.bobDouyin', calls as never)
  ctx.provide('locale', new LocaleRuntime(ctx))
  await ctx.plugin(SlotRegistry)
  ctx.slots.register({
    name: 'root',
    children: {
      'sidebar.panellist': { kind: 'list', scope: 'root' },
      'main': { kind: 'keyed', scope: 'root' },
    },
  } as never, () => null)
  return { ctx, streams, unmount, calls }
}

function pageFace(value: Record<string, unknown>): asserts value is Record<string, unknown> & DouyinPageInjected {
  assert(typeof value.saveMarkdown === 'function')
}

function page(ctx: Context): DouyinPageInjected {
  const entry = ctx.slots.entries('main')[0]
  assert(entry !== undefined && typeof entry.inject === 'function')
  const face = entry.inject()
  pageFace(face)
  return face
}

it('registers the panel and the page, and withdraws them before the Remote', async () => {
  const b = await fixture()
  const dispose = await mountDouyin(b.ctx, contribution)
  expect(inject).toEqual(['remote', 'slots', 'locale'])
  const [panel] = b.ctx.slots.entries('sidebar.panellist')
  expect([panel?.options.id, panel?.options.order, panel?.locale]).toEqual([PANEL_ID, 25, 'bobDouyin'])
  expect((panel?.options.label as () => string)()).toBe('Douyin monitor')
  expect(b.ctx.slots.entries('main')[0]?.options.key).toBe(PANEL_ID)
  await dispose()
  for (const slot of ['sidebar.panellist', 'main'] as const) expect(b.ctx.slots.entries(slot)).toEqual([])
  expect(b.unmount).toHaveBeenCalledOnce()
})

it('passes Remote answers to the page and reduces failed calls', async () => {
  const b = await fixture()
  await mountDouyin(b.ctx, contribution)
  const face = page(b.ctx)
  expect(await face.works({ limit: 20, offset: 0, text: '早起' })).toEqual({ status: 'listed', total: 0, works: [] })
  expect(b.calls.works).toHaveBeenCalledWith({ limit: 20, offset: 0, text: '早起' })
  expect(await face.work('7001')).toEqual({ status: 'error' })
  expect(await face.analyze('https://v.douyin.com/abc/')).toEqual({ status: 'queued', awemeId: '7001' })
  expect(await face.retry('7001', true)).toEqual({ status: 'queued' })
  expect(b.calls.retry).toHaveBeenCalledWith('7001', true)
  expect(await face.cancel('7001')).toEqual({ status: 'cancelled' })
  expect(await face.removeWork('7001')).toEqual({ status: 'removed' })
  expect(await face.markdown('7001')).toEqual({ status: 'markdown', text: '# a' })
  expect(await face.reveal('7001')).toEqual({ status: 'shown' })
  expect(await face.addCreator('https://www.douyin.com/user/a', 6, 5)).toEqual({ status: 'unavailable' })
  expect(b.calls.addCreator).toHaveBeenCalledWith('https://www.douyin.com/user/a', 6, 5)
  expect(await face.updateCreator('a', { enabled: false })).toEqual({ status: 'not-found' })
  expect(b.calls.updateCreator).toHaveBeenCalledWith('a', { enabled: false })
  expect(await face.removeCreator('a')).toEqual({ status: 'removed' })
  expect(await face.checkNow('a')).toEqual({ status: 'scheduled' })
  expect(await face.openDouyin()).toEqual({ status: 'signed-in' })
  expect(await face.signOut()).toEqual({ status: 'signed-out' })
})

it('saves a Markdown file through the platform, and reports cancellation and failure', async () => {
  const b = await fixture()
  await mountDouyin(b.ctx, contribution)
  const face = page(b.ctx)
  expect(await face.saveMarkdown('# a', 'douyin-7001.md')).toBe('failed')
  const save = vi.fn(async (file: { read: () => Promise<Blob> }, _mode: string) => {
    expect(await (await file.read()).text()).toBe('# a')
    return { status: 'saved' }
  })
  const files = { canSaveAs: true, save }
  b.ctx.provide('fileActions', files as never)
  expect(await face.saveMarkdown('# a', 'douyin-7001.md')).toBe('saved')
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ name: 'douyin-7001.md', mediaType: 'text/markdown' }), 'saveAs')
  files.canSaveAs = false
  save.mockResolvedValueOnce({ status: 'cancelled' })
  expect(await face.saveMarkdown('# a', 'douyin-7001.md')).toBe('cancelled')
  expect(save).toHaveBeenLastCalledWith(expect.anything(), 'download')
  save.mockRejectedValueOnce(new Error('disk full'))
  expect(await face.saveMarkdown('# a', 'douyin-7001.md')).toBe('failed')
})

it('follows one overview stream while any page watches it', async () => {
  const b = await fixture()
  await mountDouyin(b.ctx, contribution)
  const face = page(b.ctx)
  const views = face.hooks.bobDouyinOverview
  expect(views.getSnapshot()).toEqual({ state: 'loading' })
  const first = face.watch()
  const second = face.watch()
  expect(b.streams).toHaveLength(1)
  const [stream] = b.streams as [FakeStream]
  expect(b.calls.follow).toHaveBeenCalledWith(stream.signal)
  expect(stream.options.name).toBe('Douyin overview')
  expect(stream.options.ended()).toEqual(new RemoteStreamCarrierError('Douyin overview stream ended'))
  stream.options.carrierFailed()
  expect(views.getSnapshot()).toEqual({ state: 'down' })
  stream.options.carrierFailed()
  expect(views.getSnapshot()).toEqual({ state: 'down' })
  stream.push(OVERVIEW)
  await vi.waitFor(() => { expect(views.getSnapshot()).toEqual({ state: 'ready', overview: OVERVIEW }) })
  expect(stream.accepted).toBe(1)
  stream.options.carrierFailed()
  expect(views.getSnapshot()).toEqual({ state: 'down', overview: OVERVIEW })
  first()
  first()
  expect(stream.signal.aborted).toBe(false)
  second()
  expect(views.getSnapshot()).toEqual({ state: 'loading' })
  expect(stream.signal.aborted).toBe(true)
  const again = face.watch()
  expect(b.streams).toHaveLength(2)
  again()
})

it('marks the overview down when its stream fails, and closes the stream with the plugin', async () => {
  const b = await fixture()
  const dispose = await mountDouyin(b.ctx, contribution)
  const face = page(b.ctx)
  const release = face.watch()
  const [failing] = b.streams as [FakeStream]
  failing.fail(new Error('carrier lost'))
  await vi.waitFor(() => { expect(face.hooks.bobDouyinOverview.getSnapshot()).toEqual({ state: 'down' }) })
  await dispose()
  expect(failing.signal.aborted).toBe(true)
  release()
  expect(b.streams).toHaveLength(1)
})

it('loads the browser entry through its generated Remote contribution and withdraws it with the fiber', async () => {
  const b = await fixture()
  vi.doMock('@deepseek-ai/dsh-bob-douyin/remote', () => ({ default: contribution }))
  const browser = await import('../src/client/index.ts')
  expect(browser.inject).toEqual(inject)
  expect(browser.PANEL_ID).toBe(PANEL_ID)
  const fiber = b.ctx.plugin({ inject: [...browser.inject], apply: browser.apply })
  await fiber
  expect(b.ctx.slots.entries('main')).toHaveLength(1)
  expect(b.ctx.slots.entries('sidebar.panellist')).toHaveLength(1)
  await fiber.dispose()
  expect(b.ctx.slots.entries('main')).toEqual([])
  expect(b.ctx.slots.entries('sidebar.panellist')).toEqual([])
  expect(b.unmount).toHaveBeenCalledOnce()
})

it('draws the sidebar icon at the requested size', () => {
  const { container } = render(<DouyinIcon {...{ size: 18 } as Parameters<typeof DouyinIcon>[0]} />)
  expect(container.querySelector('svg')?.getAttribute('width')).toBe('18')
})
