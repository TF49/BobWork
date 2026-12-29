/**
 * HTTP requests to the Bob API site, with an explicit cookie jar per login context. Nothing here logs a header,
 * a cookie, or a body.
 *
 * @module dsh-bob-account/http
 */
import { constants, createPublicKey, publicEncrypt } from 'node:crypto'

/**
 * Cookie proving a solved slider puzzle; one use. The site's stricter policy appends the action, as in
 * `new_api_slide_captcha_login`.
 */
export const CAPTCHA_COOKIE = 'new_api_slide_captcha'
/** Cookie that renews the login session; rotated by every refresh. */
export const REFRESH_COOKIE = 'new_api_refresh'

/** Names this application on every request to the site and its model API. */
export const SOURCE_HEADERS: Readonly<Record<string, string>> = { 'x-request-source': 'bob-work' }

/**
 * The headers that name a model request's conversation, spelled as the Codex client spells them.
 * @param id - the conversation's id.
 * @returns the headers.
 */
export function conversationHeaders(id: string): Record<string, string> {
  return { 'session-id': id, 'thread-id': id }
}

/** One stored cookie. */
export interface StoredCookie {
  readonly value: string
  /** Request paths at or below this path carry the cookie. */
  readonly path: string
  /** Expiry in Unix milliseconds; absent for a session cookie. */
  readonly expiresAt?: number | undefined
}

/**
 * Cookies of one login context. Each sign-in attempt and each stored session owns its own jar, so a late response
 * of one account can never change the cookies of another.
 */
export class CookieJar {
  private readonly cookies = new Map<string, StoredCookie>()

  /**
   * Record the `Set-Cookie` lines of one response; a line that clears a cookie removes it.
   * @param lines - raw `Set-Cookie` header values.
   * @param now - current time in Unix milliseconds.
   */
  store(lines: readonly string[], now: number = Date.now()): void {
    for (const line of lines) {
      const [pair = '', ...attributes] = line.split(';')
      const separator = pair.indexOf('=')
      if (separator <= 0) continue
      const name = pair.slice(0, separator).trim()
      const value = pair.slice(separator + 1).trim()
      let path = '/'
      let expiresAt: number | undefined
      let maxAge: number | undefined
      for (const attribute of attributes) {
        const index = attribute.indexOf('=')
        const key = (index < 0 ? attribute : attribute.slice(0, index)).trim().toLowerCase()
        const text = index < 0 ? '' : attribute.slice(index + 1).trim()
        if (key === 'path' && text.startsWith('/')) path = text
        else if (key === 'max-age' && /^-?\d+$/u.test(text)) maxAge = Number(text)
        else if (key === 'expires') {
          const parsed = Date.parse(text)
          if (!Number.isNaN(parsed)) expiresAt = parsed
        }
      }
      // Max-Age wins over Expires, as in RFC 6265.
      if (maxAge !== undefined) expiresAt = now + maxAge * 1000
      if (value === '' || (expiresAt !== undefined && expiresAt <= now)) this.cookies.delete(name)
      else this.cookies.set(name, { value, path, ...expiresAt === undefined ? {} : { expiresAt } })
    }
  }

  /**
   * Put one cookie in the jar, as when a stored session is restored.
   * @param name - cookie name.
   * @param cookie - value, path and expiry.
   */
  set(name: string, cookie: StoredCookie): void {
    this.cookies.set(name, cookie)
  }

  /**
   * Read one unexpired cookie.
   * @param name - cookie name.
   * @param now - current time in Unix milliseconds.
   * @returns the cookie, or undefined when absent or expired.
   */
  get(name: string, now: number = Date.now()): StoredCookie | undefined {
    const cookie = this.cookies.get(name)
    if (cookie === undefined) return undefined
    if (cookie.expiresAt !== undefined && cookie.expiresAt <= now) {
      this.cookies.delete(name)
      return undefined
    }
    return cookie
  }

  /**
   * Remove one cookie.
   * @param name - cookie name.
   */
  delete(name: string): void {
    this.cookies.delete(name)
  }

