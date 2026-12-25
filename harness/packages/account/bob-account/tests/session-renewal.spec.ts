/**
 * Session renewal, and the key events of signing in, signing out and losing the session, against a site that rotates
 * the session cookie on every renewal and accepts a replay for 30 seconds.
 */
import { createHmac, randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Context, Logger } from '@deepseek-ai/cordis'
import type { Exporter } from '@deepseek-ai/cordis'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import type { AccountClientMetadata } from '@deepseek-ai/dsh-deepseek-account'
import type {} from '@deepseek-ai/dsh-local-log/key-event'
import { afterEach, expect, it, vi } from 'vitest'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { BobAccount } from '../src/index.ts'

const SESSION = credentialKey('bob-account', 'session')
const USER_ID = 7
const SID = 'sid-1'
const FIRST_SECRET = 'secret-0'
const REPLAY_WINDOW_MS = 30_000
const PASSWORD = 'mock-password'
const CODE = '123456'
const CLIENT: AccountClientMetadata = { version: '1.2.3', locale: 'en', timezoneOffsetSeconds: 0 }

/**
 * What the site does with one renewal request: `hang` takes it and never answers, `error` answers HTTP 502 without
 * renewing, and the `-after-renewal` faults renew and then drop the connection or answer HTTP 504.
 */
type Fault = 'hang' | 'error' | 'drop-after-renewal' | 'error-after-renewal'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  vi.useRealTimers()
  while (cleanups.length > 0) await cleanups.pop()?.()
})

function rotated(secret: string): string {
  return createHmac('sha256', 'rotate').update(`${SID}.${secret}`).digest('hex').slice(0, 32)
}

function json(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  response.writeHead(status, { 'content-type': 'application/json', ...headers })
  response.end(JSON.stringify(body))
}

/** A loopback site with the session rules of bob-api: rotation on renewal, a 30-second replay window, revocation after. */
async function startSite() {
  const site = { current: FIRST_SECRET, previous: '', previousValidUntil: 0, revoked: false }
  const faults: Fault[] = []
  let renewals = 0
  /** Whether `/api/user/login` asks for the second step. */
  const login = { secondStep: false }
  function refresh(request: IncomingMessage, response: ServerResponse): void {
    renewals++
    const fault = faults.shift()
    if (fault === 'hang') return
    if (fault === 'error') {
      json(response, 502, { success: false, message: 'bad gateway' })
      return
    }
    const cookie = /(?:^|;\s*)new_api_refresh=([^;]+)/u.exec(request.headers.cookie ?? '')?.[1] ?? ''
    const secret = cookie.startsWith(`${SID}.`) ? cookie.slice(SID.length + 1) : ''
    const now = Date.now()
    if (site.revoked) {
      json(response, 401, { success: false, code: 'AUTH_SESSION_REVOKED', message: 'revoked' })
      return
    }
    if (secret === site.current) {
      site.previous = secret
      site.previousValidUntil = now + REPLAY_WINDOW_MS
      site.current = rotated(secret)
    } else if (secret !== site.previous || rotated(secret) !== site.current) {
      json(response, 401, { success: false, code: 'AUTH_UNAUTHORIZED', message: 'unknown session cookie' })
      return
    } else if (now > site.previousValidUntil) {
      site.revoked = true
      json(response, 401, { success: false, code: 'AUTH_SESSION_REVOKED', message: 'retired session cookie replayed' })
      return
    }
    if (fault === 'drop-after-renewal') {
      response.socket?.destroy()
      return
    }
    if (fault === 'error-after-renewal') {
      json(response, 504, { success: false, message: 'gateway timeout' })
      return
    }
    grant(response)
  }
  /** Answer with a complete login of the site's current session cookie. */
  function grant(response: ServerResponse): void {
    const seconds = Math.floor(Date.now() / 1000)
    json(response, 200, {
      success: true, message: '',
      data: {
        access_token: `access-${randomUUID()}`, token_type: 'Bearer', access_expires_at: seconds + 900,
        user: { id: USER_ID, username: 'demo', display_name: 'Demo' },
        session: { sid: SID, expires_at: seconds + 30 * 86_400 },
      },
    }, { 'set-cookie': `new_api_refresh=${SID}.${site.current}; Path=/api/user/auth; Max-Age=2592000; HttpOnly; SameSite=Strict` })
  }
  async function signIn(request: IncomingMessage, response: ServerResponse): Promise<void> {
    let text = ''
    for await (const chunk of request) text += String(chunk)
    const body = JSON.parse(text) as { password?: string; code?: string }
    if (body.password !== PASSWORD && body.code !== CODE) json(response, 200, { success: false, message: 'wrong password or code' })
    else if (body.password === PASSWORD && login.secondStep) {
      json(response, 200, { success: true, data: { require_2fa: true, flow_token: 'flow-1', expires_at: Math.floor(Date.now() / 1000) + 300 } })
    } else grant(response)
  }
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://site').pathname
    if (request.method === 'POST' && path === '/api/user/auth/refresh') refresh(request, response)
    else if (request.method === 'GET' && path === '/api/status') json(response, 200, { success: true, data: { password_login_enabled: true } })
    else if (request.method === 'POST' && path.startsWith('/api/user/login')) void signIn(request, response)
    else if (request.method === 'POST' && path === '/api/user/auth/logout') json(response, 200, { success: true })
    else if (request.method === 'GET' && path === '/api/user/self' && (request.headers.authorization ?? '').startsWith('Bearer access-')) {
      json(response, 200, { success: true, data: { id: USER_ID, username: 'demo', display_name: 'Demo' } })
    } else json(response, 404, { success: false, message: 'not found' })
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  cleanups.push(() => new Promise<void>((resolve) => {
    server.close(() => { resolve() })
    server.closeAllConnections()
  }))
  return {
    origin: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    site, faults, login, renewals: () => renewals,
  }
}

