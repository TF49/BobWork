/** The proof of work sent with a slider puzzle answer. */
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { leadingZeroBits, proofOfWork } from '../src/pow.ts'

const zeroBits = (text: string): number => leadingZeroBits(createHash('sha256').update(text).digest())

describe('leading zero bits', () => {
  it.each([
    [[0x80], 0], [[0x40], 1], [[0x01], 7], [[0x00, 0xff], 8], [[0x00, 0x00, 0x20, 0xff], 18], [[0x00, 0x00], 16],
  ])('%j begins with %i zero bits', (bytes, bits) => {
    expect(leadingZeroBits(Uint8Array.from(bytes))).toBe(bits)
  })
})

describe('proof of work', () => {
  const never = new AbortController().signal

  it('needs no proof when the site asks for no bits', async () => {
    await expect(proofOfWork('puzzle', 'salt', 0, never)).resolves.toBe('')
  })

  it('returns the smallest decimal counter whose hash of id, salt and counter has the required zero bits', async () => {
    const nonce = await proofOfWork('puzzle-1', 'salt-1', 12, never)
    expect(nonce).toMatch(/^(?:0|[1-9][0-9]*)$/u)
    expect(zeroBits(`puzzle-1:salt-1:${nonce}`)).toBeGreaterThanOrEqual(12)
    for (let counter = 0; counter < Number(nonce); counter++) expect(zeroBits(`puzzle-1:salt-1:${String(counter)}`)).toBeLessThan(12)
  })

  it('depends on the puzzle and its salt', async () => {
    const first = await proofOfWork('puzzle-1', 'salt-1', 10, never)
    expect(zeroBits(`puzzle-2:salt-1:${first}`) >= 10 && zeroBits(`puzzle-1:salt-2:${first}`) >= 10).toBe(false)
  })

  it('stops with the abort reason when the puzzle is dropped', async () => {
    const controller = new AbortController()
    const pending = proofOfWork('puzzle-1', 'salt-1', 60, controller.signal)
    controller.abort(new Error('puzzle dropped'))
    await expect(pending).rejects.toThrow('puzzle dropped')
  })
})
