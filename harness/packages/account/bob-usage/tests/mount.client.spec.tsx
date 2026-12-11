// @vitest-environment jsdom
/** The browser half: Remote mounting, the panel and Session panel registrations, the page operations, and the cost streams. */
import assert from 'node:assert/strict'
import { Context, Service } from '@deepseek-ai/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { brandString } from '@deepseek-ai/dsh-brand'
import { RemoteStreamCarrierError } from '@deepseek-ai/dsh-api-gateway/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { RemoteError, type TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { inject, mountUsage, PANEL_ID } from '../src/client/mount.ts'
import type { TaskCostInjected } from '../src/client/TaskCost.tsx'
import { UsageIcon } from '../src/client/UsageIcon.tsx'
import type { UsagePageInjected } from '../src/client/UsagePage.tsx'
import type { BobTaskCost, BobUsageFailure } from '../src/types.ts'

const contribution: TypertRemoteContribution = { package: '@deepseek-ai/dsh-bob-usage', descriptors: [] }
const SESSION = brandString<SessionId>('session')
const OTHER = brandString<SessionId>('other')
const COST: BobTaskCost = { status: 'ready', currency: 'CNY', requests: [], total: 0, estimated: false }
const FAILED = { ok: false, error: new RemoteError('gateway/internal', 'connection lost', {}) }

type Item = BobTaskCost | BobUsageFailure

interface StreamOptions {
  readonly name: string
  readonly open: (signal: AbortSignal) => unknown
  readonly ended: () => Error
  readonly carrierFailed: () => void
}

/** One controllable cost stream, standing in for the Gateway-owned carrier. */
class FakeStream {
  readonly signal: AbortSignal
  accepted = 0
  private readonly controller = new AbortController()
  private readonly items: Item[] = []
  private wake: (() => void) | undefined
  private done = false
  private failure: Error | undefined

  constructor(readonly options: StreamOptions) {
    this.signal = this.controller.signal
    options.open(this.signal)
  }

  push(item: Item): void {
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

  async *[Symbol.asyncIterator](): AsyncIterator<{ readonly value: Item; readonly accept: () => void }> {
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
  vi.doUnmock('@deepseek-ai/dsh-bob-usage/remote')
})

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
    logs: vi.fn(() => Promise.resolve<unknown>({ ok: true, value: { status: 'signed-out' } })),
    daily: vi.fn(() => Promise.resolve<unknown>(FAILED)),
    exportLogs: vi.fn(() => Promise.resolve<unknown>({ ok: true, value: { status: 'exported', csv: 'a', rows: 1, truncated: false } })),
    exportDaily: vi.fn(() => Promise.resolve<unknown>(FAILED)),
    limits: vi.fn(() => Promise.resolve<unknown>({ ok: true, value: { task: 1, daily: null, currency: 'CNY' } })),
    setLimits: vi.fn(() => Promise.resolve<unknown>({ ok: true, value: {} })),
    watchTask: vi.fn((_sessionId: SessionId, _signal: AbortSignal) => ({})),
  }
  ctx.provide('remote.bobUsage', calls as never)
  ctx.provide('locale', new LocaleRuntime(ctx))
  await ctx.plugin(SlotRegistry)
  ctx.slots.register({
    name: 'root',
    children: {
      'sidebar.panellist': { kind: 'list', scope: 'root' },
      'main': { kind: 'keyed', scope: 'root' },
      'conversation.session.panel.section': { kind: 'list', scope: 'session' },
      'conversation.session.panel.section.actions': { kind: 'keyed', scope: 'session' },
    },
  } as never, () => null)
  return { ctx, streams, unmount, calls }
}

function pageFace(value: Record<string, unknown>): asserts value is Record<string, unknown> & UsagePageInjected {
  assert(typeof value.saveCsv === 'function')
}

function costFace(value: Record<string, unknown>): asserts value is Record<string, unknown> & TaskCostInjected {
  assert(typeof value.watch === 'function')
}

function page(ctx: Context): UsagePageInjected {
  const entry = ctx.slots.entries('main')[0]
  assert(entry !== undefined && typeof entry.inject === 'function')
  const face = entry.inject()
  pageFace(face)
  return face
}

function costs(ctx: Context): TaskCostInjected {
  const entry = ctx.slots.entries('conversation.session.panel.section')[0]
  assert(entry !== undefined && typeof entry.inject === 'function')
  const face = entry.inject()
  costFace(face)
  return face
}

it('registers the panel, the page and the Cost section with its total, and withdraws them before the Remote', async () => {
  const b = await fixture()
  const dispose = await mountUsage(b.ctx, contribution)
  expect(inject).toEqual(['remote', 'slots', 'locale'])
  const [panel] = b.ctx.slots.entries('sidebar.panellist')
  expect([panel?.options.id, panel?.options.order, panel?.locale]).toEqual([PANEL_ID, 20, 'bobUsage'])
  expect((panel?.options.label as () => string)()).toBe('Usage')
  expect(b.ctx.slots.entries('main')[0]?.options.key).toBe(PANEL_ID)
  const [section] = b.ctx.slots.entries('conversation.session.panel.section')
  expect([section?.options.id, section?.options.order]).toEqual(['bob-usage', 410])
  expect((section?.options.label as () => string)()).toBe('Cost')
  const [total] = b.ctx.slots.entries('conversation.session.panel.section.actions')
  expect(total?.options.key).toBe('bob-usage')
  expect(typeof total?.inject === 'function' ? total.inject() : undefined).toEqual({ hooks: costs(b.ctx).hooks })
  await dispose()
  for (const slot of ['sidebar.panellist', 'main', 'conversation.session.panel.section', 'conversation.session.panel.section.actions'] as const) {
    expect(b.ctx.slots.entries(slot)).toEqual([])
  }
  expect(b.unmount).toHaveBeenCalledOnce()
})