async function fixture(stored: Record<string, unknown> = {}) {
  const site = await startSite()
  const ctx = new Context()
  /** Records the local log keeps as key events, in order. */
  const keyEvents: string[] = []
  const exporter: Exporter = {
    colors: false,
    export(message) { if (message.keyEvent === true) keyEvents.push(`${message.type} ${Logger.format(exporter, message)}`) },
  }
  ctx.logger.exporter(exporter)
  const credentials = ctx.plugin(MemoryCredentials)
  await credentials
  const account = ctx.plugin(BobAccount, { siteOrigin: site.origin, allowLoopbackHttp: true, refreshTimeoutMs: 300 })
  await account
  cleanups.push(async () => {
    await account.dispose()
    await credentials.dispose()
  })
  let expiries = 0
  ctx.on('deepseek-account/session-expired', () => { expiries++ })
  await ctx.credentials.modifyRecord(SESSION, () => Promise.resolve({
    kind: 'grant',
    payload: {
      version: 1, issuer: site.origin, userId: USER_ID, username: 'demo', displayName: 'Demo', sid: SID,
      refresh: { value: `${SID}.${FIRST_SECRET}`, path: '/api/user/auth' },
      sessionExpiresAt: Date.now() + 30 * 86_400_000,
      ...stored,
    },
  }))
  return {
    ...site,
    ctx,
    keyEvents,
    expiries: () => expiries,
    /** Renew through a request that needs the login token, as the account menu's profile read does. */
    profile: () => ctx.bobAccount.getProfile(CLIENT),
    status: async () => (await ctx.bobAccount.getState()).status,
    storedCookie: async () => {
      const record = await ctx.credentials.readRecord(SESSION)
      return record?.kind === 'grant' ? (record.payload as { refresh: { value: string } }).refresh.value : undefined
    },
  }
}

