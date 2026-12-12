/**
 * Media of a work: downloading the video with resumption, extracting 16 kHz mono 16-bit audio with the system's
 * `afconvert` (macOS), and cutting the audio into stretches of at most `maxChunkMs` at the quietest point near each
 * limit, so a local recognizer can take them one at a time.
 */
import { spawn } from 'node:child_process'
import { createWriteStream, existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { dirname } from 'node:path'

/** Settings of a download. */
export interface DownloadOptions {
  /** Host suffixes the video may be served from, after redirects. */
  readonly mediaHosts: readonly string[]
  readonly userAgent: string
  readonly referer: string
  readonly maxBytes: number
  readonly timeoutMs: number
}

/** Why a download failed: `expired` asks for a new address; `refused` will not change on retry. */
export class DownloadError extends Error {
  /**
   * @param code - `expired` for 403/404/410 answers, `refused` for limits and foreign hosts, `failed` otherwise.
   * @param message - what happened.
   */
  constructor(readonly code: 'expired' | 'refused' | 'failed', message: string) {
    super(message)
    this.name = 'DownloadError'
  }
}

/**
 * Whether a host is one of `suffixes` or below one.
 * @param host - a host name.
 * @param suffixes - allowed host suffixes.
 * @returns whether it is allowed.
 */
export function hostAllowed(host: string, suffixes: readonly string[]): boolean {
  const name = host.toLowerCase()
  return suffixes.some(suffix => name === suffix || name.endsWith(`.${suffix}`))
}

/**
 * Download `url` to `target`, resuming a `.part` file left by an earlier attempt with a Range request.
 * @param url - the media address.
 * @param target - absolute path the finished file is moved to.
 * @param options - hosts, headers and limits.
 * @param signal - cancellation.
 * @returns the finished file's size in bytes.
 * @throws {DownloadError} for an expired address, a refused answer, or a failed transfer.
 */
export async function download(url: string, target: string, options: DownloadOptions, signal: AbortSignal): Promise<number> {
  if (!URL.canParse(url) || new URL(url).protocol !== 'https:' && new URL(url).protocol !== 'http:') {
    throw new DownloadError('refused', 'the media address is not a web address')
  }
  if (!hostAllowed(new URL(url).hostname, options.mediaHosts)) throw new DownloadError('refused', `media host ${new URL(url).hostname} is not allowed`)
  await mkdir(dirname(target), { recursive: true })
  const part = `${target}.part`
  const have = existsSync(part) ? (await stat(part)).size : 0
  const headers: Record<string, string> = { 'user-agent': options.userAgent, referer: options.referer, accept: '*/*' }
  if (have > 0) headers.range = `bytes=${String(have)}-`
  const response = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.any([signal, AbortSignal.timeout(options.timeoutMs)]) })
  const final = response.url === '' ? url : response.url
  if (!hostAllowed(new URL(final).hostname, options.mediaHosts)) {
    await response.body?.cancel()
    throw new DownloadError('refused', `the media redirected to ${new URL(final).hostname}, which is not allowed`)
  }
  if ([403, 404, 410].includes(response.status)) {
    await response.body?.cancel()
    throw new DownloadError('expired', `the media address answered ${String(response.status)}`)
  }
  if (response.status !== 200 && response.status !== 206) {
    await response.body?.cancel()
    throw new DownloadError('failed', `the media address answered ${String(response.status)}`)
  }
  const type = response.headers.get('content-type') ?? ''
  if (type !== '' && !/^(video|image|audio)\/|^application\/octet-stream|^binary\//u.test(type)) {
    await response.body?.cancel()
    throw new DownloadError('refused', `the media address answered ${type}, not media`)
  }
  const resumed = response.status === 206 && have > 0
  const length = Number(response.headers.get('content-length') ?? Number.NaN)
  const expected = Number.isFinite(length) ? length + (resumed ? have : 0) : undefined
  if (expected !== undefined && expected > options.maxBytes) {
    await response.body?.cancel()
    throw new DownloadError('refused', `the media is ${String(expected)} bytes, more than ${String(options.maxBytes)}`)
  }
  const out = createWriteStream(part, { flags: resumed ? 'a' : 'w', mode: 0o600 })
  let size = resumed ? have : 0
  try {
    if (response.body !== null) {
      for await (const chunk of response.body) {
        size += chunk.byteLength
        if (size > options.maxBytes) throw new DownloadError('refused', `the media is more than ${String(options.maxBytes)} bytes`)
        if (!out.write(chunk)) await new Promise<void>((resolve) => { out.once('drain', resolve) })
      }
    }
  } catch (error) {
    if (error instanceof DownloadError) await rm(part, { force: true })
    throw error instanceof DownloadError || signal.aborted ? error : new DownloadError('failed', error instanceof Error ? error.message : String(error))
  } finally {
    await new Promise<void>((resolve) => { out.end(resolve) })
  }
  if (expected !== undefined && size !== expected) throw new DownloadError('failed', `the download stopped at ${String(size)} of ${String(expected)} bytes`)
  await rename(part, target)
  return size
}

function run(command: string, args: readonly string[], signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'], signal })
    let stderr = ''
    child.stderr.on('data', (chunk: Buffer) => { stderr = `${stderr}${chunk.toString('utf8')}`.slice(-2000) })
    child.once('error', reject)
    child.once('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`${command} exited with ${String(code)}${stderr === '' ? '' : `: ${stderr.trim()}`}`))
    })
  })
}

