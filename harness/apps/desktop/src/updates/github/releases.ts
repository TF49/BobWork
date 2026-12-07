/** GitHub release list parsing and selection of the installer this machine can use. */
import { rcompare, valid } from 'semver'
import { z } from 'zod'
import { gitHubAssetPrefix, gitHubReleasePageUrl, type GitHubReleaseSource } from './source.ts'

const assetSchema = z.object({
  name: z.string(),
  browser_download_url: z.string(),
  size: z.number().int().nonnegative(),
  digest: z.string().nullish(),
})
const releaseSchema = z.object({
  tag_name: z.string(),
  name: z.string().nullish(),
  draft: z.boolean(),
  prerelease: z.boolean(),
  published_at: z.string().nullish(),
  body: z.string().nullish(),
  assets: z.array(assetSchema),
})

/** One downloadable file attached to a release. */
export interface GitHubReleaseAsset {
  readonly name: string
  readonly url: string
  readonly size: number
  /** Lowercase SHA-256 hex published by GitHub for the asset, when present. */
  readonly sha256?: string
}

/** Release fields kept after JSON validation; also the persisted cache entry format. */
export interface GitHubRelease {
  readonly tag: string
  readonly name: string
  readonly draft: boolean
  readonly prerelease: boolean
  /** ISO 8601 publication time; absent for drafts. */
  readonly publishedAt?: string
  readonly body: string
  readonly assets: readonly GitHubReleaseAsset[]
}

/** The newest release that has an installer for this machine. */
export interface GitHubReleaseCandidate {
  /** Semantic version from the `v<version>` tag. */
  readonly version: string
  readonly tag: string
  readonly name: string
  readonly publishedAt?: string
  /** Release page built from the trusted source, not from the response. */
  readonly pageUrl: string
  readonly notes: string
  readonly installer: GitHubReleaseAsset
  /** `SHA256SUMS.txt` of the same release, when attached. */
  readonly checksums?: GitHubReleaseAsset
}

/** Machine and channel facts that decide which releases apply. */
export interface GitHubReleaseSelection {
  readonly source: GitHubReleaseSource
  /** `nightly` also accepts releases GitHub marks as prereleases; drafts never apply. */
  readonly channel: 'nightly' | 'stable'
  readonly platform: NodeJS.Platform
  readonly arch: string
}

function sha256(digest: string | null | undefined): string | undefined {
  const match = /^sha256:([0-9a-f]{64})$/iu.exec(digest ?? '')
  return match?.[1]?.toLowerCase()
}

/**
 * Validate a GitHub REST release list or a persisted copy of one.
 * Entries with unexpected fields are dropped individually so one malformed release does not hide the others.
 * @param value - Parsed JSON from `GET /repos/{owner}/{repo}/releases`.
 * @returns Releases in response order.
 * @throws {Error} If the document is not an array.
 */
export function parseGitHubReleases(value: unknown): GitHubRelease[] {
  if (!Array.isArray(value)) throw new Error('desktop update: GitHub release list is not an array')
  return value.flatMap((entry): GitHubRelease[] => {
    const parsed = releaseSchema.safeParse(entry)
    if (!parsed.success) return []
    const release = parsed.data
    return [{
      tag: release.tag_name,
      name: release.name ?? release.tag_name,
      draft: release.draft,
      prerelease: release.prerelease,
      ...release.published_at == null ? {} : { publishedAt: release.published_at },
      body: release.body ?? '',
      assets: release.assets.map((asset) => {
        const digest = sha256(asset.digest)
        return { name: asset.name, url: asset.browser_download_url, size: asset.size, ...digest === undefined ? {} : { sha256: digest } }
      }),
    }]
  })
}

/**
 * Convert validated releases back to the REST field names, so a persisted cache reuses {@link parseGitHubReleases}.
 * @param releases - Validated releases.
 * @returns JSON-serializable list in GitHub REST field names.
 */
export function serializeGitHubReleases(releases: readonly GitHubRelease[]): unknown[] {
  return releases.map(release => ({
    tag_name: release.tag,
    name: release.name,
    draft: release.draft,
    prerelease: release.prerelease,
    published_at: release.publishedAt ?? null,
    body: release.body,
    assets: release.assets.map(asset => ({ name: asset.name, browser_download_url: asset.url, size: asset.size,
      digest: asset.sha256 === undefined ? null : `sha256:${asset.sha256}` })),
  }))
}