/** Move the clock of both the site and the service; timers keep real time, so requests still time out on schedule. */
function later(milliseconds: number): void {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + milliseconds })
}

it('collects a renewal whose answer was lost by sending it once more inside the replay window', async () => {
  const f = await fixture()
  f.faults.push('drop-after-renewal')
  expect(await f.profile()).toMatchObject({ status: 'ready' })
  expect(f.renewals()).toBe(2)
  expect(await f.storedCookie()).toBe(`${SID}.${f.site.current}`)
  expect(f.expiries()).toBe(0)
})

it('collects a renewal that a server error answered by sending it once more', async () => {
  const f = await fixture()
  f.faults.push('error-after-renewal')
  expect(await f.profile()).toMatchObject({ status: 'ready' })
  expect(f.renewals()).toBe(2)
  expect(await f.storedCookie()).toBe(`${SID}.${f.site.current}`)
})

it('keeps the session while renewals get no answer and renews it minutes later', async () => {
  const f = await fixture()
  f.faults.push('hang', 'hang')
  expect(await f.profile()).toEqual({ status: 'failed' })
  expect(await f.status()).toBe('credential-stored')
  expect(await f.storedCookie()).toBe(`${SID}.${FIRST_SECRET}`)
  later(10 * 60_000)
  expect(await f.profile()).toMatchObject({ status: 'ready' })
  expect(await f.storedCookie()).toBe(`${SID}.${rotated(FIRST_SECRET)}`)
  expect(f.expiries()).toBe(0)
})

it('keeps the session through server errors and renews it minutes later', async () => {
  const f = await fixture()
  f.faults.push('error', 'error')
  expect(await f.profile()).toEqual({ status: 'failed' })
  expect(f.renewals()).toBe(2)
  expect(await f.status()).toBe('credential-stored')
  later(10 * 60_000)
  expect(await f.profile()).toMatchObject({ status: 'ready' })
  expect(f.expiries()).toBe(0)
})

it('renews a session that an earlier version stored with an unknown renewal pending', async () => {
  const f = await fixture({ refreshPendingSince: Date.now() - 3_600_000 })
  expect(await f.profile()).toMatchObject({ status: 'ready' })
  const record = await f.ctx.credentials.readRecord(SESSION)
  expect(record?.kind === 'grant' ? record.payload : undefined).not.toHaveProperty('refreshPendingSince')
  expect(f.expiries()).toBe(0)
})

it('signs out once the site refuses a cookie it retired outside the replay window', async () => {
  const f = await fixture()
  f.faults.push('drop-after-renewal', 'hang')
  expect(await f.profile()).toEqual({ status: 'failed' })
  expect(await f.status()).toBe('credential-stored')
  later(REPLAY_WINDOW_MS + 30_000)
  expect(await f.profile()).toBeNull()
  expect(f.site.revoked).toBe(true)
  expect(await f.status()).toBe('signed-out')
  expect(await f.storedCookie()).toBeUndefined()
  expect(f.expiries()).toBe(1)
})

it('signs out when the site refuses the session', async () => {
  const f = await fixture()
  f.site.revoked = true
  expect(await f.profile()).toBeNull()
  expect(await f.status()).toBe('signed-out')
  expect(f.expiries()).toBe(1)
})

