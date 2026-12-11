/**
 * One creator check through a stand-in site browser: the sign-in cookie, creator page links, works read from the
 * page's own answers, the link fallback, verification pages, reading one work's page, and following share links.
 */
import { describe, expect, it, vi } from 'vitest'
import { checkCreator, creatorPage, DOUYIN_HOME, DOUYIN_HOSTS, DOUYIN_PROFILE, followShare, readWorkPage, signedIn } from '../src/monitor.ts'
import type { MonitorOptions } from '../src/monitor.ts'
import { captured, FakeSiteBrowser, sessionCookie } from './fixtures/site-browser.ts'
import { aweme, awemeId, CREATOR_URL, MEDIA_HOSTS, OTHER_SEC_UID, SEC_UID } from './fixtures/works.ts'

const OPTIONS: MonitorOptions = { postPatterns: ['/aweme/v1/web/aweme/post/'], timeoutMs: 1_000, scrolls: 2, maxBodyBytes: 65_536 }
const PAGE = { url: CREATOR_URL, secUid: SEC_UID }
const RESOLVE = { mediaHosts: MEDIA_HOSTS }
const signal = (): AbortSignal => new AbortController().signal

function signedInBrowser(): FakeSiteBrowser {
  const browser = new FakeSiteBrowser()
  browser.cookieList = [sessionCookie()]
  return browser
}

describe('signedIn', () => {
  it('reads the Douyin profile\'s session cookie for douyin.com', async () => {
    const browser = new FakeSiteBrowser()
    expect(await signedIn(browser, Date.now())).toBe(false)
    expect(browser.cookieRequests).toEqual([{ profile: DOUYIN_PROFILE, url: DOUYIN_HOME }])
    browser.cookieList = [{ ...sessionCookie(), name: 'ttwid' }]
    expect(await signedIn(browser, Date.now())).toBe(false)
  })

  it('returns the expiry of an unexpired session, true for a session cookie, and false for an expired one', async () => {
    const browser = new FakeSiteBrowser()
    const now = Date.now()
    browser.cookieList = [{ ...sessionCookie(), expirationDate: now / 1000 + 60 }]
    expect(await signedIn(browser, now)).toBe(now + 60_000)
    browser.cookieList = [sessionCookie(null, 'sessionid_ss')]
    expect(await signedIn(browser, now)).toBe(true)
    browser.cookieList = [{ ...sessionCookie(), expirationDate: now / 1000 - 1 }]
    expect(await signedIn(browser, now)).toBe(false)
  })
})

describe('creatorPage', () => {
  it('finds a creator page in pasted text and normalizes it', () => {
    expect(creatorPage(`看看这个博主 https://m.douyin.com/share/user/${SEC_UID}?from=1 很棒`)).toEqual({ url: CREATOR_URL, secUid: SEC_UID })
    expect(creatorPage(`http://www.iesdouyin.com/user/${SEC_UID}`)).toEqual({ url: CREATOR_URL, secUid: SEC_UID })
  })

  it('refuses other pages and short ids', () => {
    expect(creatorPage(`https://www.douyin.com/video/${awemeId(1)}`)).toBeUndefined()
    expect(creatorPage('https://www.douyin.com/user/short')).toBeUndefined()
    expect(creatorPage(`https://www.example.com/user/${SEC_UID}`)).toBeUndefined()
  })
})

