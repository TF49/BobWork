/** Douyin share parsing, short-link expansion, the detail/feed race, and aweme item conversion. */
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import {
  DEFAULT_RESOLVE_CONFIG,
  MEDIA_TTL_MS,
  ResolveError,
  awemeIdOf,
  findShare,
  mediaExpiresAt,
  resolveWork,
  workFromAweme,
  type Fetch,
} from '../src/resolve.ts'

const ID = '7300000000000000001'
const OTHER = '7300000000000000002'
const NOW = Date.UTC(2026, 11, 10, 6, 0, 0)
const config = DEFAULT_RESOLVE_CONFIG
const DETAIL_URL = `https://api.amemv.com/aweme/v1/aweme/detail/?aweme_id=${ID}&aid=6383&device_platform=web&version_code=190500&version_name=19.5.0`
const FEED_URL_1 = `https://api5-normal-c-hl.amemv.com/aweme/v1/feed/?aweme_id=${ID}&aid=1128`
const FEED_URL_2 = `https://aweme.snssdk.com/aweme/v1/feed/?aweme_id=${ID}&aid=1128`

function fakeFetch(answer: (url: URL, init: RequestInit) => Response | Promise<Response>): Mock<Fetch> {
  return vi.fn<Fetch>(async (input, init) => answer(new URL(input), init))
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function redirect(location: string | null, status = 302, body: string | null = null): Response {
  return new Response(body, { status, headers: location === null ? {} : { location } })
}

function hang(): Promise<Response> {
  return new Promise<Response>(() => undefined)
}

// The ResolveError a promise rejects with.
async function failure(promise: Promise<unknown>): Promise<ResolveError> {
  const error = await promise.then(() => undefined, (caught: unknown) => caught)
  if (!(error instanceof ResolveError)) throw new Error(`expected a ResolveError, got ${String(error)}`)
  return error
}

const STOPPED = 'bob-douyin: the caller stopped the resolution'

function signalOf(fetch: Mock<Fetch>, call: number): AbortSignal {
  return fetch.mock.calls[call]![1].signal!
}

function isDetail(url: URL): boolean {
  return url.hostname === 'api.amemv.com'
}

/** An `aweme_detail` as the app endpoints return it: `playwm` play URLs and a watermarked download URL. */
function appAweme(id = ID): Record<string, unknown> {
  return {
    aweme_id: id,
    desc: '今天的晚霞 #日落 #城市',
    create_time: 1_700_000_000,
    author: {
      nickname: '小明',
      uid: '123456789',
      sec_uid: 'MS4wLjABAAAAsec',
      avatar_thumb: { url_list: ['https://p3.douyinpic.com/aweme/100x100/avatar.jpeg'] },
    },
    music: { title: '@小明创作的原声' },
    statistics: { digg_count: 12, comment_count: 0, share_count: 3, collect_count: 4, play_count: 0 },
    text_extra: [{ hashtag_name: '日落', type: 1 }, { hashtag_name: '城市' }, { user_id: '1' }],
    cha_list: [{ cha_name: '日落' }, { cha_name: '晚霞' }],
    images: null,
    video: {
      duration: 15_000,
      cover: { url_list: ['https://p3-sign.douyinpic.com/tos-cn-p-0015/cover.jpeg?x-expires=1700003600'] },
      play_addr: {
        url_list: [
          'https://aweme.snssdk.com/aweme/v1/playwm/?video_id=v0200fg&ratio=720p&line=0',
          'http://api.amemv.com/aweme/v1/playwm/?video_id=v0200fg&ratio=720p&line=1',
        ],
        width: 720,
        height: 1280,
        data_size: 1234,
      },
      download_addr: { url_list: ['https://aweme.snssdk.com/aweme/v1/playwm/?video_id=v0200fg&ratio=720p&line=0&watermark=1'] },
    },
  }
}

const APP_WORK = {
  awemeId: ID,
  kind: 'video',
  desc: '今天的晚霞 #日落 #城市',
  author: {
    nickname: '小明',
    secUid: 'MS4wLjABAAAAsec',
    uid: '123456789',
    avatar: 'https://p3.douyinpic.com/aweme/100x100/avatar.jpeg',
  },
  createTime: 1_700_000_000,
  durationMs: 15_000,
  cover: 'https://p3-sign.douyinpic.com/tos-cn-p-0015/cover.jpeg?x-expires=1700003600',
  stats: { digg: 12, comment: 0, share: 3, collect: 4, play: 0 },
  hashtags: ['日落', '城市', '晚霞'],
  video: {
    urls: [
      'https://aweme.snssdk.com/aweme/v1/play/?video_id=v0200fg&ratio=720p&line=0',
      'https://api.amemv.com/aweme/v1/play/?video_id=v0200fg&ratio=720p&line=1',
      'https://aweme.snssdk.com/aweme/v1/playwm/?video_id=v0200fg&ratio=720p&line=0',
      'https://api.amemv.com/aweme/v1/playwm/?video_id=v0200fg&ratio=720p&line=1',
      'https://aweme.snssdk.com/aweme/v1/play/?video_id=v0200fg&ratio=720p&line=0&watermark=1',
      'https://aweme.snssdk.com/aweme/v1/playwm/?video_id=v0200fg&ratio=720p&line=0&watermark=1',
    ],
    width: 720,
    height: 1280,
    bytes: 1234,
  },
  music: '@小明创作的原声',
  route: 'detail',
  resolvedAt: NOW,
}

/** An `aweme_list` item of the web `/aweme/v1/web/aweme/post/` answer. */
const WEB_POST_ITEM = {
  aweme_id: ID,
  aweme_type: 0,
  desc: '城市夜景',
  create_time: 1_700_000_100,
  images: null,
  author: {
    nickname: 'Night',
    uid: '42',
    sec_uid: 'MS4wLjABAAAAweb',
    avatar_thumb: { url_list: ['https://cdn.example.com/a.jpeg'] },
    avatar_larger: { url_list: ['https://p3-pc.douyinpic.com/large.jpeg'] },
  },
  statistics: { digg_count: 1, comment_count: 2, share_count: 3, collect_count: 4, play_count: -1 },
  text_extra: [{ hashtag_name: '' }, { hashtag_name: '夜景' }],
  cha_list: 'not a list',
  video: {
    duration: 30_000,
    width: 1080,
    height: 1920,
    cover: { url_list: ['https://cdn.example.com/c.jpeg'] },
    origin_cover: { url_list: ['https://p9-pc-sign.douyinpic.com/origin.jpeg'] },
    play_addr: {
      url_list: ['https://v3-web.douyinvod.com/play.mp4', 'https://www.douyin.com/aweme/v1/play/?video_id=v0200'],
      data_size: 3_000_000,
    },
    play_addr_h264: { url_list: ['https://v3-web.douyinvod.com/h264.mp4'], width: 1080, height: 1920 },
    play_addr_265: { url_list: ['https://v3-web.douyinvod.com/h265.mp4'] },
    bit_rate: [
      {
        gear_name: 'normal_1080_0',
        bit_rate: 2_000_000,
        is_h265: 1,
        play_addr: { url_list: ['https://v3-web.douyinvod.com/1080-h265.mp4'], width: 1080, height: 1920, data_size: 9_000_000 },
      },
      {
        gear_name: 'normal_720_0',
        bit_rate: 1_000_000,
        is_h265: 0,
        play_addr: { url_list: ['https://v3-web.douyinvod.com/720-h264.mp4'], width: 720, height: 1280, data_size: 4_000_000 },
      },
      {
        gear_name: 'adapt_540_0',
        bit_rate: 1_500_000,
        is_bytevc1: 0,
        play_addr: { url_list: ['https://v3-web.douyinvod.com/540-h264.mp4'], width: 540, height: 960, data_size: 2_000_000 },
      },
      { gear_name: 'unlabelled', play_addr: { url_list: ['https://v3-web.douyinvod.com/unlabelled.mp4'] } },
    ],
  },
}

function feedAnswer(...list: unknown[]): Response {
  return json({ status_code: 0, aweme_list: list })
}

function detailAnswer(aweme: unknown): Response {
  return json({ status_code: 0, aweme_detail: aweme })
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  vi.setSystemTime(NOW)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('default configuration', () => {
  it('carries the endpoints, timings and allowlists of the documented race', () => {
    expect(config).toMatchObject({
      detailUrl: 'https://api.amemv.com/aweme/v1/aweme/detail/',
      feedUrls: ['https://api5-normal-c-hl.amemv.com/aweme/v1/feed/', 'https://aweme.snssdk.com/aweme/v1/feed/'],
      detailTimeoutMs: 6000,
      feedTimeoutMs: 4000,
      feedDelayMs: 750,
      budgetMs: 20_000,
      shareHosts: ['douyin.com', 'iesdouyin.com'],
      maxRedirects: 6,
    })
    expect(config.mediaHosts).toEqual(expect.arrayContaining(['douyinvod.com', 'zjcdn.com', 'douyinpic.com', 'snssdk.com']))
    expect(config.mobileUserAgent).toContain('Mobile')
    expect(config.appUserAgent).toContain('com.ss.android.ugc.aweme')
  })
})

describe('findShare', () => {
  it('finds the short link in Chinese share text', () => {
    const text = '7.48 复制打开抖音，看看【小明的作品】今天的晚霞 # 日落  https://v.douyin.com/iRNBho6u/ q@E.uF 12/30 dbn:/ '
    expect(findShare(text)).toEqual({ url: 'https://v.douyin.com/iRNBho6u/' })
  })

  it('upgrades http, drops the fragment and trailing punctuation, and keeps the query', () => {
    expect(findShare(`看(http://www.douyin.com/video/${ID}?previous_page=app#comments).`)).toEqual({
      url: `https://www.douyin.com/video/${ID}?previous_page=app`,
    })
  })

  it('accepts a link without scheme directly after Chinese text', () => {
    expect(findShare(`链接www.iesdouyin.com/share/note/${ID}/`)).toEqual({ url: `https://www.iesdouyin.com/share/note/${ID}/` })
  })

  it('skips links on other hosts and falls back to a bare 19-digit id outside links', () => {
    expect(findShare(`见 https://example.com/1234567890123456789 和作品 ${ID}`)).toEqual({ awemeId: ID })
  })

  it('refuses links with a port and finds nothing else', () => {
    expect(findShare(`https://www.douyin.com:8443/video/${ID}`)).toBeUndefined()
  })

  it('ignores numbers that are not 19 digits', () => {
    expect(findShare('电话 13800138000，订单 73000000000000000012')).toBeUndefined()
  })
})

describe('awemeIdOf', () => {
  const noFetch = fakeFetch(() => {
    throw new Error('unexpected request')
  })

  it.each([
    ['a work link', `https://www.douyin.com/video/${ID}`],
    ['a note link', `https://www.douyin.com/note/${ID}`],
    ['an iesdouyin share page', `https://www.iesdouyin.com/share/video/${ID}/?region=CN`],
    ['a slides link', `https://www.iesdouyin.com/share/slides/${ID}`],
    ['a modal_id link', `https://www.douyin.com/discover?modal_id=${ID}`],
    ['a vid link after an invalid modal_id', `https://www.douyin.com/user/MS4wLjAB?modal_id=abc&vid=${ID}`],
    ['share text with a work link', `看看这个视频 https://www.douyin.com/video/${ID} 很好看`],
    ['a bare id', ID],
  ])('takes the id from %s without a request', async (_label, share) => {
    await expect(awemeIdOf(share, config, noFetch)).resolves.toBe(ID)
    expect(noFetch).not.toHaveBeenCalled()
  })

  it.each([
    ['text without a link or id', '复制打开抖音，看看'],
    ['an official link without a work', 'https://www.douyin.com/user/MS4wLjABAAAA'],
    ['a look-alike host', 'https://www.douyin.com.example.net/share/abc'],
  ])('reports no-id for %s', async (_label, share) => {
    await expect(awemeIdOf(share, config, noFetch)).rejects.toMatchObject({ name: 'ResolveError', code: 'no-id', attempts: [] })
    expect(noFetch).not.toHaveBeenCalled()
  })

  it('follows a short link manually with the mobile user agent', async () => {
    const fetch = fakeFetch(() => redirect(`https://www.iesdouyin.com/share/video/${ID}/?region=CN&mid=1`, 302, 'moved'))
    await expect(awemeIdOf('https://v.douyin.com/iRNBho6u/', config, fetch)).resolves.toBe(ID)
    expect(fetch).toHaveBeenCalledTimes(1)
    const [url, init] = fetch.mock.calls[0]!
    expect(url).toBe('https://v.douyin.com/iRNBho6u/')
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', credentials: 'omit', headers: { 'User-Agent': config.mobileUserAgent } })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('follows relative and cross-host redirects inside official hosts', async () => {
    const fetch = fakeFetch((url) => {
      if (url.hostname === 'v.douyin.com' && url.pathname === '/abc/') return redirect('/hop/', 301)
      if (url.hostname === 'v.douyin.com') return redirect('https://www.iesdouyin.com/share/landing#top', 307)
      return redirect(`https://www.douyin.com/video/${ID}`, 308)
    })
    await expect(awemeIdOf('https://v.douyin.com/abc/', config, fetch)).resolves.toBe(ID)
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://v.douyin.com/abc/',
      'https://v.douyin.com/hop/',
      'https://www.iesdouyin.com/share/landing',
    ])
  })

  it('accepts the work on the last allowed redirect and refuses one more', async () => {
    const chain = (lastHop: number): Mock<Fetch> => fakeFetch((url) => {
      const hop = Number(/\d+/.exec(url.pathname)?.[0] ?? '0')
      return redirect(hop === lastHop ? `https://www.douyin.com/video/${ID}` : `/hop${hop + 1}/`)
    })
    const allowed = chain(5)
    await expect(awemeIdOf('https://v.douyin.com/start/', config, allowed)).resolves.toBe(ID)
    expect(allowed).toHaveBeenCalledTimes(6)
    const refused = chain(6)
    await expect(awemeIdOf('https://v.douyin.com/start/', config, refused)).rejects.toMatchObject({ code: 'redirect' })
    expect(refused).toHaveBeenCalledTimes(6)
  })

  it('refuses a redirect loop', async () => {
    const fetch = fakeFetch(url => redirect(url.pathname === '/a/' ? '/b/' : '/a/'))
    const error = await failure(awemeIdOf('https://v.douyin.com/a/', config, fetch))
    expect(error.code).toBe('redirect')
    expect(error.message).toContain('loop')
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['another site', `https://example.com/video/${ID}`],
    ['another scheme', `ftp://www.douyin.com/video/${ID}`],
    ['a port', `https://www.douyin.com:444/video/${ID}`],
    ['an unparsable location', 'https://['],
    ['no location', null],
  ])('refuses a redirect to %s', async (_label, location) => {
    const fetch = fakeFetch(() => redirect(location))
    await expect(awemeIdOf('https://v.douyin.com/x/', config, fetch)).rejects.toMatchObject({ code: 'redirect' })
  })

  it('refuses a short link that leads to a creator', async () => {
    const fetch = fakeFetch(() => redirect('https://www.iesdouyin.com/share/user/MS4wLjABAAAA?sec_uid=MS4wLjABAAAA'))
    await expect(awemeIdOf('https://v.douyin.com/u/', config, fetch)).rejects.toMatchObject({ code: 'no-id' })
  })

  it('reads the one official work link of a page, including JSON-escaped links', async () => {
    const page = [
      '<html><head><link rel="stylesheet" href="https://lf-cdn.douyinstatic.com/a.css">',
      '<a href="https://www.douyin.com/">home</a>',
      `<script>{"share_url":"https:\\u002F\\u002Fwww.iesdouyin.com\\u002Fshare\\u002Fvideo\\u002F${ID}\\u002F?region=CN&amp;mid=1"}`,
      `{"url":"https:\\/\\/www.douyin.com\\/video\\/${ID}"}</script>`,
    ].join('\n')
    const fetch = fakeFetch(() => new Response(page, { status: 200 }))
    await expect(awemeIdOf('https://v.douyin.com/page/', config, fetch)).resolves.toBe(ID)
  })

  it('reads at most 512 KiB of a page', async () => {
    const page = `<link rel="canonical" href="https://www.douyin.com/video/${ID}">${'x'.repeat(600 * 1024)}https://www.douyin.com/video/${OTHER}`
    const fetch = fakeFetch(() => new Response(page, { status: 200 }))
    await expect(awemeIdOf('https://v.douyin.com/big/', config, fetch)).resolves.toBe(ID)
  })

  it.each([
    ['two works', `https://www.douyin.com/video/${ID} https://www.douyin.com/video/${OTHER}`],
    ['no work', '<html>请稍后再试</html>'],
    ['no body', null],
  ])('reports no-id for a page with %s', async (_label, page) => {
    const fetch = fakeFetch(() => new Response(page, { status: 200 }))
    await expect(awemeIdOf('https://v.douyin.com/p/', config, fetch)).rejects.toMatchObject({ code: 'no-id' })
  })

  it.each([
    ['with a body', 'not found'],
    ['without a body', null],
  ])('reports an error status %s as unavailable', async (_label, body) => {
    const fetch = fakeFetch(() => new Response(body, { status: 404 }))
    const error = await failure(awemeIdOf('https://v.douyin.com/gone/', config, fetch))
    expect(error.code).toBe('unavailable')
    expect(error.message).toContain('HTTP 404')
  })

  it('reports a network failure as unavailable', async () => {
    const fetch = fakeFetch(() => {
      throw new TypeError('fetch failed')
    })
    const error = await failure(awemeIdOf('https://v.douyin.com/x/', config, fetch))
    expect(error.code).toBe('unavailable')
    expect(error.message).toContain('fetch failed')
  })

  it('gives up after detailTimeoutMs and aborts the request', async () => {
    const fetch = fakeFetch(hang)
    const id = awemeIdOf('https://v.douyin.com/slow/', config, fetch)
    const settled = expect(id).rejects.toMatchObject({ code: 'timeout' })
    await vi.advanceTimersByTimeAsync(5999)
    expect(signalOf(fetch, 0).aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await settled
    expect(signalOf(fetch, 0).aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('rejects with the caller reason when the caller aborts', async () => {
    const caller = new AbortController()
    const fetch = fakeFetch(hang)
    const reason = new Error('stopped by user')
    const id = awemeIdOf('https://v.douyin.com/slow/', config, fetch, caller.signal)
    await vi.advanceTimersByTimeAsync(10)
    caller.abort(reason)
    await expect(id).rejects.toBe(reason)
    expect(signalOf(fetch, 0).aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('rejects at once for an aborted signal, wrapping a reason that is not an Error', async () => {
    const id = awemeIdOf(ID, config, noFetch, AbortSignal.abort('gone'))
    await expect(id).rejects.toMatchObject({ message: STOPPED, cause: 'gone' })
  })
})

describe('resolveWork', () => {
  it('rejects a malformed id', async () => {
    const fetch = fakeFetch(hang)
    await expect(resolveWork('7300abc', config, fetch)).rejects.toMatchObject({ code: 'no-id' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('rejects at once for an aborted signal', async () => {
    const reason = new Error('closed')
    const fetch = fakeFetch(hang)
    await expect(resolveWork(ID, config, fetch, AbortSignal.abort(reason))).rejects.toBe(reason)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('returns the detail answer and never starts feed', async () => {
    const fetch = fakeFetch(() => detailAnswer(appAweme()))
    await expect(resolveWork(ID, config, fetch)).resolves.toStrictEqual(APP_WORK)
    expect(fetch).toHaveBeenCalledTimes(1)
    const [url, init] = fetch.mock.calls[0]!
    expect(url).toBe(DETAIL_URL)
    expect(init).toMatchObject({
      method: 'GET',
      redirect: 'follow',
      credentials: 'omit',
      headers: { 'User-Agent': config.mobileUserAgent, Accept: 'application/json' },
    })
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(1000)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('starts feed at once when detail fails', async () => {
    const fetch = fakeFetch(url => isDetail(url) ? json({ status_code: 0 }, 500) : feedAnswer(appAweme(OTHER), appAweme()))
    await expect(resolveWork(ID, config, fetch)).resolves.toMatchObject({ awemeId: ID, route: 'feed' })
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([DETAIL_URL, FEED_URL_1])
    expect(fetch.mock.calls[1]![1]).toMatchObject({ headers: { 'User-Agent': config.appUserAgent } })
  })

  it('starts feed after feedDelayMs while detail is pending, and aborts detail when feed wins', async () => {
    const fetch = fakeFetch(url => isDetail(url) ? hang() : feedAnswer(appAweme()))
    const work = resolveWork(ID, config, fetch)
    await vi.advanceTimersByTimeAsync(749)
    expect(fetch).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    await expect(work).resolves.toMatchObject({ route: 'feed', resolvedAt: NOW + 750 })
    expect(signalOf(fetch, 0).aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('tries the feed endpoints one after another', async () => {
    const fetch = fakeFetch((url) => {
      if (isDetail(url)) return new Response(null, { status: 503 })
      return url.hostname === 'aweme.snssdk.com' ? feedAnswer(appAweme()) : new Response('<html>', { status: 200 })
    })
    await expect(resolveWork(ID, config, fetch)).resolves.toMatchObject({ route: 'feed' })
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([DETAIL_URL, FEED_URL_1, FEED_URL_2])
  })

  const offHostAweme = {
    aweme_id: ID,
    video: {
      play_addr: {
        url_list: [
          'https://cdn.example.com/v.mp4',
          'https://douyinvod.com.example.net/v.mp4',
          'ftp://v3.douyinvod.com/v.mp4',
          'https://v3.douyinvod.com:8443/v.mp4',
          'https://user@v3.douyinvod.com/v.mp4',
          'https://:secret@v3.douyinvod.com/v.mp4',
          'not a url',
        ],
      },
    },
  }

  it.each([
    ['a string status_code', json({ status_code: '0', aweme_detail: appAweme() }), 'status_code "0"'],
    ['a nonzero status_code', json({ status_code: 8, aweme_detail: appAweme() }), 'status_code 8'],
    ['a fractional status_code', json({ status_code: 0.5, aweme_detail: appAweme() }), 'status_code 0.5'],
    ['no status_code', json({ aweme_detail: appAweme() }), 'status_code missing'],
    ['a body that is not JSON', new Response('<html>verify</html>', { status: 200 }), 'invalid JSON'],
    ['another work', detailAnswer(appAweme(OTHER)), 'aweme_id mismatch'],
    ['a numeric aweme_id', detailAnswer({ ...appAweme(), aweme_id: Number(ID) }), 'aweme_id mismatch'],
    ['no work', detailAnswer(null), 'no work in the answer'],
    ['no media', detailAnswer({ aweme_id: ID, video: { play_addr: { url_list: [] } } }), 'no media'],
    ['media on hosts off the allowlist', detailAnswer(offHostAweme), 'media host not allowed'],
  ])('rejects a detail answer with %s', async (_label, answer, reason) => {
    const fetch = fakeFetch(url => isDetail(url) ? answer : new Response('gone', { status: 404 }))
    const error = await failure(resolveWork(ID, config, fetch))
    expect(error.message).toContain(`detail: ${reason}`)
    expect(error).toMatchObject({
      code: 'rejected',
      attempts: [
        { route: 'detail', reason },
        { route: 'feed:api5-normal-c-hl.amemv.com', reason: 'HTTP 404' },
        { route: 'feed:aweme.snssdk.com', reason: 'HTTP 404' },
      ],
    })
  })

  it('rejects a feed answer that lacks the work', async () => {
    const fetch = fakeFetch((url) => {
      if (isDetail(url)) return json({}, 403)
      return url.hostname === 'aweme.snssdk.com' ? json({ status_code: 0, aweme_list: 'none' }) : feedAnswer(appAweme(OTHER))
    })
    await expect(resolveWork(ID, config, fetch)).rejects.toMatchObject({
      code: 'rejected',
      attempts: [
        { route: 'detail', reason: 'HTTP 403' },
        { route: 'feed:api5-normal-c-hl.amemv.com', reason: 'aweme_id mismatch' },
        { route: 'feed:aweme.snssdk.com', reason: 'aweme_id mismatch' },
      ],
    })
  })

  it('reports network failures as unavailable', async () => {
    const fetch = fakeFetch((url) => {
      if (isDetail(url)) throw new TypeError('fetch failed')
      throw 'offline'
    })
    await expect(resolveWork(ID, config, fetch)).rejects.toMatchObject({
      code: 'unavailable',
      attempts: [
        { route: 'detail', reason: 'request failed: fetch failed' },
        { route: 'feed:api5-normal-c-hl.amemv.com', reason: 'request failed: offline' },
        { route: 'feed:aweme.snssdk.com', reason: 'request failed: offline' },
      ],
    })
  })

  it('fails when detail fails and no feed endpoint is configured', async () => {
    const fetch = fakeFetch(() => new Response(null, { status: 500 }))
    await expect(resolveWork(ID, { ...config, feedUrls: [] }, fetch)).rejects.toMatchObject({
      code: 'unavailable',
      attempts: [{ route: 'detail', reason: 'HTTP 500' }],
    })
  })

  it('limits each request, including a body that never ends', async () => {
    const fetch = fakeFetch(url => isDetail(url) ? new Response(new ReadableStream(), { status: 200 }) : hang())
    const work = resolveWork(ID, config, fetch)
    const settled = expect(work).rejects.toMatchObject({
      code: 'unavailable',
      attempts: [
        { route: 'feed:api5-normal-c-hl.amemv.com', reason: 'no answer within 4000 ms' },
        { route: 'detail', reason: 'no answer within 6000 ms' },
        { route: 'feed:aweme.snssdk.com', reason: 'no answer within 4000 ms' },
      ],
    })
    await vi.advanceTimersByTimeAsync(4750)
    expect(fetch).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(4000)
    await settled
    expect(vi.getTimerCount()).toBe(0)
  })

  it('gives up after budgetMs and aborts the pending requests', async () => {
    const fetch = fakeFetch(url => isDetail(url) ? new Response(null, { status: 500 }) : hang())
    const work = resolveWork(ID, { ...config, budgetMs: 3000 }, fetch)
    const settled = expect(work).rejects.toMatchObject({ code: 'timeout', attempts: [{ route: 'detail', reason: 'HTTP 500' }] })
    await vi.advanceTimersByTimeAsync(3000)
    await settled
    expect(signalOf(fetch, 1).aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('rejects with the caller reason and aborts every request when the caller aborts', async () => {
    const caller = new AbortController()
    const fetch = fakeFetch(hang)
    const work = resolveWork(ID, config, fetch, caller.signal)
    const settled = expect(work).rejects.toMatchObject({ message: STOPPED, cause: 'user' })
    await vi.advanceTimersByTimeAsync(1000)
    caller.abort('user')
    await settled
    expect([signalOf(fetch, 0).aborted, signalOf(fetch, 1).aborted]).toEqual([true, true])
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('workFromAweme', () => {
  const allowlist = { mediaHosts: config.mediaHosts }

  it('reads a web post item: H.264 by bit rate first, then other codecs, only allowlisted hosts', () => {
    expect(workFromAweme(WEB_POST_ITEM, ID, 'web', allowlist, 5)).toStrictEqual({
      awemeId: ID,
      kind: 'video',
      desc: '城市夜景',
      author: { nickname: 'Night', secUid: 'MS4wLjABAAAAweb', uid: '42', avatar: 'https://p3-pc.douyinpic.com/large.jpeg' },
      createTime: 1_700_000_100,
      durationMs: 30_000,
      cover: 'https://p9-pc-sign.douyinpic.com/origin.jpeg',
      stats: { digg: 1, comment: 2, share: 3, collect: 4 },
      hashtags: ['夜景'],
      video: {
        urls: [
          'https://v3-web.douyinvod.com/540-h264.mp4',
          'https://v3-web.douyinvod.com/720-h264.mp4',
          'https://v3-web.douyinvod.com/h264.mp4',
          'https://v3-web.douyinvod.com/unlabelled.mp4',
          'https://v3-web.douyinvod.com/play.mp4',
          'https://v3-web.douyinvod.com/1080-h265.mp4',
          'https://v3-web.douyinvod.com/h265.mp4',
        ],
        width: 540,
        height: 960,
        bytes: 2_000_000,
      },
      route: 'web',
      resolvedAt: 5,
    })
  })

  it('reads a sparse web detail item and takes the size from the video when the rendition lacks it', () => {
    const item = { aweme_id: ID, duration: 9000, video: { duration: 0, is_bytevc1: 1, width: 720, play_addr: { url_list: ['https://v5-dy-o.zjcdn.com/x.mp4'] } } }
    expect(workFromAweme(item, ID, 'web', allowlist)).toStrictEqual({
      awemeId: ID,
      kind: 'video',
      desc: '',
      author: { nickname: '' },
      durationMs: 9000,
      stats: {},
      hashtags: [],
      video: { urls: ['https://v5-dy-o.zjcdn.com/x.mp4'], width: 720 },
      route: 'web',
      resolvedAt: NOW,
    })
  })

  it('reads an image post: one allowlisted URL per image, watermark-free lists first', () => {
    const item = {
      aweme_id: ID,
      aweme_type: 68,
      desc: '三张图',
      images: [
        {
          url_list: ['https://p3-pc-sign.douyinpic.com/img1.webp', 'https://p3-pc-sign.douyinpic.com/img1.jpeg'],
          download_url_list: ['https://p3-pc-sign.douyinpic.com/img1-wm.jpeg'],
        },
        { url_list: ['https://cdn.example.com/img2.jpeg'], download_url_list: ['https://p9-pc-sign.douyinpic.com/img2-wm.jpeg'] },
        { url_list: [] },
      ],
      video: { play_addr: { url_list: ['https://sf3-cdn-tos.douyinstatic.com/obj/ies-music/1.mp3'] } },
      music: { title: '背景音乐' },
    }
    expect(workFromAweme(item, ID, 'web', allowlist, 1)).toStrictEqual({
      awemeId: ID,
      kind: 'images',
      desc: '三张图',
      author: { nickname: '' },
      cover: 'https://p3-pc-sign.douyinpic.com/img1.webp',
      stats: {},
      hashtags: [],
      images: ['https://p3-pc-sign.douyinpic.com/img1.webp', 'https://p9-pc-sign.douyinpic.com/img2-wm.jpeg'],
      music: '背景音乐',
      route: 'web',
      resolvedAt: 1,
    })
  })

  it('reads image_post_info images and keeps the video cover', () => {
    const item = {
      aweme_id: ID,
      images: [],
      image_post_info: { images: [{ display_image: { url_list: ['https://p26-sign.douyinpic.com/d1.jpeg'] } }] },
      video: { cover: { url_list: ['https://p26-sign.douyinpic.com/cover.jpeg'] } },
    }
    expect(workFromAweme(item, ID, 'feed', allowlist, 1)).toMatchObject({
      kind: 'images',
      images: ['https://p26-sign.douyinpic.com/d1.jpeg'],
      cover: 'https://p26-sign.douyinpic.com/cover.jpeg',
    })
  })

  it.each([
    ['null', null],
    ['a string', 'aweme'],
    ['another work', { ...WEB_POST_ITEM, aweme_id: OTHER }],
    ['images only on other hosts', { aweme_id: ID, images: [{ url_list: ['https://cdn.example.com/1.jpeg'] }] }],
    ['images without URLs', { aweme_id: ID, images: [{ url_list: [] }] }],
    ['no video', { aweme_id: ID }],
    ['an item whose fields throw', Object.defineProperty({}, 'aweme_id', { enumerable: true, get: () => { throw new Error('getter') } })],
  ])('returns undefined for %s', (_label, item) => {
    expect(workFromAweme(item, ID, 'web', allowlist, 1)).toBeUndefined()
  })
})

describe('mediaExpiresAt', () => {
  it('expires media MEDIA_TTL_MS after resolution unless the URL declares an earlier x-expires', () => {
    const resolvedAt = 1_700_000_000_000
    expect(mediaExpiresAt('https://v3-web.douyinvod.com/a.mp4', resolvedAt)).toBe(resolvedAt + MEDIA_TTL_MS)
    expect(mediaExpiresAt('https://p3.douyinpic.com/a.jpeg?x-expires=1700000100', resolvedAt)).toBe(1_700_000_100_000)
    expect(mediaExpiresAt('https://p3.douyinpic.com/a.jpeg?x-expires=1800000000', resolvedAt)).toBe(resolvedAt + MEDIA_TTL_MS)
    expect(mediaExpiresAt('https://p3.douyinpic.com/a.jpeg?x-expires=soon', resolvedAt)).toBe(resolvedAt + MEDIA_TTL_MS)
    expect(mediaExpiresAt('https://p3.douyinpic.com/a.jpeg?x-expires=0', resolvedAt)).toBe(resolvedAt + MEDIA_TTL_MS)
    expect(mediaExpiresAt('not a url', resolvedAt)).toBe(resolvedAt + MEDIA_TTL_MS)
  })
})

describe('ResolveError', () => {
  it('carries its code and attempts', () => {
    const error = new ResolveError('timeout', 'late', [{ route: 'detail', reason: 'slow' }])
    expect(error).toBeInstanceOf(Error)
    expect(error).toMatchObject({ name: 'ResolveError', code: 'timeout', message: 'late', attempts: [{ route: 'detail', reason: 'slow' }] })
  })
})
