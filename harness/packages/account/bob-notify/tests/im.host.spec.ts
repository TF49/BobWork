/** Group robot webhooks: which addresses are accepted, how they are masked, and the messages each platform receives. */
import { createHmac } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ImPushError, maskAddress, parseWebhook, pushText, type ImTarget } from '../src/im.ts'

const WECOM = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abcd-1234'
const FEISHU = 'https://open.feishu.cn/open-apis/bot/v2/hook/token-5678'
const DINGTALK = 'https://oapi.dingtalk.com/robot/send?access_token=tok-9012'
const NOW = 1_765_000_000_123

let fetchMock: ReturnType<typeof vi.fn<(url: URL, init: RequestInit) => Promise<Response>>>
beforeEach(() => {
  fetchMock = vi.fn((_url: URL, _init: RequestInit) => Promise.resolve(Response.json({ errcode: 0, errmsg: 'ok' })))
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => { vi.unstubAllGlobals() })

function sent(): { url: URL; body: unknown; init: RequestInit } {
  const [url, init] = fetchMock.mock.calls.at(-1)!
  return { url, init, body: JSON.parse(init.body as string) }
}

it('accepts only HTTPS webhooks of the chosen platform that carry a token', () => {
  expect(parseWebhook('wecom', ` ${WECOM} `)?.href).toBe(WECOM)
  expect(parseWebhook('feishu', FEISHU)?.href).toBe(FEISHU)
  expect(parseWebhook('feishu', 'https://open.larksuite.com/open-apis/bot/v2/hook/abc')?.hostname).toBe('open.larksuite.com')
  expect(parseWebhook('dingtalk', DINGTALK)?.href).toBe(DINGTALK)
  for (const [kind, address] of [
    ['wecom', 'not a url'],
    ['wecom', WECOM.replace('https:', 'http:')],
    ['wecom', 'https://user:pass@qyapi.weixin.qq.com/cgi-bin/webhook/send?key=a'],
    ['wecom', 'https://qyapi.weixin.qq.com:8443/cgi-bin/webhook/send?key=a'],
    ['wecom', 'https://evil.example/cgi-bin/webhook/send?key=a'],
    ['wecom', 'https://qyapi.weixin.qq.com/cgi-bin/other?key=a'],
    ['wecom', 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send'],
    ['wecom', 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=%20'],
    ['feishu', WECOM],
    ['dingtalk', 'https://oapi.dingtalk.com/robot/send?access_token='],
  ] as const) expect(parseWebhook(kind, address)).toBeUndefined()
})

it('masks a saved address to its host and the last four characters of its token', () => {
  expect(maskAddress({ id: '1', kind: 'wecom', url: WECOM })).toBe('qyapi.weixin.qq.com · …1234')
  expect(maskAddress({ id: '2', kind: 'feishu', url: FEISHU })).toBe('open.feishu.cn · …5678')
  expect(maskAddress({ id: '3', kind: 'dingtalk', url: DINGTALK })).toBe('oapi.dingtalk.com · …9012')
})

it('sends each platform its text message, signed when the robot has a secret', async () => {
  await pushText({ id: '1', kind: 'wecom', url: WECOM }, 'hello', { timeoutMs: 1000, now: NOW })
  expect(sent().url.href).toBe(WECOM)
  expect(sent().body).toEqual({ msgtype: 'text', text: { content: 'hello' } })
  expect(sent().init).toMatchObject({ method: 'POST', redirect: 'error' })

  await pushText({ id: '2', kind: 'feishu', url: FEISHU }, 'hello', { timeoutMs: 1000, now: NOW })
  expect(sent().body).toEqual({ msg_type: 'text', content: { text: 'hello' } })
  await pushText({ id: '2', kind: 'feishu', url: FEISHU, secret: 's' }, 'hello', { timeoutMs: 1000, now: NOW })
  const seconds = String(Math.floor(NOW / 1000))
  expect(sent().body).toEqual({
    msg_type: 'text', content: { text: 'hello' }, timestamp: seconds,
    sign: createHmac('sha256', `${seconds}\ns`).update('').digest('base64'),
  })

  await pushText({ id: '3', kind: 'dingtalk', url: DINGTALK }, 'hello', { timeoutMs: 1000, now: NOW })
  expect(sent().url.searchParams.has('sign')).toBe(false)
  await pushText({ id: '3', kind: 'dingtalk', url: DINGTALK, secret: 's' }, 'hello', { timeoutMs: 1000, now: NOW })
  expect(sent().url.searchParams.get('timestamp')).toBe(String(NOW))
  expect(sent().url.searchParams.get('sign')).toBe(createHmac('sha256', 's').update(`${String(NOW)}\ns`).digest('base64'))
  expect(sent().body).toEqual({ msgtype: 'text', text: { content: 'hello' } })
})

it('reports a refused or failed message', async () => {
  const target: ImTarget = { id: '1', kind: 'feishu', url: FEISHU }
  const push = () => pushText(target, 'x', { timeoutMs: 1000, now: NOW })
  fetchMock.mockRejectedValueOnce(new Error('offline'))
  await expect(push()).rejects.toEqual(new ImPushError('offline'))
  fetchMock.mockRejectedValueOnce('reset')
  await expect(push()).rejects.toThrow('reset')
  fetchMock.mockResolvedValueOnce(new Response('busy', { status: 503 }))
  await expect(push()).rejects.toThrow('HTTP 503')
  fetchMock.mockResolvedValueOnce(new Response('<html>'))
  await expect(push()).rejects.toThrow('unexpected answer')
  fetchMock.mockResolvedValueOnce(new Response('null'))
  await expect(push()).rejects.toThrow('unexpected answer')
  fetchMock.mockResolvedValueOnce(Response.json({ code: 19021, msg: 'sign match fail' }))
  await expect(push()).rejects.toThrow('sign match fail')
  fetchMock.mockResolvedValueOnce(Response.json({ errcode: 93000, errmsg: '' }))
  await expect(push()).rejects.toThrow('error 93000')
  fetchMock.mockResolvedValueOnce(Response.json({ code: 0 }))
  await expect(push()).resolves.toBeUndefined()
})
