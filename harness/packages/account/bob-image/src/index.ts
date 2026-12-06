/**
 * Images through the signed-in Bob API account: the `generate_images` tool, which every Agent sees, and the bundled
 * `image-generation` skill with guidance for planning image work. The tool creates images from text or by editing
 * reference images with the image models the account's key lists, sends each request under that key through
 * `ctx.bobAccount`, and writes the images into the Session's working directory.
 *
 * @module @deepseek-ai/dsh-bob-image
 */
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-bob-account'
import type {} from '@deepseek-ai/dsh-fs'
import type { SandboxPolicyService } from '@deepseek-ai/dsh-sandbox-policy'
import { BUNDLED_SKILL_RANK, type SkillCandidate } from '@deepseek-ai/dsh-skill'
import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-working-directory'
import { BobImageError, type BobImageErrorCode } from './error.ts'
import { generateImage, IMAGE_EXTENSIONS, mediaTypeOf, type GeneratedImage, type ReferenceImage } from './generate.ts'
import { imageModelOrder } from './models.ts'

export { BobImageError, type BobImageErrorCode } from './error.ts'

/** Name of the bundled skill with guidance for planning image work. */
export const IMAGE_SKILL = 'image-generation'
/** Name of the tool. */
export const IMAGE_TOOL = 'generate_images'

const SKILL_PROVIDER = 'bob-image'
const SIZE = /^(?:auto|[1-9]\d{2,3}x[1-9]\d{2,3})$/u
const QUALITIES = ['auto', 'low', 'medium', 'high'] as const
/** Longest suggested file name accepted; a longer one is not a name and is refused, so the model sends the call again. */
const MAX_FILE_NAME = 64
/** Deadline of the download of an image the site answered with as a URL. */
const DOWNLOAD_TIMEOUT_MS = 60_000

/** Model choice, retry limits, batch limits and output location of the image tool. */
export interface Config {
  /**
   * Model ID patterns in order of preference, as regular expression sources. A request uses the models the
   * account's key lists that a pattern matches.
   */
  modelPatterns: string[]
  /** Requests sent for one image after the first one fails. */
  retries: number
  /** Wait before the first retry in milliseconds; each later retry waits one more multiple. */
  retryDelayMs: number
  /** Deadline of one request in milliseconds. */
  requestTimeoutMs: number
  /** Largest image accepted, in bytes. */
  maxImageBytes: number
  /** Images one call may create. */
  maxImages: number
  /** Images of one call whose requests are in flight at the same time. */
  concurrency: number
  /** Reference images one image may name. */
  maxReferences: number
  /** Largest total size in bytes of the reference images one request uploads. */
  maxUploadBytes: number
  /** Directory the images are written to, relative to the Session's working directory. */
  outputDirectory: string
}

/** Validated configuration. */
export const Config: z<Config> = z.object({
  modelPatterns: z.array(z.string().min(1)).min(1).default(['^gpt-image-2\\.5(?:-|$)', '^gpt-image-2(?:-|$)']),
  retries: z.number().step(1).min(0).max(10).default(3),
  retryDelayMs: z.number().step(1).min(0).max(60_000).default(2_000),
  requestTimeoutMs: z.number().step(1).min(1_000).max(900_000).default(300_000),
  maxImageBytes: z.number().step(1).min(1).default(33_554_432),
  maxImages: z.number().step(1).min(1).max(16).default(8),
  concurrency: z.number().step(1).min(1).max(8).default(4),
  maxReferences: z.number().step(1).min(1).max(16).default(4),
  maxUploadBytes: z.number().step(1).min(1).default(26_214_400),
  outputDirectory: z.string().pattern(/^(?!\/)(?:[^/\\.][^/\\]*)(?:\/[^/\\.][^/\\]*)*$/u).default('generated-images'),
})

/** Cordis plugin identity. */
export const name = 'bob-image'
/** The tool and skill registries, the Session filesystem, and the account whose key pays for the images. */
export const inject = ['tools', 'skills', 'fs', 'workingDirectory', 'bobAccount']

