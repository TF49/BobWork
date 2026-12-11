/**
 * The DingTalk Stream client against a local WebSocket server: opening through the gateway, answering pings,
 * acknowledging robot messages and replying through their session webhooks, and opening again after a failure.
 */
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import { RemoteStopClient, ROBOT_TOPIC, type RemoteStopDependencies } from '../src/remote-stop.ts'

const GATEWAY = 'https://api.dingtalk.example/v1.0/gateway/connections/open'
const WEBHOOK = 'https://oapi.dingtalk.com/robot/sendBySession?session=s1'

let server: WebSocketServer
let sockets: WebSocket[]
let received: unknown[]
let gateway: (init: RequestInit) => Response | Promise<Response>
let reply: (url: URL) => Response | Promise<Response>
let fetchMock: ReturnType<typeof vi.fn<(url: string | URL, init: RequestInit) => Promise<Response>>>
const clients: RemoteStopClient[] = []

beforeEach(async () => {
  server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(server, 'listening')
  sockets = []
  received = []
  server.on('connection', (socket, request) => {
    sockets.push(socket)
    received.push({ url: request.url })
    socket.on('message', (raw: Buffer) => { received.push(JSON.parse(raw.toString('utf8'))) })
  })
  const port = (server.address() as AddressInfo).port
  gateway = () => Response.json({ endpoint: `ws://127.0.0.1:${String(port)}/connect`, ticket: 't-1' })
  reply = () => Response.json({ errcode: 0 })
  fetchMock = vi.fn(async (url: string | URL, init: RequestInit) =>
    String(url) === GATEWAY ? await gateway(init) : await reply(new URL(url)))
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(async () => {
  for (const client of clients.splice(0)) client.close()
  vi.unstubAllGlobals()
  for (const socket of server.clients) socket.terminate()
  await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
})

function start(overrides: Partial<RemoteStopDependencies> = {}) {
  const states: [string, string?][] = []
  const warn = vi.fn((_message: string) => {})
  const answer = vi.fn((text: string) => Promise.resolve(`re: ${text}`))
  const client = new RemoteStopClient({
    gateway: GATEWAY, clientId: 'ding-id', clientSecret: 'ding-secret', timeoutMs: 2_000, reconnectMs: 30,
    answer, warn, state: (state, message) => { states.push(message === undefined ? [state] : [state, message]) }, ...overrides,
  })
  clients.push(client)
  client.start()
  return { client, states, warn, answer }
}

const frame = (type: string, headers: Record<string, unknown>, data: string) => JSON.stringify({ type, headers, data })
const robotMessage = (data: unknown, messageId = 'msg-1') => frame('CALLBACK', { topic: ROBOT_TOPIC, messageId }, typeof data === 'string' ? data : JSON.stringify(data))

it('opens through the gateway with a ticket, answers pings, and acknowledges and answers robot messages', async () => {
  const { states, answer } = start()
  await vi.waitFor(() => { expect(states.at(-1)).toEqual(['connected']) })
  expect(states[0]).toEqual(['connecting'])
  const [, init] = fetchMock.mock.calls[0]!
  expect(JSON.parse(init.body as string)).toEqual({
    clientId: 'ding-id', clientSecret: 'ding-secret', ua: 'bob-work', subscriptions: [{ type: 'CALLBACK', topic: ROBOT_TOPIC }],
  })
  expect(received[0]).toEqual({ url: '/connect?ticket=t-1' })

  const socket = sockets[0]!
  socket.send(frame('SYSTEM', { topic: 'ping', messageId: 'p1' }, '{"opaque":1}'))
  await vi.waitFor(() => { expect(received).toContainEqual({ code: 200, headers: { topic: 'ping', messageId: 'p1' }, message: 'OK', data: '{"opaque":1}' }) })

  socket.send(robotMessage({ text: { content: ' 任务 ' }, sessionWebhook: WEBHOOK }))
  await vi.waitFor(() => { expect(fetchMock).toHaveBeenCalledTimes(2) })
  expect(received).toContainEqual({
    code: 200, headers: { contentType: 'application/json', messageId: 'msg-1' }, message: 'OK', data: JSON.stringify({ response: null }),
  })
  expect(answer).toHaveBeenCalledWith(' 任务 ')
  const [url, sent] = fetchMock.mock.calls[1]!
  expect(String(url)).toBe(WEBHOOK)
  expect(sent).toMatchObject({ method: 'POST', redirect: 'error' })
  expect(JSON.parse(sent.body as string)).toEqual({ msgtype: 'text', text: { content: 're:  任务 ' } })
})

it('ignores frames it does not handle and robot messages without text or a reply address', async () => {
  const { states, answer, warn } = start()
  await vi.waitFor(() => { expect(states.at(-1)).toEqual(['connected']) })
  const socket = sockets[0]!
  for (const raw of [
    'not json', 'null', JSON.stringify({ type: 'SYSTEM', headers: null, data: '' }), JSON.stringify({ type: 1, headers: {}, data: '' }),
    JSON.stringify({ type: 'SYSTEM', headers: {}, data: 1 }), frame('SYSTEM', { topic: 'other' }, ''), frame('EVENT', { topic: ROBOT_TOPIC }, ''),
    frame('CALLBACK', { topic: '/other' }, ''), robotMessage('not json', 'm2'), robotMessage('null', 'm3'), robotMessage({ text: 'plain' }, 'm4'),
    robotMessage({ text: { content: 'hi' } }, 'm5'),
  ]) socket.send(raw)
  socket.send(robotMessage({ text: { content: 'a' }, sessionWebhook: 'not a url' }, 'm6'))
  socket.send(robotMessage({ text: { content: 'b' }, sessionWebhook: 'https://evil.example/robot' }, 'm7'))
  socket.send(robotMessage({ text: { content: 'c' }, sessionWebhook: 'http://oapi.dingtalk.com/robot' }, 'm8'))
  await vi.waitFor(() => { expect(warn).toHaveBeenCalledTimes(3) })
  expect(warn).toHaveBeenCalledWith('bob-notify: a robot message has no reply address')
  const acknowledged = received.flatMap(value => typeof value === 'object' && value !== null && 'headers' in value
    ? [(value as { headers: { messageId?: string } }).headers.messageId] : [])
  expect(acknowledged).toEqual(['m2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8'])
  expect(answer).not.toHaveBeenCalled()
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

it('reports a refused or failed reply', async () => {
  const { states, warn } = start()
  await vi.waitFor(() => { expect(states.at(-1)).toEqual(['connected']) })
  reply = () => new Response('', { status: 403 })
  sockets[0]!.send(robotMessage({ text: { content: 'a' }, sessionWebhook: WEBHOOK }))
  await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith('bob-notify: a reply was refused: HTTP 403') })
  reply = () => { throw new Error('offline') }
  sockets[0]!.send(robotMessage({ text: { content: 'b' }, sessionWebhook: WEBHOOK }, 'm2'))
  await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith('bob-notify: a reply failed: Error: offline') })
})

