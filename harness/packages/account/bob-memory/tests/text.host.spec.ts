/** Index tokens, the memory index text, and the review prompt input and answer. */
import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { fuseRankings, indexTokens, queryTokens, substringWords } from '../src/text.ts'
import { indexLine, renderMemoryIndex } from '../src/index-text.ts'
import { parseExtractionAnswer, renderExtractionInput } from '../src/extraction-prompt.ts'
import type { BobMemoryId, BobMemoryRecord } from '../src/types.ts'

function memory(n: number, content = `text ${n}`): BobMemoryRecord {
  return {
    id: brandString<BobMemoryId>(`mem_a${n}_0000000${n % 10}`),
    title: `title ${n}`,
    content,
    kind: 'fact',
    keywords: [],
    origin: 'agent',
    createdAt: '2026-12-06T00:00:00.000Z',
    updatedAt: '2026-12-06T00:00:00.000Z',
  }
}

describe('index tokens', () => {
  it('cuts Chinese runs into two-character pieces and keeps other words whole', () => {
    expect(indexTokens('开发端口 3100，DSH_HOME 端')).toEqual(['开发', '发端', '端口', '3100', 'dsh_home', '端'])
  })

  it('leaves lone Chinese characters out of a query unless nothing else is left', () => {
    expect(queryTokens('用 端口')).toEqual(['端口'])
    expect(queryTokens('端')).toEqual(['端'])
  })

  it('takes words of three or more non-Chinese characters for substring matching', () => {
    expect(substringWords('kill 进程 by pid')).toEqual(['kill', 'pid'])
  })

  it('fuses rankings so that ids high in both lists come first', () => {
    expect(fuseRankings(['a', 'b', 'c'], ['b', 'd'])).toEqual(['b', 'a', 'd', 'c'])
  })
})

describe('memory index text', () => {
  const project = { key: 'app-0', path: '/work/app' }

  it('carries nothing for a project without memories', () => {
    expect(renderMemoryIndex(project, [], 4096)).toBeUndefined()
  })

  it('shortens long text on an index line', () => {
    expect(indexLine(memory(1, '字'.repeat(300)))).toBe(`- [mem_a1_00000001] (fact) title 1: ${'字'.repeat(240)} …`)
  })

  it('lists memories newest first within the byte limit and counts the rest', () => {
    const memories = Array.from({ length: 30 }, (_, n) => memory(n))
    const text = renderMemoryIndex(project, memories, 1200)!
    expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(1200)
    const shown = text.split('\n').filter(line => line.startsWith('- ['))
    expect(shown[0]).toContain('title 0')
    expect(text).toContain(`${String(30 - shown.length)} more memories are not listed`)
  })

  it('counts every memory when not even the first line fits, and carries nothing when the count does not fit', () => {
    const preamble = renderMemoryIndex(project, [memory(1)], 100_000)!.split('\n- [')[0] as string
    const counted = `${preamble}\n\n2 more memories are not listed; find them with memory_search.`
    expect(renderMemoryIndex(project, [memory(1), memory(2)], Buffer.byteLength(counted, 'utf8'))).toBe(counted)
    expect(renderMemoryIndex(project, [memory(1), memory(2)], Buffer.byteLength(counted, 'utf8') - 1)).toBeUndefined()
  })

  it('fits exactly at the limit', () => {
    const all = renderMemoryIndex(project, [memory(1)], 100_000)!
    expect(renderMemoryIndex(project, [memory(1)], Buffer.byteLength(all, 'utf8'))).toBe(all)
  })
})

describe('review input and answer', () => {
  it('keeps the newest messages that fit and shortens long ones', () => {
    const input = renderExtractionInput([memory(1)], [
      { role: 'user', text: 'old '.repeat(200) },
      { role: 'assistant', text: 'x'.repeat(50) },
      { role: 'user', text: '记住：开发端口是 3100' },
    ], 200, 20)!
    expect(input).toContain('[mem_a1_00000001] (fact) title 1: text 1')
    expect(input).toContain('[user]\n记住：开发端口是 3100')
    expect(input).toContain(`[assistant]\n${'x'.repeat(20)} …`)
    expect(input).not.toContain('old')
    expect(Buffer.byteLength(input, 'utf8')).toBeLessThanOrEqual(200)
  })

  it('leaves out messages without text', () => {
    expect(renderExtractionInput([], [{ role: 'user', text: 'hello' }, { role: 'assistant', text: ' \n ' }], 1_000, 100))
      .toBe('<existing-memories>\n(none)\n</existing-memories>\n\n<conversation>\n[user]\nhello\n\n</conversation>')
  })

  it('returns nothing when no message fits', () => {
    expect(renderExtractionInput([], [{ role: 'user', text: 'hello' }], 10, 100)).toBeUndefined()
  })

  it('reads proposals from a fenced answer and drops malformed ones', () => {
    const answer = '```json\n{"memories": [{"title": "Port", "content": "3100", "kind": "fact"}, {"title": 1}, {"title": "Lang", "content": "中文", "kind": "preference", "keywords": ["language"], "replaces": ["mem_a_00000000"]}]}\n```'
    expect(parseExtractionAnswer(answer, 5)).toEqual([
      { title: 'Port', content: '3100', kind: 'fact', keywords: [], replaces: [] },
      { title: 'Lang', content: '中文', kind: 'preference', keywords: ['language'], replaces: ['mem_a_00000000'] },
    ])
  })

  it('keeps at most the allowed number of proposals', () => {
    const items = Array.from({ length: 4 }, (_, n) => ({ title: `t${n}`, content: 'c', kind: 'fact' }))
    expect(parseExtractionAnswer(JSON.stringify({ memories: items }), 2)).toHaveLength(2)
  })

  it.each([
    ['no JSON', 'nothing to save'],
    ['broken JSON', '{"memories": [}'],
    ['no list', '{"items": []}'],
  ])('reports an answer with %s', (_, answer) => {
    expect(parseExtractionAnswer(answer, 3)).toHaveProperty('error')
  })
})