/** One image the model asked for, after argument checks. */
interface ImageItem {
  readonly prompt: string
  readonly references: readonly string[]
  readonly size?: string
  readonly quality?: string
  readonly fileName?: string
}

/** A saved image as the tool reports it. */
interface SavedImage {
  readonly path: string
  readonly model: string
  readonly attempts: number
  readonly bytes: number
  readonly media_type: string
  readonly revised_prompt?: string
}

/** The outcome of one image of a call: the saved file, or why there is none. */
type ImageOutcome = SavedImage | { readonly error: string }

function parseSkill(raw: string): { description: string; content: string } {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(raw)
  const description = frontmatter === null ? undefined : /^description:[ \t]*(.+)$/mu.exec(frontmatter[1] as string)?.[1]?.trim()
  if (frontmatter === null || description === undefined || description === '') {
    throw new Error(`bob-image: the ${IMAGE_SKILL} skill file has no description`)
  }
  return { description, content: raw.slice(frontmatter[0].length).trim() }
}

/** A file name of lowercase letters, digits and hyphens from the part of the model's suggestion before its first dot. */
function baseName(suggested: string | undefined): string {
  const stem = (suggested ?? '').split('.', 1)[0] ?? ''
  const cleaned = stem.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 48)
  return cleaned === '' ? 'image' : cleaned
}

function timestamp(now: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${String(now.getFullYear())}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

async function download(url: string, limit: number, signal: AbortSignal): Promise<Uint8Array> {
  // The address comes from the site's answer and receives no credential.
  const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)]) })
  if (!response.ok || response.body === null) throw new Error(`bob-image: the image address answered HTTP ${String(response.status)}`)
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > limit) throw new BobImageError(`The generated image exceeds the ${String(limit)}-byte limit. Ask for a smaller size.`, 'IMAGE_TOO_LARGE')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const abort = (): void => {
      clearTimeout(timer)
      reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, ms)
    signal.addEventListener('abort', abort, { once: true })
  })
}

/**
 * Run each task with at most `limit` in flight, in order of the list. A task not yet started when the signal aborts
 * is not started.
 */
