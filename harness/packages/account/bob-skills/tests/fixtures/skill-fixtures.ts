/**
 * Test helpers: skill files, zips with stored entries, temporary directories, a catalog signing key, and a local HTTP
 * server standing in for the skill library on GitHub.
 */
import { createHash, createPrivateKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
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
 * The library's catalog file: a manifest text signed with a key.
 * @param key - the signing key.
 * @param manifest - the manifest, serialized as JSON unless it is text already.
 * @returns the file's JSON value.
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

/** How the test library answers one path: fixed bytes or text, or a handler that writes the response itself. */
export type LibraryAnswer = Uint8Array | string | ((request: IncomingMessage, response: ServerResponse) => void)

/** A local HTTP server standing in for the skill library and its mirrors, closed when the test finishes. */
export interface LibraryServer {
  /** `http://127.0.0.1:<port>`. */
  readonly origin: string
  /** Request paths, in arrival order. */
  readonly requests: string[]
  /**
   * Answer a path; an unrouted path answers 404.
   * @param path - the request path, such as `/catalog.json`.
   * @param answer - the answer, or undefined to unroute the path.
   */
  serve(path: string, answer: LibraryAnswer | undefined): void
}

/**
 * Start a library server on a loopback port the system assigns.
 * @param routes - answers by request path.
 * @returns the server.
 */
export async function libraryServer(routes: Readonly<Record<string, LibraryAnswer>> = {}): Promise<LibraryServer> {
  const table = new Map(Object.entries(routes))
  const requests: string[] = []
  const server = createServer((request, response) => {
    const path = request.url ?? '/'
    requests.push(path)
    const answer = table.get(path)
    if (answer === undefined) {
      response.writeHead(404).end('not found')
      return
    }
    if (typeof answer === 'function') {
      answer(request, response)
      return
    }
    const body = typeof answer === 'string' ? Buffer.from(answer) : answer
    response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(body.byteLength) }).end(body)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  onTestFinished(async () => {
    server.closeAllConnections()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('the library server has no port')
  return {
    origin: `http://127.0.0.1:${String(address.port)}`,
    requests,
    serve: (path, answer) => {
      if (answer === undefined) table.delete(path)
      else table.set(path, answer)
    },
  }
}

/** A file a component downloads: its path on the library server, the bytes the catalog signs, and what is served. */
export interface Asset {
  readonly path: string
  readonly bytes: Uint8Array
  /** What the server sends, when it is not the signed bytes. */
  readonly served?: Uint8Array
}

/** A catalog component; a download carries its asset in place of the address, digest and size. */
export type ReleaseComponent = Readonly<Record<string, unknown>> & { readonly asset?: Asset }

/** A skill release in the test library: its catalog fields and the package zip. */
export interface Release {
  readonly id: string
  readonly version: string
  readonly title?: string
  readonly category?: string
  readonly zip: Uint8Array
  /** What the server sends for the package, when it is not the signed zip. */
  readonly served?: Uint8Array
  readonly platforms?: readonly string[]
  readonly min_app_version?: string
  readonly components?: readonly ReleaseComponent[]
}

/**
 * A release whose package holds the given files.
 * @param id - the skill id.
 * @param version - the release version.
 * @param files - name and text of each package entry.
 * @param extra - further catalog fields.
 * @returns the release.
 */
export function release(id: string, version: string, files: readonly (readonly [string, string])[], extra: Partial<Release> = {}): Release {
  return { id, version, zip: storedZip(files), ...extra }
}

/**
 * The library manifest listing releases served from an origin, with packages at `/packages/<id>-<version>.zip`.
 * @param origin - the library server's origin.
 * @param releases - the releases.
 * @param version - the manifest version.
 * @returns the manifest.
 */
export function libraryManifest(origin: string, releases: readonly Release[], version = 1) {
  return {
    version, issued_at: 1_765_000_000,
    skills: releases.map(item => ({
      id: item.id, title: item.title ?? item.id, summary: `${item.id} summary`, category: item.category ?? '编程', tags: ['t'],
      version: item.version, sha256: digest(item.zip), size: item.zip.byteLength, url: `${origin}/packages/${item.id}-${item.version}.zip`,
      ...item.platforms === undefined ? {} : { platforms: item.platforms },
      ...item.min_app_version === undefined ? {} : { min_app_version: item.min_app_version },
      ...item.components === undefined ? {} : {
        components: item.components.map(({ asset, ...component }) => asset === undefined ? component
          : { ...component, url: `${origin}${asset.path}`, sha256: digest(asset.bytes), size: asset.bytes.byteLength }),
      },
    })),
  }
}

/**
 * Serve a signed catalog at `/catalog.json` with every package and component download it lists.
 * @param server - the library server.
 * @param key - the signing key.
 * @param releases - the releases.
 * @param version - the manifest version.
 */
export function publishLibrary(server: LibraryServer, key: SigningKey, releases: readonly Release[], version = 1): void {
  server.serve('/catalog.json', JSON.stringify(signedCatalog(key, libraryManifest(server.origin, releases, version))))
  for (const item of releases) {
    server.serve(`/packages/${item.id}-${item.version}.zip`, item.served ?? item.zip)
    for (const { asset } of item.components ?? []) if (asset !== undefined) server.serve(asset.path, asset.served ?? asset.bytes)
  }
}
