/**
 * Failures of an image generation.
 *
 * @module
 */
import { HarnessError } from '@deepseek-ai/dsh-error'

/**
 * Why a generation produced no image file.
 *
 * - `IMAGE_SIGNED_OUT`: no account is signed in.
 * - `IMAGE_KEY_NOT_READY`: the account's model key is not stored yet.
 * - `IMAGE_NO_MODEL`: the key lists no model the configured patterns match.
 * - `IMAGE_KEY_REFUSED`: the site refused the key.
 * - `IMAGE_REFUSED`: every candidate model refused the request itself, such as a prompt the provider rejects.
 * - `IMAGE_FAILED`: every attempt failed in a way a retry could have cured.
 * - `IMAGE_TOO_LARGE`: the image exceeds the configured size.
 * - `IMAGE_BAD_REFERENCE`: a reference image cannot be read, is no PNG, JPEG or WebP image, or the references exceed
 *   the configured upload size.
 */
export type BobImageErrorCode =
  | 'IMAGE_SIGNED_OUT' | 'IMAGE_KEY_NOT_READY' | 'IMAGE_NO_MODEL' | 'IMAGE_KEY_REFUSED' | 'IMAGE_REFUSED'
  | 'IMAGE_FAILED' | 'IMAGE_TOO_LARGE' | 'IMAGE_BAD_REFERENCE'

/** An image request that ended without an image; the message tells the model what to report or change. */
export class BobImageError extends HarnessError {
  declare readonly code: BobImageErrorCode

  /**
   * @param message - what happened and what to do next, for the model.
   * @param code - the failure class.
   * @param options - the underlying failure.
   */
  constructor(message: string, code: BobImageErrorCode, options?: ErrorOptions) {
    super(message, code, options)
  }
}
