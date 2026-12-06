/** Candidate image models follow the configured pattern order. */
import { describe, expect, it } from 'vitest'
import { imageModelOrder } from '../src/models.ts'

const patterns = [/^gpt-image-2\.5(?:-|$)/u, /^gpt-image-2(?:-|$)/u]

describe('image model order', () => {
  it('puts the 2.5 series before the 2 series and the base model of a series first', () => {
    const listed = ['gpt-5', 'gpt-image-2-mini', 'gpt-image-2', 'gpt-image-2.5-flare', 'claude-sonnet-5', 'gpt-image-2.5']
    expect(imageModelOrder(listed, patterns)).toEqual(['gpt-image-2.5', 'gpt-image-2.5-flare', 'gpt-image-2', 'gpt-image-2-mini'])
  })

  it('leaves out models no pattern names', () => {
    expect(imageModelOrder(['gpt-image-1', 'gpt-image-2.6-flare', 'gpt-image-20', 'dall-e-3', 'gpt-5'], patterns)).toEqual([])
  })

  it('lists a model once when the key lists it twice or two patterns match it', () => {
    expect(imageModelOrder(['gpt-image-2', 'gpt-image-2'], [/^gpt-image-2$/u, /^gpt-image/u])).toEqual(['gpt-image-2'])
  })
})
