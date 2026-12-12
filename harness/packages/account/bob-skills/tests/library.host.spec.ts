/**
 * Reads of the skill library from a local server: accepted addresses, mirrors, redirects, size and digest checks, the
 * time limit, cancellation, and partial files.
 */
import { randomBytes } from 'node:crypto'
import { lstat, readdir, readFile, stat, symlink } from 'node:fs/promises'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { download, readableAddress, readBytes } from '../src/library.ts'
import type { LibraryTransport } from '../src/library.ts'
import { digest, libraryServer, temporaryDir } from './fixtures/skill-fixtures.ts'

const LOCAL: LibraryTransport = { mirrors: [], timeoutMs: 10_000, allowLoopbackHttp: true }
const text = (bytes: Uint8Array | object) => bytes instanceof Uint8Array ? new TextDecoder().decode(bytes) : bytes
const host = (origin: string) => new URL(origin).host

/** An origin whose port this test held and released, so a connection to it is refused. */
async function closedOrigin(): Promise<string> {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  return `http://127.0.0.1:${String(typeof address === 'object' && address !== null ? address.port : 0)}`
}

/** File links on Windows need privileges that some test hosts lack. */
const withLinks = it.skipIf(process.platform === 'win32')

describe('addresses', () => {
  it('accepts HTTPS without credentials, and loopback HTTP only when allowed', () => {
    const allowed = { allowLoopbackHttp: true }
    const refused = { allowLoopbackHttp: false }
    expect(readableAddress('https://raw.githubusercontent.com/o/r/main/catalog.json', refused)).toBe(true)
    for (const address of ['http://127.0.0.1:8080/a', 'http://localhost/a', 'http://[::1]:1/a']) {
      expect(readableAddress(address, allowed)).toBe(true)
      expect(readableAddress(address, refused)).toBe(false)
    }
    for (const address of ['http://example.test/a', 'https://user:secret@example.test/a', 'https://:secret@example.test/a', 'ftp://127.0.0.1/a', '/catalog.json', '']) {
      expect(readableAddress(address, allowed)).toBe(false)
    }
  })
})

