/** Desktop updater for unsigned installers published as GitHub Releases: check, verified download, then open the installer and quit. */
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { gt } from 'semver'
import type { DesktopUpdateCancellation, DesktopUpdateCheckResult, DesktopUpdater } from '../updater.ts'
import type { GitHubFetch, GitHubReleaseFeed } from './feed.ts'
import { findSha256, selectGitHubRelease, type GitHubReleaseAsset, type GitHubReleaseCandidate } from './releases.ts'
import type { GitHubReleaseSource } from './source.ts'

/** Dependencies of {@link GitHubReleaseUpdater}; platform effects are injected so tests run without Electron. */
export interface GitHubReleaseUpdaterOptions {
  readonly source: GitHubReleaseSource
  readonly feed: Pick<GitHubReleaseFeed, 'releases'>
  /** Transport for checksum lists and installers; redirects to GitHub's asset hosts are followed. */
  readonly fetch: GitHubFetch
  readonly currentVersion: () => string
  /** Directory that receives the installer, created when missing. */
  readonly downloadDirectory: () => string
  /** Opens a file with its default application; resolves to an empty string on success, otherwise an error message. */
  readonly openPath: (path: string) => Promise<string>
  /** Quits the application after the installer opened. */
  readonly quit: () => void
  readonly platform?: NodeJS.Platform
  readonly arch?: string
  /** Longest silence before response headers or between body chunks; defaults to 60000 ms. No total deadline applies. */
  readonly idleTimeoutMs?: number
}

class DownloadCancellation implements DesktopUpdateCancellation {
  private readonly controller = new AbortController()
  get signal(): AbortSignal { return this.controller.signal }
  cancel(): void { this.controller.abort(new Error('desktop update: download cancelled')) }
}

/** Yields body chunks; aborting cancels the reader so a pending read settles even when the transport ignores the signal. */
async function* readBody(body: ReadableStream<Uint8Array>, signal: AbortSignal): AsyncGenerator<Uint8Array> {
  const reader = body.getReader()
  const abort = (): void => {
    void reader.cancel(signal.reason).catch((error: unknown) => { console.warn('desktop update: could not cancel installer download', error) })
  }
  signal.addEventListener('abort', abort, { once: true })
  try {
    while (!signal.aborted) {
      const next = await reader.read()
      if (next.done) return
      yield next.value
    }
  } finally {
    signal.removeEventListener('abort', abort)
    if (!signal.aborted) await reader.cancel().catch((error: unknown) => { console.warn('desktop update: could not cancel installer download', error) })
    reader.releaseLock()
  }
}

const GITHUB_MIRROR_PREFIXES = ['https://ghfast.top/', 'https://gh-proxy.com/'] as const

async function fetchGitHubWithMirrors(
  fetch: GitHubFetch,
  url: string,
  cancellationSignal: AbortSignal,
  idleTimeoutMs: number,
  requireBody: boolean,
): Promise<Response> {
  const candidates = url.startsWith('https://github.com/')
    ? [url, ...GITHUB_MIRROR_PREFIXES.map(prefix => `${prefix}${url}`)]
    : [url]
  let lastError: unknown
  let lastResponse: Response | undefined
  for (let index = 0; index < candidates.length; index++) {
    if (cancellationSignal.aborted) break
    const attemptTimeoutMs = candidates.length > 1 && index < candidates.length - 1
      ? Math.min(idleTimeoutMs, 15_000)
      : idleTimeoutMs
    const attemptController = new AbortController()
    const onCancel = (): void => { attemptController.abort(cancellationSignal.reason) }
    cancellationSignal.addEventListener('abort', onCancel, { once: true })
    const timer = setTimeout(() => {
      attemptController.abort(Object.assign(new Error('desktop update: installer download timed out (ETIMEDOUT)'), { code: 'ETIMEDOUT' }))
    }, attemptTimeoutMs)
    try {
      const response = await fetch(candidates[index]!, { cache: 'no-store', signal: attemptController.signal })
      if (response.ok && (!requireBody || response.body !== null)) return response
      lastResponse = response
    } catch (error) {
      if (cancellationSignal.aborted) throw error
      lastError = error
    } finally {
      clearTimeout(timer)
      cancellationSignal.removeEventListener('abort', onCancel)
    }
  }
  if (lastResponse !== undefined) return lastResponse
  throw lastError instanceof Error ? lastError : Object.assign(new Error('desktop update: request failed'), { code: 'ETIMEDOUT' })
}