const TIME = String.raw`\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2}`
/** Match a whole key event in which `TIME` stands for a local timestamp. */
const matching = (text: string): RegExp =>
  new RegExp(`^${text.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`).replaceAll('TIME', () => TIME)}$`, 'u')

it('records a sign-in and a sign-out as key events without the password or the session cookie', async () => {
  const f = await fixture()
  await f.ctx.bobAccount.signOut(CLIENT)
  f.keyEvents.length = 0
  expect(await f.ctx.bobAccount.signInWithPassword('demo', 'typo', true)).toMatchObject({ status: 'failed' })
  expect(await f.ctx.bobAccount.signInWithPassword('demo', PASSWORD, true)).toEqual({ status: 'signed-in' })
  await f.ctx.bobAccount.signOut(CLIENT)
  expect(f.keyEvents).toEqual([
    'warn sign-in failed at the password: failed (rejected): wrong password or code',
    expect.stringMatching(matching('info signed in: user #7, the session ends TIME')),
    'info signed out: user #7 signed out in the application; the site answered HTTP 200',
  ])
  expect(f.keyEvents.join('\n')).not.toMatch(/typo|mock-password|secret-0|sid-1/u)
})

it('records the outcome of the second step of a sign-in', async () => {
  const f = await fixture()
  await f.ctx.bobAccount.signOut(CLIENT)
  f.login.secondStep = true
  f.keyEvents.length = 0
  expect(await f.ctx.bobAccount.signInWithPassword('demo', PASSWORD, true)).toMatchObject({ status: 'two-factor' })
  expect(await f.ctx.bobAccount.submitTwoFactor('000000')).toMatchObject({ status: 'failed', code: 'rejected' })
  expect(await f.ctx.bobAccount.submitTwoFactor(CODE)).toEqual({ status: 'signed-in' })
  expect(await f.ctx.bobAccount.submitTwoFactor(CODE)).toMatchObject({ status: 'failed', code: 'expired' })
  expect(f.keyEvents).toEqual([
    'warn sign-in failed at the second step: failed (rejected): wrong password or code',
    expect.stringMatching(matching('info signed in: user #7, the session ends TIME')),
    'warn sign-in failed at the second step: the step expired before a code was sent',
  ])
})

it('records why the site ended a session, and that renewals had failed before', async () => {
  const f = await fixture()
  f.faults.push('drop-after-renewal', 'hang')
  await f.profile()
  later(REPLAY_WINDOW_MS + 30_000)
  await f.profile()
  expect(f.keyEvents.slice(-2)).toEqual([
    'warn session not renewed: the site gave no answer; user #7 stays signed in and the renewal is sent again later',
    expect.stringMatching(matching('warn signed out: the session of user #7 ended without a sign-out: the site refused to renew it with '
      + 'HTTP 401 AUTH_SESSION_REVOKED (retired session cookie replayed); renewals had failed since TIME; tasks wait for sign-in')),
  ])
})

it('records only the first of the renewals that fail in a row, and the renewal that ends them', async () => {
  const f = await fixture()
  f.faults.push('hang', 'hang', 'error', 'error')
  await f.profile()
  await f.profile()
  await f.profile()
  expect(f.keyEvents.filter(event => event.includes('session'))).toEqual([
    expect.stringContaining('session is stored'),
    expect.stringContaining('warn session not renewed: the site gave no answer'),
    expect.stringMatching(matching('info session renewed: user #7, after failed renewals since TIME')),
  ])
})

it('records a session that reached its end', async () => {
  const f = await fixture({ sessionExpiresAt: Date.now() - 1000 })
  expect(await f.profile()).toBeNull()
  expect(f.keyEvents.at(-1)).toMatch(matching(
    'warn signed out: the session of user #7 ended without a sign-out: it reached its end at TIME; tasks wait for sign-in'))
})

it('records once that the stored session disappeared or could not be read', async () => {
  const f = await fixture()
  await f.ctx.bobAccount.signInWithPassword('demo', PASSWORD, true)
  f.keyEvents.length = 0
  await f.ctx.credentials.deleteRecord(SESSION)
  expect(await f.status()).toBe('signed-out')
  expect(await f.status()).toBe('signed-out')
  expect(f.keyEvents).toEqual(['warn signed out: the credential store no longer has the session, and this service did not remove it'])
  await f.ctx.credentials.modifyRecord(SESSION, () => Promise.resolve({ kind: 'grant', payload: { version: 0 } }))
  expect(await f.status()).toBe('signed-out')
  expect(f.keyEvents.slice(1)).toEqual(['warn signed out: the stored session could not be read and was removed'])
})
