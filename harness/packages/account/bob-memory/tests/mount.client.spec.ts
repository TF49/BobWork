// @vitest-environment jsdom
/** The browser half: Remote mounting, the section and its count, the memory list streams, and withdrawal with the plugin. */
import assert from 'node:assert/strict'
import { Context, Service } from '@deepseek-ai/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { RemoteStreamCarrierError } from '@deepseek-ai/dsh-api-gateway/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { RemoteError, type TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import type { MemorySectionInjected } from '../src/client/MemorySection.tsx'
import { inject, mountMemory } from '../src/client/mount.ts'
import type { BobMemoryId, BobMemoryListing } from '../src/types.ts'

const contribution: TypertRemoteContribution = { package: '@deepseek-ai/dsh-bob-memory', descriptors: [] }
const DRAFT = { title: 'Port', content: 'The port is 3100.', kind: 'fact', keywords: [] } as const
const ID = brandString<BobMemoryId>('mem_a_00000001')

interface StreamOptions {
  readonly name: string
  readonly open: (signal: AbortSignal) => unknown
  readonly ended: () => Error
  readonly carrierFailed: () => void
}

/** One controllable memory list stream, standing in for the Gateway-owned carrier. */
class FakeStream {
  readonly signal: AbortSignal
  accepted = 0
  private readonly controller = new AbortController()
  private readonly items: BobMemoryListing[] = []
  private wake: (() => void) | undefined
  private done = false
  private failure: Error | undefined

  constructor(readonly options: StreamOptions) {
    this.signal = this.controller.signal
    options.open(this.signal)
  }

  push(listing: BobMemoryListing): void {
    this.items.push(listing)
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

  async *[Symbol.asyncIterator](): AsyncIterator<{ readonly value: BobMemoryListing; readonly accept: () => void }> {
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
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  vi.doUnmock('@deepseek-ai/dsh-bob-memory/remote')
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
    watch: vi.fn((_directory: string, _signal: AbortSignal) => ({})),
    save: vi.fn(() => Promise.resolve<unknown>({ ok: true, value: {} })),
    edit: vi.fn(() => Promise.resolve<unknown>({ ok: false, error: new RemoteError('bobMemory/rejected', 'secret', { reason: 'MEMORY_SECRET' }) })),
    forget: vi.fn(() => Promise.resolve<unknown>({ ok: true, value: undefined })),
  }
  ctx.provide('remote.bobMemory', calls as never)
  ctx.provide('locale', new LocaleRuntime(ctx))
  await ctx.plugin(SlotRegistry)
  ctx.slots.register({
    name: 'root',
    children: {
      'conversation.session.panel.section': { kind: 'list', scope: 'session' },
      'conversation.session.panel.section.actions': { kind: 'keyed', scope: 'session' },
    },
  } as never, () => null)
  return { ctx, streams, unmount, calls }
}

function sectionFace(value: Record<string, unknown>): asserts value is Record<string, unknown> & MemorySectionInjected {
  assert(typeof value.watch === 'function')
}

function injected(ctx: Context): MemorySectionInjected {
  const entry = ctx.slots.entries('conversation.session.panel.section')[0]
  assert(entry !== undefined && typeof entry.inject === 'function')
  const face = entry.inject()
  sectionFace(face)
  return face
}

const listing = (path: string): BobMemoryListing => ({ project: { key: 'k', path }, memories: [], unreadable: [] })

it('registers the section and its count, reduces Remote answers, and withdraws both before the Remote', async () => {
  const b = await fixture()
  const dispose = await mountMemory(b.ctx, contribution)
  expect(inject).toEqual(['remote', 'slots', 'locale'])
  const [section] = b.ctx.slots.entries('conversation.session.panel.section')
  expect([section?.options.id, section?.options.order, section?.locale]).toEqual(['bob-memory', 400, 'bobMemory'])
  expect((section?.options.label as () => string)()).toBe('Memory')
  const [count] = b.ctx.slots.entries('conversation.session.panel.section.actions')
  expect(count?.options.key).toBe('bob-memory')
  const face = injected(b.ctx)
  expect(typeof count?.inject === 'function' ? count.inject() : undefined).toEqual({ hooks: face.hooks })
  expect(await face.save('/work/app', DRAFT)).toEqual({ ok: true })
  expect(await face.edit('/work/app', ID, { title: 'Port', content: 'sk-…' })).toEqual({ ok: false, failure: 'MEMORY_SECRET' })
  b.calls.save.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'connection lost', {}) })
  expect(await face.save('/work/app', DRAFT)).toEqual({ ok: false, failure: 'other' })
  expect(await face.forget('/work/app', ID)).toBe(true)
  b.calls.forget.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'connection lost', {}) })
  expect(await face.forget('/work/app', ID)).toBe(false)
  await dispose()
  expect(b.ctx.slots.entries('conversation.session.panel.section')).toEqual([])
  expect(b.ctx.slots.entries('conversation.session.panel.section.actions')).toEqual([])
  expect(b.unmount).toHaveBeenCalledOnce()
})

it('follows one stream per watched directory until its last watch ends', async () => {
  const b = await fixture()
  await mountMemory(b.ctx, contribution)
  const face = injected(b.ctx)
  const views = face.hooks.bobMemory
  const first = face.watch('/work/app')
  const second = face.watch('/work/app')
  expect(b.streams).toHaveLength(1)
  const [stream] = b.streams as [FakeStream]
  expect(b.calls.watch).toHaveBeenCalledWith('/work/app', stream.signal)
  expect(stream.options.ended()).toEqual(new RemoteStreamCarrierError('Memory list stream ended'))
  expect(views.getSnapshot()).toEqual({ '/work/app': { state: 'loading' } })
  stream.push(listing('/work/app'))
  await vi.waitFor(() => { expect(views.getSnapshot()).toEqual({ '/work/app': { state: 'ready', listing: listing('/work/app') } }) })
  expect(stream.accepted).toBe(1)
  stream.options.carrierFailed()
  expect(views.getSnapshot()).toEqual({ '/work/app': { state: 'down', listing: listing('/work/app') } })
  first()
  first()
  expect(stream.signal.aborted).toBe(false)
  second()
  expect(views.getSnapshot()).toEqual({})
  expect(stream.signal.aborted).toBe(true)
  stream.options.carrierFailed()
  expect(views.getSnapshot()).toEqual({})
})

it('marks a directory down when its stream fails before the first list, and closes every stream with the plugin', async () => {
  const b = await fixture()
  const dispose = await mountMemory(b.ctx, contribution)
  const face = injected(b.ctx)
  face.watch('/work/app')
  face.watch('/work/other')
  const [failing, open] = b.streams as [FakeStream, FakeStream]
  failing.fail(new Error('carrier lost'))
  await vi.waitFor(() => { expect(face.hooks.bobMemory.getSnapshot()['/work/app']).toEqual({ state: 'down' }) })
  await dispose()
  expect(open.signal.aborted).toBe(true)
})

it('loads the browser entry through its generated Remote contribution', async () => {
  const b = await fixture()
  vi.doMock('@deepseek-ai/dsh-bob-memory/remote', () => ({ default: contribution }))
  const browser = await import('../src/client/index.ts')
  expect(browser.inject).toEqual(inject)
  const fiber = b.ctx.plugin({ inject: [...browser.inject], apply: browser.apply })
  await fiber
  expect(b.ctx.slots.entries('conversation.session.panel.section')).toHaveLength(1)
  await fiber.dispose()
  expect(b.ctx.slots.entries('conversation.session.panel.section')).toEqual([])
  expect(b.unmount).toHaveBeenCalledOnce()
})