async function fileSha256(path: string): Promise<string | undefined> {
  const hash = createHash('sha256')
  try { await pipeline(createReadStream(path), hash) } catch (error) {
    // No previous download, or one that cannot be read: download again.
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) console.warn('desktop update: could not read previous installer', error)
    return undefined
  }
  return hash.digest('hex')
}

/**
 * Provides {@link DesktopUpdater} over GitHub Releases. Unsigned builds cannot be replaced in place, so installation opens
 * the downloaded installer, a DMG on macOS or a setup program on Windows, then quits so the old copy can be replaced.
 * The selected `channel` decides whether GitHub prereleases apply (`nightly`) or not (`stable`); drafts never apply.
 */
export class GitHubReleaseUpdater extends EventEmitter implements DesktopUpdater {
  autoDownload = false
  autoInstallOnAppQuit = false
  channel: string | null = 'stable'
  allowDowngrade = false
  allowPrerelease = false
  private newest: GitHubReleaseCandidate | undefined
  private checked: GitHubReleaseCandidate | undefined
  private downloaded: { readonly version: string; readonly path: string } | undefined
  private cancellation: DownloadCancellation | undefined

  /** @param options - Feed, transport, and platform effects. */
  constructor(private readonly options: GitHubReleaseUpdaterOptions) { super() }

  /** Newest release with an installer for this machine from the last successful check, newer or not. */
  get latestRelease(): GitHubReleaseCandidate | undefined { return this.newest }

  /**
   * @param version - Version from the coordinator's current state.
   * @returns Details of that version when it is the last checked update.
   */
  release(version: string): GitHubReleaseCandidate | undefined {
    return this.checked?.version === version ? this.checked : undefined
  }

  /**
   * @returns Whether the newest applicable release is newer than the installed version.
   * @throws {Error} When the release list cannot be read; see {@link GitHubReleaseFeed.releases}.
   */
  async checkForUpdates(): Promise<DesktopUpdateCheckResult> {
    const releases = await this.options.feed.releases()
    const newest = selectGitHubRelease(releases, {
      source: this.options.source,
      channel: this.channel === 'nightly' ? 'nightly' : 'stable',
      platform: this.options.platform ?? process.platform,
      arch: this.options.arch ?? process.arch,
    })
    const current = this.options.currentVersion()
    const available = newest !== undefined && gt(newest.version, current) ? newest : undefined
    this.newest = newest
    this.checked = available
    if (this.downloaded?.version !== available?.version) this.downloaded = undefined
    this.cancellation = new DownloadCancellation()
    return { isUpdateAvailable: available !== undefined, updateInfo: { version: available?.version ?? current },
      cancellationToken: this.cancellation }
  }

