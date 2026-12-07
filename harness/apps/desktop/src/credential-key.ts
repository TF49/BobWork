/**
 * The key that seals the Harness credentials document. It lives beside the document as a blob only the OS keychain
 * can open (Electron `safeStorage`: Keychain on macOS, DPAPI on Windows, libsecret on Linux) and reaches the Host
 * only through the private authentication handoff.
 */

import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { CREDENTIAL_SEALING_KEY_BYTES, isSealedCredentialsDocument } from '@deepseek-ai/dsh-launch-environment'

/** Keychain-protected key blob, beside `.credentials.yaml` in the Harness home. */
export const CREDENTIAL_KEY_FILENAME = '.credentials.key'

const CREDENTIALS_FILENAME = '.credentials.yaml'

/** The `safeStorage` operations the key needs. */
export interface CredentialKeyStorage {
  isEncryptionAvailable(): boolean
  /** Linux backend name; `basic_text` means no keychain protects the blob. */
  getSelectedStorageBackend?(): string
  encryptString(plainText: string): Buffer
  decryptString(encrypted: Buffer): string
}

/** The OS keychain cannot protect the credential key, so Desktop refuses to store credentials. */
export class CredentialKeyUnavailableError extends Error {
  constructor() {
    super('The system keychain is unavailable, so Bob Work cannot store your sign-in securely.')
    this.name = 'CredentialKeyUnavailableError'
  }
}

/** Result of {@link loadCredentialKey}. */
export interface LoadedCredentialKey {
  readonly key: Uint8Array
  /**
   * Files moved aside because the keychain could not open the previous key; the user signs in again.
   * Empty when the key was read or created without losing stored credentials.
   */
  readonly setAside: readonly string[]
}

/**
 * Read the credential key, or create one.
 *
 * A new key is created when the blob is missing. When the blob exists but the keychain cannot open it (a reinstall
 * under another identity, or a reset keychain), the blob and a sealed credentials document are renamed with an
 * `.unreadable-<time>` suffix rather than deleted, and a new key is created. A plaintext document stays in place for
 * the credentials store to seal.
 * @param home - Harness home.
 * @param storage - Electron `safeStorage`.
 * @param now - Time used in the suffix of files set aside.
 * @returns The key and any files set aside.
 * @throws {CredentialKeyUnavailableError} when no keychain protects the blob.
 */
export async function loadCredentialKey(home: string, storage: CredentialKeyStorage, now = new Date()): Promise<LoadedCredentialKey> {
  if (!storage.isEncryptionAvailable() || storage.getSelectedStorageBackend?.() === 'basic_text') {
    throw new CredentialKeyUnavailableError()
  }
  const blobPath = join(home, CREDENTIAL_KEY_FILENAME)
  const blob = await readOptional(blobPath)
  if (blob !== undefined) {
    const key = openBlob(blob, storage)
    if (key !== undefined) return { key, setAside: [] }
  }
  const suffix = `.unreadable-${now.toISOString().replace(/[:.]/gu, '-')}`
  const setAside: string[] = []
  if (blob !== undefined) {
    await rename(blobPath, blobPath + suffix)
    setAside.push(CREDENTIAL_KEY_FILENAME)
  }
  const documentPath = join(home, CREDENTIALS_FILENAME)
  const document = await readOptional(documentPath)
  if (document !== undefined && isSealedCredentialsDocument(document.toString('utf8'))) {
    await rename(documentPath, documentPath + suffix)
    setAside.push(CREDENTIALS_FILENAME)
  }
  const key = randomBytes(CREDENTIAL_SEALING_KEY_BYTES)
  await mkdir(home, { recursive: true, mode: 0o700 })
  // `wx`: a second Desktop on the same home that created a key first wins, and this one reads it.
  try {
    await writeFile(blobPath, storage.encryptString(key.toString('base64')), { mode: 0o600, flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    const winner = openBlob(await readFile(blobPath), storage)
    if (winner === undefined) throw new Error('Desktop credential key was replaced by a key this installation cannot open', { cause: error })
    return { key: winner, setAside }
  }
  return { key, setAside }
}

function openBlob(blob: Buffer, storage: CredentialKeyStorage): Uint8Array | undefined {
  let encoded: string
  try {
    encoded = storage.decryptString(blob)
  } catch (_keychainRefused) {
    // The keychain refused the blob; the caller sets it aside and creates a new key.
    return undefined
  }
  const key = Buffer.from(encoded, 'base64')
  return key.byteLength === CREDENTIAL_SEALING_KEY_BYTES ? key : undefined
}

async function readOptional(path: string): Promise<Buffer | undefined> {
  try {
    return await readFile(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}
