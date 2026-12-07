import { describe, expect, it } from 'vitest'
import { isSearchEngineUrl, onDomain } from '../src/domains.ts'

describe('search engine addresses', () => {
  it('matches a domain and its subdomains only', () => {
    expect(onDomain(new URL('https://bing.com/'), 'bing.com')).toBe(true)
    expect(onDomain(new URL('https://cn.bing.com/'), 'bing.com')).toBe(true)
    expect(onDomain(new URL('https://notbing.com/'), 'bing.com')).toBe(false)
  })

  it('accepts HTTPS engine pages, including Baidu verification storage', () => {
    expect([
      'https://www.baidu.com/s?wd=q',
      'https://bioc-static.cdn.bcebos.com/pages/ds_svcp.html',
      'https://www.bing.com/search?q=q',
      'https://www.sogou.com/web?query=q',
      'https://html.duckduckgo.com/html/?q=q',
    ].map(isSearchEngineUrl)).toEqual([true, true, true, true, true])
  })

  it('rejects other hosts, plain HTTP, credentials, and unparsable addresses', () => {
    expect([
      'https://example.com/',
      'https://other.cdn.bcebos.com/',
      'http://www.bing.com/search?q=q',
      'https://user:pw@www.bing.com/',
      'not a url',
    ].map(isSearchEngineUrl)).toEqual([false, false, false, false, false])
  })
})
