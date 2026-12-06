/**
 * One image request, a generation from text or an edit of reference images: the request, its retries, and the image
 * bytes read from the answer.
 *
 * @module
 */
import type { BobModelApiResult } from '@deepseek-ai/dsh-bob-account'
import { BobImageError } from './error.ts'

/** Longest wait before one retry, whatever the site asks for. */
const RETRY_DELAY_CAP_MS = 30_000

/** Media types the tool stores, each with its file extension. */
export const IMAGE_EXTENSIONS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' } as const
/** Media type of a generated image. */
export type GeneratedMediaType = keyof typeof IMAGE_EXTENSIONS

/** Path of a generation from text on the site's model API. */
export const GENERATIONS_PATH = '/v1/images/generations'
/** Path of an edit of reference images on the site's model API. */
export const EDITS_PATH = '/v1/images/edits'

/** An image the request edits or combines, as read from its file. */
export interface ReferenceImage {
  readonly data: Uint8Array
  readonly mediaType: GeneratedMediaType
}

/** What the model asked for. */
export interface ImageRequest {
  /** Description of the image, or of the change to the references. */
  readonly prompt: string
  /** Images to edit or combine, the one to change first; a generation from text when absent or empty. */
  readonly references?: readonly ReferenceImage[]
  /** Pixel size such as `1024x1024`, or `auto`; the provider's default when absent. */
  readonly size?: string
  /** Rendering quality; the provider's default when absent. */
  readonly quality?: string
}

/** A generated image and how it was obtained. */
export interface GeneratedImage {
  readonly data: Uint8Array
  readonly mediaType: GeneratedMediaType
  /** The model that produced the image. */
  readonly model: string
  /** Requests sent, including the successful one. */
  readonly attempts: number
  /** The prompt as the provider rewrote it, when it reports one. */
  readonly revisedPrompt?: string
}

/** Collaborators and limits of one generation. */
export interface GenerateOptions {
  /** Candidate models in order of preference. */
  readonly models: readonly string[]
  /** Requests sent after the first one fails. */
  readonly retries: number
  /** Wait before the first retry in milliseconds; each later retry waits one more multiple. */
  readonly retryDelayMs: number
  /** Largest image accepted, in bytes. */
  readonly maxImageBytes: number
  /**
   * Send one request.
   * @param path - `GENERATIONS_PATH` with a JSON body, or `EDITS_PATH` with a multipart form.
   * @param body - the request body.
   * @returns the site's answer or why there is none.
   */
  send(path: string, body: Record<string, unknown> | FormData): Promise<BobModelApiResult>
  /**
   * Read the image behind a URL the site answered with.
   * @param url - HTTPS address of the image.
   * @returns the bytes; rejects when they cannot be read or exceed the size limit.
   */
  download(url: string): Promise<Uint8Array>
  /**
   * Wait before a retry.
   * @param ms - milliseconds to wait.
   * @returns after the wait; rejects when the caller cancels.
   */
  wait(ms: number): Promise<void>
  /**
   * Hear of a request that produced no image, before the next request or the final failure.
   * @param attempt - which request failed, counted from 1.
   * @param model - model the request named.
   * @param reason - why it failed, in the site's words when it gave any.
   */
  failed(attempt: number, model: string, reason: string): void
}

type Outcome =
  | { readonly kind: 'image'; readonly data: Uint8Array; readonly mediaType: GeneratedMediaType; readonly revisedPrompt?: string }
  /** The same request may succeed when sent again. */
  | { readonly kind: 'retry'; readonly reason: string; readonly retryAfterSeconds?: number }
  /** This model refused the request itself; sending it again changes nothing. */
  | { readonly kind: 'refused'; readonly reason: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * The media type of image bytes, from their leading signature.
 * @param data - the bytes.
 * @returns the media type, or undefined when the bytes are not a PNG, JPEG or WebP image.
 */
export function mediaTypeOf(data: Uint8Array): GeneratedMediaType | undefined {
  const starts = (...bytes: number[]): boolean => bytes.every((byte, index) => data[index] === byte)
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png'
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg'
  if (starts(0x52, 0x49, 0x46, 0x46) && data[8] === 0x57 && data[9] === 0x45 && data[10] === 0x42 && data[11] === 0x50) return 'image/webp'
  return undefined
}

/** The site's own words about a failed request, shortened; the status when it sent none. */
function failureText(status: number, body: unknown): string {
  const error = isRecord(body) ? body.error : undefined
  const message = isRecord(error) && typeof error.message === 'string' ? error.message
    : isRecord(body) && typeof body.message === 'string' ? body.message
      : typeof error === 'string' ? error : ''
  const text = message.replace(/\s+/gu, ' ').trim().slice(0, 300)
  return text === '' ? `HTTP ${String(status)}` : `HTTP ${String(status)}: ${text}`
}

async function outcomeOf(result: BobModelApiResult, options: GenerateOptions): Promise<Outcome> {
  if (result.kind === 'unavailable') {
    throw result.reason === 'signed-out'
      ? new BobImageError('No Bob API account is signed in. Ask the user to sign in, then generate again.', 'IMAGE_SIGNED_OUT')
      : new BobImageError('The account\'s API key is not ready yet. Ask the user to check Settings → Models, then generate again.', 'IMAGE_KEY_NOT_READY')
  }
  if (result.kind === 'no-answer') return { kind: 'retry', reason: 'the site did not answer' }
  const { status, body } = result
  if (status === 401 || status === 403) {
    throw new BobImageError(`The site refused the API key (${failureText(status, body)}). Ask the user to check the key in Settings → Models.`, 'IMAGE_KEY_REFUSED')
  }
  if (status < 200 || status >= 300) {
    const reason = failureText(status, body)
    // A busy or failing site may answer the same request later; any other refusal concerns the request itself.
    return status === 408 || status === 409 || status === 425 || status === 429 || status >= 500
      ? { kind: 'retry', reason, ...result.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: result.retryAfterSeconds } }
      : { kind: 'refused', reason }
  }
  const items: unknown = isRecord(body) ? body.data : undefined
  const first: unknown = Array.isArray(items) ? items[0] : undefined
  if (!isRecord(first)) return { kind: 'retry', reason: isRecord(body) && body.error !== undefined ? failureText(status, body) : 'the answer held no image' }
  let data: Uint8Array
  if (typeof first.b64_json === 'string' && first.b64_json !== '') {
    // Four base64 characters carry three bytes; an oversized answer is refused before it is decoded.
    if (first.b64_json.length * 3 / 4 > options.maxImageBytes + 3) throw tooLarge(options.maxImageBytes)
    data = Buffer.from(first.b64_json, 'base64')
  } else if (typeof first.url === 'string' && first.url.startsWith('https://')) {
    try {
      data = await options.download(first.url)
    } catch (error) {
      if (error instanceof BobImageError) throw error
      return { kind: 'retry', reason: 'the generated image could not be downloaded' }
    }
  } else {
    return { kind: 'retry', reason: 'the answer held no image' }
  }
  if (data.byteLength > options.maxImageBytes) throw tooLarge(options.maxImageBytes)
  const mediaType = mediaTypeOf(data)
  if (mediaType === undefined) return { kind: 'retry', reason: 'the answer was not a PNG, JPEG or WebP image' }
  return { kind: 'image', data, mediaType, ...typeof first.revised_prompt === 'string' && first.revised_prompt !== '' ? { revisedPrompt: first.revised_prompt } : {} }
}

