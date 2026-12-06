/**
 * Proof of work the site asks for with a slider puzzle answer: the smallest decimal counter whose SHA-256 of
 * `<puzzle id>:<salt>:<counter>` begins with the requested number of zero bits. The site's own sign-in page
 * computes the same value while the person drags the slider.
 *
 * @module dsh-bob-account/pow
 */
import { hash } from 'node:crypto'

/** Hashes computed between two turns of the event loop, so the Host keeps answering while a proof is computed. */
const SLICE = 4096

/**
 * Count the zero bits before the first set bit of a digest.
 * @param digest - hash bytes.
 * @returns the number of leading zero bits.
 */
export function leadingZeroBits(digest: Uint8Array): number {
  let bits = 0
  for (const byte of digest) {
    if (byte === 0) {
      bits += 8
      continue
    }
    bits += Math.clz32(byte) - 24
    break
  }
  return bits
}

/**
 * Compute the proof for one puzzle. The expected cost is `2 ** bits` hashes.
 * @param captchaId - the puzzle's id.
 * @param salt - the puzzle's salt.
 * @param bits - zero bits the site requires; zero or less needs no proof.
 * @param signal - stops the computation when the puzzle is dropped.
 * @returns the counter as decimal text, or an empty string when no proof is needed.
 * @throws the signal's reason once it is aborted.
 */
export async function proofOfWork(captchaId: string, salt: string, bits: number, signal: AbortSignal): Promise<string> {
  if (bits <= 0) return ''
  const prefix = `${captchaId}:${salt}:`
  for (let counter = 0; ; counter++) {
    if (counter % SLICE === 0) {
      await new Promise<void>((resolve) => { setImmediate(resolve) })
      signal.throwIfAborted()
    }
    if (leadingZeroBits(hash('sha256', prefix + String(counter), 'buffer')) >= bits) return String(counter)
  }
}
