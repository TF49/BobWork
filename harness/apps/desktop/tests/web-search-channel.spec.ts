/**
 * Main answers Host web search requests over the Host IPC channel, runs only valid requests for search engine pages,
 * and fails a Host that sends a malformed envelope.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WebSearchHostRequest } from '@deepseek-ai/dsh-desktop-host/types'
import { DesktopHostProcess } from '../src/host-process.ts'
import { createWebSearchChannel, parseWebSearchHostRequest } from '../src/web-search/channel.ts'

const roots: string[] = []
const hosts: DesktopHostProcess[] = []

afterEach(async () => {
  await Promise.all(hosts.splice(0).map(host => host.stop()))
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function hostWith(source: string, handle: (request: WebSearchHostRequest) => Promise<unknown>, onFailure?: (error: Error) => void) {
  const runtime = mkdtempSync(join(tmpdir(), 'dsh-web-search-channel-'))
  roots.push(runtime)
  const packageRoot = join(runtime, 'node_modules', '@deepseek-ai', 'dsh-desktop-host')
  mkdirSync(join(packageRoot, 'lib'), { recursive: true })
  writeFileSync(join(packageRoot, 'package.json'), '{"name":"@deepseek-ai/dsh-desktop-host","type":"module"}\n')
  writeFileSync(join(packageRoot, 'lib', 'index.js'), source)
  const host = new DesktopHostProcess(process.execPath, runtime, runtime, { onFailure, channels: [createWebSearchChannel(handle)] })
  hosts.push(host)
  return host
}

const LOAD = { op: 'load', url: 'https://www.bing.com/search?q=q', readySelector: '#b_results', timeoutMs: 1000 }

it('runs valid requests in Main and answers each with its value or error', async () => {
  const handle = vi.fn(async (request: WebSearchHostRequest) => {
    if (request.op === 'verify') throw new Error('verification window failed')
    return { url: request.url, html: '<html></html>' }
  })
  const host = hostWith(`
    process.send({ type: 'starting', runId: 'c254ab28-97c9-4382-95e6-2db9c66f98c8' })
    process.once('message', authentication => {
      if (authentication.type !== 'desktop-auth') throw new Error('expected authentication')
      process.send({ type: 'web-search', requestId: 1, request: ${JSON.stringify(LOAD)} })
      process.send({ type: 'web-search', requestId: 2, request: { op: 'verify', url: 'https://www.baidu.com/s?wd=q' } })
      process.send({ type: 'web-search', requestId: 3, request: { ...${JSON.stringify(LOAD)}, url: 'https://example.com/' } })
      const replies = new Map()
      process.on('message', message => {
        if (message.type === 'web-search') {
          replies.set(message.requestId, message)
          if (replies.size < 3) return
          if (replies.get(1).value.html !== '<html></html>') process.exit(9)
          if (replies.get(2).error !== 'verification window failed') process.exit(8)
          if (typeof replies.get(3).error !== 'string') process.exit(7)
          process.send({ type: 'ready', url: 'http://127.0.0.1:3080/' })
        }
        if (message.type === 'shutdown') {
          process.send({ type: 'web-search', requestId: 4, request: ${JSON.stringify(LOAD)} })
          process.on('message', late => {
            if (late.requestId !== 4 || late.error !== 'Desktop web search is unavailable while the Host stops') process.exit(10)
            process.send({ type: 'shutdown-complete' }, () => process.disconnect())
          })
        }
      })
    })
  `, handle)
  await host.start()
  expect(handle.mock.calls.map(([request]) => request.op)).toEqual(['load', 'verify'])
  await host.stop(true)
  expect(handle).toHaveBeenCalledTimes(2)
})

it.each([
  "{ type: 'web-search', requestId: 0, request: { op: 'verify', url: 'https://www.bing.com/' } }",
  "{ type: 'web-search', requestId: 1.5, request: { op: 'verify', url: 'https://www.bing.com/' } }",
  "{ type: 'web-search', requestId: 1 }",
])('fails and terminates a Host that sends the malformed envelope %s', async (envelope) => {
  const failure = vi.fn()
  const handle = vi.fn(async () => undefined)
  const host = hostWith(`process.send(${envelope}); setInterval(() => {}, 1000)`, handle, failure)
  await expect(host.start()).rejects.toThrow('dsh desktop host sent an invalid web-search request')
  expect(failure).toHaveBeenCalledWith(new Error('dsh desktop host sent an invalid web-search request'))
  expect(handle).not.toHaveBeenCalled()
})

describe('request validation', () => {
  it('accepts loads and verifications of HTTPS search engine pages only', () => {
    expect(parseWebSearchHostRequest(LOAD)).toEqual(LOAD)
    expect(parseWebSearchHostRequest({ op: 'verify', url: 'https://bioc-static.cdn.bcebos.com/pages/ds_svcp.html' }))
      .toEqual({ op: 'verify', url: 'https://bioc-static.cdn.bcebos.com/pages/ds_svcp.html' })
    for (const invalid of [
      { ...LOAD, url: 'https://example.com/' }, { ...LOAD, url: 'http://www.bing.com/' }, { ...LOAD, url: `https://www.bing.com/${'a'.repeat(4096)}` },
      { ...LOAD, readySelector: '' }, { ...LOAD, timeoutMs: 0 }, { ...LOAD, timeoutMs: 120_001 }, { ...LOAD, timeoutMs: 1.5 },
      { op: 'verify', url: 'file:///etc/hosts' }, { op: 'open', url: 'https://www.bing.com/' }, null,
    ])
      expect(() => parseWebSearchHostRequest(invalid)).toThrow()
  })
})
