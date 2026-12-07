/** Test helpers: skill files, zips with stored entries, temporary directories, and a catalog signing key. */
import { createHash, createPrivateKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { crc32 } from 'node:zlib'
import { onTestFinished } from 'vitest'

/**
 * A `SKILL.md` with a front matter.
 * @param name - the front matter name.
 * @param body - the text after it.
 * @returns the file's text.
 */
export function skillText(name: string, body = '# Steps\n'): string {
  return `---\nname: ${name}\ndescription: ${name} does one thing\n---\n\n${body}`
}

/**
 * Skill files from text.
 * @param files - text by path.
 * @returns bytes by path.
 */
export function filesOf(files: Readonly<Record<string, string>>): Map<string, Uint8Array> {
  return new Map(Object.entries(files).map(([path, text]) => [path, new TextEncoder().encode(text)]))
}

/**
 * A zip of stored entries, in order; the same name may appear twice and a name ending in `/` is a directory.
 * @param entries - name and text of each entry.
 * @returns the zip's bytes.
 */
export function storedZip(entries: readonly (readonly [string, string])[]): Uint8Array {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const [name, content] of entries) {
    const data = Buffer.from(content)
    const path = Buffer.from(name)
    const sum = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt32LE(sum, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(path.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt32LE(sum, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(path.length, 28)
    central.writeUInt32LE(offset, 42)
    locals.push(local, path, data)
    centrals.push(central, path)
    offset += 30 + path.length + data.length
  }
  const directory = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return new Uint8Array(Buffer.concat([...locals, directory, end]))
}

/**
 * A temporary directory removed when the test finishes.
 * @param prefix - the directory name's prefix.
 * @returns its real absolute path.
 */
export async function temporaryDir(prefix: string): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)))
  onTestFinished(async () => { await rm(dir, { recursive: true, force: true }) })
  return dir
}

/**
 * Write text files under a directory.
 * @param dir - the directory.
 * @param files - text by relative path.
 */
export async function writeTree(dir: string, files: Readonly<Record<string, string>>): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true })
    await writeFile(join(dir, path), text)
  }
}

/** A catalog signing key. */
export interface SigningKey {
  readonly id: string
  /** Base64 raw public key. */
  readonly publicKey: string
  readonly privateKey: KeyObject
}

/**
 * A new Ed25519 key with its id.
 * @returns the key.
 */
export function signingKey(): SigningKey {
  const pair = generateKeyPairSync('ed25519')
  const jwk = pair.publicKey.export({ format: 'jwk' })
  const raw = Buffer.from(jwk.x ?? '', 'base64url')
  return { id: createHash('sha256').update(raw).digest('hex').slice(0, 16), publicKey: raw.toString('base64'), privateKey: createPrivateKey(pair.privateKey.export({ format: 'pem', type: 'pkcs8' })) }
}

/**
 * The `data` of a catalog answer: a manifest text signed with a key.
 * @param key - the signing key.
 * @param manifest - the manifest, serialized as JSON unless it is text already.
 * @returns the answer's data.
 */
export function signedCatalog(key: SigningKey, manifest: unknown): { manifest: string; signature: string; key_id: string } {
  const text = typeof manifest === 'string' ? manifest : JSON.stringify(manifest)
  return { manifest: text, signature: sign(null, Buffer.from(text), key.privateKey).toString('base64'), key_id: key.id }
}

/**
 * Hex SHA-256.
 * @param bytes - the bytes.
 * @returns the digest.
 */
export function digest(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}