async function settleLimited<T>(tasks: readonly (() => Promise<T>)[], limit: number, signal: AbortSignal): Promise<PromiseSettledResult<T>[]> {
  const results: PromiseSettledResult<T>[] = new Array(tasks.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < tasks.length) {
      const index = next++
      try {
        signal.throwIfAborted()
        results[index] = { status: 'fulfilled', value: await (tasks[index] as () => Promise<T>)() }
      } catch (error) {
        results[index] = { status: 'rejected', reason: error }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker))
  return results
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The text line of one image of the result. */
function outcomeLine(outcome: ImageOutcome): string {
  if ('error' in outcome) return `Not created: ${outcome.error}`
  return `Image saved to ${outcome.path} (${outcome.media_type}, ${String(outcome.bytes)} bytes; model ${outcome.model}, attempt ${String(outcome.attempts)}).`
    + (outcome.revised_prompt === undefined ? '' : `\nRevised prompt: ${outcome.revised_prompt}`)
}

/**
 * Register the `generate_images` tool and the `image-generation` skill.
 * @param ctx - registration scope; disposing it removes the skill and the tool.
 * @param config - validated model patterns, retry and batch limits, and output directory.
 * @throws When a model pattern is not a regular expression.
 */
export function apply(ctx: Context, config: Config): void {
  const patterns = config.modelPatterns.map((source) => {
    try {
      return new RegExp(source, 'u')
    } catch (error) {
      throw new Error(`bob-image: modelPatterns entry ${JSON.stringify(source)} is not a regular expression`, { cause: error })
    }
  })

  // ---------------------------------------------------------------------------------------------------------------
  // Skill

  const skillDirectory = fileURLToPath(new URL(`../assets/${IMAGE_SKILL}/`, import.meta.url))
  const skillFile = join(skillDirectory, 'SKILL.md')
  let reported: string | undefined
  async function readSkill(signal: AbortSignal | undefined): Promise<{ description: string; content: string } | undefined> {
    try {
      const skill = parseSkill(await readFile(skillFile, { encoding: 'utf8', signal }))
      reported = undefined
      return skill
    } catch (error) {
      if (signal?.aborted === true) throw error
      const failure = String(error)
      if (reported !== failure) {
        reported = failure
        ctx.logger.warn(`skill "${IMAGE_SKILL}" is unavailable: ${failure}`)
      }
      return undefined
    }
  }
  ctx.skills.registerProvider(control => ({
    name: SKILL_PROVIDER,
    async list(options) {
      const skill = await readSkill(options.signal)
      const candidates: SkillCandidate[] = skill === undefined
        ? []
        : [{
            name: IMAGE_SKILL, description: skill.description,
            invocation: { modelInvocable: true, userInvocable: true },
            provider: SKILL_PROVIDER, source: 'bundled', rank: BUNDLED_SKILL_RANK,
            resourceBase: { kind: 'directory', path: skillDirectory.split(sep).join('/') }, locator: skillFile,
          }]
      // The packaged file does not change while the program runs, so a failed read is final.
      return { candidates, complete: true }
    },
    async get(candidate, options) {
      const { rank: _rank, locator: _locator, ...summary } = candidate
      const skill = await readSkill(options.signal)
      if (skill === undefined) {
        control.invalidate()
        return undefined
      }
      return { ...summary, content: skill.content }
    },
  }))

  // ---------------------------------------------------------------------------------------------------------------
  // Tool

  /** The argument checks of every image, before any file is read or request sent. */
  function checkItems(raw: readonly { prompt: string; references?: string[]; size?: string; quality?: string; file_name?: string }[]): ImageItem[] {
    if (raw.length === 0) throw new ToolArgsError([`${IMAGE_TOOL} requires at least one image`])
    if (raw.length > config.maxImages) {
      throw new ToolArgsError([`${IMAGE_TOOL} creates at most ${String(config.maxImages)} images per call; split the request into several calls`])
    }
    return raw.map((item, index) => {
      const label = raw.length === 1 ? IMAGE_TOOL : `${IMAGE_TOOL} image ${String(index + 1)}`
      const prompt = item.prompt.trim()
      if (prompt === '') throw new ToolArgsError([`${label} requires a non-empty prompt`])
      if (item.size !== undefined && !SIZE.test(item.size)) throw new ToolArgsError([`${label} size must be auto or WIDTHxHEIGHT, such as 1024x1024`])
      if (item.file_name !== undefined && item.file_name.length > MAX_FILE_NAME) {
        throw new ToolArgsError([`${label} file_name must be a short name of at most ${String(MAX_FILE_NAME)} characters, such as story-01.png`])
      }
      const references = (item.references ?? []).map(path => path.trim()).filter(path => path !== '')
      if (references.length > config.maxReferences) {
        throw new ToolArgsError([`${label} names ${String(references.length)} references; at most ${String(config.maxReferences)} are allowed`])
      }
      return {
        prompt, references,
        ...item.size === undefined ? {} : { size: item.size },
        ...item.quality === undefined ? {} : { quality: item.quality },
        ...item.file_name === undefined ? {} : { fileName: item.file_name },
      }
    })
  }

  /** Read the references of one image from the Session's filesystem, within the upload limit. */
  async function readReferences(paths: readonly string[], cwd: string, signal: AbortSignal): Promise<ReferenceImage[]> {
    const references: ReferenceImage[] = []
    let budget = config.maxUploadBytes
    for (const path of paths) {
      let data: Uint8Array
      try {
        const target = await ctx.fs.resolve(path, { cwd, signal })
        const info = await ctx.fs.stat(target, signal)
        if (info?.type !== 'file') throw new Error('not found or not a regular file')
        data = await ctx.fs.readBytes(target, signal, budget)
      } catch (error) {
        signal.throwIfAborted()
        const tooLarge = typeof error === 'object' && error !== null && 'code' in error && error.code === 'FS_TOO_LARGE'
        throw new BobImageError(tooLarge
          ? `The references exceed the ${String(config.maxUploadBytes)}-byte upload limit at ${path}. Use fewer or smaller reference images.`
          : `The reference ${path} cannot be read: ${messageOf(error)}`, 'IMAGE_BAD_REFERENCE', { cause: error })
      }
      const mediaType = mediaTypeOf(data)
      if (mediaType === undefined) throw new BobImageError(`The reference ${path} is not a PNG, JPEG or WebP image.`, 'IMAGE_BAD_REFERENCE')
      budget -= data.byteLength
      references.push({ data, mediaType })
    }
    return references
  }

  ctx.effect(() => ctx.tools.register(defineTool({
    name: IMAGE_TOOL,
    description: 'Create images with the account\'s image model and save them in the working directory: new images from a text description, '
      + 'or edits and combinations of existing images. Use it whenever the user wants a picture made or changed, such as an illustration, '
      + 'poster, icon, avatar, cover, edited photo or a set of variants. The images of one call are created at the same time, and each failed '
      + 'request is retried automatically, so a reported failure is final. Show each saved image to the user with Markdown: '
      + '![short description](</absolute/path/from/the/result>).',
    parameters: {
      images: {
        type: 'array', required: true,
        description: `One item per image, at most ${String(config.maxImages)}. Give variants their own differing details. `
          + 'For a series that must look alike, create the first image, then name it as a reference of the others.',
        items: {
          type: 'object', additionalProperties: false,
          properties: {
            prompt: {
              type: 'string', required: true,
              description: 'For a new image: subject, scene, composition, style, lighting and colors. For an edit: the change, and what must stay as it is. '
                + 'Quote any text that must appear in the image, in the language the user wants.',
            },
            references: {
              type: 'array', items: { type: 'string' },
              description: `Images to edit or combine, the one to change first; at most ${String(config.maxReferences)}. `
                + 'Paths of PNG, JPEG or WebP files, such as earlier results or the copy of an image the user attached. Omit for a new image.',
            },
            size: { type: 'string', description: 'Pixel size: 1024x1024 (square), 1536x1024 (landscape), 1024x1536 (portrait), or auto. Omit for the model default.' },
            quality: { type: 'string', enum: QUALITIES, description: 'low for a quick draft, high for a final image. Omit for the model default.' },
            file_name: { type: 'string', description: `Short file name of at most ${String(MAX_FILE_NAME)} characters, such as coffee-poster.png; the saved file gets the extension of the image format.` },
          },
        },
      },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          images: {
            type: 'array', required: true,
            description: 'One entry per requested image, in order: the saved file, or the reason it was not created.',
            items: {
              type: 'object', additionalProperties: false,
              properties: {
                path: { type: 'string', description: 'Absolute path of the saved image.' },
                model: { type: 'string', description: 'Model that produced the image.' },
                attempts: { type: 'integer', description: 'Requests sent, including the successful one.' },
                bytes: { type: 'integer' },
                media_type: { type: 'string' },
                revised_prompt: { type: 'string', description: 'The prompt as the provider rewrote it.' },
                error: { type: 'string', description: 'Why this image was not created.' },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        const outcomes = value.images as readonly ImageOutcome[]
        const lines = outcomes.length === 1
          ? [outcomeLine(outcomes[0] as ImageOutcome)]
          : outcomes.map((outcome, index) => `${String(index + 1)}. ${outcomeLine(outcome)}`)
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const agent: Agent | undefined = exec.agent
      if (agent === undefined) throw new ToolContextUnavailableError(`${IMAGE_TOOL} requires an agent Session`)
      const items = checkItems(args.images)
      // The policy service may mount after this plugin, so a confining filesystem is checked when a call needs it.
      const policyService: SandboxPolicyService | undefined = ctx.fs.sandboxMode === undefined ? undefined : ctx.get('sandboxPolicy')
      if (ctx.fs.sandboxMode !== undefined && policyService === undefined) {
        throw new ToolContextUnavailableError(`${IMAGE_TOOL} requires ctx.sandboxPolicy, because the mounted filesystem confines writes`)
      }
      const models = imageModelOrder(ctx.bobAccount.listedModelIds(), patterns)
      const cwd = await ctx.workingDirectory.ensure(agent, exec.signal)
      const total = String(items.length)

      const create = async (item: ImageItem, index: number): Promise<SavedImage> => {
        const label = items.length === 1 ? 'image' : `image ${String(index + 1)} of ${total}`
        const references = await readReferences(item.references, cwd, exec.signal)
        const image: GeneratedImage = await generateImage({
          prompt: item.prompt,
          ...references.length === 0 ? {} : { references },
          ...item.size === undefined ? {} : { size: item.size },
          ...item.quality === undefined ? {} : { quality: item.quality },
        }, {
          models, retries: config.retries, retryDelayMs: config.retryDelayMs, maxImageBytes: config.maxImageBytes,
          send: (path, body) => ctx.bobAccount.requestModelApi(path, body, { timeoutMs: config.requestTimeoutMs, signal: exec.signal }),
          download: url => download(url, config.maxImageBytes, exec.signal),
          wait: ms => wait(ms, exec.signal),
          failed: (attempt, model, reason) => {
            ctx.logger.warn(`${label}: request ${String(attempt)} of ${String(config.retries + 1)} to ${model} produced no image: ${reason}`)
          },
        })
        exec.signal.throwIfAborted()
        // A relative POSIX path: the Session's filesystem may not be this host. The random part keeps parallel images apart.
        const relative = `${config.outputDirectory}/${baseName(item.fileName)}-${timestamp(new Date())}-${randomBytes(2).toString('hex')}.${IMAGE_EXTENSIONS[image.mediaType]}`
        const target = await ctx.fs.resolve(relative, { cwd, signal: exec.signal })
        await ctx.fs.writeBytes(target, image.data, { kind: 'createIfAbsent' }, exec.signal, policyService?.resolve({ session: agent.session }))
        const path = ctx.fs.processPath(target)
        ctx.logger.info(`${label}: saved ${path} (${image.mediaType}, ${String(image.data.byteLength)} bytes) from ${image.model}, `
          + `request ${String(image.attempts)}${references.length === 0 ? '' : `, ${String(references.length)} reference(s)`}`)
        return {
          path, model: image.model, attempts: image.attempts, bytes: image.data.byteLength,
          media_type: image.mediaType, ...image.revisedPrompt === undefined ? {} : { revised_prompt: image.revisedPrompt },
        }
      }

      const settled = await settleLimited(items.map((item, index) => () => create(item, index)), config.concurrency, exec.signal)
      exec.signal.throwIfAborted()
      const failures = settled.flatMap(result => result.status === 'rejected' ? [result.reason as unknown] : [])
      if (failures.length === items.length) {
        // A single image keeps its own failure; a batch reports each one under the failure class they share.
        if (failures.length === 1) throw failures[0]
        const codes = new Set(failures.map(error => error instanceof BobImageError ? error.code : undefined))
        const code: BobImageErrorCode = codes.size === 1 && failures[0] instanceof BobImageError ? failures[0].code : 'IMAGE_FAILED'
        throw new BobImageError(`None of the ${total} images was created. ${failures.map((error, index) => `${String(index + 1)}. ${messageOf(error)}`).join(' ')}`, code)
      }
      return {
        images: settled.map((result): ImageOutcome => result.status === 'fulfilled' ? result.value : { error: messageOf(result.reason) }),
      }
    },
  })), 'bob-image: generate_images')
}
