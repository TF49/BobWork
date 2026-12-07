/**
 * The Desktop Host web search browser sends page loads and verification requests to Main over the child-process
 * channel and settles each with Main's reply, a deadline, an abort, or the loss of the channel.
 */
import { EventEmitter } from 'node:events'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WebSearchHostMessage } from '../src/types.ts'
import * as plugin from '../src/web-search.ts'

const originalProcess = process
const send = vi.fn((_message: WebSearchHostMessage, callback: (error: Error | null) => void) => {
  callback(null)
  return true
})
let channel: { connected: boolean; send: typeof send | undefined }
let events: EventEmitter
let ctx: Context

beforeEach(() => {
  vi.clearAllMocks()
  channel = { connected: true, send }
  events = new EventEmitter()
  vi.stubGlobal('process', new Proxy(originalProcess, {
    get(target, property, receiver) {
      if (property === 'on') return events.on.bind(events)
      if (property === 'off') return events.off.bind(events)
      if (property === 'send') return channel.send
      if (property === 'connected') return channel.connected
      const value: unknown = Reflect.get(target, property, receiver)
      return value
    },
  }))
  ctx = new Context()
})

afterEach(async () => {
  await ctx.fiber.dispose()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const PAGE_REQUEST = { url: 'https://www.bing.com/search?q=q', readySelector: '#b_results', timeoutMs: 1_000 }

/** The service, after its channel listeners are attached. */
async function browser(): Promise<plugin.DesktopWebSearchBrowser> {
  const service = new plugin.DesktopWebSearchBrowser(ctx)
  await ctx.plugin(() => {}).await()
  return service
}
const sent = (): WebSearchHostMessage[] => send.mock.calls.map(([message]) => message)
const reply = (requestId: number, body: { value?: unknown; error?: string }): void => {
  events.emit('message', { type: 'web-search', requestId, ...body })
}

describe('DesktopWebSearchBrowser', () => {
  it('sends a load to Main and returns the page Main read', async () => {
    const service = await browser()
    const loading = service.load(PAGE_REQUEST)
    expect(sent()).toEqual([{ type: 'web-search', requestId: 1, request: { op: 'load', ...PAGE_REQUEST } }])
    reply(1, { value: { url: 'https://www.bing.com/search?q=q', html: '<html></html>' } })
    await expect(loading).resolves.toEqual({ url: 'https://www.bing.com/search?q=q', html: '<html></html>' })
  })

  it('rejects a page reply of another form', async () => {
    const service = await browser()
    for (const value of [null, 'page', { url: 'u' }, { url: 1, html: '' }]) {
      const loading = service.load(PAGE_REQUEST)
      reply(sent().at(-1)!.requestId, { value })
      await expect(loading).rejects.toThrow('Desktop web search returned an invalid page')
    }
  })

  it('asks Main to show a verification and returns whether the user completed it', async () => {
    const service = await browser()
    const verifying = service.verify('https://www.baidu.com/s?wd=q')
    expect(sent()).toEqual([{ type: 'web-search', requestId: 1, request: { op: 'verify', url: 'https://www.baidu.com/s?wd=q' } }])
    reply(1, { value: true })
    await expect(verifying).resolves.toBe(true)
    const invalid = service.verify('https://www.baidu.com/s?wd=q')
    reply(2, { value: 'yes' })
    await expect(invalid).rejects.toThrow('invalid verification result')
  })

  it('rejects with the error Main reports and ignores replies it did not ask for', async () => {
    const service = await browser()
    const loading = service.load(PAGE_REQUEST)
    events.emit('message', { type: 'shared-texture', requestId: 1, value: {} })
    events.emit('message', { type: 'web-search', requestId: 'one', value: {} })
    events.emit('message', null)
    reply(99, { value: {} })
    reply(1, { error: 'The search page did not load in time' })
    await expect(loading).rejects.toThrow('The search page did not load in time')
  })

  it('rejects a load whose reply misses the page deadline and its margin', async () => {
    vi.useFakeTimers()
    const service = await browser()
    const loading = service.load(PAGE_REQUEST)
    const settled = expect(loading).rejects.toThrow('Desktop web search request timed out')
    await vi.advanceTimersByTimeAsync(PAGE_REQUEST.timeoutMs + 5_000)
    await settled
  })

  it('stops waiting when the caller aborts, before or after sending', async () => {
    const service = await browser()
    const aborted = new AbortController()
    aborted.abort(new Error('stop'))
    await expect(service.load(PAGE_REQUEST, aborted.signal)).rejects.toThrow('stop')
    expect(send).not.toHaveBeenCalled()
    const controller = new AbortController()
    const loading = service.load(PAGE_REQUEST, controller.signal)
    controller.abort(new Error('later'))
    await expect(loading).rejects.toThrow('later')
  })

  it('fails without a connected channel or when sending fails', async () => {
    const service = await browser()
    channel.connected = false
    await expect(service.load(PAGE_REQUEST)).rejects.toThrow('Desktop web search is unavailable')
    channel = { connected: true, send: undefined }
    await expect(service.load(PAGE_REQUEST)).rejects.toThrow('Desktop web search is unavailable')
    channel = { connected: true, send: vi.fn((_message, callback) => { callback(new Error('channel closed')); return false }) }
    await expect(service.load(PAGE_REQUEST)).rejects.toThrow('channel closed')
  })

  it('rejects unsettled requests when the channel disconnects or the service is disposed', async () => {
    const service = await browser()
    const first = service.verify('https://www.baidu.com/s?wd=q')
    events.emit('disconnect')
    await expect(first).rejects.toThrow('Desktop web search disconnected')
    const second = service.verify('https://www.baidu.com/s?wd=q')
    await ctx.fiber.dispose()
    await expect(second).rejects.toThrow('Desktop web search stopped')
    expect(events.listenerCount('message')).toBe(0)
  })

  it('provides itself as ctx.webSearchBrowser', async () => {
    await ctx.plugin(plugin)
    expect([plugin.name, ctx.get('webSearchBrowser')]).toEqual(['desktop-web-search', expect.any(plugin.DesktopWebSearchBrowser)])
  })
})
