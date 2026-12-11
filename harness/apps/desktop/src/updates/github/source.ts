/** Where Bob Work desktop reads its releases: the GitHub repository that publishes the unsigned installers. */

/** Release feed location and the URL prefixes trusted for its pages and downloads. */
export interface GitHubReleaseSource {
  /** `owner/name`; request paths are built from it, never from response URLs. */
  readonly repository: string
  /** REST API origin, `https://api.github.com` outside development. */
  readonly apiOrigin: string
  /** Web origin serving release pages and asset downloads, `https://github.com` outside development. */
  readonly webOrigin: string
  /** Directory receiving downloaded installers; omitted uses the user's Downloads folder. */
  readonly downloadDirectory?: string
}

function repository(value: unknown, name: string): string {
  if (typeof value !== 'string' || /^[\w.-]+\/[\w.-]+$/u.exec(value)?.[0] !== value) throw new Error(`${name} must be owner/name`)
  return value
}

function loopbackOrigin(value: string, name: string): string {
  let url: URL
  try { url = new URL(value) } catch { throw new Error(`${name} must be an absolute URL`) }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))
    || url.origin !== value.replace(/\/$/u, '') || url.username !== '' || url.password !== '') {
    throw new Error(`${name} must be an HTTPS origin or a loopback HTTP origin without a path`)
  }
  return url.origin
}

/**
 * Resolve the release feed for this process.
 * Packaged applications read the public GitHub repository recorded by packaging in the manifest field
 * `bobWorkReleaseRepository`; builds packaged with an electron-updater feed have no such field and get no GitHub source.
 * Development builds check only when `BOB_WORK_UPDATE_API_ORIGIN` names a test server, which then also serves pages
 * and assets for `BOB_WORK_UPDATE_REPOSITORY`; `BOB_WORK_UPDATE_DOWNLOAD_DIR` optionally replaces the Downloads folder.
 * @param env - Desktop process environment.
 * @param packaged - Whether this is an installed application rather than a development launch.
 * @param manifestRepository - `bobWorkReleaseRepository` from the packaged application manifest.
 * @returns The feed, or undefined when this process has no GitHub update source.
 * @throws {Error} When a development override or the manifest field is malformed.
 */
export function resolveGitHubReleaseSource(
  env: NodeJS.ProcessEnv, packaged: boolean, manifestRepository: unknown,
): GitHubReleaseSource | undefined {
  if (packaged) {
    if (manifestRepository === undefined) return undefined
    return { repository: repository(manifestRepository, 'bobWorkReleaseRepository'), apiOrigin: 'https://api.github.com', webOrigin: 'https://github.com' }
  }
  const api = env.BOB_WORK_UPDATE_API_ORIGIN
  if (api === undefined || api === '') return undefined
  const origin = loopbackOrigin(api, 'BOB_WORK_UPDATE_API_ORIGIN')
  const directory = env.BOB_WORK_UPDATE_DOWNLOAD_DIR
  return { repository: repository(env.BOB_WORK_UPDATE_REPOSITORY, 'BOB_WORK_UPDATE_REPOSITORY'), apiOrigin: origin, webOrigin: origin,
    ...directory === undefined || directory === '' ? {} : { downloadDirectory: directory } }
}

/**
 * @param source - Release feed.
 * @returns Release list endpoint; the newest releases come first.
 */
export function gitHubReleasesUrl(source: GitHubReleaseSource): string {
  return `${source.apiOrigin}/repos/${source.repository}/releases?per_page=30`
}

/**
 * @param source - Release feed.
 * @param tag - Release tag such as `v0.2.4`.
 * @returns Release page built from trusted parts, ignoring response-supplied page URLs.
 */
export function gitHubReleasePageUrl(source: GitHubReleaseSource, tag: string): string {
  return `${source.webOrigin}/${source.repository}/releases/tag/${encodeURIComponent(tag)}`
}

/**
 * @param source - Release feed.
 * @param tag - Release tag that owns the asset.
 * @returns Prefix every asset download URL of that release must start with.
 */
export function gitHubAssetPrefix(source: GitHubReleaseSource, tag: string): string {
  return `${source.webOrigin}/${source.repository}/releases/download/${encodeURIComponent(tag)}/`
}
