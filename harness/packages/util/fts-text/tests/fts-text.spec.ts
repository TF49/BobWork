/** Index tokens of Chinese and other text, FTS5 quoting, and rank fusion. */
import { describe, expect, it } from 'vitest'
import { ftsString, fuseRankings, indexText, indexTokens, queryTokens, substringWords } from '../src/index.ts'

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

  it('joins index tokens with spaces and quotes FTS5 strings', () => {
    expect(indexText('开发端口 Port')).toBe('开发 发端 端口 port')
    expect(ftsString('a"b')).toBe('"a""b"')
  })

  it('fuses rankings so that ids high in both lists come first', () => {
    expect(fuseRankings(['a', 'b', 'c'], ['b', 'd'])).toEqual(['b', 'a', 'd', 'c'])
  })
})