  /**
   * The `Cookie` header for one request path.
   * @param pathname - request path.
   * @param now - current time in Unix milliseconds.
   * @returns the header value, or undefined when no cookie applies.
   */
  header(pathname: string, now: number = Date.now()): string | undefined {
    const pairs: string[] = []
    for (const name of [...this.cookies.keys()]) {
      const cookie = this.get(name, now)
      if (cookie === undefined) continue
      const scope = cookie.path.endsWith('/') ? cookie.path : `${cookie.path}/`
      if (pathname === cookie.path || pathname.startsWith(scope)) pairs.push(`${name}=${cookie.value}`)
    }
    return pairs.length === 0 ? undefined : pairs.join('; ')
  }
}

/** One answered request. */
export interface BobResponse {
  /** HTTP status. */
  readonly status: number
  /** Parsed JSON body, or undefined when the body was empty or not JSON. */
  readonly body: unknown
  /** Each JSON line of a newline-delimited JSON body (`application/x-ndjson`), in order; lines that are not JSON are left out. */
  readonly lines?: readonly unknown[]
  /** `Retry-After` in seconds, when the site sent a usable one. */
  readonly retryAfterSeconds?: number
  /** The body's bytes, for a request that set {@link BobRequestOptions.maxBytes} and got at most that many. */
  readonly bytes?: Uint8Array
  /** Set when a request with {@link BobRequestOptions.maxBytes} got a longer body; the rest was not read. */
  readonly tooLarge?: true
}

/**
 * A request that got no usable answer. `sent` is false only when the connection was never made, so the site cannot
 * have acted on the request; otherwise the outcome on the site is unknown.
 */
export class BobTransportError extends Error {
  override name = 'BobTransportError'

  /**
   * @param sent - whether the request may have reached the site.
   * @param options - the underlying failure.
   */
  constructor(readonly sent: boolean, options?: ErrorOptions) {
    super(sent ? 'bob-account: the response was lost' : 'bob-account: the site could not be reached', options)
  }
}

/** Connection failures that happen before any byte of the request leaves. */
const NOT_SENT = new Set([
  'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'EHOSTDOWN', 'ENETDOWN',
  'UND_ERR_CONNECT_TIMEOUT', 'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'ERR_TLS_CERT_ALTNAME_INVALID',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN',
])

function neverSent(error: unknown): boolean {
  for (let cause: unknown = error, depth = 0; cause instanceof Error && depth < 5; cause = cause.cause, depth++) {
    const code: unknown = Reflect.get(cause, 'code')
    if (typeof code === 'string' && NOT_SENT.has(code)) return true
  }
  return false
}

/** Options of one request. */
export interface BobRequestOptions {
  /** Cookies to send and to update from the response. */
  readonly jar?: CookieJar
  /** Bearer credential for the `Authorization` header. */
  readonly bearer?: string
  /** Body: a `FormData` is sent as `multipart/form-data`, any other value as JSON; absent sends none. */
  readonly body?: unknown
  /** Extra request headers. */
  readonly headers?: Readonly<Record<string, string>>
  /** Cancellation and deadline. */
  readonly signal: AbortSignal
  /** Client name sent as `User-Agent`. */
  readonly userAgent: string
  /** Read the body as bytes, at most this many, instead of as JSON. */
  readonly maxBytes?: number
}

/**
 * Send one request to the site. Redirects are refused, so credentials never follow one to another host.
 * @param origin - site origin.
 * @param method - HTTP method.
 * @param path - absolute path with optional query.
 * @param options - cookies, credentials, body and deadline.
 * @returns the status and parsed body, whatever the status.
 * @throws {BobTransportError} when no answer arrived.
 */
