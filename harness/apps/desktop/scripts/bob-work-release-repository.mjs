/**
 * GitHub repository whose Releases a packaged Bob Work desktop checks for updates.
 *
 * Builds without an electron-updater feed (the unsigned DMG the Bob Work release workflow publishes) record it in the
 * packaged manifest as `bobWorkReleaseRepository`; the application reads only that field and never guesses one.
 */

/** Repository of the Bob Work `origin` remote, which publishes the DMG releases. */
export const BOB_WORK_RELEASE_REPOSITORY = 'd100000/BobWork'

/** Environment variable that overrides the repository, for example in a fork. */
export const BOB_WORK_RELEASE_REPOSITORY_ENV = 'BOB_WORK_RELEASE_REPOSITORY'

/**
 * @param {NodeJS.ProcessEnv} env - Packaging environment.
 * @returns {string} `owner/name` recorded in the packaged manifest.
 */
export function resolveBobWorkReleaseRepository(env) {
  const value = env[BOB_WORK_RELEASE_REPOSITORY_ENV] || BOB_WORK_RELEASE_REPOSITORY
  if (/^[\w.-]+\/[\w.-]+$/u.exec(value)?.[0] !== value) {
    throw new Error(`${BOB_WORK_RELEASE_REPOSITORY_ENV} must be owner/name`)
  }
  return value
}
