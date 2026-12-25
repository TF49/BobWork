import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DesktopUpdateState } from '../src/ipc.ts'
import type { GitHubFetch } from '../src/updates/github/feed.ts'
import { UpdateIdentityError, type InPlaceInstaller } from '../src/updates/github/in-place.ts'
import { parseGitHubReleases, type GitHubRelease } from '../src/updates/github/releases.ts'
import { GitHubReleaseUpdater } from '../src/updates/github/updater.ts'

vi.mock('electron', () => ({ app: { isPackaged: false } }))
vi.mock('electron-updater', () => ({ default: { autoUpdater: {} } }))
const { DesktopUpdateCoordinator } = await import('../src/update-coordinator.ts')

const source = { repository: 'owner/app', apiOrigin: 'https://api.github.com', webOrigin: 'https://github.com' }
const installer = Buffer.from('dmg-bytes-'.repeat(1000))
const digest = createHash('sha256').update(installer).digest('hex')
const directories: string[] = []
const coordinators: InstanceType<typeof DesktopUpdateCoordinator>[] = []
afterEach(async () => {
  for (const coordinator of coordinators.splice(0)) coordinator.dispose()
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true })
})

function release(version: string, options: { sums?: string | null; digest?: string; prerelease?: boolean } = {}): GitHubRelease[] {
  const tag = `v${version}`
  const name = `BobWork-${version}-macos-arm64.dmg`
  const assets = [{ name, size: installer.length, browser_download_url: `https://github.com/owner/app/releases/download/${tag}/${name}`,
    digest: options.digest === undefined ? null : `sha256:${options.digest}` }]
  if (options.sums !== null) {
    assets.push({ name: 'SHA256SUMS.txt', size: 100, digest: null,
      browser_download_url: `https://github.com/owner/app/releases/download/${tag}/SHA256SUMS.txt` })
  }
  return parseGitHubReleases([{ tag_name: tag, name: tag, draft: false, prerelease: options.prerelease ?? false,
    published_at: '2026-12-06T10:00:00Z', body: 'notes', assets }])
}

async function fixture(releases: GitHubRelease[], options: {
  sums?: string
  body?: Buffer
  current?: string
  inPlace?: { installer: InPlaceInstaller; directory: string }
} = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-github-updater-'))
  directories.push(directory)
  const requests: string[] = []
  const fetch = vi.fn<GitHubFetch>(async (url) => {
    requests.push(url)
    if (url.endsWith('SHA256SUMS.txt')) return new Response(options.sums ?? `${digest}  ${url.split('/').at(-2)?.replace(/^v/u, 'BobWork-') ?? ''}-macos-arm64.dmg\n`)
    const body = options.body ?? installer
    return new Response(new Uint8Array(body), { headers: { 'content-length': String(body.length) } })
  })
  const openPath = vi.fn(async (_path: string) => '')
  const quit = vi.fn()
  const releasesCall = vi.fn(async () => releases)
  const updater = new GitHubReleaseUpdater({ source, feed: { releases: releasesCall }, fetch, currentVersion: () => options.current ?? '0.2.3',
    downloadDirectory: () => directory, openPath, quit, platform: 'darwin', arch: 'arm64',
    ...options.inPlace === undefined ? {} : { inPlace: options.inPlace } })
  const states: DesktopUpdateState[] = []
  const beforeRestart = vi.fn(async () => true)
  const coordinator = new DesktopUpdateCoordinator((state) => { states.push(state); return state }, beforeRestart, updater,
    () => true, () => options.current ?? '0.2.3', undefined, 'stable', () => updater.discard())
  coordinators.push(coordinator)
  return { directory, requests, fetch, openPath, quit, updater, coordinator, states, beforeRestart, releasesCall }
}

function inPlaceInstaller() {
  return {
    recover: vi.fn(async () => false),
    available: vi.fn(async () => true),
    prepare: vi.fn(async (path: string, _version: string) => { await rm(path) }),
    start: vi.fn(async (_relaunch: boolean) => {}),
    discard: vi.fn(async () => {}),
  } satisfies InPlaceInstaller
}

