/**
 * AES-256-GCM sealing of the whole credentials document. A sealed document is one line: `SEALED_CREDENTIALS_PREFIX`
 * followed by the base64 of IV, tag, and ciphertext, so a process that can read the file but lacks the launcher's key
 * sees no secret, key name, or record kind.
 * @module
 */

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import {
  CREDENTIAL_SEALING_KEY_BYTES,
  isSealedCredentialsDocument,
  SEALED_CREDENTIALS_PREFIX,
  type CredentialSealing,
} from '@deepseek-ai/dsh-launch-environment'

const IV_BYTES = 12
const TAG_BYTES = 16

function cipherKey(sealing: CredentialSealing): Buffer {
  if (sealing.key.byteLength !== CREDENTIAL_SEALING_KEY_BYTES) {
    throw new RangeError(`credentials-local: the sealing key must be ${String(CREDENTIAL_SEALING_KEY_BYTES)} bytes`)
  }
  return Buffer.from(sealing.key)
}

/**
 * Seal a plaintext document with a fresh random IV.
 * @param text - plaintext YAML document.
 * @param sealing - launcher key.
 * @returns the one-line sealed document, ending in a newline.
 */
export function sealDocument(text: string, sealing: CredentialSealing): string {
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', cipherKey(sealing), iv)
  const ciphertext = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
  return `${SEALED_CREDENTIALS_PREFIX}${Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64')}\n`
}

/**
 * Return a stored document's plaintext. A plaintext document is returned unchanged, so an unsealed store keeps
 * working and a sealed one can be produced from it.
 * @param raw - the document as stored.
 * @param sealing - launcher key, or `undefined` when the launcher supplied none.
 * @param filename - absolute path, quoted in errors.
 * @returns the plaintext YAML document.
 * @throws when the document is sealed and there is no key, the key does not open it, or its encoding is damaged.
 */
export function openDocument(raw: string, sealing: CredentialSealing | undefined, filename: string): string {
  if (!isSealedCredentialsDocument(raw)) return raw
  if (sealing === undefined) {
    throw new Error(`credentials-local: ${filename} is encrypted by Bob Work desktop; this process has no key to read it`)
  }
  const payload = Buffer.from(raw.slice(SEALED_CREDENTIALS_PREFIX.length).trim(), 'base64')
  if (payload.byteLength < IV_BYTES + TAG_BYTES) {
    throw new Error(`credentials-local: ${filename} is a damaged encrypted document`)
  }
  const decipher = createDecipheriv('aes-256-gcm', cipherKey(sealing), payload.subarray(0, IV_BYTES))
  decipher.setAuthTag(payload.subarray(IV_BYTES, IV_BYTES + TAG_BYTES))
  try {
    return Buffer.concat([decipher.update(payload.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8')
  } catch (error) {
    // The cipher reports only an authentication failure; the cause never carries document bytes.
    throw new Error(`credentials-local: ${filename} cannot be decrypted with this installation's key`, { cause: error })
  }
}
