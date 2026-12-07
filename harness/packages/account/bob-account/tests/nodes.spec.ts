import { describe, expect, it } from 'vitest'
import { parseSiteNodes } from '../src/nodes.ts'

const SITE = 'https://bob-api.com'

describe('parseSiteNodes', () => {
  it('keeps HTTPS origins the site names, in its order', () => {
    expect(parseSiteNodes([
      { id: 'hk', name: ' Hong Kong ', url: 'https://hk.bob-api.com/' },
      { id: 'sg', name: 'Singapore', url: 'https://sg.bob-api.com' },
    ], SITE, false)).toEqual([
      { id: 'hk', name: 'Hong Kong', origin: 'https://hk.bob-api.com' },
      { id: 'sg', name: 'Singapore', origin: 'https://sg.bob-api.com' },
    ])
  })

  it('leaves out nodes the key must not go to', () => {
    expect(parseSiteNodes([
      null,
      { id: 1, name: 'Numeric id', url: 'https://a.example' },
      { id: '', name: 'Empty id', url: 'https://b.example' },
      { id: 'x'.repeat(65), name: 'Long id', url: 'https://c.example' },
      { id: 'plain', name: 'Plain HTTP', url: 'http://d.example' },
      { id: 'path', name: 'With path', url: 'https://e.example/v1' },
      { id: 'query', name: 'With query', url: 'https://f.example/?a=1' },
      { id: 'hash', name: 'With hash', url: 'https://g.example/#a' },
      { id: 'user', name: 'With user', url: 'https://user:pass@h.example' },
      { id: 'bad', name: 'Not a URL', url: 'not a url' },
      { id: 'site', name: 'The site', url: 'https://bob-api.com/' },
      { id: 'ok', name: 'Kept', url: 'https://ok.example' },
      { id: 'ok', name: 'Repeated id', url: 'https://other.example' },
      { id: 'loop', name: 'Loopback', url: 'http://127.0.0.1:8799' },
    ], SITE, false)).toEqual([{ id: 'ok', name: 'Kept', origin: 'https://ok.example' }])
  })

  it('accepts a loopback HTTP node only for a local test site', () => {
    expect(parseSiteNodes([{ id: 'loop', name: 'Loopback', url: 'http://127.0.0.1:8799' }], 'http://127.0.0.1:8798', true))
      .toEqual([{ id: 'loop', name: 'Loopback', origin: 'http://127.0.0.1:8799' }])
  })

  it('reads at most sixteen nodes, and none from a value that is not a list', () => {
    const many = Array.from({ length: 20 }, (_, index) => ({ id: `n${String(index)}`, name: `Node ${String(index)}`, url: `https://n${String(index)}.example` }))
    expect(parseSiteNodes(many, SITE, false)).toHaveLength(16)
    expect(parseSiteNodes({ id: 'n', name: 'n', url: 'https://n.example' }, SITE, false)).toEqual([])
  })
})
