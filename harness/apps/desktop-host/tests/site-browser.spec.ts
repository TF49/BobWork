/**
 * The Desktop Host site browser sends each request to Main over the child-process channel with only the fields Main
 * reads, checks Main's reply, and settles with it, a deadline, an abort, or the loss of the channel.
 */
import { EventEmitter } from 'node:events'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SiteBrowserHostMessage } from '../src/types.ts'
import * as plugin from '../src/site-browser.ts'

const originalProcess = process
const send = vi.fn((_message: SiteBrowserHostMessage, callback: (error: Error | null) => void) => {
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

const TARGET = { profile: 'douyin', url: 'https://www.douyin.com/user/self', allowedHosts: ['douyin.com'] }
const LOAD = { ...TARGET, timeoutMs: 1_000 }
const CAPTURE = { ...TARGET, timeoutMs: 1_000, patterns: ['/aweme/v1/web/aweme/post/'], maxResponses: 5, maxBodyBytes: 1_024 }
const PAGE = { url: 'https://www.douyin.com/user/self', html: '<html></html>' }
const RESPONSE = { url: 'https://www.douyin.com/aweme/v1/web/aweme/post/', status: 200, mimeType: 'application/json', body: '{}', truncated: false }

/** The service, after its channel listeners are attached. */
async function browser(): Promise<plugin.DesktopSiteBrowser> {
  const service = new plugin.DesktopSiteBrowser(ctx)
  await ctx.plugin(() => {}).await()
  return service
}
const sent = (): SiteBrowserHostMessage[] => send.mock.calls.map(([message]) => message)
const lastId = (): number => sent().at(-1)!.requestId
const reply = (requestId: number, body: { value?: unknown; error?: string }): void => {
  events.emit('message', { type: 'site-browser', requestId, ...body })
}

describe('DesktopSiteBrowser', () => {
  it('sends a load with only the fields Main reads and returns the page Main read', async () => {
    const service = await browser()
    const request = { ...LOAD, readySelector: '.user-info', scrolls: 2, extra: 'dropped' }
    const loading = service.load(request)
    expect(sent()).toEqual([{ type: 'site-browser', requestId: 1, request: { op: 'load', ...LOAD, readySelector: '.user-info', scrolls: 2 } }])
    reply(1, { value: PAGE })
    await expect(loading).resolves.toEqual(PAGE)
    const bare = service.load(LOAD)
    expect(sent()[1]!.request).toEqual({ op: 'load', ...LOAD })
    reply(2, { value: PAGE })
    await bare
  })

  it('sends a capture and returns the page and its responses', async () => {
    const service = await browser()
    const capturing = service.capture({ ...CAPTURE, scrolls: 3 })
    expect(sent()).toEqual([{ type: 'site-browser', requestId: 1, request: { op: 'capture', ...CAPTURE, scrolls: 3 } }])
    reply(1, { value: { ...PAGE, responses: [RESPONSE] } })
    await expect(capturing).resolves.toEqual({ ...PAGE, responses: [RESPONSE] })
  })

  it('lists cookie metadata, shows a window, and clears a profile', async () => {
    const service = await browser()
    const listing = service.cookies({ profile: 'douyin', url: 'https://www.douyin.com/' })
    reply(1, { value: [{ name: 'sessionid', domain: '.douyin.com', expirationDate: 1, httpOnly: true, secure: true }, { name: 'a', domain: 'b', httpOnly: false, secure: false }] })
    await expect(listing).resolves.toEqual([
      { name: 'sessionid', domain: '.douyin.com', expirationDate: 1, httpOnly: true, secure: true }, { name: 'a', domain: 'b', httpOnly: false, secure: false },
    ])
    const showing = service.show(TARGET)
    reply(2, { value: { closed: true } })
    await expect(showing).resolves.toEqual({ closed: true })
    const clearing = service.clear({ profile: 'douyin' })
    reply(3, {})
    await expect(clearing).resolves.toBeUndefined()
    expect(sent().map(message => message.request)).toEqual([
      { op: 'cookies', profile: 'douyin', url: 'https://www.douyin.com/' }, { op: 'show', ...TARGET }, { op: 'clear', profile: 'douyin' },
    ])
  })

  it('rejects replies of another form', async () => {
    const service = await browser()
    const cases: Array<[() => Promise<unknown>, unknown]> = [
      [() => service.load(LOAD), null], [() => service.load(LOAD), { url: 'u' }],
      [() => service.capture(CAPTURE), PAGE], [() => service.capture(CAPTURE), { ...PAGE, responses: [null] }],
      [() => service.capture(CAPTURE), { ...PAGE, responses: [{ ...RESPONSE, truncated: 'no' }] }],
      [() => service.cookies({ profile: 'douyin', url: 'https://www.douyin.com/' }), {}],
      [() => service.cookies({ profile: 'douyin', url: 'https://www.douyin.com/' }), [7]],
      [() => service.cookies({ profile: 'douyin', url: 'https://www.douyin.com/' }), [{ name: 'a', domain: 'b', httpOnly: true, secure: 1 }]],
      [() => service.cookies({ profile: 'douyin', url: 'https://www.douyin.com/' }), [{ name: 'a', domain: 'b', expirationDate: '1', httpOnly: true, secure: true }]],
      [() => service.show(TARGET), { closed: false }], [() => service.show(TARGET), true],
    ]
    for (const [call, value] of cases) {
      const pending = call()
      reply(lastId(), { value })
      await expect(pending).rejects.toThrow('Desktop site browser returned an invalid reply')
    }
  })

  it('rejects with the error Main reports and ignores replies it did not ask for', async () => {
    const service = await browser()
    const loading = service.load(LOAD)
    events.emit('message', { type: 'web-search', requestId: 1, value: PAGE })
    reply(99, { value: PAGE })
    reply(1, { error: 'The site page did not load in time' })
    await expect(loading).rejects.toThrow('The site page did not load in time')
  })

  it('gives loads and captures their deadline plus a reply margin, cookies a fixed bound, and windows and clears none', async () => {
    vi.useFakeTimers()
    const service = await browser()
    const loading = expect(service.load(LOAD)).rejects.toThrow('Desktop site browser request timed out')
    const capturing = expect(service.capture({ ...CAPTURE, timeoutMs: 2_000 })).rejects.toThrow('Desktop site browser request timed out')
    const listing = expect(service.cookies({ profile: 'douyin', url: 'https://www.douyin.com/' })).rejects.toThrow('Desktop site browser request timed out')
    const showing = service.show(TARGET)
    const clearing = service.clear({ profile: 'douyin' })
    await vi.advanceTimersByTimeAsync(LOAD.timeoutMs + 5_000)
    await loading
    await vi.advanceTimersByTimeAsync(1_000)
    await capturing
    await vi.advanceTimersByTimeAsync(4_000)
    await listing
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000)
    reply(4, { value: { closed: true } })
    reply(5, {})
    await expect(Promise.all([showing, clearing])).resolves.toEqual([{ closed: true }, undefined])
  })

  it('stops waiting when the caller aborts, before or after sending', async () => {
    const service = await browser()
    const aborted = new AbortController()
    aborted.abort(new Error('stop'))
    await expect(service.capture(CAPTURE, aborted.signal)).rejects.toThrow('stop')
    expect(send).not.toHaveBeenCalled()
    const controller = new AbortController()
    const loading = service.load(LOAD, controller.signal)
    controller.abort(new Error('later'))
    await expect(loading).rejects.toThrow('later')
  })

  it('fails without a connected channel, and rejects unsettled requests when the channel disconnects or the service is disposed', async () => {
    const service = await browser()
    channel.connected = false
    await expect(service.load(LOAD)).rejects.toThrow('Desktop site browser is unavailable')
    channel.connected = true
    const first = service.show(TARGET)
    events.emit('disconnect')
    await expect(first).rejects.toThrow('Desktop site browser disconnected')
    const second = service.show(TARGET)
    await ctx.fiber.dispose()
    await expect(second).rejects.toThrow('Desktop site browser stopped')
    expect(events.listenerCount('message')).toBe(0)
  })

  it('provides itself as ctx.siteBrowser', async () => {
    await ctx.plugin(plugin)
    expect([plugin.name, ctx.get('siteBrowser')]).toEqual(['desktop-site-browser', expect.any(plugin.DesktopSiteBrowser)])
  })
})
