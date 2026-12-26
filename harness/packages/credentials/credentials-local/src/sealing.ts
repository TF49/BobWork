/**
 * AES-256-GCM sealing of the whole credentials document, so a process that can read the file but lacks the launcher's
 * key sees no secret, key name, or record kind. A sealed document is one line: `SEALED_CREDENTIALS_PREFIX`, the format
 * version, and base64 bytes.
 *
 * - `v2:` holds salt, IV, tag, and ciphertext. Each write encrypts under its own key, derived from the launcher key and
 *   a fresh salt with HKDF-SHA256, and authenticates the header, so the bytes cannot be presented as another format.
 * - `v1:` holds IV, tag, and ciphertext under the launcher key itself. It is read, never written.
 * @module
 */

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'
import {
  CREDENTIAL_SEALING_KEY_BYTES,
  isSealedCredentialsDocument,
  SEALED_CREDENTIALS_PREFIX,
  type CredentialSealing,
} from '@deepseek-ai/dsh-launch-environment'
import { invalidCredentialsDocument } from './document-recovery.ts'

const V1_HEADER = `${SEALED_CREDENTIALS_PREFIX}v1:`
const V2_HEADER = `${SEALED_CREDENTIALS_PREFIX}v2:`
const SALT_BYTES = 32
const IV_BYTES = 12
const TAG_BYTES = 16

function launcherKey(sealing: CredentialSealing): Buffer {
  if (sealing.key.byteLength !== CREDENTIAL_SEALING_KEY_BYTES) {
    throw new RangeError(`credentials-local: the sealing key must be ${String(CREDENTIAL_SEALING_KEY_BYTES)} bytes`)
  }
  return Buffer.from(sealing.key)
}

/** The key of one `v2:` document. */
function documentKey(sealing: CredentialSealing, salt: Uint8Array): Buffer {
  return Buffer.from(hkdfSync('sha256', launcherKey(sealing), salt, V2_HEADER, CREDENTIAL_SEALING_KEY_BYTES))
}

/**
 * Seal a plaintext document in the current format, with a fresh random salt and IV.
 * @param text - plaintext YAML document.
 * @param sealing - launcher key.
 * @returns the one-line sealed document, ending in a newline.
 */
export function sealDocument(text: string, sealing: CredentialSealing): string {
  const salt = randomBytes(SALT_BYTES)
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', documentKey(sealing, salt), iv).setAAD(Buffer.from(V2_HEADER))
  const ciphertext = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
  return `${V2_HEADER}${Buffer.concat([salt, iv, cipher.getAuthTag(), ciphertext]).toString('base64')}\n`
}

/**
 * Tell whether a stored document is sealed in the format {@link sealDocument} writes.
 * @param raw - the document as stored.
 * @returns false for a plaintext document and for one sealed in an earlier format.
 */
export function isCurrentlySealed(raw: string): boolean {
  return raw.startsWith(V2_HEADER)
}

/**
 * Return a stored document's plaintext. A plaintext document is returned unchanged, so an unsealed store keeps
 * working and a sealed one can be produced from it.
 * @param raw - the document as stored.
 * @param sealing - launcher key, or `undefined` when the launcher supplied none.
 * @param filename - absolute path, quoted in errors.
 * @returns the plaintext YAML document.
 * @throws {CredentialsDocumentError} when the key does not open the document, its encoding is damaged, or its format
 * version is unknown; the person can move the file aside and sign in again.
 * @throws when the document is sealed and there is no key: the launcher that has the key can still read it.
 */
export function openDocument(raw: string, sealing: CredentialSealing | undefined, filename: string): string {
  if (!isSealedCredentialsDocument(raw)) return raw
  if (sealing === undefined) {
    throw new Error(`credentials-local: ${filename} is encrypted by Bob Work desktop; this process has no key to read it`)
  }
  const current = isCurrentlySealed(raw)
  if (!current && !raw.startsWith(V1_HEADER)) {
    throw invalidCredentialsDocument(filename, { kind: 'version' },
      `credentials-local: ${filename} is encrypted in a format this version cannot read; update Bob Work`)
  }
  const header = current ? V2_HEADER : V1_HEADER
  const saltBytes = current ? SALT_BYTES : 0
  const payload = Buffer.from(raw.slice(header.length).trim(), 'base64')
  if (payload.byteLength < saltBytes + IV_BYTES + TAG_BYTES) {
    throw invalidCredentialsDocument(filename, { kind: 'content' }, `credentials-local: ${filename} is a damaged encrypted document`)
  }
  const key = current ? documentKey(sealing, payload.subarray(0, saltBytes)) : launcherKey(sealing)
  const sealed = payload.subarray(saltBytes)
  const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, IV_BYTES), { authTagLength: TAG_BYTES })
  if (current) decipher.setAAD(Buffer.from(header))
  decipher.setAuthTag(sealed.subarray(IV_BYTES, IV_BYTES + TAG_BYTES))
  try {
    return Buffer.concat([decipher.update(sealed.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8')
  } catch (error) {
    // The cipher reports only an authentication failure; the cause never carries document bytes.
    throw invalidCredentialsDocument(filename, { kind: 'content' },
      `credentials-local: ${filename} cannot be decrypted with this installation's key`, error)
  }
}