function tooLarge(limit: number): BobImageError {
  return new BobImageError(`The generated image exceeds the ${String(limit)}-byte limit. Ask for a smaller size.`, 'IMAGE_TOO_LARGE')
}

/**
 * The body of one attempt: JSON for a generation from text, and for an edit a multipart form whose `image[]` parts
 * carry the references in order.
 */
function requestOf(request: ImageRequest, model: string): { path: string; body: Record<string, unknown> | FormData } {
  const fields: Record<string, string | number> = {
    model, prompt: request.prompt, n: 1,
    ...request.size === undefined ? {} : { size: request.size },
    ...request.quality === undefined ? {} : { quality: request.quality },
  }
  const references = request.references ?? []
  if (references.length === 0) return { path: GENERATIONS_PATH, body: fields }
  const form = new FormData()
  for (const [field, value] of Object.entries(fields)) form.append(field, String(value))
  references.forEach((reference, index) => {
    form.append('image[]', new Blob([new Uint8Array(reference.data)], { type: reference.mediaType }), `reference-${String(index + 1)}.${IMAGE_EXTENSIONS[reference.mediaType]}`)
  })
  return { path: EDITS_PATH, body: form }
}

/**
 * Create one image, sending the request again after a failure a retry can cure. Each attempt uses the next
 * candidate model in turn; a model that refuses the request itself is not asked again.
 * @param request - what the model asked for.
 * @param options - candidate models, retry limits and the request sender.
 * @returns the image and how it was obtained.
 * @throws {BobImageError} when no account or key is usable, no candidate model exists, every model refused the
 * request, the image is too large, or every attempt failed.
 */
export async function generateImage(request: ImageRequest, options: GenerateOptions): Promise<GeneratedImage> {
  const models = [...options.models]
  if (models.length === 0) {
    throw new BobImageError('The current API key lists no image model. Tell the user, who can choose another key in Settings → Models.', 'IMAGE_NO_MODEL')
  }
  const total = options.retries + 1
  let turn = 0
  for (let attempt = 1; ; attempt++) {
    const model = models[turn % models.length] as string
    const { path, body } = requestOf(request, model)
    const outcome = await outcomeOf(await options.send(path, body), options)
    if (outcome.kind === 'image') {
      return {
        data: outcome.data, mediaType: outcome.mediaType, model, attempts: attempt,
        ...outcome.revisedPrompt === undefined ? {} : { revisedPrompt: outcome.revisedPrompt },
      }
    }
    options.failed(attempt, model, outcome.reason)
    const failure = `${model}: ${outcome.reason}`
    if (outcome.kind === 'refused') {
      models.splice(turn % models.length, 1)
      if (models.length === 0) {
        throw new BobImageError(`The image request was refused (${failure}). Report this to the user; change the request before generating again.`, 'IMAGE_REFUSED')
      }
    } else {
      turn++
    }
    if (attempt === total) {
      throw new BobImageError(`Image generation failed after ${String(total)} attempts; the last failure was ${failure}. Report this to the user instead of calling again.`, 'IMAGE_FAILED')
    }
    // Another model needs no wait; the same site is given time to recover.
    if (outcome.kind === 'retry') {
      await options.wait(Math.min(RETRY_DELAY_CAP_MS, Math.max(options.retryDelayMs * attempt, (outcome.retryAfterSeconds ?? 0) * 1000)))
    }
  }
}