/** Programs that extract audio. */
export interface AudioTools {
  /** `afconvert`, or empty where the platform has none. */
  readonly afconvert: string
  /** `avconvert`, used when `afconvert` cannot read the video. */
  readonly avconvert: string
}

/**
 * Extract the audio of a video as 16 kHz mono 16-bit little-endian WAV.
 * @param video - the video file.
 * @param wav - the WAV file to write.
 * @param tools - the converter programs.
 * @param signal - cancellation.
 * @returns once the WAV is written.
 * @throws {Error} when no converter is available or both fail.
 */
export async function extractAudio(video: string, wav: string, tools: AudioTools, signal: AbortSignal): Promise<void> {
  if (tools.afconvert === '') throw new Error('audio extraction needs macOS afconvert on this version')
  await rm(wav, { force: true })
  try {
    await run(tools.afconvert, ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', video, wav], signal)
    return
  } catch (error) {
    if (signal.aborted || tools.avconvert === '') throw error
  }
  const m4a = `${wav}.m4a`
  try {
    await run(tools.avconvert, ['--source', video, '--preset', 'PresetAppleM4A', '--output', m4a, '--replace'], signal)
    await run(tools.afconvert, ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', m4a, wav], signal)
  } finally {
    await rm(m4a, { force: true })
  }
}

/** 16-bit mono PCM samples and their rate. */
export interface Pcm {
  readonly sampleRate: number
  readonly samples: Int16Array
}

/**
 * Read a 16-bit mono PCM WAV file.
 * @param bytes - the file.
 * @returns the samples, or undefined for another format.
 */
export function parseWav(bytes: Uint8Array): Pcm | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const ascii = (offset: number): string => String.fromCharCode(...bytes.subarray(offset, offset + 4))
  if (bytes.byteLength < 12 || ascii(0) !== 'RIFF' || ascii(8) !== 'WAVE') return undefined
  let offset = 12
  let format: { channels: number; rate: number; bits: number; code: number } | undefined
  while (offset + 8 <= bytes.byteLength) {
    const id = ascii(offset)
    const size = view.getUint32(offset + 4, true)
    const body = offset + 8
    if (id === 'fmt ' && size >= 16) {
      format = {
        code: view.getUint16(body, true), channels: view.getUint16(body + 2, true),
        rate: view.getUint32(body + 4, true), bits: view.getUint16(body + 14, true),
      }
    } else if (id === 'data') {
      if (format === undefined || format.code !== 1 || format.channels !== 1 || format.bits !== 16) return undefined
      const end = Math.min(bytes.byteLength, body + size)
      const count = Math.floor((end - body) / 2)
      const samples = new Int16Array(count)
      for (let index = 0; index < count; index++) samples[index] = view.getInt16(body + index * 2, true)
      return { sampleRate: format.rate, samples }
    }
    offset = body + size + (size % 2)
  }
  return undefined
}

/**
 * Write 16-bit mono PCM as a WAV file.
 * @param samples - the samples.
 * @param sampleRate - samples per second.
 * @returns the file bytes.
 */
export function wavOf(samples: Int16Array, sampleRate: number): Uint8Array {
  const bytes = new Uint8Array(44 + samples.byteLength)
  const view = new DataView(bytes.buffer)
  const ascii = (offset: number, value: string): void => {
    for (let index = 0; index < 4; index++) bytes[offset + index] = value.charCodeAt(index)
  }
  ascii(0, 'RIFF')
  view.setUint32(4, 36 + samples.byteLength, true)
  ascii(8, 'WAVE')
  ascii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  ascii(36, 'data')
  view.setUint32(40, samples.byteLength, true)
  samples.forEach((sample, index) => { view.setInt16(44 + index * 2, sample, true) })
  return bytes
}

/** A stretch of audio to recognize. */
export interface AudioChunk {
  readonly startMs: number
  readonly endMs: number
  readonly samples: Int16Array
}

/**
 * Cut audio into stretches of at most `maxChunkMs`, each ending at the quietest 30 ms frame of its last third, so
 * cuts fall between words where the audio allows.
 * @param pcm - the audio.
 * @param maxChunkMs - longest stretch.
 * @returns the stretches in order, covering the whole audio.
 */
export function chunkAudio(pcm: Pcm, maxChunkMs: number): AudioChunk[] {
  const perMs = pcm.sampleRate / 1000
  const frame = Math.max(1, Math.round(30 * perMs))
  const max = Math.max(frame, Math.floor(maxChunkMs * perMs))
  const chunks: AudioChunk[] = []
  let start = 0
  while (start < pcm.samples.length) {
    let end = Math.min(pcm.samples.length, start + max)
    if (end < pcm.samples.length) {
      let quietest = end
      let lowest = Number.POSITIVE_INFINITY
      for (let at = start + Math.floor(max * 2 / 3); at + frame <= end; at += frame) {
        let energy = 0
        for (const sample of pcm.samples.subarray(at, at + frame)) energy += sample * sample
        if (energy < lowest) {
          lowest = energy
          quietest = at + Math.floor(frame / 2)
        }
      }
      end = quietest
    }
    chunks.push({ startMs: Math.round(start / perMs), endMs: Math.round(end / perMs), samples: pcm.samples.subarray(start, end) })
    start = end
  }
  return chunks
}

/**
 * Read a WAV file into PCM.
 * @param path - the file.
 * @returns the samples.
 * @throws {Error} for a file that is not 16-bit mono PCM.
 */
export async function readPcm(path: string): Promise<Pcm> {
  const pcm = parseWav(await readFile(path))
  if (pcm === undefined) throw new Error(`${path} is not 16-bit mono PCM WAV`)
  return pcm
}
