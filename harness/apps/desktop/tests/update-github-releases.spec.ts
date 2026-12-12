import { describe, expect, it } from 'vitest'
import {
  fetchLatestManifestReleases, findSha256, parseGitHubReleases, parseLatestManifestAsReleases, selectGitHubRelease,
  serializeGitHubReleases, summarizeReleaseNotes,
} from '../src/updates/github/releases.ts'
import { gitHubReleasePageUrl, resolveGitHubReleaseSource } from '../src/updates/github/source.ts'
import { resolveBobWorkReleaseRepository } from '../scripts/bob-work-release-repository.mjs'

const source = { repository: 'owner/app', apiOrigin: 'https://api.github.com', webOrigin: 'https://github.com' }

function release(tag: string, options: { draft?: boolean; prerelease?: boolean; assets?: string[]; url?: (name: string) => string } = {}) {
  const version = tag.slice(1)
  const names = options.assets ?? [`BobWork-${version}-macos-arm64.dmg`, 'SHA256SUMS.txt']
  return {
    tag_name: tag, name: `Bob Work ${tag}`, draft: options.draft ?? false, prerelease: options.prerelease ?? false,
    published_at: '2026-12-05T08:30:00Z', body: `notes for ${tag}`,
    assets: names.map(name => ({ name, size: 10, digest: null,
      browser_download_url: options.url?.(name) ?? `https://github.com/owner/app/releases/download/${tag}/${name}` })),
  }
}

const mac = { source, channel: 'stable' as const, platform: 'darwin' as const, arch: 'arm64' }

describe('GitHub release selection', () => {
  it('picks the highest semantic version, skipping drafts and GitHub prereleases on the stable channel', () => {
    const releases = parseGitHubReleases([
      release('v0.3.0', { draft: true }), release('v0.2.10-beta.1', { prerelease: true }),
      release('v0.2.4'), release('v0.2.10'), release('v0.2.9'),
    ])
    expect(selectGitHubRelease(releases, mac)).toMatchObject({
      version: '0.2.10', tag: 'v0.2.10', publishedAt: '2026-12-05T08:30:00Z',
      pageUrl: 'https://github.com/owner/app/releases/tag/v0.2.10',
      installer: { name: 'BobWork-0.2.10-macos-arm64.dmg', url: 'https://github.com/owner/app/releases/download/v0.2.10/BobWork-0.2.10-macos-arm64.dmg' },
      checksums: { name: 'SHA256SUMS.txt' },
    })
    expect(selectGitHubRelease(releases, { ...mac, channel: 'nightly' })?.version).toBe('0.2.10')
    expect(selectGitHubRelease(parseGitHubReleases([release('v0.2.10'), release('v0.2.11-beta.1', { prerelease: true })]),
      { ...mac, channel: 'nightly' })?.version).toBe('0.2.11-beta.1')
  })

  it('treats a semantic prerelease that GitHub publishes as a normal release as applicable', () => {
    const releases = parseGitHubReleases([release('v0.2.3-alpha.4'), release('v0.2.3-alpha.3')])
    expect(selectGitHubRelease(releases, mac)?.version).toBe('0.2.3-alpha.4')
  })

  it('requires a v<semver> tag and this machine’s installer on the trusted release URL', () => {
    const releases = parseGitHubReleases([
      release('0.9.0', { assets: ['BobWork-0.9.0-macos-arm64.dmg'] }),
      release('v0.8.0', { assets: ['BobWork-0.8.0-macos-x64.dmg'] }),
      release('v0.7.0', { url: name => `https://evil.example/${name}` }),
      release('v0.6.0', { url: name => `https://github.com/other/app/releases/download/v0.6.0/${name}` }),
      release('v0.5.0'),
    ])
    expect(selectGitHubRelease(releases, mac)?.version).toBe('0.5.0')
    expect(selectGitHubRelease(releases, { ...mac, arch: 'x64' })?.version).toBe('0.8.0')
    expect(selectGitHubRelease(releases, { ...mac, platform: 'win32' })).toBeUndefined()
  })

  it('selects the Windows x64 setup program from a release that carries both installers', () => {
    const releases = parseGitHubReleases([
      release('v0.3.0', { assets: ['BobWork-0.3.0-macos-arm64.dmg'] }),
      release('v0.2.9', { assets: ['BobWork-0.2.9-macos-arm64.dmg', 'BobWork-0.2.9-windows-x64.exe', 'SHA256SUMS.txt'] }),
    ])
    const windows = { ...mac, platform: 'win32' as const, arch: 'x64' }
    expect(selectGitHubRelease(releases, windows)).toMatchObject({
      version: '0.2.9', installer: { name: 'BobWork-0.2.9-windows-x64.exe' }, checksums: { name: 'SHA256SUMS.txt' },
    })
    expect(selectGitHubRelease(releases, mac)?.version).toBe('0.3.0')
    expect(selectGitHubRelease(releases, { ...windows, arch: 'arm64' })).toBeUndefined()
  })

  it('drops malformed entries individually and keeps GitHub asset digests', () => {
    const releases = parseGitHubReleases([{ tag_name: 1 }, { ...release('v1.0.0'),
      assets: [{ name: 'BobWork-1.0.0-macos-arm64.dmg', size: 3, browser_download_url: 'https://github.com/owner/app/releases/download/v1.0.0/BobWork-1.0.0-macos-arm64.dmg',
        digest: `sha256:${'A'.repeat(64)}` }] }])
    expect(releases).toHaveLength(1)
    expect(selectGitHubRelease(releases, mac)?.installer.sha256).toBe('a'.repeat(64))
    expect(parseGitHubReleases(serializeGitHubReleases(releases))).toEqual(releases)
    expect(() => parseGitHubReleases({ message: 'Not Found' })).toThrow(/not an array/u)
  })

  it('reads one entry of a shasum listing', () => {
    const text = `${'b'.repeat(64)}  BobWork-1.0.0-macos-arm64.dmg\n${'c'.repeat(64)} *other.dmg\n`
    expect(findSha256(text, 'BobWork-1.0.0-macos-arm64.dmg')).toBe('b'.repeat(64))
    expect(findSha256(text, 'other.dmg')).toBe('c'.repeat(64))
    expect(findSha256(text, 'missing.dmg')).toBeUndefined()
  })

  it('converts latest.json manifests into trusted GitHub release candidates', async () => {
    const manifest = {
      version: '0.0.5',
      channel: 'stable',
      pub_date: '2026-12-12T06:00:00Z',
      notes: 'Release notes',
      platforms: {
        'windows-x86_64': { url: 'https://untrusted.example/other.exe', sha256: 'a'.repeat(64) },
        'darwin-aarch64': { url: 'https://github.com/owner/app/releases/download/v0.0.5/BobWork-0.0.5-macos-arm64.dmg', sha256: 'b'.repeat(64) },
      },
    }
    const parsed = parseLatestManifestAsReleases(manifest, source)
    expect(selectGitHubRelease(parsed, { ...mac, platform: 'win32', arch: 'x64' })).toMatchObject({
      version: '0.0.5',
      installer: {
        name: 'BobWork-0.0.5-windows-x64.exe',
        url: 'https://github.com/owner/app/releases/download/v0.0.5/BobWork-0.0.5-windows-x64.exe',
        sha256: 'a'.repeat(64),
      },
    })
    const fetched = await fetchLatestManifestReleases(source, async () =>
      new Response(JSON.stringify(manifest), { status: 200, headers: { 'content-type': 'application/json' } }))
    expect(fetched).toEqual(parsed)
  })
})

