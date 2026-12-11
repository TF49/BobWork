/**
 * Each engine reader turns a result page into sources, an empty result, or a verification. The fixtures copy the
 * element structure of each engine's real pages (December 2026) with invented text and addresses.
 */
import { describe, expect, it } from 'vitest'
import { SEARCH_ENGINES, SEARCH_ENGINE_IDS } from '../src/engines.ts'

/** A page whose body is `body`. */
function html(body: string, title = 'results'): string {
  return `<!DOCTYPE html><html><head><title>${title}</title></head><body>${body}</body></html>`
}

/** Bing's redirect address of a destination. */
function bingLink(destination: string): string {
  return `https://www.bing.com/ck/a?!&&p=abc&u=a1${Buffer.from(destination).toString('base64url')}&ntb=1`
}

describe('engine page URLs', () => {
  it('puts the encoded query on each engine result page', () => {
    expect(SEARCH_ENGINE_IDS.map(id => SEARCH_ENGINES[id].pageUrl('a b&c'))).toEqual([
      'https://www.baidu.com/s?wd=a%20b%26c',
      'https://www.bing.com/search?q=a%20b%26c&setlang=zh-Hans',
      'https://www.sogou.com/web?query=a%20b%26c',
      'https://html.duckduckgo.com/html/?q=a%20b%26c',
    ])
  })
})

describe('Baidu', () => {
  const read = (body: string, url = 'https://www.baidu.com/s?wd=q', title?: string) =>
    SEARCH_ENGINES.baidu.read({ url, html: html(body, title) })

  it('reads the destination from mu, falls back to the title link, and skips blocks it cannot cite', () => {
    const page = read(`<div id="wrapper_wrapper"><div id="content_left">
      <div class="result-op c-container" mu="https://weather.example.cn/card"><div class="card">天气</div></div>
      <div class="result c-container" mu="https://alpha.example.cn/page"><h3 class="t"><a href="http://www.baidu.com/link?url=A">Alpha
        标题</a></h3><div><span class="summary-text_15QGa">Alpha   摘要</span></div></div>
      <div class="result c-container"><h3><a href="http://www.baidu.com/link?url=B">Beta</a></h3><div class="c-abstract">Beta 摘要</div></div>
      <div class="result c-container" mu="https://www.baidu.com/s?tn=news&wd=q"><h3><a href="/s?tn=news">q 的最新相关信息</a></h3></div>
      <div class="result c-container" mu="javascript:alert(1)"><h3><a href="https://gamma.example.cn/">Gamma</a></h3><span class="content-right_8Zs40">Gamma 摘要</span></div>
      <div class="result c-container" mu="https://user:pw@delta.example.cn/"><h3><a href="ftp://delta.example.cn/">Delta</a></h3></div>
      <div class="result c-container" mu="https://epsilon.example.cn/"><h3><a href="/x">   </a></h3></div>
      <div class="result c-container" mu=" "><h3><a>Zeta</a></h3></div>
    </div></div>`)
    expect(page).toEqual({ kind: 'results', sources: [
      { url: 'https://alpha.example.cn/page', title: 'Alpha 标题', snippet: 'Alpha 摘要' },
      { url: 'http://www.baidu.com/link?url=B', title: 'Beta', snippet: 'Beta 摘要' },
      { url: 'https://gamma.example.cn/', title: 'Gamma', snippet: 'Gamma 摘要' },
    ] })
  })

  it('bounds long titles and snippets', () => {
    const page = read(`<div id="content_left"><div mu="https://long.example.cn/"><h3><a>${'题'.repeat(300)}</a></h3>
      <div class="c-abstract">${'文'.repeat(500)}</div></div></div>`)
    expect(page.kind === 'results' && page.sources[0]).toEqual({
      url: 'https://long.example.cn/', title: `${'题'.repeat(199)}…`, snippet: `${'文'.repeat(399)}…`,
    })
  })

  it('reads a page without results as empty', () => {
    expect(read('<div id="content_left"></div>')).toEqual({ kind: 'results', sources: [] })
  })

  it('recognizes the verification page on its storage host and on wappass', () => {
    expect(read('<div class="b378aa8c31">百度安全验证</div>', 'https://bioc-static.cdn.bcebos.com/pages/ds_svcp.html?logid=1', '百度安全验证'))
      .toEqual({ kind: 'verification' })
    expect(read('<div></div>', 'https://wappass.baidu.com/static/captcha/tuxing.html?ak=1')).toEqual({ kind: 'verification' })
  })
})