describe('reading a file', () => {
  it('reads a file up to the limit', async () => {
    const server = await libraryServer({ '/a': 'hello' })
    expect(text(await readBytes(`${server.origin}/a`, 5, LOCAL))).toBe('hello')
  })

  it('refuses an address that is not HTTPS before asking it', async () => {
    const server = await libraryServer({ '/a': 'hello' })
    expect(await readBytes('http://example.test/a', 5, LOCAL)).toEqual({ status: 'unverified', message: 'http://example.test/a is not an HTTPS address' })
    expect(await readBytes(`${server.origin}/a`, 5, { ...LOCAL, allowLoopbackHttp: false }))
      .toEqual({ status: 'unverified', message: `${server.origin}/a is not an HTTPS address` })
    expect(server.requests).toEqual([])
  })

  it('tries each mirror after the address, skipping mirrors that make an address it refuses', async () => {
    const server = await libraryServer({ '/broken/x': 'never' })
    const url = `${server.origin}/catalog.json`
    server.serve(`/broken/${url}`, (_request, response) => { response.writeHead(500).end() })
    server.serve(`/mirror/${url}`, 'from the mirror')
    const transport = { ...LOCAL, mirrors: ['ftp://mirror.test/', `${server.origin}/broken/`, `${server.origin}/mirror/`] }
    expect(text(await readBytes(url, 100, transport))).toBe('from the mirror')
    expect(server.requests).toEqual(['/catalog.json', `/broken/${url}`, `/mirror/${url}`])
  })

  it('reports why each address failed', async () => {
    const server = await libraryServer()
    const refusing = await closedOrigin()
    const read = await readBytes(`${server.origin}/missing`, 100, { ...LOCAL, mirrors: [`${server.origin}/mirror/`, `${refusing}/`] })
    expect(read).toMatchObject({ status: 'unavailable', message: expect.stringMatching(new RegExp(`^HTTP 404 from ${host(server.origin)}; HTTP 404 from ${host(server.origin)}; .`)) as string })
  })

  it('follows redirects between addresses it accepts', async () => {
    const server = await libraryServer({ '/new': 'moved' })
    server.serve('/old', (_request, response) => { response.writeHead(302, { location: '/new' }).end() })
    expect(text(await readBytes(`${server.origin}/old`, 100, LOCAL))).toBe('moved')
    expect(server.requests).toEqual(['/old', '/new'])
  })

  it('refuses an answer that ends at an address it does not accept, reads one that names no final address, and words any failure', async () => {
    // A loopback server cannot redirect to an address the rules refuse without leaving this computer, so the answers are made here.
    const fetch = vi.spyOn(globalThis, 'fetch')
    onTestFinished(() => { fetch.mockRestore() })
    const redirected = new Response('elsewhere')
    Object.defineProperty(redirected, 'url', { value: 'http://example.test/catalog.json' })
    fetch.mockResolvedValueOnce(redirected)
    expect(await readBytes('https://library.test/catalog.json', 100, LOCAL))
      .toEqual({ status: 'unavailable', message: 'redirected to an address that is not HTTPS: http://example.test/catalog.json' })
    expect(redirected.bodyUsed || redirected.body?.locked).toBe(true)
    fetch.mockResolvedValueOnce(new Response('direct'))
    expect(text(await readBytes('https://library.test/catalog.json', 100, LOCAL))).toBe('direct')
    fetch.mockRejectedValueOnce('offline')
    expect(await readBytes('https://library.test/catalog.json', 100, LOCAL)).toEqual({ status: 'unavailable', message: 'offline' })
  })

  it('refuses a file over the limit by its declared length or as it arrives, without trying mirrors', async () => {
    const server = await libraryServer({ '/declared': 'abcdef' })
    server.serve('/streamed', (_request, response) => {
      response.writeHead(200)
      response.write('abc')
      response.end('def')
    })
    const transport = { ...LOCAL, mirrors: [`${server.origin}/mirror/`] }
    expect(await readBytes(`${server.origin}/declared`, 5, transport)).toEqual({ status: 'too-large' })
    expect(await readBytes(`${server.origin}/streamed`, 5, transport)).toEqual({ status: 'too-large' })
    expect(text(await readBytes(`${server.origin}/streamed`, 6, transport))).toBe('abcdef')
    expect(server.requests).toEqual(['/declared', '/streamed', '/streamed'])
  })

  it('reads an answer without a body as empty', async () => {
    const server = await libraryServer({ '/empty': (_request, response) => { response.writeHead(204).end() } })
    expect(await readBytes(`${server.origin}/empty`, 5, LOCAL)).toEqual(new Uint8Array())
  })

  it('gives up on an address after the time limit and tries the next', async () => {
    const server = await libraryServer({ '/slow': () => { /* never answers */ } })
    const url = `${server.origin}/slow`
    server.serve(`/mirror/${url}`, 'quick')
    expect(text(await readBytes(url, 100, { ...LOCAL, timeoutMs: 50, mirrors: [`${server.origin}/mirror/`] }))).toBe('quick')
    expect(await readBytes(url, 100, { ...LOCAL, timeoutMs: 50 })).toMatchObject({ status: 'unavailable', message: expect.stringMatching(/timeout/i) as string })
  })

  it('stops when the caller cancels, before or during a read', async () => {
    const server = await libraryServer({ '/slow': () => { /* never answers */ } })
    await expect(readBytes(`${server.origin}/slow`, 100, LOCAL, AbortSignal.abort(new Error('closed')))).rejects.toThrow('closed')
    expect(server.requests).toEqual([])
    const controller = new AbortController()
    const read = readBytes(`${server.origin}/slow`, 100, { ...LOCAL, mirrors: [`${server.origin}/mirror/`] }, controller.signal)
    await vi.waitFor(() => { expect(server.requests).toHaveLength(1) })
    controller.abort(new Error('closed'))
    await expect(read).rejects.toThrow('closed')
    expect(server.requests).toHaveLength(1)
  })
})

