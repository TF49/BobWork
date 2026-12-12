/**
 * Main answers Host site browser requests over the Host IPC channel, runs only valid requests for HTTPS pages on their
 * allowed hosts within their limits, and fails a Host that sends a malformed envelope.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SiteBrowserHostRequest } from '@deepseek-ai/dsh-desktop-host/types'
import { DesktopHostProcess } from '../src/host-process.ts'
import { createSiteBrowserChannel, parseSiteBrowserHostRequest } from '../src/site-browser/channel.ts'

const roots: string[] = []
const hosts: DesktopHostProcess[] = []

afterEach(async () => {
  await Promise.all(hosts.splice(0).map(host => host.stop()))
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function hostWith(source: string, handle: (request: SiteBrowserHostRequest) => Promise<unknown>, onFailure?: (error: Error) => void) {
  const runtime = mkdtempSync(join(tmpdir(), 'dsh-site-browser-channel-'))
  roots.push(runtime)
  const packageRoot = join(runtime, 'node_modules', '@deepseek-ai', 'dsh-desktop-host')
  mkdirSync(join(packageRoot, 'lib'), { recursive: true })
  writeFileSync(join(packageRoot, 'package.json'), '{"name":"@deepseek-ai/dsh-desktop-host","type":"module"}\n')
  writeFileSync(join(packageRoot, 'lib', 'index.js'), source)
  const host = new DesktopHostProcess(process.execPath, runtime, runtime, { onFailure, channels: [createSiteBrowserChannel(handle)] })
  hosts.push(host)
  return host
}

const TARGET = { profile: 'douyin', url: 'https://www.douyin.com/user/self', allowedHosts: ['douyin.com'] }
const LOAD = { op: 'load', ...TARGET, timeoutMs: 1000 }
const CAPTURE = { op: 'capture', ...TARGET, timeoutMs: 1000, patterns: ['/aweme/v1/web/aweme/post/'], maxResponses: 5, maxBodyBytes: 1_048_576 }

it('runs valid requests in Main and answers each with its value or error', async () => {
  const handle = vi.fn(async (request: SiteBrowserHostRequest) => {
    if (request.op === 'load') return { url: request.url, html: '<html></html>' }
    throw new Error('site window failed')
  })
  const host = hostWith(`
    process.send({ type: 'starting', runId: 'c254ab28-97c9-4382-95e6-2db9c66f98c8' })
    process.once('message', authentication => {
      if (authentication.type !== 'desktop-auth') throw new Error('expected authentication')
      process.send({ type: 'site-browser', requestId: 1, request: ${JSON.stringify(LOAD)} })
      process.send({ type: 'site-browser', requestId: 2, request: ${JSON.stringify({ op: 'show', ...TARGET })} })
      process.send({ type: 'site-browser', requestId: 3, request: { ...${JSON.stringify(LOAD)}, url: 'https://example.com/' } })
      const replies = new Map()
      process.on('message', message => {
        if (message.type === 'site-browser') {
          replies.set(message.requestId, message)
          if (replies.size < 3) return
          if (replies.get(1).value.html !== '<html></html>') process.exit(9)
          if (replies.get(2).error !== 'site window failed') process.exit(8)
          if (typeof replies.get(3).error !== 'string') process.exit(7)
          process.send({ type: 'ready', url: 'http://127.0.0.1:3080/' })
        }
        if (message.type === 'shutdown') {
          process.send({ type: 'site-browser', requestId: 4, request: ${JSON.stringify(LOAD)} })
          process.on('message', late => {
            if (late.requestId !== 4 || late.error !== 'Desktop site browser is unavailable while the Host stops') process.exit(10)
            process.send({ type: 'shutdown-complete' }, () => process.disconnect())
          })
        }
      })
    })
  `, handle)
  await host.start()
  expect(handle.mock.calls.map(([request]) => request.op)).toEqual(['load', 'show'])
  await host.stop(true)
  expect(handle).toHaveBeenCalledTimes(2)
})

it.each([
  "{ type: 'site-browser', requestId: 0, request: { op: 'clear', profile: 'douyin' } }",
  "{ type: 'site-browser', requestId: 1.5, request: { op: 'clear', profile: 'douyin' } }",
  "{ type: 'site-browser', requestId: 1 }",
])('fails and terminates a Host that sends the malformed envelope %s', async (envelope) => {
  const failure = vi.fn()
  const handle = vi.fn(async () => undefined)
  const host = hostWith(`process.send(${envelope}); setInterval(() => {}, 1000)`, handle, failure)
  await expect(host.start()).rejects.toThrow('dsh desktop host sent an invalid site-browser request')
  expect(failure).toHaveBeenCalledWith(new Error('dsh desktop host sent an invalid site-browser request'))
  expect(handle).not.toHaveBeenCalled()
})

describe('request validation', () => {
  it('accepts every operation on HTTPS pages of allowed hosts and their subdomains', () => {
    const valid = [
      LOAD, { ...LOAD, url: 'https://douyin.com/', readySelector: '.user-info', scrolls: 20, timeoutMs: 120_000 },
      CAPTURE, { ...CAPTURE, scrolls: 0, maxResponses: 50, maxBodyBytes: 1_048_576 },
      { ...CAPTURE, maxResponses: 8, maxBodyBytes: 8 * 1024 * 1024 },
      { op: 'cookies', profile: 'douyin', url: 'https://www.douyin.com/' },
      { op: 'show', profile: '0', url: 'https://creator.douyin.com/', allowedHosts: [...Array.from({ length: 15 }, (_, index) => `site${String(index)}.cn`), 'douyin.com'] },
      { op: 'clear', profile: 'a'.repeat(32) },
      { ...LOAD, url: 'https://xn--fiqs8s.xn--fiqz9s/', allowedHosts: ['xn--fiqz9s.xn--fiqz9s', 'xn--fiqs8s.xn--fiqz9s'] },
    ]
    for (const request of valid) expect(parseSiteBrowserHostRequest(request)).toEqual(request)
    expect(parseSiteBrowserHostRequest({ ...LOAD, extra: 1 })).toEqual(LOAD)
  })

  it('rejects bad profiles', () => {
    for (const profile of ['', 'Douyin', '-douyin', 'dou_yin', 'dou yin', 'a'.repeat(33), '../douyin', 1]) {
      expect(() => parseSiteBrowserHostRequest({ ...LOAD, profile })).toThrow()
      expect(() => parseSiteBrowserHostRequest({ op: 'clear', profile })).toThrow()
    }
  })

  it('rejects addresses that are not HTTPS or not on an allowed host', () => {
    for (const url of [
      'http://www.douyin.com/', 'wss://www.douyin.com/', 'file:///etc/hosts', 'https://user:pw@www.douyin.com/', 'https://notdouyin.com/',
      'https://douyin.com.example.com/', 'https://example.com/?u=douyin.com', `https://www.douyin.com/${'a'.repeat(4096)}`, 'not a url',
    ]) {
      for (const request of [LOAD, CAPTURE, { op: 'show', ...TARGET }]) expect(() => parseSiteBrowserHostRequest({ ...request, url })).toThrow()
    }
    for (const url of ['http://www.douyin.com/', 'https://127.0.0.1/', 'https://localhost/', 'https://[::1]/', 'https://intranet/'])
      expect(() => parseSiteBrowserHostRequest({ op: 'cookies', profile: 'douyin', url })).toThrow()
  })

  it('rejects allowed hosts that are IP addresses, localhost, or not lowercase domain names', () => {
    for (const host of [
      '127.0.0.1', '192.168.1.1', '[::1]', '::1', 'localhost', 'app.localhost', 'com', 'Douyin.com', '*.douyin.com', '.douyin.com',
      'douyin.com.', 'dou_yin.com', 'douyin.com:443', '-douyin.com', `${'a'.repeat(64)}.com`, 'douyin.123', '',
    ]) expect(() => parseSiteBrowserHostRequest({ ...LOAD, allowedHosts: ['douyin.com', host] })).toThrow()
    for (const allowedHosts of [[], [...Array.from({ length: 16 }, (_, index) => `site${String(index)}.cn`), 'douyin.com']])
      expect(() => parseSiteBrowserHostRequest({ ...LOAD, allowedHosts })).toThrow()
    for (const [url, host] of [['https://127.0.0.1/', '127.0.0.1'], ['https://localhost/', 'localhost'], ['https://app.localhost/', 'app.localhost']])
      expect(() => parseSiteBrowserHostRequest({ ...LOAD, url, allowedHosts: [host] })).toThrow()
  })

  it('rejects oversized or malformed limits', () => {
    for (const invalid of [
      { ...LOAD, timeoutMs: 0 }, { ...LOAD, timeoutMs: 120_001 }, { ...LOAD, timeoutMs: 1.5 },
      { ...LOAD, scrolls: 21 }, { ...LOAD, scrolls: -1 }, { ...LOAD, scrolls: 0.5 },
      { ...LOAD, readySelector: '' }, { ...LOAD, readySelector: 'a'.repeat(1025) }, { ...LOAD, readySelector: undefined },
      { ...CAPTURE, patterns: [] }, { ...CAPTURE, patterns: [''] }, { ...CAPTURE, patterns: Array.from({ length: 9 }, () => '/api/') },
      { ...CAPTURE, patterns: ['a'.repeat(513)] }, { ...CAPTURE, maxResponses: 0 }, { ...CAPTURE, maxResponses: 51 },
      { ...CAPTURE, maxBodyBytes: 0 }, { ...CAPTURE, maxBodyBytes: 8 * 1024 * 1024 + 1 },
      { ...CAPTURE, maxResponses: 50, maxBodyBytes: 2 * 1024 * 1024 },
      { op: 'open', ...TARGET }, null,
    ]) expect(() => parseSiteBrowserHostRequest(invalid)).toThrow()
  })
})