describe('Bing', () => {
  const read = (body: string, url = 'https://www.bing.com/search?q=q') => SEARCH_ENGINES.bing.read({ url, html: html(body) })

  it('decodes Bing redirects, keeps other links, and drops the read-more text', () => {
    const page = read(`<ol id="b_results">
      <li class="b_algo"><div class="b_tpcn"><a class="tilk" href="${bingLink('https://nodejs.example/release')}">Node.js</a></div>
        <h2><a href="${bingLink('https://nodejs.example/release')}">Node.js 24</a></h2>
        <div class="b_caption"><p class="b_lineclamp2"><span class="news_dt">2026年11月30日</span> · 新闻
          <a class="b_algoReadMore" href="${bingLink('https://nodejs.example/release')}">阅读更多</a></p></div></li>
      <li class="b_algo"><h2><a href="https://direct.example/">Direct</a></h2><div class="b_algoSlug">Slug text</div></li>
      <li class="b_algo"><h2><a href="https://www.bing.com/ck/a?u=zz">Unknown redirect</a></h2></li>
      <li class="b_algo"><h2><a href="https://www.bing.com/ck/a?u=a1${Buffer.from('not a url').toString('base64url')}">Bad redirect</a></h2></li>
      <li class="b_algo"><h2><a href="mailto:x@example.com">Mail</a></h2></li>
      <li class="b_algo"><div>No title link</div></li>
      <li class="b_ans"><h2><a href="https://answer.example/">Answer</a></h2></li>
    </ol>`)
    expect(page).toEqual({ kind: 'results', sources: [
      { url: 'https://nodejs.example/release', title: 'Node.js 24', snippet: '2026年11月30日 · 新闻' },
      { url: 'https://direct.example/', title: 'Direct', snippet: 'Slug text' },
      { url: 'https://www.bing.com/ck/a?u=zz', title: 'Unknown redirect' },
      { url: 'https://www.bing.com/ck/a?u=a1bm90IGEgdXJs', title: 'Bad redirect' },
    ] })
  })

  it('recognizes a challenge address or a captcha form', () => {
    expect(read('<div></div>', 'https://www.bing.com/challenge?x=1')).toEqual({ kind: 'verification' })
    expect(read('<form action="/captcha/verify"></form>')).toEqual({ kind: 'verification' })
    expect(read('<ol id="b_results"></ol>')).toEqual({ kind: 'results', sources: [] })
  })
})

describe('Sogou', () => {
  const read = (body: string, url = 'https://www.sogou.com/web?query=q') => SEARCH_ENGINES.sogou.read({ url, html: html(body) })

  it('reads the destination from data-url and resolves the redirect link otherwise', () => {
    const page = read(`<div class="results">
      <div class="vrwrap"><h3 class="vr-title"><a href="/link?url=A">Alpha</a></h3><div data-url="https://alpha.example.com/"></div>
        <p class="str_info">Alpha 摘要</p></div>
      <div class="rb"><h3><a href="/link?url=B">Beta</a></h3><div class="ft">Beta 摘要</div></div>
      <div class="vrwrap"><div>no title</div></div>
    </div>`)
    expect(page).toEqual({ kind: 'results', sources: [
      { url: 'https://alpha.example.com/', title: 'Alpha', snippet: 'Alpha 摘要' },
      { url: 'https://www.sogou.com/link?url=B', title: 'Beta', snippet: 'Beta 摘要' },
    ] })
  })

  it('recognizes the antispider page', () => {
    expect(read('<div></div>', 'https://www.sogou.com/antispider/?from=web')).toEqual({ kind: 'verification' })
    expect(read('<form id="seccodeForm"></form>')).toEqual({ kind: 'verification' })
    expect(read('<div class="results"></div>')).toEqual({ kind: 'results', sources: [] })
  })
})

describe('DuckDuckGo', () => {
  const read = (body: string) => SEARCH_ENGINES.duckduckgo.read({ url: 'https://html.duckduckgo.com/html/?q=q', html: html(body) })

  it('decodes uddg redirects and skips ads', () => {
    const page = read(`<div class="results">
      <div class="result results_links web-result"><h2 class="result__title"><a class="result__a"
        href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fa&rut=1">Example A</a></h2>
        <a class="result__snippet" href="//duckduckgo.com/l/?uddg=x">A <b>snippet</b></a></div>
      <div class="result result--ad"><a class="result__a" href="https://ad.example/">Ad</a></div>
      <div class="result"><a class="result__a" href="https://example.net/b">Example B</a></div>
      <div class="result"><span>no link</span></div>
      <div class="result"><a class="result__a" href="javascript:void(0)">Script link</a></div>
    </div>`)
    expect(page).toEqual({ kind: 'results', sources: [
      { url: 'https://example.org/a', title: 'Example A', snippet: 'A snippet' },
      { url: 'https://example.net/b', title: 'Example B' },
    ] })
  })

  it('recognizes the anomaly page', () => {
    expect(read('<div class="anomaly-modal"></div>')).toEqual({ kind: 'verification' })
    expect(read('<div class="no-results"></div>')).toEqual({ kind: 'results', sources: [] })
  })
})