/**
 * @param version - Release version.
 * @param selection - Machine facts.
 * @returns Installer file name published by the release workflow, or undefined on unsupported platforms.
 */
export function gitHubInstallerName(version: string, selection: Pick<GitHubReleaseSelection, 'platform' | 'arch'>): string | undefined {
  if (selection.platform === 'darwin' && ['arm64', 'x64'].includes(selection.arch)) return `BobWork-${version}-macos-${selection.arch}.dmg`
  if (selection.platform === 'win32' && selection.arch === 'x64') return `BobWork-${version}-windows-x64.exe`
  return undefined
}

/**
 * Pick the highest semantic version among published releases that carry this machine's installer.
 * Drafts are always skipped; GitHub prereleases are skipped on the stable channel. Tags must be `v<semver>`,
 * and asset URLs must belong to the same release on the trusted web origin.
 * @param releases - Validated release list.
 * @param selection - Channel, platform, architecture, and trusted source.
 * @returns The newest applicable release, whether or not it is newer than the installed version.
 */
export function selectGitHubRelease(
  releases: readonly GitHubRelease[], selection: GitHubReleaseSelection,
): GitHubReleaseCandidate | undefined {
  const candidates = releases.flatMap((release): GitHubReleaseCandidate[] => {
    if (release.draft || (release.prerelease && selection.channel !== 'nightly')) return []
    const version = release.tag.startsWith('v') ? valid(release.tag.slice(1)) : null
    if (version === null || `v${version}` !== release.tag) return []
    const installerName = gitHubInstallerName(version, selection)
    const prefix = gitHubAssetPrefix(selection.source, release.tag)
    const trusted = (name: string): GitHubReleaseAsset | undefined =>
      release.assets.find(asset => asset.name === name && asset.url === `${prefix}${encodeURIComponent(name)}`)
    const installer = installerName === undefined ? undefined : trusted(installerName)
    if (installer === undefined) return []
    const checksums = trusted('SHA256SUMS.txt')
    return [{
      version, tag: release.tag, name: release.name,
      ...release.publishedAt === undefined ? {} : { publishedAt: release.publishedAt },
      pageUrl: gitHubReleasePageUrl(selection.source, release.tag),
      notes: release.body, installer,
      ...checksums === undefined ? {} : { checksums },
    }]
  })
  return candidates.sort((left, right) => rcompare(left.version, right.version))[0]
}

/**
 * Read one entry of a `shasum -a 256` listing.
 * @param text - `SHA256SUMS.txt` contents.
 * @param name - File name to look up.
 * @returns Lowercase hex digest, or undefined when the file is not listed.
 */
export function findSha256(text: string, name: string): string | undefined {
  for (const line of text.split(/\r?\n/u)) {
    const match = /^([0-9a-f]{64}) [ *](.+)$/iu.exec(line.trim())
    if (match?.[2] === name) return match[1]?.toLowerCase()
  }
  return undefined
}

const CHANGES_HEADING = /^#{1,3}\s*(?:更新内容|更新说明|变更|What's Changed|Changes|Changelog)\s*$/iu

/**
 * Reduce Markdown release notes to short plain text for the update dialog.
 * Prefers the section under a changes heading (such as GitHub's generated "What's Changed"); otherwise uses the
 * text before the first heading.
 * @param body - Release body in GitHub Markdown.
 * @param limit - Maximum characters kept before an ellipsis.
 * @returns Plain text, empty when the body has no usable text.
 */
export function summarizeReleaseNotes(body: string, limit = 600): string {
  const lines = body.replace(/<!--[\s\S]*?-->/gu, '').split(/\r?\n/u)
  const heading = lines.findIndex(line => CHANGES_HEADING.test(line.trim()))
  const section: string[] = []
  for (const line of heading >= 0 ? lines.slice(heading + 1) : lines) {
    if (/^#{1,6}\s/u.test(line.trim())) {
      if (heading >= 0 || section.some(entry => entry.trim() !== '')) break
      continue
    }
    section.push(line)
  }
  const text = section.filter(line => !/^\*\*Full Changelog\*\*/u.test(line.trim())).map(line => line
    .replace(/^\s*[-*+]\s+/u, '• ')
    .replace(/ by @[\w-]+ in https?:\/\/\S+$/u, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/\*\*|__|`/gu, '')
    .trimEnd())
    .join('\n').replace(/\n{3,}/gu, '\n\n').trim()
  return text.length <= limit ? text : `${text.slice(0, limit).trimEnd()}…`
}
