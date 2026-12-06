/**
 * An image request retries failures a retry can cure, rotates candidate models, sends an edit with its references as a
 * multipart form, and reads the image from the answer.
 */
import { describe, expect, it, vi } from 'vitest'
import type { BobModelApiResult } from '@deepseek-ai/dsh-bob-account'
import { BobImageError } from '../src/error.ts'
import { EDITS_PATH, GENERATIONS_PATH, generateImage, mediaTypeOf, type GenerateOptions, type ImageRequest } from '../src/generate.ts'

/** 1x1 red PNG. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64')
const image = (extra: Record<string, unknown> = {}): BobModelApiResult =>
  ({ kind: 'answered', status: 200, body: { created: 1, data: [{ b64_json: PNG.toString('base64'), ...extra }] } })
const failed = (status: number, message?: string, retryAfterSeconds?: number): BobModelApiResult => ({
  kind: 'answered', status, body: message === undefined ? undefined : { error: { message } },
  ...retryAfterSeconds === undefined ? {} : { retryAfterSeconds },
})

function run(answers: readonly BobModelApiResult[], overrides: Partial<GenerateOptions> = {}, request: ImageRequest = { prompt: 'a red square', size: '1024x1024' }) {
  const queue = [...answers]
  const sent: Record<string, unknown>[] = []
  const paths: string[] = []
  const forms: FormData[] = []
  const waits: number[] = []
  const failures: [number, string, string][] = []
  const options: GenerateOptions = {
    models: ['gpt-image-2.5', 'gpt-image-2'], retries: 3, retryDelayMs: 2_000, maxImageBytes: 1_000_000,
    send: (path, body) => {
      paths.push(path)
      if (body instanceof FormData) forms.push(body)
      sent.push(body instanceof FormData ? Object.fromEntries([...body.entries()].filter(([, value]) => typeof value === 'string')) : body)
      const answer = queue.shift()
      if (answer === undefined) throw new Error('no answer queued')
      return Promise.resolve(answer)
    },
    download: () => Promise.reject(new Error('no download expected')),
    wait: (ms) => {
      waits.push(ms)
      return Promise.resolve()
    },
    failed: (attempt, model, reason) => { failures.push([attempt, model, reason]) },
    ...overrides,
  }
  return { result: generateImage(request, options), sent, paths, forms, waits, failures }
}

const code = (error: unknown): unknown => error instanceof BobImageError ? error.code : error

describe('image generation', () => {
  it('sends one request to the first candidate and returns its image', async () => {
    const { result, sent, paths, waits } = run([image({ revised_prompt: 'A red square.' })])
    await expect(result).resolves.toEqual({ data: PNG, mediaType: 'image/png', model: 'gpt-image-2.5', attempts: 1, revisedPrompt: 'A red square.' })
    expect(sent).toEqual([{ model: 'gpt-image-2.5', prompt: 'a red square', n: 1, size: '1024x1024' }])
    expect(paths).toEqual([GENERATIONS_PATH])
    expect(waits).toEqual([])
  })

  it('sends an edit as a multipart form whose image parts carry the references in order', async () => {
    const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
    const { result, sent, paths, forms } = run([failed(503), image()], {}, {
      prompt: 'make the square blue', quality: 'high',
      references: [{ data: PNG, mediaType: 'image/png' }, { data: JPEG, mediaType: 'image/jpeg' }],
    })
    await expect(result).resolves.toMatchObject({ model: 'gpt-image-2', attempts: 2 })
    expect(paths).toEqual([EDITS_PATH, EDITS_PATH])
    expect(sent).toEqual([
      { model: 'gpt-image-2.5', prompt: 'make the square blue', n: '1', quality: 'high' },
      { model: 'gpt-image-2', prompt: 'make the square blue', n: '1', quality: 'high' },
    ])
    const parts = forms[1]?.getAll('image[]') as File[]
    expect(parts.map(part => [part.name, part.type])).toEqual([['reference-1.png', 'image/png'], ['reference-2.jpg', 'image/jpeg']])
    expect(Buffer.from(await (parts[0] as File).arrayBuffer())).toEqual(PNG)
    expect(Buffer.from(await (parts[1] as File).arrayBuffer())).toEqual(JPEG)
  })

  it('retries three times, taking the candidate models in turn and waiting longer each time', async () => {
    const { result, sent, waits, failures } = run([failed(503, 'no channel'), { kind: 'no-answer', sent: true }, failed(429, 'busy', 9), image()])
    await expect(result).resolves.toMatchObject({ model: 'gpt-image-2', attempts: 4 })
    expect(sent.map(body => body.model)).toEqual(['gpt-image-2.5', 'gpt-image-2', 'gpt-image-2.5', 'gpt-image-2'])
    expect(waits).toEqual([2_000, 4_000, 9_000])
    expect(failures).toEqual([
      [1, 'gpt-image-2.5', 'HTTP 503: no channel'], [2, 'gpt-image-2', 'the site did not answer'], [3, 'gpt-image-2.5', 'HTTP 429: busy'],
    ])
  })

  it('fails after the first request and three retries, naming the last failure', async () => {
    const { result, sent } = run([failed(500, 'a'), failed(502, 'b'), failed(503, 'c'), failed(504, 'upstream   timed\nout'), image()])
    const error = await result.catch((caught: unknown) => caught)
    expect(code(error)).toBe('IMAGE_FAILED')
    expect((error as Error).message).toContain('after 4 attempts')
    expect((error as Error).message).toContain('gpt-image-2: HTTP 504: upstream timed out')
    expect(sent).toHaveLength(4)
  })

  it('does not ask a model again that refused the request itself, and uses the other without waiting', async () => {
    const { result, sent, waits } = run([failed(400, 'size not supported'), failed(500), image()])
    await expect(result).resolves.toMatchObject({ model: 'gpt-image-2', attempts: 3 })
    expect(sent.map(body => body.model)).toEqual(['gpt-image-2.5', 'gpt-image-2', 'gpt-image-2'])
    expect(waits).toEqual([4_000])
  })

  it('stops when every candidate refused the request', async () => {
    const { result, sent } = run([failed(400, 'content policy'), failed(400, 'content policy'), image()])
    const error = await result.catch((caught: unknown) => caught)
    expect(code(error)).toBe('IMAGE_REFUSED')
    expect((error as Error).message).toContain('content policy')
    expect(sent).toHaveLength(2)
  })

  it.each([
    [{ kind: 'unavailable', reason: 'signed-out' }, 'IMAGE_SIGNED_OUT'],
    [{ kind: 'unavailable', reason: 'key-not-ready' }, 'IMAGE_KEY_NOT_READY'],
    [failed(401, 'invalid token'), 'IMAGE_KEY_REFUSED'],
    [failed(403), 'IMAGE_KEY_REFUSED'],
  ] as const)('does not retry %j', async (answer, expected) => {
    const { result, sent } = run([answer, image()])
    expect(code(await result.catch((caught: unknown) => caught))).toBe(expected)
    expect(sent).toHaveLength(1)
  })

  it('fails without a request when the key lists no candidate model', async () => {
    const { result, sent } = run([image()], { models: [] })
    expect(code(await result.catch((caught: unknown) => caught))).toBe('IMAGE_NO_MODEL')
    expect(sent).toEqual([])
  })

  it('retries an answer that holds no image or bytes that are no image', async () => {
    const { result } = run([
      { kind: 'answered', status: 200, body: { data: [] } },
      { kind: 'answered', status: 200, body: { data: [{ b64_json: Buffer.from('not an image').toString('base64') }] } },
      { kind: 'answered', status: 200, body: undefined },
      image(),
    ])
    await expect(result).resolves.toMatchObject({ attempts: 4, mediaType: 'image/png' })
  })

  it('downloads an image the site answers with as an HTTPS address, and retries a failed download', async () => {
    const download = vi.fn<(url: string) => Promise<Uint8Array>>()
      .mockRejectedValueOnce(new Error('reset'))
      .mockResolvedValueOnce(PNG)
    const answer: BobModelApiResult = { kind: 'answered', status: 200, body: { data: [{ url: 'https://cdn.example/a.png' }] } }
    const { result } = run([answer, answer], { download })
    await expect(result).resolves.toMatchObject({ attempts: 2, data: PNG })
    expect(download.mock.calls).toEqual([['https://cdn.example/a.png'], ['https://cdn.example/a.png']])
  })

  it('does not download an address that is not HTTPS', async () => {
    const download = vi.fn<(url: string) => Promise<Uint8Array>>()
    const answer: BobModelApiResult = { kind: 'answered', status: 200, body: { data: [{ url: 'http://127.0.0.1/a.png' }] } }
    const { result } = run([answer], { download, retries: 0 })
    expect(code(await result.catch((caught: unknown) => caught))).toBe('IMAGE_FAILED')
    expect(download).not.toHaveBeenCalled()
  })

  it('refuses an image above the size limit without retrying', async () => {
    const { result, sent } = run([image(), image()], { maxImageBytes: PNG.byteLength - 1 })
    expect(code(await result.catch((caught: unknown) => caught))).toBe('IMAGE_TOO_LARGE')
    expect(sent).toHaveLength(1)
  })

  it('stops waiting when the caller cancels', async () => {
    const { result, sent } = run([failed(503), image()], { wait: () => Promise.reject(new DOMException('cancelled', 'AbortError')) })
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })
    expect(sent).toHaveLength(1)
  })
})

describe('image signature', () => {
  it.each([
    [PNG, 'image/png'],
    [Uint8Array.of(0xff, 0xd8, 0xff, 0xe0), 'image/jpeg'],
    [Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')]), 'image/webp'],
    [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), undefined],
    [new Uint8Array(), undefined],
  ] as const)('recognizes %#', (data, expected) => {
    expect(mediaTypeOf(data)).toBe(expected)
  })
})
