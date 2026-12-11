import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { credentialRef, parseCredentialKey } from '@deepseek-ai/dsh-credentials'
import {
  DSH_CREDENTIAL_SEALING_KEY,
  isSealedCredentialsDocument,
  SEALED_CREDENTIALS_PREFIX,
  type CredentialSealing,
} from '@deepseek-ai/dsh-launch-environment'
import { LocalCredentialProvider } from '../src/index.ts'
import { openDocument, sealDocument } from '../src/sealing.ts'

const REF = credentialRef('BOB_TEST_KEY')
const OTHER = credentialRef('BOB_OTHER_KEY')
const RECORD = parseCredentialKey('bob-account/session')
const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!()
})

async function tempFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-credentials-sealing-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  return join(dir, '.credentials.yaml')
}

async function boot(path: string, sealing: CredentialSealing | undefined): Promise<Context> {
  const ctx = new Context()
  if (sealing !== undefined) ctx.provide(DSH_CREDENTIAL_SEALING_KEY, sealing)
  const fiber = ctx.plugin(LocalCredentialProvider, { path, watch: false })
  cleanups.push(async () => { await fiber.dispose() })
  await fiber
  return ctx
}

const sealing = (): CredentialSealing => ({ key: randomBytes(32) })

describe('sealDocument and openDocument', () => {
  it('round-trips a document and never repeats ciphertext', () => {
    const key = sealing()
    const first = sealDocument('version: 1\n', key)
    const second = sealDocument('version: 1\n', key)
    expect(first.startsWith(SEALED_CREDENTIALS_PREFIX)).toBe(true)
    expect(first).not.toBe(second)
    expect(openDocument(first, key, '/f')).toBe('version: 1\n')
  })

  it('returns a plaintext document unchanged, with or without a key', () => {
    expect(openDocument('version: 1\n', undefined, '/f')).toBe('version: 1\n')
    expect(openDocument('version: 1\n', sealing(), '/f')).toBe('version: 1\n')
  })

  it('names the file when a sealed document cannot be opened', () => {
    const sealed = sealDocument('version: 1\n', sealing())
    expect(() => openDocument(sealed, undefined, '/f')).toThrow('/f is encrypted by Bob Work desktop; this process has no key to read it')
    expect(() => openDocument(sealed, sealing(), '/f')).toThrow("/f cannot be decrypted with this installation's key")
    expect(() => openDocument(`${SEALED_CREDENTIALS_PREFIX}AAAA\n`, sealing(), '/f')).toThrow('/f is a damaged encrypted document')
  })

  it('rejects a key of the wrong length', () => {
    expect(() => sealDocument('x', { key: randomBytes(16) })).toThrow('the sealing key must be 32 bytes')
  })
})

describe('LocalCredentialProvider with a launcher key', () => {
  it('stores references and records encrypted and reads them back after a restart', async () => {
    const path = await tempFile()
    const key = sealing()
    const ctx = await boot(path, key)
    await ctx.credentials.set(REF, 'sk-secret-value-123456')
    await ctx.credentials.modifyRecord(RECORD, () => Promise.resolve({ kind: 'grant', payload: { cookie: 'session=abc' } }))

    const stored = await readFile(path, 'utf8')
    expect(isSealedCredentialsDocument(stored)).toBe(true)
    expect(stored).not.toContain('sk-secret')
    expect(stored).not.toContain('session=abc')
    expect(stored).not.toContain('BOB_TEST_KEY')

    const restarted = await boot(path, key)
    expect(await restarted.credentials.resolve(REF)).toEqual({ value: 'sk-secret-value-123456', source: 'file' })
    expect(await restarted.credentials.readRecord(RECORD)).toEqual({ kind: 'grant', payload: { cookie: 'session=abc' } })
  })

  it('encrypts an existing plaintext document at boot', async () => {
    const path = await tempFile()
    await writeFile(path, 'version: 1\nrefs:\n  BOB_TEST_KEY: sk-plain-value\n', { mode: 0o600 })
    const key = sealing()

    const ctx = await boot(path, key)

    expect(await ctx.credentials.resolve(REF)).toEqual({ value: 'sk-plain-value', source: 'file' })
    const stored = await readFile(path, 'utf8')
    expect(isSealedCredentialsDocument(stored)).toBe(true)
    expect(openDocument(stored, key, path)).toBe('version: 1\nrefs:\n  BOB_TEST_KEY: sk-plain-value\n')
  })

  it('fails to start without the key that sealed the document', async () => {
    const path = await tempFile()
    await (await boot(path, sealing())).credentials.set(REF, 'sk-secret-value-123456')

    await expect(boot(path, undefined)).rejects.toThrow('is encrypted by Bob Work desktop')
    await expect(boot(path, sealing())).rejects.toThrow("cannot be decrypted with this installation's key")
  })

  it('folds in a sealed document another process wrote before its next write', async () => {
    const path = await tempFile()
    const key = sealing()
    const ctx = await boot(path, key)
    const seen: string[] = []
    ctx.on('credentials/reference-updated', (ref) => { seen.push(ref) })
    await ctx.credentials.set(REF, 'sk-first-value-123456')
    await writeFile(path, sealDocument('version: 1\nrefs:\n  BOB_TEST_KEY: sk-second-value\n', key), { mode: 0o600 })

    await ctx.credentials.set(OTHER, 'sk-other-value-123456')

    expect(await ctx.credentials.resolve(REF)).toEqual({ value: 'sk-second-value', source: 'file' })
    expect(seen).toEqual(['BOB_TEST_KEY', 'BOB_TEST_KEY', 'BOB_OTHER_KEY'])
    expect(openDocument(await readFile(path, 'utf8'), key, path)).toContain('sk-second-value')
  })
})
