/**
 * The `ctx.siteBrowser` Service Definition, with no runtime exports; importing the package also declares
 * `ctx.siteBrowser`.
 * @module @deepseek-ai/dsh-site-browser
 */

import type {} from '@deepseek-ai/cordis'
import type { SiteBrowser } from './types.ts'

export type {
  SiteBrowser,
  SiteCapture,
  SiteCaptureRequest,
  SiteCapturedResponse,
  SiteClearRequest,
  SiteCookie,
  SiteCookiesRequest,
  SiteLoadRequest,
  SitePage,
  SitePageTarget,
  SiteWindowClosed,
} from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Bob Work desktop's site browser; only the Desktop Host provides it, so inject it as optional elsewhere. */
    siteBrowser: SiteBrowser
  }
}
