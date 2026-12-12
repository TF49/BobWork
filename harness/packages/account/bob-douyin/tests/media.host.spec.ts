/**
 * Media of a work: downloads from a loopback server (resumption, refusals, limits, interruptions), audio extraction
 * through stand-in `afconvert` / `avconvert` programs, WAV reading and writing, and cutting audio at quiet frames.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chunkAudio, download, DownloadError, extractAudio, hostAllowed, parseWav, readPcm, wavOf } from '../src/media.ts'
import type { DownloadOptions } from '../src/media.ts'
import { writeConverter, writesWav } from './fixtures/converters.ts'
import { tone } from './fixtures/works.ts'

let base: string
beforeEach(async () => { base = await mkdtemp(join(tmpdir(), 'bob-douyin-media-')) })
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(base, { recursive: true, force: true })
})

describe('hostAllowed', () => {
  it('allows a listed host and its subdomains, in any case', () => {
    expect(hostAllowed('douyinvod.com', ['douyinvod.com'])).toBe(true)
    expect(hostAllowed('V3-Web.DouyinVod.com', ['douyinvod.com'])).toBe(true)
    expect(hostAllowed('evildouyinvod.com', ['douyinvod.com'])).toBe(false)
    expect(hostAllowed('127.0.0.1', ['127.0.0.1'])).toBe(true)
  })
})

describe('download', () => {
  const BODY = new Uint8Array(1024 * 1024).map((_, index) => index % 251)
  let server: Server
  let origin: string
  let held: ServerResponse | undefined
  const ranges: (string | undefined)[] = []

  function route(request: IncomingMessage, response: ServerResponse): void {
    ranges.push(request.headers.range)
    const send = (status: number, body: Uint8Array, headers: Record<string, string> = {}): void => {
      response.writeHead(status, { 'content-length': String(body.byteLength), ...headers })
      response.end(body)
    }
    const path = request.url ?? ''
    if (path === '/video') {
      send(200, BODY, { 'content-type': 'video/mp4' })
      return
    }
    if (path === '/octet') {
      send(200, BODY.subarray(0, 10), { 'content-type': 'application/octet-stream' })
      return
    }
    if (path === '/plain') {
      response.writeHead(200)
      response.end(BODY.subarray(0, 100))
      return
    }
    if (path === '/resume') {
      const from = Number(/^bytes=(\d+)-$/u.exec(request.headers.range ?? '')?.[1] ?? Number.NaN)
      send(Number.isFinite(from) ? 206 : 200, Number.isFinite(from) ? BODY.subarray(from) : BODY, { 'content-type': 'video/mp4' })
      return
    }
    if (path === '/ignore-range') {
      send(200, BODY.subarray(0, 300), { 'content-type': 'binary/octet-stream' })
      return
    }
    if (path.startsWith('/status/')) {
      send(Number(path.slice('/status/'.length)), new TextEncoder().encode('no'))
      return
    }
    if (path === '/html') {
      send(200, new TextEncoder().encode('<html></html>'), { 'content-type': 'text/html' })
      return
    }
    if (path === '/stream-large') {
      response.writeHead(200, { 'content-type': 'video/mp4' })
      response.end(BODY)
      return
    }
    if (path === '/short') {
      response.writeHead(200, { 'content-type': 'video/mp4', 'content-length': '1000' })
      response.write(BODY.subarray(0, 100), () => { response.destroy() })
      return
    }
    if (path === '/hold') {
      response.writeHead(200, { 'content-type': 'video/mp4' })
      response.write(BODY.subarray(0, 100))
      held = response
      return
    }
    send(404, new Uint8Array())
  }

  beforeEach(async () => {
    ranges.length = 0
    held = undefined
    server = createServer(route)
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    origin = `http://127.0.0.1:${String(typeof address === 'object' && address !== null ? address.port : 0)}`
  })
  afterEach(async () => {
    server.closeAllConnections()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  })

  const options = (overrides: Partial<DownloadOptions> = {}): DownloadOptions => ({
    mediaHosts: ['127.0.0.1'], userAgent: 'test-agent', referer: 'https://www.douyin.com/', maxBytes: 4 * 1024 * 1024, timeoutMs: 10_000, ...overrides,
  })
  const signal = (): AbortSignal => new AbortController().signal
  const target = (): string => join(base, 'media', 'work', 'video.mp4')

  it('writes the whole video and returns its size', async () => {
    expect(await download(`${origin}/video`, target(), options(), signal())).toBe(BODY.byteLength)
    expect(new Uint8Array(await readFile(target()))).toEqual(BODY)
    expect(existsSync(`${target()}.part`)).toBe(false)
    expect(ranges).toEqual([undefined])
  })

  it('accepts octet streams and answers without a type or length', async () => {
    expect(await download(`${origin}/octet`, target(), options(), signal())).toBe(10)
    expect(await download(`${origin}/plain`, target(), options(), signal())).toBe(100)
  })

  it('resumes a partial file with a range request', async () => {
    await mkdir(join(base, 'media', 'work'), { recursive: true })
    await writeFile(`${target()}.part`, BODY.subarray(0, 1000))
    expect(await download(`${origin}/resume`, target(), options(), signal())).toBe(BODY.byteLength)
    expect(ranges.at(-1)).toBe('bytes=1000-')
    expect(new Uint8Array(await readFile(target()))).toEqual(BODY)
  })

  it('starts over when the server ignores the range', async () => {
    await mkdir(join(base, 'media', 'work'), { recursive: true })
    await writeFile(`${target()}.part`, new Uint8Array(50).fill(7))
    expect(await download(`${origin}/ignore-range`, target(), options(), signal())).toBe(300)
    expect(new Uint8Array(await readFile(target()))).toEqual(BODY.subarray(0, 300))
  })

  it('refuses addresses that are not web addresses or are on other hosts', async () => {
    await expect(download('not a url', target(), options(), signal())).rejects.toMatchObject({ code: 'refused', message: 'the media address is not a web address' })
    await expect(download('ftp://127.0.0.1/x', target(), options(), signal())).rejects.toMatchObject({ code: 'refused' })
    await expect(download('https://evil.example/x', target(), options(), signal())).rejects.toMatchObject({ code: 'refused', message: 'media host evil.example is not allowed' })
  })

  it('reports an expired address for 403, 404 and 410, and a failure for other answers', async () => {
    for (const status of [403, 404, 410]) {
      await expect(download(`${origin}/status/${String(status)}`, target(), options(), signal())).rejects.toMatchObject({ code: 'expired', message: `the media address answered ${String(status)}` })
    }
    const failure = download(`${origin}/status/500`, target(), options(), signal())
    await expect(failure).rejects.toBeInstanceOf(DownloadError)
    await expect(failure).rejects.toMatchObject({ code: 'failed', name: 'DownloadError' })
  })

  it('refuses answers that are not media or are larger than the limit', async () => {
    await expect(download(`${origin}/html`, target(), options(), signal())).rejects.toMatchObject({ code: 'refused', message: 'the media address answered text/html, not media' })
    await expect(download(`${origin}/video`, target(), options({ maxBytes: 1000 }), signal()))
      .rejects.toMatchObject({ code: 'refused', message: `the media is ${String(BODY.byteLength)} bytes, more than 1000` })
    await expect(download(`${origin}/stream-large`, target(), options({ maxBytes: 1000 }), signal()))
      .rejects.toMatchObject({ code: 'refused', message: 'the media is more than 1000 bytes' })
    expect(existsSync(`${target()}.part`)).toBe(false)
  })

  it('counts the resumed part against the limit', async () => {
    await mkdir(join(base, 'media', 'work'), { recursive: true })
    await writeFile(`${target()}.part`, BODY.subarray(0, 1000))
    await expect(download(`${origin}/resume`, target(), options({ maxBytes: BODY.byteLength - 1 }), signal()))
      .rejects.toMatchObject({ code: 'refused', message: `the media is ${String(BODY.byteLength)} bytes, more than ${String(BODY.byteLength - 1)}` })
  })

  it('keeps the part of a transfer the server cut off, for the next attempt', async () => {
    await expect(download(`${origin}/short`, target(), options(), signal())).rejects.toMatchObject({ code: 'failed' })
    expect(existsSync(`${target()}.part`)).toBe(true)
    expect(existsSync(target())).toBe(false)
  })

  it('passes cancellation through and keeps the part', async () => {
    const controller = new AbortController()
    const pending = download(`${origin}/hold`, target(), options(), controller.signal)
    await vi.waitFor(() => { expect(held).toBeDefined() })
    await vi.waitFor(() => { expect(existsSync(`${target()}.part`)).toBe(true) })
    controller.abort()
    const error = await pending.catch((thrown: unknown) => thrown)
    expect(error).not.toBeInstanceOf(DownloadError)
    expect(existsSync(`${target()}.part`)).toBe(true)
  })

  describe('with a stand-in fetch', () => {
    it('refuses an answer that redirected to another host', async () => {
      const answer = new Response(new Uint8Array(3), { headers: { 'content-type': 'video/mp4' } })
      Object.defineProperty(answer, 'url', { value: 'https://evil.example/video.mp4' })
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(answer)
      await expect(download(`${origin}/video`, target(), options(), signal()))
        .rejects.toMatchObject({ code: 'refused', message: 'the media redirected to evil.example, which is not allowed' })
    })

    it('writes an empty file for an answer without a body', async () => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }))
      expect(await download(`${origin}/video`, target(), options(), signal())).toBe(0)
      expect((await readFile(target())).byteLength).toBe(0)
    })

    it('fails a body that ends before its declared length', async () => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(new Uint8Array(5), { headers: { 'content-length': '10', 'content-type': 'video/mp4' } }))
      await expect(download(`${origin}/video`, target(), options(), signal())).rejects.toMatchObject({ code: 'failed', message: 'the download stopped at 5 of 10 bytes' })
    })

    it('reports a stream failure that is not an Error', async () => {
      const body = new ReadableStream<Uint8Array>({ pull(controller) { controller.error('stream broke') } })
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(body, { headers: { 'content-type': 'video/mp4' } }))
      await expect(download(`${origin}/video`, target(), options(), signal())).rejects.toMatchObject({ code: 'failed', message: 'stream broke' })
    })
  })
})

describe.skipIf(process.platform === 'win32')('extractAudio', () => {
  const converter = (name: string, program: string): Promise<string> => writeConverter(base, name, program)
  const signal = (): AbortSignal => new AbortController().signal

  it('needs afconvert', async () => {
    await expect(extractAudio('in.mp4', join(base, 'out.wav'), { afconvert: '', avconvert: '' }, signal()))
      .rejects.toThrow('audio extraction needs macOS afconvert on this version')
  })

  it('writes 16 kHz mono WAV with afconvert', async () => {
    const afconvert = await converter('afconvert', `if (args.slice(0, 6).join(' ') !== '-f WAVE -d LEI16@16000 -c 1') process.exit(3)\n${writesWav(0.1)}`)
    const wav = join(base, 'audio.wav')
    await writeFile(wav, 'stale')
    await extractAudio(join(base, 'video.mp4'), wav, { afconvert, avconvert: '' }, signal())
    expect((await readPcm(wav)).samples).toHaveLength(1_600)
  })

  it('reports afconvert\'s failure with its error output when there is no avconvert', async () => {
    const afconvert = await converter('afconvert', 'process.stderr.write(\'cannot read the file\\n\')\nprocess.exit(1)')
    await expect(extractAudio(join(base, 'video.mp4'), join(base, 'audio.wav'), { afconvert, avconvert: '' }, signal()))
      .rejects.toThrow(`${afconvert} exited with 1: cannot read the file`)
    const silent = await converter('silent', 'process.exit(2)')
    await expect(extractAudio(join(base, 'video.mp4'), join(base, 'audio.wav'), { afconvert: silent, avconvert: '' }, signal()))
      .rejects.toThrow(`${silent} exited with 2`)
    await expect(extractAudio(join(base, 'video.mp4'), join(base, 'audio.wav'), { afconvert: join(base, 'missing'), avconvert: '' }, signal()))
      .rejects.toThrow('ENOENT')
  })

  it('converts through avconvert when afconvert cannot read the video, and removes the intermediate file', async () => {
    const afconvert = await converter('afconvert', `if (!args[6].endsWith('.m4a')) process.exit(1)\n${writesWav(0.1)}`)
    const avconvert = await converter('avconvert', 'writeFileSync(args[args.indexOf(\'--output\') + 1], \'m4a\')')
    const wav = join(base, 'audio.wav')
    await extractAudio(join(base, 'video.mp4'), wav, { afconvert, avconvert }, signal())
    expect((await readPcm(wav)).sampleRate).toBe(16_000)
    expect(existsSync(`${wav}.m4a`)).toBe(false)
  })

  it('removes the intermediate file when avconvert fails', async () => {
    const afconvert = await converter('afconvert', 'process.exit(1)')
    const avconvert = await converter('avconvert', 'writeFileSync(args[args.indexOf(\'--output\') + 1], \'part\')\nprocess.exit(4)')
    const wav = join(base, 'audio.wav')
    await expect(extractAudio(join(base, 'video.mp4'), wav, { afconvert, avconvert }, signal())).rejects.toThrow(`${avconvert} exited with 4`)
    expect(existsSync(`${wav}.m4a`)).toBe(false)
  })

  it('stops a running conversion when cancelled, without trying avconvert', async () => {
    const afconvert = await converter('afconvert', 'setTimeout(() => {}, 30_000)')
    const avconvert = await converter('avconvert', `writeFileSync(${JSON.stringify(join(base, 'avconvert-ran'))}, '')`)
    const controller = new AbortController()
    const pending = extractAudio(join(base, 'video.mp4'), join(base, 'audio.wav'), { afconvert, avconvert }, controller.signal)
    setTimeout(() => { controller.abort() }, 100)
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(existsSync(join(base, 'avconvert-ran'))).toBe(false)
  })
})

describe('WAV', () => {
  const chunk = (id: string, body: Uint8Array): Uint8Array => {
    const bytes = new Uint8Array(8 + body.byteLength)
    bytes.set(new TextEncoder().encode(id))
    new DataView(bytes.buffer).setUint32(4, body.byteLength, true)
    bytes.set(body, 8)
    return bytes
  }
  const fmt = (code: number, channels: number, bits: number): Uint8Array => {
    const body = new Uint8Array(16)
    const view = new DataView(body.buffer)
    view.setUint16(0, code, true)
    view.setUint16(2, channels, true)
    view.setUint32(4, 8_000, true)
    view.setUint16(14, bits, true)
    return chunk('fmt ', body)
  }
  const riff = (...chunks: Uint8Array[]): Uint8Array => {
    const body = new Uint8Array(chunks.reduce((sum, item) => sum + item.byteLength, 4))
    body.set(new TextEncoder().encode('WAVE'))
    let at = 4
    for (const item of chunks) {
      body.set(item, at)
      at += item.byteLength
    }
    return chunk('RIFF', body)
  }
  const data = chunk('data', new Uint8Array([1, 0, 0xff, 0xff]))

  it('reads back what it writes', () => {
    const samples = new Int16Array([0, 1, -1, 32_767, -32_768])
    expect(parseWav(wavOf(samples, 16_000))).toEqual({ sampleRate: 16_000, samples })
  })

  it('skips other chunks, odd padding and a short fmt chunk, and stops at the end of the file', () => {
    const odd = chunk('LIST', new Uint8Array(3))
    const padded = new Uint8Array(odd.byteLength + 1)
    padded.set(odd)
    expect(parseWav(riff(chunk('fmt ', new Uint8Array(8)), padded, fmt(1, 1, 16), data))).toEqual({ sampleRate: 8_000, samples: new Int16Array([1, -1]) })
    const cut = riff(fmt(1, 1, 16), data).subarray(0, -2)
    expect(parseWav(cut)?.samples).toEqual(new Int16Array([1]))
  })

  it('reads nothing from other formats', () => {
    expect(parseWav(new Uint8Array(4))).toBeUndefined()
    expect(parseWav(new TextEncoder().encode('RIFF\0\0\0\0AVI LIST'))).toBeUndefined()
    expect(parseWav(new TextEncoder().encode('XXXX\0\0\0\0WAVE'))).toBeUndefined()
    expect(parseWav(riff(data))).toBeUndefined()
    expect(parseWav(riff(fmt(3, 1, 16), data))).toBeUndefined()
    expect(parseWav(riff(fmt(1, 2, 16), data))).toBeUndefined()
    expect(parseWav(riff(fmt(1, 1, 8), data))).toBeUndefined()
    expect(parseWav(riff(fmt(1, 1, 16)))).toBeUndefined()
  })

  it('reads a file and refuses one that is not 16-bit mono PCM', async () => {
    const path = join(base, 'audio.wav')
    await writeFile(path, wavOf(new Int16Array([5, 6]), 16_000))
    expect((await readPcm(path)).samples).toEqual(new Int16Array([5, 6]))
    await writeFile(path, 'not audio')
    await expect(readPcm(path)).rejects.toThrow(`${path} is not 16-bit mono PCM WAV`)
  })
})

describe('chunkAudio', () => {
  it('keeps short audio in one stretch', () => {
    const pcm = { sampleRate: 16_000, samples: tone(2, 16_000) }
    expect(chunkAudio(pcm, 5_000).map(chunk => [chunk.startMs, chunk.endMs])).toEqual([[0, 2_000]])
    expect(chunkAudio({ sampleRate: 16_000, samples: new Int16Array() }, 5_000)).toEqual([])
  })

  it('cuts long audio at the quietest frame of each stretch\'s last third, covering all of it', () => {
    const pcm = { sampleRate: 16_000, samples: tone(12, 16_000, 4) }
    const chunks = chunkAudio(pcm, 5_000)
    expect(chunks[0]?.startMs).toBe(0)
    expect(chunks[0]?.endMs).toBeGreaterThanOrEqual(4_000)
    expect(chunks[0]?.endMs).toBeLessThanOrEqual(4_200)
    for (const [index, chunk] of chunks.entries()) {
      expect(chunk.endMs - chunk.startMs).toBeLessThanOrEqual(5_000)
      if (index > 0) expect(chunk.startMs).toBe(chunks[index - 1]?.endMs)
    }
    expect(chunks.at(-1)?.endMs).toBe(12_000)
    expect(chunks.reduce((sum, chunk) => sum + chunk.samples.length, 0)).toBe(pcm.samples.length)
  })
})