describe('GitHub Releases updater', () => {
  it('finds a newer release, downloads and verifies the DMG, then opens it and quits after confirmation', async () => {
    const f = await fixture(release('0.2.4'))
    expect(await f.coordinator.check()).toEqual({ phase: 'available', version: '0.2.4' })
    expect(f.updater.release('0.2.4')).toMatchObject({ publishedAt: '2026-12-06T10:00:00Z', pageUrl: 'https://github.com/owner/app/releases/tag/v0.2.4' })
    expect(await f.coordinator.download('0.2.4')).toEqual({ phase: 'ready', version: '0.2.4' })
    const path = join(f.directory, 'BobWork-0.2.4-macos-arm64.dmg')
    expect(await readFile(path)).toEqual(installer)
    expect(await readdir(f.directory)).toEqual(['BobWork-0.2.4-macos-arm64.dmg'])
    expect(f.states.map(state => state.phase)).toEqual(['available', 'downloading', 'verifying', 'ready'])
    expect(f.requests).toEqual([
      'https://github.com/owner/app/releases/download/v0.2.4/SHA256SUMS.txt',
      'https://github.com/owner/app/releases/download/v0.2.4/BobWork-0.2.4-macos-arm64.dmg',
    ])
    await f.coordinator.install('0.2.4')
    await vi.waitFor(() => { expect(f.quit).toHaveBeenCalledOnce() })
    expect(f.openPath).toHaveBeenCalledWith(path)
  })

  it('reports no update when the newest applicable release is not newer, but remembers it', async () => {
    const f = await fixture([...release('0.2.3'), ...release('0.3.0', { prerelease: true })])
    expect(await f.coordinator.check()).toEqual({ phase: 'idle' })
    expect(f.updater.latestRelease?.version).toBe('0.2.3')
    expect(f.updater.release('0.2.3')).toBeUndefined()
  })

  it('offers GitHub prereleases on the nightly channel', async () => {
    const f = await fixture([...release('0.2.3'), ...release('0.3.0-beta.1', { prerelease: true })])
    f.updater.channel = 'nightly'
    expect(await f.coordinator.check()).toEqual({ phase: 'available', version: '0.3.0-beta.1' })
  })

  it('rejects a download whose SHA-256 differs and removes the partial file', async () => {
    const f = await fixture(release('0.2.4'), { body: Buffer.from('tampered') })
    await f.coordinator.check()
    expect(await f.coordinator.download('0.2.4')).toMatchObject({ phase: 'error', failedOperation: 'download',
      message: expect.stringContaining('SHA-256') })
    expect(await readdir(f.directory)).toEqual([])
  })

  it('uses the asset digest without the checksum list and reuses an identical earlier download', async () => {
    const f = await fixture(release('0.2.4', { digest, sums: null }))
    await writeFile(join(f.directory, 'BobWork-0.2.4-macos-arm64.dmg'), installer)
    await f.coordinator.check()
    expect(await f.coordinator.download('0.2.4')).toEqual({ phase: 'ready', version: '0.2.4' })
    expect(f.requests).toEqual([])
  })

  it('falls back to the published size when the release has no checksum', async () => {
    const f = await fixture(release('0.2.4', { sums: null }), { body: installer.subarray(1) })
    await f.coordinator.check()
    expect(await f.coordinator.download('0.2.4')).toMatchObject({ phase: 'error', message: expect.stringContaining('size') })
  })

  it('fails a download when the checksum list omits the installer', async () => {
    const f = await fixture(release('0.2.4'), { sums: `${digest}  other.dmg\n` })
    await f.coordinator.check()
    expect(await f.coordinator.download('0.2.4')).toMatchObject({ phase: 'error', message: expect.stringContaining('does not list') })
  })

  it('keeps the application running and reports an installer that cannot open', async () => {
    const f = await fixture(release('0.2.4'))
    f.openPath.mockResolvedValueOnce('no application')
    await f.coordinator.check()
    await f.coordinator.download('0.2.4')
    await f.coordinator.install('0.2.4')
    await vi.waitFor(() => { expect(f.coordinator.state).toMatchObject({ phase: 'error', failedOperation: 'install' }) })
    expect(f.coordinator.state.message).toContain('no application')
    expect(f.quit).not.toHaveBeenCalled()
  })

  it.each([
    ['its check token is cancelled', 'cancelled', 60_000],
    ['the connection stalls', 'ETIMEDOUT', 50],
  ])('stops an in-flight download when %s and removes the partial file', async (_name, message, idleTimeoutMs) => {
    const f = await fixture(release('0.2.4', { digest, sums: null }))
    const stalled = new GitHubReleaseUpdater({ source, feed: { releases: f.releasesCall }, fetch: f.fetch, currentVersion: () => '0.2.3',
      downloadDirectory: () => f.directory, openPath: f.openPath, quit: f.quit, platform: 'darwin', arch: 'arm64', idleTimeoutMs })
    const started = Promise.withResolvers<undefined>()
    f.fetch.mockImplementation(async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(installer.subarray(0, 10))); started.resolve(undefined) },
    }), { headers: { 'content-length': String(installer.length) } }))
    const result = await stalled.checkForUpdates()
    const downloading = stalled.downloadUpdate(result.cancellationToken)
    await started.promise
    if (message === 'cancelled') result.cancellationToken?.cancel()
    await expect(downloading).rejects.toThrow(message)
    expect(await readdir(f.directory)).toEqual([])
  })
})

