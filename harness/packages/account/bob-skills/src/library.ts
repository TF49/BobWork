/**
 * Reads of the skill library on GitHub: the catalog file and the files it lists, from the address itself or through a
 * configured mirror. Every read is bounded in size and time, and integrity comes from the catalog's signature and
 * digests, not from the transport: mirrors are untrusted.
 */
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createWriteStream } from 'node:fs'
import { mkdir, rename, rm } from 'node:fs/promises'
import { dirname } from 'node:path'

/** How the library is reached. */
export interface LibraryTransport {
  /** Prefixes put before a full address to read it through a mirror, tried in order after the address itself. */
  readonly mirrors: readonly string[]
  /** Milliseconds one read may take. */
  readonly timeoutMs: number
  /** Whether `http:` addresses of this computer are accepted, for tests against a local server. */
  readonly allowLoopbackHttp: boolean
}

/** Why a read failed: no address answered, or an answer broke a limit or the expected digest. */
export type ReadFailure =
  | { readonly status: 'unavailable'; readonly message: string }
  | { readonly status: 'too-large' }
  | { readonly status: 'unverified'; readonly message: string }

/** Bytes progress of one download. */
export type DownloadProgress = (received: number, total: number | undefined) => void

function loopback(host: string): boolean {
  return host === '127.0.0.1' || host === 'localhost' || host === '[::1]'
}

/**
 * Whether an address may be read: HTTPS without credentials, or loopback HTTP when the transport allows it.
 * @param value - the address.
 * @param transport - the transport settings.
 * @returns whether it is acceptable.
 */
export function readableAddress(value: string, transport: Pick<LibraryTransport, 'allowLoopbackHttp'>): boolean {
  if (!URL.canParse(value)) return false
  const url = new URL(value)
  if (url.username !== '' || url.password !== '') return false
  if (url.protocol === 'https:') return true
  return transport.allowLoopbackHttp && url.protocol === 'http:' && loopback(url.hostname)
}

/** Each address a read tries: the address itself, then each mirror prefix before it. */
function attempts(url: string, transport: LibraryTransport): string[] {
  return [url, ...transport.mirrors.map(prefix => `${prefix}${url}`)].filter(value => readableAddress(value, transport))
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function answer(url: string, transport: LibraryTransport, signal: AbortSignal | undefined): Promise<Response> {
  const combined = AbortSignal.any([AbortSignal.timeout(transport.timeoutMs), ...signal === undefined ? [] : [signal]])
  const response = await fetch(url, { signal: combined, redirect: 'follow', headers: { accept: '*/*' } })
  if (!readableAddress(response.url === '' ? url : response.url, transport)) {
    await response.body?.cancel()
    throw new Error(`redirected to an address that is not HTTPS: ${response.url}`)
  }
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`HTTP ${String(response.status)} from ${new URL(url).host}`)
  }
  return response
}

class TooLarge extends Error {}

async function readBounded(response: Response, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get('content-length') ?? Number.NaN)
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel()
    throw new TooLarge()
  }
  const chunks: Uint8Array[] = []
  let size = 0
  if (response.body === null) return new Uint8Array()
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > maxBytes) throw new TooLarge()
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

/**
 * Read a small file of the library into memory, trying the address and then each mirror.
 * @param url - the address.
 * @param maxBytes - most bytes accepted.
 * @param transport - mirrors, time limit and address rules.
 * @param signal - caller cancellation.
 * @returns the bytes, or why no address gave them.
 */
export async function readBytes(
  url: string, maxBytes: number, transport: LibraryTransport, signal?: AbortSignal,
): Promise<Uint8Array | ReadFailure> {
  const tried = attempts(url, transport)
  if (tried.length === 0) return { status: 'unverified', message: `${url} is not an HTTPS address` }
  const failures: string[] = []
  for (const address of tried) {
    signal?.throwIfAborted()
    try {
      return await readBounded(await answer(address, transport, signal), maxBytes)
    } catch (error) {
      if (error instanceof TooLarge) return { status: 'too-large' }
      if (signal?.aborted === true) throw error
      failures.push(messageOf(error))
    }
  }
  return { status: 'unavailable', message: failures.join('; ') }
}

/**
 * Download a file of the library to `target`, checking its size and SHA-256 against the catalog, trying the address
 * and then each mirror. The file appears at `target` only once it matches; a partial file is removed.
 * @param url - the address.
 * @param expected - the size and digest the signed catalog lists.
 * @param target - absolute path the verified file is moved to.
 * @param transport - mirrors, time limit and address rules.
 * @param progress - called as bytes arrive.
 * @param signal - caller cancellation.
 * @returns `target`, or why no address gave the expected file.
 */
export async function download(
  url: string, expected: { readonly size: number; readonly sha256: string }, target: string, transport: LibraryTransport,
  progress: DownloadProgress, signal?: AbortSignal,
): Promise<string | ReadFailure> {
  const tried = attempts(url, transport)
  if (tried.length === 0) return { status: 'unverified', message: `${url} is not an HTTPS address` }
  await mkdir(dirname(target), { recursive: true })
  const part = `${target}.part`
  const failures: string[] = []
  for (const address of tried) {
    signal?.throwIfAborted()
    try {
      const response = await answer(address, transport, signal)
      const hash = createHash('sha256')
      const out = createWriteStream(part, { mode: 0o600 })
      // A failed open or write rejects the wait for 'drain' or reaches the callback of `end`; without a listener the
      // stream's 'error' event would end the process.
      out.on('error', (_failed: Error) => {})
      let received = 0
      try {
        if (response.body !== null) {
          for await (const chunk of response.body) {
            received += chunk.byteLength
            if (received > expected.size) throw new TooLarge()
            hash.update(chunk)
            if (!out.write(chunk)) {
              // A stream that already failed never drains.
              if (out.errored !== null) throw out.errored
              await once(out, 'drain')
            }
            progress(received, expected.size)
          }
        }
      } finally {
        // After a failure `end` reports only that the stream is gone; the stream's own error says why.
        await new Promise<void>((resolve, reject) => {
          out.end(() => {
            if (out.errored === null) resolve()
            else reject(out.errored)
          })
        })
      }
      const digest = hash.digest('hex')
      if (received !== expected.size || digest !== expected.sha256) {
        await rm(part, { force: true })
        failures.push(`${new URL(address).host} gave ${String(received)} bytes with digest ${digest}, not the signed file`)
        continue
      }
      await rename(part, target)
      return target
    } catch (error) {
      await rm(part, { force: true })
      if (error instanceof TooLarge) return { status: 'too-large' }
      if (signal?.aborted === true) throw error
      failures.push(messageOf(error))
    }
  }
  return failures.every(message => message.includes('not the signed file'))
    ? { status: 'unverified', message: failures.join('; ') }
    : { status: 'unavailable', message: failures.join('; ') }
}