describe('release notes summary', () => {
  it('prefers the generated changes section and strips Markdown', () => {
    const body = [
      'Bob Work 0.2.4：安装说明', '', '## 下载与安装', '1. 下载 DMG', '',
      "## What's Changed", '* feat(desktop): **check** GitHub releases by @dev in https://github.com/owner/app/pull/3',
      '* fix: see [docs](https://example.com)', '', '**Full Changelog**: https://github.com/owner/app/compare/v0.2.3...v0.2.4',
      '', '## New Contributors', '* @dev made their first contribution',
    ].join('\n')
    expect(summarizeReleaseNotes(body)).toBe('• feat(desktop): check GitHub releases\n• fix: see docs')
  })

  it('falls back to the text before the first heading and truncates long notes', () => {
    expect(summarizeReleaseNotes('First line\n\n## Install\nsteps')).toBe('First line')
    expect(summarizeReleaseNotes('x'.repeat(20), 10)).toBe(`${'x'.repeat(10)}…`)
    expect(summarizeReleaseNotes('')).toBe('')
  })
})

describe('release source', () => {
  it('reads the packaged repository from the manifest and ignores development overrides there', () => {
    expect(resolveGitHubReleaseSource({ BOB_WORK_UPDATE_API_ORIGIN: 'http://127.0.0.1:9' }, true, 'TF49/BobWork')).toEqual({
      repository: 'TF49/BobWork', apiOrigin: 'https://api.github.com', webOrigin: 'https://github.com',
    })
    expect(resolveGitHubReleaseSource({}, true, undefined)).toBeUndefined()
    expect(() => resolveGitHubReleaseSource({}, true, 'https://github.com/x/y')).toThrow(/bobWorkReleaseRepository/u)
  })

  it('records the Bob Work origin repository at packaging time unless overridden', () => {
    expect(resolveBobWorkReleaseRepository({})).toBe('TF49/BobWork')
    expect(resolveBobWorkReleaseRepository({ BOB_WORK_RELEASE_REPOSITORY: 'fork/BobWork' })).toBe('fork/BobWork')
    expect(() => resolveBobWorkReleaseRepository({ BOB_WORK_RELEASE_REPOSITORY: 'BobWork' })).toThrow(/owner\/name/u)
  })

  it('checks in development only against an explicit test server', () => {
    expect(resolveGitHubReleaseSource({}, false, undefined)).toBeUndefined()
    const local = resolveGitHubReleaseSource({ BOB_WORK_UPDATE_API_ORIGIN: 'http://127.0.0.1:8798',
      BOB_WORK_UPDATE_REPOSITORY: 'me/test', BOB_WORK_UPDATE_DOWNLOAD_DIR: '/tmp/downloads' }, false, undefined)
    expect(local).toEqual({ repository: 'me/test', apiOrigin: 'http://127.0.0.1:8798', webOrigin: 'http://127.0.0.1:8798',
      downloadDirectory: '/tmp/downloads' })
    expect(() => resolveGitHubReleaseSource({ BOB_WORK_UPDATE_API_ORIGIN: 'http://127.0.0.1:8798' }, false, undefined))
      .toThrow(/BOB_WORK_UPDATE_REPOSITORY/u)
    expect(gitHubReleasePageUrl(source, 'v1.0.0')).toBe('https://github.com/owner/app/releases/tag/v1.0.0')
  })

  it.each(['http://example.com', 'http://127.0.0.1:1/api', 'not a url'])('rejects test server origin %s', (origin) => {
    expect(() => resolveGitHubReleaseSource({ BOB_WORK_UPDATE_API_ORIGIN: origin, BOB_WORK_UPDATE_REPOSITORY: 'me/test' }, false, undefined))
      .toThrow(/BOB_WORK_UPDATE_API_ORIGIN/u)
  })
})
