/** Unauthenticated GitHub release list requests with an ETag cache and rate-limit pause kept across launches. */
import { readFile } from 'node:fs/promises'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { z } from 'zod'
import { parseGitHubReleases, serializeGitHubReleases, type GitHubRelease } from './releases.ts'

/** `fetch` subset used for GitHub requests; production passes Electron `net.fetch` so system proxies apply. */
export type GitHubFetch = (url: string, init: RequestInit) => Promise<Response>

/** GitHub refused the request for quota reasons; no request is sent again before `retryAt`. */
export class GitHubRateLimitError extends Error {
  /** @param retryAt - Epoch milliseconds when GitHub accepts requests from this address again. */
  constructor(readonly retryAt: number) {
    super(`desktop update: GitHub API rate limit reached; next request after ${new Date(retryAt).toISOString()}`)
  }
}

/** Settings for one release list endpoint. */
export interface GitHubReleaseFeedOptions {
  /** Release list URL; a persisted cache for any other URL is ignored. */
  readonly url: string
  /** JSON file holding the ETag, the last release list, and any rate-limit pause. */
  readonly statePath: string
  readonly fetch: GitHubFetch
  readonly userAgent: string
  /** Deadline for one list request, including the response body. */
  readonly timeoutMs: number
  /** Wall-clock milliseconds; rate-limit resets are wall-clock times. */
  readonly now?: () => number
}

const stateSchema = z.object({
  version: z.literal(1),
  url: z.string(),
  etag: z.string().optional(),
  releases: z.array(z.unknown()).optional(),
  blockedUntil: z.number().optional(),
})

interface FeedState {
  readonly etag?: string
  readonly releases?: readonly GitHubRelease[]
  readonly blockedUntil?: number
}

const MAX_PAUSE_MS = 24 * 60 * 60 * 1000
const DEFAULT_PAUSE_MS = 60 * 1000

function header(response: Response, name: string): number | undefined {
  const value = response.headers.get(name)
  const parsed = value === null ? Number.NaN : Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

/**
 * Read GitHub's quota signals. Primary limits report `x-ratelimit-remaining: 0` with a reset time; secondary limits
 * use `retry-after`, or neither, in which case GitHub asks clients to wait at least one minute.
 * @param response - Non-success response.
 * @param now - Current wall-clock time.
 * @returns When the next request may be sent, or undefined when the failure is not a quota refusal.
 */
function quotaPause(response: Response, now: number): number | undefined {
  if (response.status !== 403 && response.status !== 429) return undefined
  const retryAfter = header(response, 'retry-after')
  const reset = header(response, 'x-ratelimit-reset')
  let until: number | undefined
  if (retryAfter !== undefined) until = now + retryAfter * 1000
  else if (header(response, 'x-ratelimit-remaining') === 0 && reset !== undefined) until = reset * 1000
  else if (response.status === 429) until = now + DEFAULT_PAUSE_MS
  if (until === undefined) return undefined
  return Math.min(now + MAX_PAUSE_MS, Math.max(now + 1000, until))
}

/** Serializes nothing itself: callers must not overlap {@link GitHubReleaseFeed.releases} calls. */
export class GitHubReleaseFeed {
  private state: Promise<FeedState> | undefined

  /** @param options - Endpoint, cache file, and transport. */
  constructor(private readonly options: GitHubReleaseFeedOptions) {}

  /**
   * Fetch the release list, sending `If-None-Match` when a cached list exists.
   * Unauthenticated `304` responses still count against GitHub's 60-requests-per-hour limit; the cache saves the
   * transfer, and the caller's polling interval bounds the request rate.
   * @param signal - Aborts the request.
   * @returns Validated releases, from the response or, on `304`, from the cache.
   * @throws {GitHubRateLimitError} While a quota pause is active or when GitHub refuses for quota reasons.
   * @throws {Error} On network failure, timeout, other HTTP status, or an invalid document.
   */
  async releases(signal?: AbortSignal): Promise<readonly GitHubRelease[]> {
    const state = await (this.state ??= this.load())
    const now = this.now()
    if (state.blockedUntil !== undefined && state.blockedUntil > now) throw new GitHubRateLimitError(state.blockedUntil)
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': this.options.userAgent,
    }
    if (state.etag !== undefined && state.releases !== undefined) headers['If-None-Match'] = state.etag
    const deadline = AbortSignal.timeout(this.options.timeoutMs)
    const response = await this.options.fetch(this.options.url, {
      headers, cache: 'no-store', signal: signal === undefined ? deadline : AbortSignal.any([deadline, signal]),
    })
    if (response.status === 304 && state.releases !== undefined) {
      if (state.blockedUntil !== undefined) await this.save({ ...state.etag === undefined ? {} : { etag: state.etag }, releases: state.releases })
      return state.releases
    }
    if (response.status === 200) {
      const releases = parseGitHubReleases(await response.json())
      const etag = response.headers.get('etag')
      await this.save({ ...etag === null ? {} : { etag }, releases })
      return releases
    }
    const pause = quotaPause(response, now)
    if (pause !== undefined) {
      await this.save({ ...state, blockedUntil: pause })
      throw new GitHubRateLimitError(pause)
    }
    throw new Error(`desktop update: GitHub release list returned HTTP ${String(response.status)}`)
  }

  private now(): number { return (this.options.now ?? Date.now)() }

  private async load(): Promise<FeedState> {
    let text: string
    try { text = await readFile(this.options.statePath, 'utf8') } catch (error) {
      // A missing cache is the first launch; other read failures only cost one uncached request.
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) console.warn('desktop update: release cache unreadable', error)
      return {}
    }
    let document: unknown
    try { document = JSON.parse(text) } catch (error) {
      console.warn('desktop update: release cache is not JSON', error)
      return {}
    }
    const parsed = stateSchema.safeParse(document)
    if (!parsed.success || parsed.data.url !== this.options.url) return {}
    const { etag, releases, blockedUntil } = parsed.data
    const now = this.now()
    return {
      ...etag === undefined || releases === undefined ? {} : { etag, releases: parseGitHubReleases(releases) },
      // A pause further out than GitHub ever asks for means the clock moved; ignore it.
      ...blockedUntil === undefined || blockedUntil > now + MAX_PAUSE_MS ? {} : { blockedUntil },
    }
  }

  private async save(state: FeedState): Promise<void> {
    this.state = Promise.resolve(state)
    const document = {
      version: 1, url: this.options.url,
      ...state.etag === undefined || state.releases === undefined ? {} : { etag: state.etag, releases: serializeGitHubReleases(state.releases) },
      ...state.blockedUntil === undefined ? {} : { blockedUntil: state.blockedUntil },
    }
    try { await writeFileAtomic(this.options.statePath, `${JSON.stringify(document)}\n`, { mode: 0o600, dirMode: 0o700 }) } catch (error) {
      // The in-memory state still applies for this process; the next launch makes one uncached request.
      console.warn('desktop update: could not save release cache', error)
    }
  }
}
