/**
 * The image skill and tool over the real skill registry, tool pipeline and local filesystem, with a controlled
 * account service: skill catalog entry, the tool offered to every Agent, saved files, batches, edits of reference
 * images, and failure results.
 */
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { createDetachedSession, MemorySessionDataService, provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { BobModelApiResult } from '@deepseek-ai/dsh-bob-account'
import { brandString } from '@deepseek-ai/dsh-brand'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import * as BobImage from '../src/index.ts'
import { IMAGE_SKILL, IMAGE_TOOL } from '../src/names.ts'

/** 1x1 red PNG. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64')
const signal = new AbortController().signal
const CONFIG: BobImage.Config = {
  modelPatterns: ['^gpt-image-2\\.5(?:-|$)', '^gpt-image-2(?:-|$)'], retries: 3, retryDelayMs: 0, requestTimeoutMs: 5_000,
  maxImageBytes: 1_000_000, maxImages: 4, concurrency: 2, maxReferences: 2, maxUploadBytes: 1_000, outputDirectory: 'generated-images',
}

let dir: string
beforeEach(async () => { dir = await realpath(await mkdtemp(join(tmpdir(), 'dsh-bob-image-'))) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

interface Sent { path: string; body: unknown; timeoutMs: number }
type Answer = (path: string, body: Record<string, unknown> | FormData) => BobModelApiResult | Promise<BobModelApiResult>

const promptOf = (body: Record<string, unknown> | FormData): string => String(body instanceof FormData ? body.get('prompt') : body.prompt)

async function setup(answer: Answer, listed = ['gpt-5', 'gpt-image-2', 'gpt-image-2.5-flare'], config: Partial<BobImage.Config> = {}) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  provideWorkingDirectoryFixture(ctx, dir)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SkillRegistry)
  await ctx.plugin(LocalFileSystem, { cwd: dir })
  const sent: Sent[] = []
  /** The conversation named with each request. */
  const conversations: (string | undefined)[] = []
  ctx.provide('bobAccount', {
    listedModelIds: () => listed,
    requestModelApi: async (path: string, body: Record<string, unknown> | FormData, options: { timeoutMs: number; sessionId?: string }) => {
      sent.push({ path, body, timeoutMs: options.timeoutMs })
      conversations.push(options.sessionId)
      return answer(path, body)
    },
  } as never)
  const fiber = await ctx.plugin(BobImage, { ...CONFIG, ...config })
  return { ctx, fiber, sent, conversations }
}

let sessions = 0
async function newAgent(ctx: Context) {
  const id = brandString<SessionId>(`image-session-${++sessions}`)
  return { options: {}, session: await createDetachedSession(ctx, { id, meta: { cwd: dir } }) }
}

let calls = 0
function generate(ctx: Context, agent: object, images: readonly Record<string, unknown>[]) {
  return executeToolFixture(ctx, {
    signal, callId: brandString<ToolCallId>(`image-${++calls}`), name: IMAGE_TOOL, arguments: { images },
    agent: agent as never, toolStep: ToolStep.capture(ctx.tools, agent as never),
  })
}

const text = (result: { content: readonly { type: string; text?: string }[] }): string =>
  result.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
const image = (): BobModelApiResult => ({ kind: 'answered', status: 200, body: { data: [{ b64_json: PNG.toString('base64') }] } })
const busy: BobModelApiResult = { kind: 'answered', status: 503, body: { error: { message: 'no available channel' } } }
const queued = (answers: readonly BobModelApiResult[]): Answer => {
  const queue = [...answers]
  return () => queue.shift() ?? Promise.reject(new Error('no answer queued'))
}
type Saved = { path: string; model: string; attempts: number; bytes: number; media_type: string }
const outcomes = (value: unknown): readonly (Saved | { error: string })[] => (value as { images: (Saved | { error: string })[] }).images

describe('image-generation skill', () => {
  it('is listed as a bundled skill whose instructions name the tool', async () => {
    const { ctx, fiber } = await setup(queued([]))
    const [listed] = (await ctx.skills.list()).filter(skill => skill.name === IMAGE_SKILL)
    expect(listed).toMatchObject({ name: 'image-generation', source: 'bundled', invocation: { modelInvocable: true, userInvocable: true } })
    expect(listed?.description).toContain('generate_images')
    expect((await ctx.skills.get(IMAGE_SKILL))?.content).toContain('`generate_images`')
    await fiber.dispose()
    expect((await ctx.skills.list()).map(skill => skill.name)).not.toContain(IMAGE_SKILL)
  })
})

