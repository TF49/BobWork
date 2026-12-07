import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SEALED_CREDENTIALS_PREFIX } from '@deepseek-ai/dsh-launch-environment'
import { CREDENTIAL_KEY_FILENAME, CredentialKeyUnavailableError, loadCredentialKey, type CredentialKeyStorage } from '../src/credential-key.ts'

/** A keychain that wraps values with a per-instance tag, so another instance cannot open them. */
function keychain(tag = 'keychain-a', backend?: string): CredentialKeyStorage {
  return {
    isEncryptionAvailable: () => true,
    ...(backend === undefined ? {} : { getSelectedStorageBackend: () => backend }),
    encryptString: text => Buffer.from(`${tag}:${text}`),
    decryptString: (blob) => {
      const text = blob.toString('utf8')
      if (!text.startsWith(`${tag}:`)) throw new Error('keychain refused')
      return text.slice(tag.length + 1)
    },
  }
}

describe('loadCredentialKey', () => {
  let home: string
  const at = new Date('2026-12-07T10:00:00.000Z')
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'bob-work-credential-key-')) })
  afterEach(() => { rmSync(home, { recursive: true, force: true }) })

  it('creates a 32-byte key once and reads the same key afterwards', async () => {
    const first = await loadCredentialKey(join(home, 'nested'), keychain())
    expect(first.key.byteLength).toBe(32)
    expect(first.setAside).toEqual([])
    expect(statSync(join(home, 'nested', CREDENTIAL_KEY_FILENAME)).mode & 0o777).toBe(0o600)
    expect(readFileSync(join(home, 'nested', CREDENTIAL_KEY_FILENAME), 'utf8')).toMatch(/^keychain-a:/u)

    const second = await loadCredentialKey(join(home, 'nested'), keychain())
    expect(Buffer.from(second.key)).toEqual(Buffer.from(first.key))
  })

  it('keeps a plaintext credentials document for the store to encrypt', async () => {
    writeFileSync(join(home, '.credentials.yaml'), 'version: 1\n')
    const result = await loadCredentialKey(home, keychain())
    expect(result.setAside).toEqual([])
    expect(readFileSync(join(home, '.credentials.yaml'), 'utf8')).toBe('version: 1\n')
  })

  it('sets aside a key the keychain cannot open, with the document it sealed, and starts over', async () => {
    const old = await loadCredentialKey(home, keychain('keychain-a'))
    writeFileSync(join(home, '.credentials.yaml'), `${SEALED_CREDENTIALS_PREFIX}AAAA\n`)

    const result = await loadCredentialKey(home, keychain('keychain-b'), at)

    expect(result.setAside).toEqual([CREDENTIAL_KEY_FILENAME, '.credentials.yaml'])
    expect(Buffer.from(result.key)).not.toEqual(Buffer.from(old.key))
    expect(readdirSync(home).sort()).toEqual([
      '.credentials.key',
      '.credentials.key.unreadable-2026-12-07T10-00-00-000Z',
      '.credentials.yaml.unreadable-2026-12-07T10-00-00-000Z',
    ])
  })

  it('sets aside a sealed document whose key file is missing', async () => {
    writeFileSync(join(home, '.credentials.yaml'), `${SEALED_CREDENTIALS_PREFIX}AAAA\n`)
    const result = await loadCredentialKey(home, keychain(), at)
    expect(result.setAside).toEqual(['.credentials.yaml'])
    expect(existsSync(join(home, '.credentials.yaml'))).toBe(false)
  })

  it('sets aside a key blob that opens to the wrong length', async () => {
    writeFileSync(join(home, CREDENTIAL_KEY_FILENAME), `keychain-a:${Buffer.alloc(16).toString('base64')}`)
    const result = await loadCredentialKey(home, keychain(), at)
    expect(result.setAside).toEqual([CREDENTIAL_KEY_FILENAME])
    expect(result.key.byteLength).toBe(32)
  })

  it.each([
    ['no encryption', { ...keychain(), isEncryptionAvailable: () => false }],
    ['a plaintext Linux backend', keychain('keychain-a', 'basic_text')],
  ])('refuses to store credentials with %s', async (_name, storage) => {
    await expect(loadCredentialKey(home, storage)).rejects.toBeInstanceOf(CredentialKeyUnavailableError)
    expect(existsSync(join(home, CREDENTIAL_KEY_FILENAME))).toBe(false)
  })

  it('reads the key another Desktop created first', async () => {
    const storage = keychain()
    const racing: CredentialKeyStorage = {
      ...storage,
      encryptString: (text) => {
        writeFileSync(join(home, CREDENTIAL_KEY_FILENAME), storage.encryptString(Buffer.alloc(32, 9).toString('base64')))
        return storage.encryptString(text)
      },
    }
    const result = await loadCredentialKey(home, racing)
    expect(Buffer.from(result.key)).toEqual(Buffer.alloc(32, 9))
  })

  it('fails when the winning key cannot be opened either', async () => {
    const storage = keychain()
    const racing: CredentialKeyStorage = {
      ...storage,
      encryptString: (text) => {
        writeFileSync(join(home, CREDENTIAL_KEY_FILENAME), 'other-keychain:x')
        return storage.encryptString(text)
      },
    }
    await expect(loadCredentialKey(home, racing)).rejects.toThrow('replaced by a key this installation cannot open')
  })
})