it('opens again after the gateway closes the connection', async () => {
  const { states } = start()
  await vi.waitFor(() => { expect(states.at(-1)).toEqual(['connected']) })
  sockets[0]!.send(frame('SYSTEM', { topic: 'disconnect' }, ''))
  await vi.waitFor(() => { expect(sockets).toHaveLength(2) })
  await vi.waitFor(() => { expect(states.at(-1)).toEqual(['connected']) })
  expect(states).toContainEqual(['failed', 'connection closed'])
})

it('reports a gateway that refuses or answers something else, and tries again', async () => {
  const answers: (() => Response | Promise<Response>)[] = [
    () => { throw new Error('offline') },
    () => Promise.reject(new Error('later')),
    () => new Response('denied', { status: 401 }),
    () => new Response('<html>'),
    () => new Response('null'),
    () => Response.json({ endpoint: 'https://wss.example/connect', ticket: 't' }),
    () => Response.json({ endpoint: 'ws://127.0.0.1:1/connect', ticket: 't' }),
  ]
  gateway = () => answers.shift()?.() ?? new Response('', { status: 500 })
  const { states } = start({ reconnectMs: 5 })
  await vi.waitFor(() => { expect(states.filter(([state]) => state === 'failed').length).toBeGreaterThanOrEqual(8) })
  const failures = states.filter(([state]) => state === 'failed').map(([, message]) => message)
  expect(failures.slice(0, 6)).toEqual(['offline', 'later', 'HTTP 401', 'unexpected answer', 'unexpected answer', 'unexpected answer'])
  expect(failures[6]).toMatch(/ECONNREFUSED/)
  expect(failures[7]).toBe('HTTP 500')
})

it('reports a non-Error rejection of the gateway request', async () => {
  // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- a failed request may reject with a value that is not an Error
  gateway = () => Promise.reject('reset')
  const { states } = start({ reconnectMs: 60_000 })
  await vi.waitFor(() => { expect(states).toContainEqual(['failed', 'reset']) })
})

it('stops opening connections once closed', async () => {
  let release!: (response: Response) => void
  gateway = () => new Promise<Response>((resolve) => { release = resolve })
  const pending = start()
  await vi.waitFor(() => { expect(fetchMock).toHaveBeenCalledTimes(1) })
  pending.client.close()
  release(Response.json({ endpoint: `ws://127.0.0.1:${String((server.address() as AddressInfo).port)}/`, ticket: 't' }))
  await new Promise(resolve => setTimeout(resolve, 50))
  expect(pending.states).toEqual([['connecting']])
  expect(sockets).toHaveLength(0)

  let fail!: (error: Error) => void
  gateway = () => new Promise<Response>((_resolve, reject) => { fail = reject })
  const failing = start()
  await vi.waitFor(() => { expect(fetchMock).toHaveBeenCalledTimes(2) })
  failing.client.close()
  fail(new Error('late'))
  await new Promise(resolve => setTimeout(resolve, 50))
  expect(failing.states).toEqual([['connecting']])

  gateway = () => Response.json({ endpoint: `ws://127.0.0.1:${String((server.address() as AddressInfo).port)}/`, ticket: 't' })
  const open = start()
  await vi.waitFor(() => { expect(open.states.at(-1)).toEqual(['connected']) })
  open.client.close()
  await vi.waitFor(() => { expect(sockets[0]!.readyState).toBe(sockets[0]!.CLOSED) })
  await new Promise(resolve => setTimeout(resolve, 50))
  expect(open.states).toEqual([['connecting'], ['connected']])
})