export async function bobRequest(origin: string, method: 'GET' | 'POST' | 'PATCH' | 'PUT', path: string,
  options: BobRequestOptions): Promise<BobResponse> {
  const url = new URL(path, origin)
  const headers: Record<string, string> = {
    accept: 'application/json', 'user-agent': options.userAgent, ...SOURCE_HEADERS, ...options.headers,
  }
  const cookie = options.jar?.header(url.pathname)
  if (cookie !== undefined) headers.cookie = cookie
  if (options.bearer !== undefined) headers.authorization = `Bearer ${options.bearer}`
  // fetch writes the multipart boundary into the content type of a form itself.
  const form = options.body instanceof FormData
  if (options.body !== undefined && !form) headers['content-type'] = 'application/json'
  let response: Response
  let text: string
  let bytes: Uint8Array | 'too-large' | undefined
  try {
    response = await fetch(url, {
      method, headers, redirect: 'error', signal: options.signal,
      ...options.body === undefined ? {} : { body: form ? options.body as FormData : JSON.stringify(options.body) },
    })
    options.jar?.store(response.headers.getSetCookie())
    if (options.maxBytes !== undefined && response.ok) {
      bytes = await bounded(response, options.maxBytes)
      text = ''
    } else {
      text = await response.text()
    }
  } catch (error) {
    throw new BobTransportError(!neverSent(error), { cause: error })
  }
  let body: unknown
  try {
    body = text === '' ? undefined : JSON.parse(text)
  } catch (_notJson) {
    // A proxy or rate limiter may answer with HTML or plain text; the status then carries the outcome.
    body = undefined
  }
  const lines = response.headers.get('content-type')?.includes('ndjson') === true ? jsonLines(text) : undefined
  const retryAfter = Number(response.headers.get('retry-after'))
  return {
    status: response.status, body,
    ...lines === undefined ? {} : { lines },
    ...Number.isFinite(retryAfter) && retryAfter > 0 ? { retryAfterSeconds: Math.ceil(retryAfter) } : {},
    ...bytes === 'too-large' ? { tooLarge: true } : bytes === undefined ? {} : { bytes },
  }
}

/** Read a body of at most `limit` bytes; a longer one is cancelled after the first byte past the limit. */
async function bounded(response: Response, limit: number): Promise<Uint8Array | 'too-large'> {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel()
    return 'too-large'
  }
  const chunks: Uint8Array[] = []
  let size = 0
  const reader = response.body?.getReader()
  for (let read = await reader?.read(); read !== undefined && !read.done; read = await reader?.read()) {
    size += read.value.byteLength
    if (size > limit) {
      await reader?.cancel()
      return 'too-large'
    }
    chunks.push(read.value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

function jsonLines(text: string): unknown[] {
  const lines: unknown[] = []
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    try {
      lines.push(JSON.parse(line))
    } catch (_notJson) {
      // A line cut short by a lost connection is not a log; the missing summary line tells the caller.
    }
  }
  return lines
}

/**
 * Narrow a parsed JSON value to an object.
 * @param value - parsed JSON.
 * @returns whether it is a non-array object.
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Whether a management response reports success: HTTP 2xx and `success: true`.
 * @param response - the answered request.
 * @returns whether both hold.
 */
export function succeeded(response: BobResponse): boolean {
  return response.status >= 200 && response.status < 300 && isRecord(response.body) && response.body.success === true
}

/**
 * The site's message of a management response.
 * @param response - the answered request.
 * @returns the message, or an empty string when it gave none.
 */
export function messageOf(response: BobResponse): string {
  const message: unknown = isRecord(response.body) ? response.body.message : undefined
  return typeof message === 'string' ? message.slice(0, 300) : ''
}

/**
 * The site's machine code of a management response.
 * @param response - the answered request.
 * @returns the code, or an empty string when it gave none.
 */
export function codeOf(response: BobResponse): string {
  const code: unknown = isRecord(response.body) ? response.body.code : undefined
  return typeof code === 'string' ? code : ''
}

/** Smallest RSA modulus a password is encrypted with, in bits; the site creates keys of this size. */
const PASSWORD_KEY_MIN_BITS = 2048

/**
 * Encrypt a password for the login request: RSA-OAEP with SHA-256 for both the digest and MGF1, empty label,
 * standard Base64. The password is encoded as typed, without trimming or normalization.
 * @param publicKeyPem - PEM-wrapped SPKI public key from the site.
 * @param password - the password as the user typed it.
 * @returns the Base64 ciphertext.
 * @throws when the key is no RSA key of at least {@link PASSWORD_KEY_MIN_BITS} bits.
 */
export function encryptPassword(publicKeyPem: string, password: string): string {
  const key = createPublicKey(publicKeyPem)
  if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < PASSWORD_KEY_MIN_BITS) {
    throw /* plain-error: the sign-in catches it and answers with the `protocol` failure */ new Error(
      `bob-account: a password is encrypted only with an RSA key of at least ${String(PASSWORD_KEY_MIN_BITS)} bits`,
    )
  }
  return publicEncrypt(
    { key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    Buffer.from(password, 'utf8'),
  ).toString('base64')
}