describe('checkCreator', () => {
  it('stops without opening the page while Douyin is not signed in', async () => {
    const browser = new FakeSiteBrowser()
    expect(await checkCreator(browser, PAGE, OPTIONS, RESOLVE, signal())).toEqual({ status: 'login-required' })
    expect(browser.captures).toEqual([])
  })

  it('opens the creator page with the capture settings', async () => {
    const browser = signedInBrowser()
    await checkCreator(browser, PAGE, OPTIONS, RESOLVE, signal())
    expect(browser.captures).toEqual([{
      profile: DOUYIN_PROFILE, url: CREATOR_URL, allowedHosts: DOUYIN_HOSTS, patterns: OPTIONS.postPatterns, timeoutMs: 1_000, scrolls: 2,
      maxResponses: 4, maxBodyBytes: 65_536,
    }])
  })

  it('reads the creator\'s works from the page\'s answers, newest first, with the profile', async () => {
    const browser = signedInBrowser()
    const [undated, alsoUndated] = [aweme(awemeId(4)), aweme(awemeId(5))]
    delete undated.create_time
    delete alsoUndated.create_time
    browser.pages.set(CREATOR_URL, captured([
      { aweme_list: [aweme(awemeId(1), { createTime: 100, nickname: '咖啡博主' }), aweme(awemeId(2), { createTime: 300, nickname: '后来的名字' })] },
      { aweme_list: [aweme(awemeId(3), { createTime: 200, secUid: null }), undated, aweme(awemeId(2), { createTime: 300 }), alsoUndated] },
    ]))
    const result = await checkCreator(browser, PAGE, OPTIONS, RESOLVE, signal())
    expect(result).toMatchObject({ status: 'works', profile: { nickname: '咖啡博主', avatar: 'https://p3.douyinpic.com/avatar.jpeg' } })
    expect(result.status === 'works' && result.works.map(work => work.awemeId)).toEqual([awemeId(2), awemeId(3), awemeId(1), awemeId(4), awemeId(5)])
    expect(result.status === 'works' && result.works[0]).toMatchObject({ route: 'web', video: { urls: [`https://v3-web.douyinvod.com/video/${awemeId(2)}.mp4`] } })
  })

  it('records a profile without an avatar', async () => {
    const browser = signedInBrowser()
    browser.pages.set(CREATOR_URL, captured([{ aweme_list: [aweme(awemeId(1), { avatar: false })] }]))
    expect(await checkCreator(browser, PAGE, OPTIONS, RESOLVE, signal())).toMatchObject({ status: 'works', profile: { nickname: '咖啡博主' } })
  })

  it('skips answers that are not JSON or not work lists, unusable items, and other creators\' works', async () => {
    const browser = signedInBrowser()
    browser.pages.set(CREATOR_URL, captured([
      'not json', 'null', '[]', '{"aweme_list": {}}',
      { aweme_list: [null, 'text', { aweme_id: 5 }, aweme(awemeId(1), { video: 'https://evil.example/v.mp4' }), aweme(awemeId(2), { secUid: OTHER_SEC_UID })] },
    ], `<a href="/video/${awemeId(9)}">x</a>`))
    expect(await checkCreator(browser, PAGE, OPTIONS, RESOLVE, signal())).toEqual({ status: 'ids', ids: [awemeId(9)] })
  })

  it('falls back to the page\'s distinct work links', async () => {
    const browser = signedInBrowser()
    browser.pages.set(CREATOR_URL, captured([], `<a href="https://www.douyin.com/video/${awemeId(1)}"></a><a href="/note/${awemeId(2)}"></a><a href="/video/${awemeId(1)}"></a><a href="/video/123"></a>`))
    expect(await checkCreator(browser, PAGE, OPTIONS, RESOLVE, signal())).toEqual({ status: 'ids', ids: [awemeId(1), awemeId(2)] })
  })

  it('reports a verification page, and a page without works', async () => {
    const browser = signedInBrowser()
    for (const marker of ['captcha', 'verify-bar', 'secsdk-captcha', '验证码', '安全验证', 'middle_page_loading']) {
      browser.pages.set(CREATOR_URL, captured([], `<div class="${marker}"></div>`))
      expect(await checkCreator(browser, PAGE, OPTIONS, RESOLVE, signal())).toEqual({ status: 'verify-required' })
    }
    browser.pages.set(CREATOR_URL, captured([], '<div>这个人很懒</div>'))
    expect(await checkCreator(browser, PAGE, OPTIONS, RESOLVE, signal())).toEqual({ status: 'empty' })
    browser.pages.set(CREATOR_URL, captured([], `<div class="captcha"></div><a href="/video/${awemeId(1)}"></a>`))
    expect(await checkCreator(browser, PAGE, OPTIONS, RESOLVE, signal())).toEqual({ status: 'ids', ids: [awemeId(1)] })
  })

  it('passes a failed capture through', async () => {
    const browser = signedInBrowser()
    browser.pages.set(CREATOR_URL, new Error('the page did not load'))
    await expect(checkCreator(browser, PAGE, OPTIONS, RESOLVE, signal())).rejects.toThrow('the page did not load')
  })
})

