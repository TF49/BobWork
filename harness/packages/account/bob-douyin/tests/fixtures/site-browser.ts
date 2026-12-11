/** A stand-in for Bob Work desktop's site browser: cookies the test sets, and pages and captures it scripts. */
import type {
  SiteBrowser, SiteCapture, SiteCaptureRequest, SiteClearRequest, SiteCookie, SiteCookiesRequest, SiteLoadRequest, SitePage,
  SitePageTarget, SiteWindowClosed,
} from '@deepseek-ai/dsh-site-browser'

/** What a capture of one page answers: the page, or a failure. */
export type CaptureAnswer = SiteCapture | Error | ((request: SiteCaptureRequest, signal?: AbortSignal) => Promise<SiteCapture>)

/**
 * A Douyin session cookie.
 * @param seconds - how long from now it expires; null for a cookie without expiry.
 * @param name - the cookie's name.
 * @returns the cookie's metadata.
 */
export function sessionCookie(seconds: number | null = 86_400, name = 'sessionid'): SiteCookie {
  return {
    name, domain: '.douyin.com', httpOnly: true, secure: true,
    ...seconds === null ? {} : { expirationDate: Date.now() / 1000 + seconds },
  }
}

/**
 * A captured page.
 * @param bodies - the bodies of the recorded responses.
 * @param html - the rendered document.
 * @returns the capture.
 */
export function captured(bodies: readonly (string | object)[], html = '<html></html>'): SiteCapture {
  return {
    url: 'https://www.douyin.com/', html,
    responses: bodies.map(body => ({
      url: 'https://www.douyin.com/aweme/v1/web/aweme/post/?x=1', status: 200, mimeType: 'application/json', truncated: false,
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })),
  }
}

/** The site browser the tests drive. */
export class FakeSiteBrowser implements SiteBrowser {
  cookieList: SiteCookie[] = []
  /** Answers by page address; `*` answers any other page. Each answer is used again until replaced. */
  readonly pages = new Map<string, CaptureAnswer>()
  readonly captures: SiteCaptureRequest[] = []
  readonly cookieRequests: SiteCookiesRequest[] = []
  readonly shown: SitePageTarget[] = []
  readonly cleared: SiteClearRequest[] = []
  /** Runs while `show` waits, as if the user signed in in the window. */
  onShow: (() => void) | undefined

  async load(request: SiteLoadRequest): Promise<SitePage> {
    return { url: request.url, html: '' }
  }

  async capture(request: SiteCaptureRequest, signal?: AbortSignal): Promise<SiteCapture> {
    this.captures.push(request)
    const answer = this.pages.get(request.url) ?? this.pages.get('*') ?? captured([])
    if (answer instanceof Error) throw answer
    return typeof answer === 'function' ? await answer(request, signal) : answer
  }

  async cookies(request: SiteCookiesRequest): Promise<SiteCookie[]> {
    this.cookieRequests.push(request)
    return this.cookieList
  }

  async show(request: SitePageTarget): Promise<SiteWindowClosed> {
    this.shown.push(request)
    this.onShow?.()
    return { closed: true }
  }

  async clear(request: SiteClearRequest): Promise<void> {
    this.cleared.push(request)
    this.cookieList = []
  }
}
