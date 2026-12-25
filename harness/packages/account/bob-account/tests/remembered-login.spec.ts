/** The account name kept for the next sign-in, and the key a password is encrypted with. */
import { constants, generateKeyPairSync, privateDecrypt } from 'node:crypto'
import type { KeyObject } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Context } from '@deepseek-ai/cordis'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import type { CredentialRecord } from '@deepseek-ai/dsh-credentials'
import type { AccountClientMetadata } from '@deepseek-ai/dsh-deepseek-account'
import { afterEach, expect, it } from 'vitest'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { encryptPassword } from '../src/http.ts'
import { BobAccount } from '../src/index.ts'

const LOGIN_NAME = credentialKey('bob-account', 'login-name')
const SESSION = credentialKey('bob-account', 'session')
const PASSWORD = 'mock-password'
const CLIENT: AccountClientMetadata = { version: '1.2.3', locale: 'en', timezoneOffsetSeconds: 0 }

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { while (cleanups.length > 0) await cleanups.pop()?.() })

/** A loopback site that accepts one password, optionally behind a second step. */
async function startSite(secondStep = false): Promise<string> {
  const server = createServer((request, response) => {
    void (async () => {
      let text = ''
      for await (const chunk of request) text += String(chunk)
      const seconds = Math.floor(Date.now() / 1000)
      const answer = (body: unknown, headers: Record<string, string> = {}): void => {
        response.writeHead(200, { 'content-type': 'application/json', ...headers })
        response.end(JSON.stringify(body))
      }
      const grant = (): void => {
        answer({
          success: true,
          data: {
            access_token: 'access', token_type: 'Bearer', access_expires_at: seconds + 900,
            user: { id: 7, username: 'demo', display_name: 'Demo' }, session: { sid: 'sid-1', expires_at: seconds + 86_400 },
          },
        }, { 'set-cookie': 'new_api_refresh=sid-1.secret; Path=/api/user/auth; Max-Age=86400; HttpOnly' })
      }
      if (request.url === '/api/status') answer({ success: true, data: { password_login_enabled: true } })
      else if (request.url === '/api/user/login/2fa') grant()
      else if (request.url === '/api/user/login') {
        if ((JSON.parse(text) as { password: string }).password !== PASSWORD) answer({ success: false, message: 'wrong password' })
        else if (secondStep) answer({ success: true, data: { require_2fa: true, flow_token: 'flow-1', expires_at: seconds + 300 } })
        else grant()
      } else answer({ success: true })
    })()
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  cleanups.push(() => new Promise<void>((resolve) => {
    server.close(() => { resolve() })
    server.closeAllConnections()
  }))
  return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
}

/** Start the credential store, which outlives each account service mounted on it, as the file does between launches. */
async function store() {
  const ctx = new Context()
  const credentials = ctx.plugin(MemoryCredentials)
  await credentials
  cleanups.push(async () => { await credentials.dispose() })
  const launch = async (siteOrigin: string) => {
    const account = ctx.plugin(BobAccount, { siteOrigin, allowLoopbackHttp: true })
    await account
    let running = true
    const quit = async (): Promise<void> => {
      if (running) await account.dispose()
      running = false
    }
    cleanups.push(quit)
    return quit
  }
  return { ctx, launch }
}

const session = (issuer: string): CredentialRecord => ({
  kind: 'grant',
  payload: {
    version: 1, issuer, userId: 7, username: 'demo', displayName: 'Demo', sid: 'sid-1',
    refresh: { value: 'sid-1.secret', path: '/api/user/auth' }, sessionExpiresAt: Date.now() + 86_400_000,
  },
})

it('keeps the account name as typed through sign-out and a restart, and never the password', async () => {
  const site = await startSite()
  const { ctx, launch } = await store()
  const quit = await launch(site)
  expect(await ctx.bobAccount.getRememberedLogin()).toEqual({ username: null, remember: true })
  expect(await ctx.bobAccount.signInWithPassword('demo@example.com', PASSWORD, true)).toEqual({ status: 'signed-in' })
  await ctx.bobAccount.signOut(CLIENT)
  expect((await ctx.bobAccount.getState()).status).toBe('signed-out')
  expect(await ctx.credentials.readRecord(SESSION)).toBeUndefined()
  expect(await ctx.bobAccount.getRememberedLogin()).toEqual({ username: 'demo@example.com', remember: true })
  await quit()
  await launch(site)
  expect(await ctx.bobAccount.getRememberedLogin()).toEqual({ username: 'demo@example.com', remember: true })
  expect(JSON.stringify(await ctx.credentials.readRecord(LOGIN_NAME))).not.toContain(PASSWORD)
})

it('keeps the name only after a completed sign-in, the second step included', async () => {
  const { ctx, launch } = await store()
  await launch(await startSite(true))
  expect(await ctx.bobAccount.signInWithPassword('demo', 'typo', true)).toMatchObject({ status: 'failed' })
  expect(await ctx.bobAccount.signInWithPassword('demo', PASSWORD, true)).toMatchObject({ status: 'two-factor' })
  expect(await ctx.bobAccount.getRememberedLogin()).toEqual({ username: null, remember: true })
  expect(await ctx.bobAccount.submitTwoFactor('123456')).toEqual({ status: 'signed-in' })
  expect(await ctx.bobAccount.getRememberedLogin()).toEqual({ username: 'demo', remember: true })
})

it('removes the name when the person declines, and remembers that choice', async () => {
  const site = await startSite()
  const { ctx, launch } = await store()
  const quit = await launch(site)
  await ctx.bobAccount.signInWithPassword('demo', PASSWORD, true)
  await ctx.bobAccount.signOut(CLIENT)
  expect(await ctx.bobAccount.forgetLogin()).toEqual({ username: null, remember: false })
  await ctx.bobAccount.signInWithPassword('demo', PASSWORD, false)
  // A restart with a session in place does not bring the declined name back.
  await quit()
  await launch(site)
  await ctx.bobAccount.signOut(CLIENT)
  expect(await ctx.bobAccount.getRememberedLogin()).toEqual({ username: null, remember: false })
  expect(JSON.stringify(await ctx.credentials.readRecord(LOGIN_NAME))).not.toContain('demo')
})

it('keeps the name of a session stored before names were kept', async () => {
  const site = await startSite()
  const { ctx, launch } = await store()
  await ctx.credentials.modifyRecord(SESSION, () => Promise.resolve(session(site)))
  await launch(site)
  await ctx.bobAccount.signOut(CLIENT)
  expect(await ctx.bobAccount.getRememberedLogin()).toEqual({ username: 'demo', remember: true })
})

it('does not offer a name kept for another site or a record it cannot read', async () => {
  const { ctx, launch } = await store()
  const quit = await launch(await startSite())
  await ctx.bobAccount.signInWithPassword('demo', PASSWORD, true)
  await ctx.bobAccount.signOut(CLIENT)
  await quit()
  await launch(await startSite())
  expect(await ctx.bobAccount.getRememberedLogin()).toEqual({ username: null, remember: true })
  await ctx.credentials.modifyRecord(LOGIN_NAME, () => Promise.resolve({ kind: 'grant', payload: { version: 0 } }))
  expect(await ctx.bobAccount.getRememberedLogin()).toEqual({ username: null, remember: true })
})

it('signs in even when the name cannot be stored', async () => {
  const { ctx, launch } = await store()
  await launch(await startSite())
  const modify = ctx.credentials.modifyRecord.bind(ctx.credentials)
  ctx.credentials.modifyRecord = (key, mutate) => key === LOGIN_NAME ? Promise.reject(new Error('disk full')) : modify(key, mutate)
  expect(await ctx.bobAccount.signInWithPassword('demo', PASSWORD, true)).toEqual({ status: 'signed-in' })
  expect(await ctx.bobAccount.getRememberedLogin()).toEqual({ username: null, remember: true })
})

it('encrypts a password only with an RSA key of at least 2048 bits', () => {
  const pem = (key: KeyObject): string => key.export({ type: 'spki', format: 'pem' }).toString()
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const opened = privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    Buffer.from(encryptPassword(pem(publicKey), PASSWORD), 'base64'))
  expect(opened.toString('utf8')).toBe(PASSWORD)
  expect(() => encryptPassword(pem(generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey), PASSWORD)).toThrow('at least 2048 bits')
  expect(() => encryptPassword(pem(generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey), PASSWORD)).toThrow('at least 2048 bits')
})