describe('readWorkPage', () => {
  const WORK_OPTIONS = { detailPatterns: ['/aweme/v1/web/aweme/detail/'], timeoutMs: 1_000, maxBodyBytes: 65_536 }
  const url = `https://www.douyin.com/video/${awemeId(1)}`

  it('reads the work from the detail answer the page requested', async () => {
    const browser = signedInBrowser()
    browser.pages.set(url, captured(['oops', { aweme_detail: aweme(awemeId(2)) }, { aweme_detail: aweme(awemeId(1)) }]))
    const work = await readWorkPage(browser, awemeId(1), url, WORK_OPTIONS, RESOLVE, signal())
    expect(work).toMatchObject({ awemeId: awemeId(1), route: 'web' })
    expect(browser.captures).toEqual([{
      profile: DOUYIN_PROFILE, url, allowedHosts: DOUYIN_HOSTS, patterns: WORK_OPTIONS.detailPatterns, timeoutMs: 1_000, maxResponses: 2,
      maxBodyBytes: 65_536,
    }])
  })

  it('returns nothing when no answer holds the work', async () => {
    const browser = signedInBrowser()
    browser.pages.set(url, captured(['[]', { status_code: 8 }]))
    expect(await readWorkPage(browser, awemeId(1), url, WORK_OPTIONS, RESOLVE, signal())).toBeUndefined()
  })
})

describe('followShare', () => {
  const HOSTS = ['douyin.com', 'iesdouyin.com']

  function fetcher(answers: Record<string, { readonly status: number; readonly location?: string }>) {
    return vi.fn<typeof fetch>(async (input) => {
      const answer = answers[input instanceof Request ? input.url : input.toString()] ?? { status: 404 }
      return new Response('body', { status: answer.status, headers: answer.location === undefined ? {} : { location: answer.location } })
    })
  }

  it('follows redirects inside the hosts to a creator page', async () => {
    const fetch = fetcher({
      'https://v.douyin.com/abc/': { status: 302, location: 'https://www.iesdouyin.com/share/x' },
      'https://www.iesdouyin.com/share/x': { status: 301, location: `/share/user/${SEC_UID}?u=1` },
    })
    expect(await followShare('https://v.douyin.com/abc/', HOSTS, 5, fetch, signal())).toBe(`https://www.iesdouyin.com/share/user/${SEC_UID}?u=1`)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({ method: 'GET', redirect: 'manual' })
  })

  it('stops at a page that does not redirect, or redirects without a location', async () => {
    expect(await followShare('https://v.douyin.com/a/', HOSTS, 5, fetcher({ 'https://v.douyin.com/a/': { status: 200 } }), signal())).toBe('https://v.douyin.com/a/')
    expect(await followShare('https://v.douyin.com/b/', HOSTS, 5, fetcher({ 'https://v.douyin.com/b/': { status: 302 } }), signal())).toBe('https://v.douyin.com/b/')
    expect(await followShare('https://v.douyin.com/c/', HOSTS, 5, fetcher({ 'https://v.douyin.com/c/': { status: 404 } }), signal())).toBe('https://v.douyin.com/c/')
  })

  it('refuses links that leave the hosts, are not https, do not parse, or redirect too often', async () => {
    const fetch = fetcher({ 'https://v.douyin.com/a/': { status: 302, location: 'https://evil.example/' } })
    expect(await followShare('https://v.douyin.com/a/', HOSTS, 5, fetch, signal())).toBeUndefined()
    expect(await followShare('http://v.douyin.com/a/', HOSTS, 5, fetch, signal())).toBeUndefined()
    expect(await followShare('not a link', HOSTS, 5, fetch, signal())).toBeUndefined()
    const loop = fetcher({ 'https://v.douyin.com/a/': { status: 302, location: 'https://v.douyin.com/a/' } })
    expect(await followShare('https://v.douyin.com/a/', HOSTS, 2, loop, signal())).toBeUndefined()
    expect(loop).toHaveBeenCalledTimes(3)
  })
})