describe('GitHub Releases updater with a replaceable installation', () => {
  async function replaceable(releases = release('0.2.4', { digest }), options: { body?: Buffer } = {}) {
    const root = await mkdtemp(join(tmpdir(), 'dsh-github-in-place-'))
    directories.push(root)
    const directory = join(root, 'updates')
    const installer = inPlaceInstaller()
    return { ...await fixture(releases, { ...options, inPlace: { installer, directory } }), installer, own: directory }
  }

  it('prepares the verified installer, then replaces and reopens the application after confirmation', async () => {
    const f = await replaceable()
    await f.coordinator.check()
    expect(f.updater.replacesInPlace).toBe(true)
    expect(await f.coordinator.download('0.2.4')).toEqual({ phase: 'ready', version: '0.2.4' })
    expect(f.installer.prepare.mock.calls).toEqual([[join(f.own, 'BobWork-0.2.4-macos-arm64.dmg'), '0.2.4']])
    expect(await readdir(f.directory)).toEqual([])
    expect(f.updater.installerPath).toBeUndefined()
    await f.coordinator.install('0.2.4')
    await vi.waitFor(() => { expect(f.quit).toHaveBeenCalledOnce() })
    f.updater.installOnQuit()
    expect(f.installer.start.mock.calls).toEqual([[true]])
    expect(f.openPath).not.toHaveBeenCalled()
  })

  it('applies a prepared update on quit without reopening, and does nothing when none is prepared', async () => {
    const f = await replaceable()
    await f.coordinator.check()
    f.updater.installOnQuit()
    expect(f.installer.start).not.toHaveBeenCalled()
    await f.coordinator.download('0.2.4', undefined, true)
    f.updater.installOnQuit()
    f.updater.installOnQuit()
    expect(f.installer.start.mock.calls).toEqual([[false]])
  })

  it('empties its own download directory once and opens the installer when the last replacement failed', async () => {
    const f = await replaceable()
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await mkdir(f.own)
    await writeFile(join(f.own, 'BobWork-0.2.3-macos-arm64.dmg'), 'old')
    f.installer.recover.mockResolvedValueOnce(true)
    await f.coordinator.check()
    await f.coordinator.check()
    expect(f.installer.recover).toHaveBeenCalledOnce()
    expect(existsSync(f.own)).toBe(false)
    expect(f.updater.replacesInPlace).toBe(false)
    await f.coordinator.download('0.2.4')
    expect(f.updater.installerPath).toBe(join(f.directory, 'BobWork-0.2.4-macos-arm64.dmg'))
    expect(f.installer.prepare).not.toHaveBeenCalled()
    warning.mockRestore()
  })

  it('never replaces the application with an installer that has no published digest', async () => {
    const f = await replaceable(release('0.2.4', { sums: null }))
    await f.coordinator.check()
    expect(await f.coordinator.download('0.2.4')).toEqual({ phase: 'ready', version: '0.2.4' })
    expect(f.updater.replacesInPlace).toBe(false)
    expect(f.installer.prepare).not.toHaveBeenCalled()
    expect(await readdir(f.directory)).toEqual(['BobWork-0.2.4-macos-arm64.dmg'])
  })

  it('opens the kept installer when the replacement cannot be prepared', async () => {
    const f = await replaceable()
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    f.installer.prepare.mockRejectedValueOnce(new Error('hdiutil failed'))
    await f.coordinator.check()
    expect(await f.coordinator.download('0.2.4')).toEqual({ phase: 'ready', version: '0.2.4' })
    const path = join(f.own, 'BobWork-0.2.4-macos-arm64.dmg')
    expect(f.updater.installerPath).toBe(path)
    f.updater.installOnQuit()
    await f.coordinator.install('0.2.4')
    await vi.waitFor(() => { expect(f.quit).toHaveBeenCalledOnce() })
    expect(f.openPath).toHaveBeenCalledWith(path)
    expect(f.installer.start).not.toHaveBeenCalled()
    warning.mockRestore()
  })

  it('discards an installer that holds the wrong application', async () => {
    const f = await replaceable()
    f.installer.prepare.mockRejectedValueOnce(new UpdateIdentityError('wrong application'))
    await f.coordinator.check()
    expect(await f.coordinator.download('0.2.4', undefined, true)).toMatchObject({ phase: 'error', message: 'wrong application' })
    expect(f.coordinator.state).toEqual({ phase: 'available', version: '0.2.4' })
    expect(await readdir(f.own)).toEqual([])
  })

  it('keeps running when the replacement cannot start, and may still apply it on quit', async () => {
    const f = await replaceable()
    f.installer.start.mockRejectedValueOnce(new Error('spawn failed'))
    await f.coordinator.check()
    await f.coordinator.download('0.2.4')
    await f.coordinator.install('0.2.4')
    await vi.waitFor(() => { expect(f.coordinator.state).toMatchObject({ phase: 'error', failedOperation: 'install', message: 'spawn failed' }) })
    expect(f.quit).not.toHaveBeenCalled()
    f.updater.installOnQuit()
    expect(f.installer.start.mock.calls).toEqual([[true], [false]])
  })

  it('removes a prepared replacement when the channel changes', async () => {
    const f = await replaceable()
    await f.coordinator.check()
    await f.coordinator.download('0.2.4')
    await f.updater.discard()
    expect(f.installer.discard).toHaveBeenCalledOnce()
    f.updater.installOnQuit()
    expect(f.installer.start).not.toHaveBeenCalled()
  })
})
