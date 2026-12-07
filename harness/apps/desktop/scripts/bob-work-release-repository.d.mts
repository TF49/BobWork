/** Repository of the Bob Work `origin` remote, which publishes the DMG releases. */
export const BOB_WORK_RELEASE_REPOSITORY: 'd100000/BobWork'

/** Environment variable that overrides the repository, for example in a fork. */
export const BOB_WORK_RELEASE_REPOSITORY_ENV: 'BOB_WORK_RELEASE_REPOSITORY'

/**
 * @param env - Packaging environment.
 * @returns `owner/name` recorded in the packaged manifest.
 */
export function resolveBobWorkReleaseRepository(env: NodeJS.ProcessEnv): string