it('passes Remote answers to the page and reduces failed calls', async () => {
  const b = await fixture()
  await mountUsage(b.ctx, contribution)
  const face = page(b.ctx)
  const daily = { days: 7, utcOffsetMinutes: 0, onlyBobWork: true }
  expect(await face.logs({ page: 1, start: 0, end: 1, onlyBobWork: true })).toEqual({ status: 'signed-out' })
  expect(await face.daily(daily)).toEqual({ status: 'error' })
  expect(await face.exportLogs({ start: 0, end: 1, onlyBobWork: true, utcOffsetMinutes: 0 }, ['a'])).toMatchObject({ status: 'exported' })
  expect(await face.exportDaily(daily, ['a'])).toEqual({ status: 'error' })
  expect(await face.limits()).toEqual({ task: 1, daily: null, currency: 'CNY' })
  b.calls.limits.mockResolvedValueOnce(FAILED)
  expect(await face.limits()).toBeUndefined()
  expect(await face.setLimits({ task: 1, daily: null, currency: 'CNY' })).toBe(true)
  b.calls.setLimits.mockResolvedValueOnce(FAILED)
  expect(await face.setLimits({ task: 1, daily: null, currency: 'CNY' })).toBe(false)
  expect(b.calls.daily).toHaveBeenCalledWith(daily)
})

it('saves a CSV file through the platform, and reports cancellation and failure', async () => {
  const b = await fixture()
  await mountUsage(b.ctx, contribution)
  const face = page(b.ctx)
  expect(await face.saveCsv('a,b', 'usage.csv')).toBe('failed')
  const save = vi.fn(async (file: { read: () => Promise<Blob> }, _mode: string) => {
    expect(await (await file.read()).text()).toBe('a,b')
    return { status: 'saved' }
  })
  const files = { canSaveAs: true, save }
  b.ctx.provide('fileActions', files as never)
  expect(await face.saveCsv('a,b', 'usage.csv')).toBe('saved')
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ name: 'usage.csv', mediaType: 'text/csv' }), 'saveAs')
  files.canSaveAs = false
  save.mockResolvedValueOnce({ status: 'cancelled' })
  expect(await face.saveCsv('a,b', 'usage.csv')).toBe('cancelled')
  expect(save).toHaveBeenLastCalledWith(expect.anything(), 'download')
  save.mockRejectedValueOnce(new Error('disk full'))
  expect(await face.saveCsv('a,b', 'usage.csv')).toBe('failed')
})

it('follows one stream per watched Session until its last watch ends', async () => {
  const b = await fixture()
  await mountUsage(b.ctx, contribution)
  const face = costs(b.ctx)
  const views = face.hooks.bobUsageTasks
  const first = face.watch(SESSION)
  const second = face.watch(SESSION)
  expect(b.streams).toHaveLength(1)
  const [stream] = b.streams as [FakeStream]
  expect(b.calls.watchTask).toHaveBeenCalledWith(SESSION, stream.signal)
  expect(stream.options.ended()).toEqual(new RemoteStreamCarrierError('Task cost stream ended'))
  expect(views.getSnapshot()).toEqual({ [SESSION]: { state: 'loading' } })
  stream.options.carrierFailed()
  expect(views.getSnapshot()).toEqual({ [SESSION]: { state: 'down' } })
  stream.push(COST)
  await vi.waitFor(() => { expect(views.getSnapshot()).toEqual({ [SESSION]: { state: 'ready', cost: COST } }) })
  expect(stream.accepted).toBe(1)
  stream.options.carrierFailed()
  expect(views.getSnapshot()).toEqual({ [SESSION]: { state: 'down', cost: COST } })
  first()
  first()
  expect(stream.signal.aborted).toBe(false)
  second()
  expect(views.getSnapshot()).toEqual({})
  expect(stream.signal.aborted).toBe(true)
  stream.options.carrierFailed()
  expect(views.getSnapshot()).toEqual({})
})

it('marks a Session down when its stream fails, and closes every stream with the plugin', async () => {
  const b = await fixture()
  const dispose = await mountUsage(b.ctx, contribution)
  const face = costs(b.ctx)
  face.watch(SESSION)
  face.watch(OTHER)
  const [failing, open] = b.streams as [FakeStream, FakeStream]
  failing.fail(new Error('carrier lost'))
  await vi.waitFor(() => { expect(face.hooks.bobUsageTasks.getSnapshot()[SESSION]).toEqual({ state: 'down' }) })
  await dispose()
  expect(open.signal.aborted).toBe(true)
})

it('loads the browser entry through its generated Remote contribution', async () => {
  const b = await fixture()
  vi.doMock('@deepseek-ai/dsh-bob-usage/remote', () => ({ default: contribution }))
  const browser = await import('../src/client/index.ts')
  expect(browser.inject).toEqual(inject)
  expect(browser.PANEL_ID).toBe(PANEL_ID)
  const fiber = b.ctx.plugin({ inject: [...browser.inject], apply: browser.apply })
  await fiber
  expect(b.ctx.slots.entries('main')).toHaveLength(1)
  await fiber.dispose()
  expect(b.ctx.slots.entries('main')).toEqual([])
  expect(b.unmount).toHaveBeenCalledOnce()
})

it('draws the sidebar icon at the requested size', () => {
  const { container } = render(<UsageIcon {...{ size: 18 } as Parameters<typeof UsageIcon>[0]} />)
  expect(container.querySelector('svg')?.getAttribute('width')).toBe('18')
})