describe('generate_images', () => {
  it('is offered to every Agent without a skill, until the plugin is disposed', async () => {
    const { ctx, fiber } = await setup(queued([]))
    const [first, second] = [await newAgent(ctx), await newAgent(ctx)]
    expect(ctx.tools.get(IMAGE_TOOL, first as never)?.name).toBe('generate_images')
    expect(ctx.tools.get(IMAGE_TOOL, second as never)?.name).toBe('generate_images')
    await fiber.dispose()
    expect(ctx.tools.get(IMAGE_TOOL, first as never)).toBeUndefined()
  })

  it('saves the image in the working directory and reports the path, model and attempt', async () => {
    const { ctx, sent, conversations } = await setup(queued([image()]))
    const agent = await newAgent(ctx)
    const result = await generate(ctx, agent, [{ prompt: '  a red square  ', size: '1536x1024', quality: 'high', file_name: 'Red Square!.PNG' }])
    expect(result.isError).toBe(false)
    const [saved] = outcomes(result.value) as Saved[]
    expect(saved).toMatchObject({ model: 'gpt-image-2.5-flare', attempts: 1, bytes: PNG.byteLength, media_type: 'image/png' })
    expect(dirname(saved!.path)).toBe(join(dir, 'generated-images'))
    expect(basename(saved!.path)).toMatch(/^red-square-\d{8}-\d{6}-[0-9a-f]{4}\.png$/u)
    expect(await readFile(saved!.path)).toEqual(PNG)
    expect(text(result)).toBe(`Image saved to ${saved!.path} (image/png, ${String(PNG.byteLength)} bytes; model gpt-image-2.5-flare, attempt 1).`)
    expect(sent).toEqual([{
      path: '/v1/images/generations', timeoutMs: 5_000,
      body: { model: 'gpt-image-2.5-flare', prompt: 'a red square', n: 1, size: '1536x1024', quality: 'high' },
    }])
    expect(conversations).toEqual([agent.session.id])
  })

  it('names the file after the part of the suggestion before its first dot', async () => {
    const { ctx } = await setup(queued([image()]))
    const result = await generate(ctx, await newAgent(ctx), [{ prompt: 'a red square', file_name: 'Story-01.png, then story-02' }])
    const [saved] = outcomes(result.value) as Saved[]
    expect(basename(saved!.path)).toMatch(/^story-01-\d{8}-\d{6}-[0-9a-f]{4}\.png$/u)
  })

  it('retries three times across the listed models before it saves the image', async () => {
    const { ctx, sent } = await setup(queued([busy, { kind: 'no-answer', sent: false }, busy, image()]))
    const result = await generate(ctx, await newAgent(ctx), [{ prompt: 'a red square' }])
    expect(result.isError).toBe(false)
    expect(outcomes(result.value)[0]).toMatchObject({ model: 'gpt-image-2', attempts: 4 })
    expect(sent.map(request => (request.body as { model: string }).model)).toEqual(['gpt-image-2.5-flare', 'gpt-image-2', 'gpt-image-2.5-flare', 'gpt-image-2'])
    expect(await readdir(join(dir, 'generated-images'))).toHaveLength(1)
  })

  it('reports the last failure and writes no file when every attempt fails', async () => {
    const { ctx, sent } = await setup(() => busy)
    const result = await generate(ctx, await newAgent(ctx), [{ prompt: 'a red square' }])
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('Image generation failed after 4 attempts')
    expect(text(result)).toContain('HTTP 503: no available channel')
    expect(sent).toHaveLength(4)
    await expect(readdir(join(dir, 'generated-images'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('creates the images of a batch independently and reports each outcome in order', async () => {
    const { ctx, sent } = await setup((_path, body) => promptOf(body).includes('blocked') ? busy : image())
    const result = await generate(ctx, await newAgent(ctx), [
      { prompt: 'a red square', file_name: 'one' }, { prompt: 'a blocked square', file_name: 'two' }, { prompt: 'a green square', file_name: 'three' },
    ])
    expect(result.isError).toBe(false)
    const [first, second, third] = outcomes(result.value)
    expect(basename((first as Saved).path)).toMatch(/^one-/u)
    expect(second).toEqual({ error: expect.stringContaining('Image generation failed after 4 attempts') as string })
    expect(basename((third as Saved).path)).toMatch(/^three-/u)
    expect(await readdir(join(dir, 'generated-images'))).toHaveLength(2)
    expect(sent).toHaveLength(6)
    const lines = text(result).split('\n')
    expect(lines[0]).toBe(`1. Image saved to ${(first as Saved).path} (image/png, ${String(PNG.byteLength)} bytes; model gpt-image-2.5-flare, attempt 1).`)
    expect(lines[1]).toMatch(/^2\. Not created: Image generation failed after 4 attempts/u)
    expect(lines[2]).toMatch(/^3\. Image saved to /u)
  })

  it('fails the call when no image of a batch is created, keeping the failure class they share', async () => {
    const refused: BobModelApiResult = { kind: 'answered', status: 400, body: { error: { message: 'content policy' } } }
    const { ctx } = await setup(() => refused)
    const result = await generate(ctx, await newAgent(ctx), [{ prompt: 'a' }, { prompt: 'b' }])
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('None of the 2 images was created. 1. The image request was refused')
    expect(text(result)).toContain('2. The image request was refused')
  })

  it('keeps at most the configured number of images in flight', async () => {
    let inFlight = 0
    let peak = 0
    const { ctx, sent } = await setup(async () => {
      peak = Math.max(peak, ++inFlight)
      await new Promise(resolve => setTimeout(resolve, 5))
      inFlight--
      return image()
    })
    const result = await generate(ctx, await newAgent(ctx), [{ prompt: 'a' }, { prompt: 'b' }, { prompt: 'c' }, { prompt: 'd' }])
    expect(result.isError).toBe(false)
    expect(sent).toHaveLength(4)
    expect(peak).toBe(2)
  })

  it('edits reference images: their bytes go in order as the image parts of an edit request', async () => {
    await mkdir(join(dir, 'in'))
    await writeFile(join(dir, 'in', 'photo.png'), PNG)
    const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
    await writeFile(join(dir, 'logo.jpg'), JPEG)
    const { ctx, sent } = await setup(queued([image()]))
    const result = await generate(ctx, await newAgent(ctx), [{ prompt: 'put the logo on the photo', references: ['in/photo.png', join(dir, 'logo.jpg')], file_name: 'edited' }])
    expect(result.isError).toBe(false)
    expect(basename((outcomes(result.value)[0] as Saved).path)).toMatch(/^edited-/u)
    expect(sent).toHaveLength(1)
    expect(sent[0]?.path).toBe('/v1/images/edits')
    const form = sent[0]?.body as FormData
    expect(form.get('model')).toBe('gpt-image-2.5-flare')
    expect(form.get('prompt')).toBe('put the logo on the photo')
    const parts = form.getAll('image[]') as File[]
    expect(await Promise.all(parts.map(async part => Buffer.from(await part.arrayBuffer())))).toEqual([PNG, JPEG])
  })

  it.each([
    ['a missing file', 'missing.png', 'cannot be read'],
    ['a file that is not an image', 'notes.txt', 'is not a PNG, JPEG or WebP image'],
    ['references above the upload limit', 'big.png', 'upload limit'],
  ])('reports %s as the failure of that image and sends nothing for it', async (_case, reference, message) => {
    await writeFile(join(dir, 'notes.txt'), 'plain text')
    await writeFile(join(dir, 'big.png'), Buffer.concat([PNG, Buffer.alloc(1_000)]))
    const { ctx, sent } = await setup(queued([image()]))
    const result = await generate(ctx, await newAgent(ctx), [{ prompt: 'edit it', references: [reference] }, { prompt: 'a new square' }])
    expect(result.isError).toBe(false)
    expect(outcomes(result.value)[0]).toEqual({ error: expect.stringContaining(message) as string })
    expect(sent.map(request => request.path)).toEqual(['/v1/images/generations'])
  })

  it('fails without a request when the key lists no model of the configured series', async () => {
    const { ctx, sent } = await setup(queued([image()]), ['gpt-5', 'gpt-image-1', 'claude-sonnet-5'])
    const result = await generate(ctx, await newAgent(ctx), [{ prompt: 'a red square' }])
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('lists no image model')
    expect(sent).toEqual([])
  })

  it.each([
    [[{ prompt: '   ' }], 'non-empty prompt'],
    [[{ prompt: 'a red square', size: 'huge' }], 'size must be auto or WIDTHxHEIGHT'],
    [[{ prompt: 'a' }, { prompt: '' }], 'generate_images image 2 requires a non-empty prompt'],
    [[], 'at least one image'],
    [[{ prompt: 'a' }, { prompt: 'b' }, { prompt: 'c' }, { prompt: 'd' }, { prompt: 'e' }], 'at most 4 images per call'],
    [[{ prompt: 'a', references: ['1.png', '2.png', '3.png'] }], 'at most 2 are allowed'],
    [[{ prompt: 'a', file_name: `story-01.png ${'x'.repeat(60)}` }], 'file_name must be a short name of at most 64 characters'],
  ])('refuses %j before any request', async (images, message) => {
    const { ctx, sent } = await setup(queued([image()]))
    const result = await generate(ctx, await newAgent(ctx), images)
    expect(result.isError).toBe(true)
    expect(text(result)).toContain(message)
    expect(sent).toEqual([])
  })
})

describe('configuration', () => {
  it('rejects a model pattern that is not a regular expression', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    expect(() => { BobImage.apply(ctx, { ...CONFIG, modelPatterns: ['gpt-image-2('] }) }).toThrow('is not a regular expression')
  })
})