  /**
   * Download the checked installer to the download directory and verify it against GitHub's asset digest, the
   * release's `SHA256SUMS.txt`, or, when neither exists, the published size. An identical earlier download is reused.
   * @param cancellationToken - Token returned by the check that found this release.
   * @returns The installer path.
   * @throws {Error} On network, filesystem, or verification failure; partial files are removed.
   */
  async downloadUpdate(cancellationToken?: DesktopUpdateCancellation): Promise<string[]> {
    const release = this.checked
    if (release === undefined) throw new Error('desktop update: no checked GitHub release')
    const owned = this.cancellation !== undefined && cancellationToken === this.cancellation
      ? this.cancellation
      : new DownloadCancellation()
    const cancelled = owned.signal
    const directory = this.options.downloadDirectory()
    await mkdir(directory, { recursive: true })
    const target = join(directory, release.installer.name)
    const partial = `${target}.part`
    const controller = new AbortController()
    const forward = (): void => { controller.abort(cancelled.reason) }
    cancelled.addEventListener('abort', forward, { once: true })
    if (cancelled.aborted) forward()
    let idle: ReturnType<typeof setTimeout> | undefined
    const touch = (): void => {
      clearTimeout(idle)
      idle = setTimeout(() => {
        controller.abort(Object.assign(new Error('desktop update: installer download timed out (ETIMEDOUT)'), { code: 'ETIMEDOUT' }))
      }, this.options.idleTimeoutMs ?? 60_000)
    }
    try {
      const expected = release.installer.sha256 ?? await this.checksum(release, cancelled)
      if (expected !== undefined && await fileSha256(target) === expected) {
        this.emit('download-progress', { percent: 100, transferred: release.installer.size, total: release.installer.size })
        return this.finish(release, target)
      }
      const response = await fetchGitHubWithMirrors(
        this.options.fetch,
        release.installer.url,
        cancelled,
        this.options.idleTimeoutMs ?? 60_000,
        true,
      )
      if (!response.ok || response.body === null) throw new Error(`desktop update: installer download returned HTTP ${String(response.status)}`)
      const length = Number(response.headers.get('content-length'))
      const total = Number.isSafeInteger(length) && length > 0 ? length : release.installer.size
      const hash = createHash('sha256')
      let transferred = 0
      let reported = -1
      const meter = new Transform({
        transform: (chunk: Buffer, _encoding, callback) => {
          touch()
          hash.update(chunk)
          transferred += chunk.length
          const percent = total > 0 ? Math.min(100, Math.floor(transferred / total * 100)) : 0
          if (percent !== reported) {
            reported = percent
            this.emit('download-progress', { percent, transferred, total })
          }
          callback(null, chunk)
        },
      })
      touch()
      await pipeline(readBody(response.body, controller.signal), meter, createWriteStream(partial, { mode: 0o644 }),
        { signal: controller.signal })
      clearTimeout(idle)
      const digest = hash.digest('hex')
      if (expected !== undefined ? digest !== expected : release.installer.size > 0 && transferred !== release.installer.size) {
        throw new Error(`desktop update: ${release.installer.name} does not match its published ${expected === undefined ? 'size' : 'SHA-256'}`)
      }
      if (reported < 100) this.emit('download-progress', { percent: 100, transferred, total: transferred })
      await rename(partial, target)
      return this.finish(release, target)
    } catch (error) {
      await rm(partial, { force: true }).catch((cleanupError: unknown) => { console.warn('desktop update: could not remove partial installer', cleanupError) })
      const reason: unknown = controller.signal.reason
      throw controller.signal.aborted && reason instanceof Error ? reason : error
    } finally {
      clearTimeout(idle)
      cancelled.removeEventListener('abort', forward)
    }
  }

  /** Open the downloaded installer, then quit; failures are emitted as `error` without quitting. */
  quitAndInstall(): void {
    const downloaded = this.downloaded
    void Promise.resolve().then(async () => {
      if (downloaded === undefined) throw new Error('desktop update: no downloaded installer')
      const problem = await this.options.openPath(downloaded.path)
      if (problem !== '') throw new Error(`desktop update: could not open ${downloaded.path}: ${problem}`)
      this.options.quit()
    }).catch((error: unknown) => { this.emit('error', error instanceof Error ? error : new Error(String(error))) })
  }

  /**
   * Retire the checked target before another channel is used; downloaded files stay in the download directory.
   * @returns After the in-flight download, if any, was asked to stop.
   */
  discard(): Promise<void> {
    this.cancellation?.cancel()
    this.cancellation = undefined
    this.checked = undefined
    this.newest = undefined
    this.downloaded = undefined
    return Promise.resolve()
  }

  private finish(release: GitHubReleaseCandidate, path: string): string[] {
    this.downloaded = { version: release.version, path }
    this.emit('update-downloaded', { version: release.version })
    return [path]
  }

  private async checksum(release: GitHubReleaseCandidate, signal: AbortSignal): Promise<string | undefined> {
    const list: GitHubReleaseAsset | undefined = release.checksums
    if (list === undefined) return undefined
    const response = await fetchGitHubWithMirrors(
      this.options.fetch,
      list.url,
      signal,
      this.options.idleTimeoutMs ?? 60_000,
      false,
    )
    if (!response.ok) throw new Error(`desktop update: ${list.name} returned HTTP ${String(response.status)}`)
    const digest = findSha256(await response.text(), release.installer.name)
    if (digest === undefined) throw new Error(`desktop update: ${list.name} does not list ${release.installer.name}`)
    return digest
  }
}