describe('downloading a file', () => {
  const BYTES = randomBytes(1_048_576)
  const SIGNED = { size: BYTES.byteLength, sha256: digest(BYTES) }

  it('moves the file into place once its size and digest match, reporting progress', async () => {
    const server = await libraryServer({ '/helper.zip': BYTES })
    const dir = await temporaryDir('bob-skills-download-')
    const target = join(dir, 'downloads', 'helper.zip')
    const progress = vi.fn()
    expect(await download(`${server.origin}/helper.zip`, SIGNED, target, LOCAL, progress)).toBe(target)
    expect(Buffer.compare(await readFile(target), BYTES)).toBe(0)
    expect(progress.mock.calls.length).toBeGreaterThan(1)
    expect(progress).toHaveBeenLastCalledWith(BYTES.byteLength, BYTES.byteLength)
    expect(await readdir(join(dir, 'downloads'))).toEqual(['helper.zip'])
    if (process.platform !== 'win32') expect((await stat(target)).mode & 0o777).toBe(0o600)
  })

  it('takes the file from a mirror when the address gives another one', async () => {
    const server = await libraryServer({ '/a.zip': randomBytes(BYTES.byteLength) })
    const url = `${server.origin}/a.zip`
    server.serve(`/mirror/${url}`, BYTES)
    const target = join(await temporaryDir('bob-skills-download-'), 'a.zip')
    expect(await download(url, SIGNED, target, { ...LOCAL, mirrors: [`${server.origin}/mirror/`] }, () => {})).toBe(target)
    expect(digest(await readFile(target))).toBe(SIGNED.sha256)
  })

  it('refuses when no address gives the signed file, and leaves nothing behind', async () => {
    const server = await libraryServer({ '/a.zip': randomBytes(BYTES.byteLength), '/short.zip': BYTES.subarray(0, 10) })
    server.serve('/empty.zip', (_request, response) => { response.writeHead(204).end() })
    const dir = await temporaryDir('bob-skills-download-')
    const target = join(dir, 'a.zip')
    const changed = await download(`${server.origin}/a.zip`, SIGNED, target, LOCAL, () => {})
    expect(changed).toEqual({ status: 'unverified', message: expect.stringContaining(`${host(server.origin)} gave ${String(BYTES.byteLength)} bytes with digest`) as string })
    expect(changed).toMatchObject({ message: expect.stringMatching(/not the signed file$/) as string })
    expect(await download(`${server.origin}/short.zip`, SIGNED, target, LOCAL, () => {}))
      .toMatchObject({ status: 'unverified', message: expect.stringContaining('gave 10 bytes') as string })
    expect(await download(`${server.origin}/empty.zip`, SIGNED, target, LOCAL, () => {}))
      .toMatchObject({ status: 'unverified', message: expect.stringContaining('gave 0 bytes') as string })
    expect(await readdir(dir)).toEqual([])
  })

  it('reports an address that failed otherwise as unavailable', async () => {
    const server = await libraryServer({ '/a.zip': randomBytes(BYTES.byteLength) })
    const url = `${server.origin}/a.zip`
    const target = join(await temporaryDir('bob-skills-download-'), 'a.zip')
    const failed = await download(url, SIGNED, target, { ...LOCAL, mirrors: [`${server.origin}/mirror/`] }, () => {})
    expect(failed).toMatchObject({ status: 'unavailable', message: expect.stringMatching(/not the signed file; HTTP 404 from /) as string })
  })

  it('stops at a file larger than the catalog says, without trying mirrors', async () => {
    const server = await libraryServer({ '/a.zip': Buffer.concat([BYTES, Buffer.from('x')]) })
    const dir = await temporaryDir('bob-skills-download-')
    const failed = await download(`${server.origin}/a.zip`, SIGNED, join(dir, 'a.zip'), { ...LOCAL, mirrors: [`${server.origin}/mirror/`] }, () => {})
    expect(failed).toEqual({ status: 'too-large' })
    expect(await readdir(dir)).toEqual([])
    expect(server.requests).toEqual(['/a.zip'])
  })

  it('refuses an address that is not HTTPS before creating anything', async () => {
    const dir = await temporaryDir('bob-skills-download-')
    expect(await download('http://example.test/a.zip', SIGNED, join(dir, 'sub', 'a.zip'), LOCAL, () => {}))
      .toEqual({ status: 'unverified', message: 'http://example.test/a.zip is not an HTTPS address' })
    expect(await readdir(dir)).toEqual([])
  })

  it('removes the partial file when the caller cancels, before or during the download', async () => {
    const server = await libraryServer({
      '/a.zip': (_request, response) => {
        response.writeHead(200, { 'content-length': String(BYTES.byteLength) })
        response.write(BYTES.subarray(0, 1024))
      },
    })
    const dir = await temporaryDir('bob-skills-download-')
    const target = join(dir, 'a.zip')
    await expect(download(`${server.origin}/a.zip`, SIGNED, target, LOCAL, () => {}, AbortSignal.abort(new Error('closed')))).rejects.toThrow('closed')
    const controller = new AbortController()
    const progress = vi.fn(() => { controller.abort(new Error('closed')) })
    await expect(download(`${server.origin}/a.zip`, SIGNED, target, { ...LOCAL, mirrors: [`${server.origin}/mirror/`] }, progress, controller.signal))
      .rejects.toThrow('closed')
    expect(progress).toHaveBeenCalledOnce()
    expect(await readdir(dir)).toEqual([])
    expect(server.requests).toEqual(['/a.zip'])
  })

  // A link at the partial file's path that leads into a missing directory fails the open for every user, root included.
  withLinks('reports a partial file it cannot write and removes it', async () => {
    const server = await libraryServer({
      '/a.zip': (_request, response) => {
        response.writeHead(200, { 'content-length': String(BYTES.byteLength) })
        response.write(BYTES.subarray(0, 10))
        setTimeout(() => { if (!response.destroyed) response.end(BYTES.subarray(10)) }, 100)
      },
      '/big.zip': BYTES,
    })
    const dir = await temporaryDir('bob-skills-download-')
    for (const name of ['a.zip', 'big.zip']) {
      const target = join(dir, name)
      await symlink(join(dir, 'missing', 'file'), `${target}.part`)
      const failed = await download(`${server.origin}/${name}`, SIGNED, target, LOCAL, () => {})
      expect(failed).toMatchObject({ status: 'unavailable', message: expect.stringContaining('ENOENT') as string })
      await expect(lstat(`${target}.part`)).rejects.toMatchObject({ code: 'ENOENT' })
    }
    expect(await readdir(dir)).toEqual([])
  })
})
