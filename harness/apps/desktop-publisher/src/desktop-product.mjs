/** Product identity shared by packaging, release metadata and the installed Desktop application. */

/**
 * Application name: the macOS bundle and executable, the Windows executable and install folder, and the
 * packaged `productName` from which Electron derives `app.name` and the userData folder.
 */
export const DESKTOP_PRODUCT_NAME = 'Bob Work'

/**
 * Bundle identifier of local and unsigned builds. Signed builds read `DSH_DESKTOP_APP_ID` from release settings.
 * It differs from the legacy Tauri app's `com.bobapi.bobwork`, so the two never share macOS preferences or grants.
 */
export const DESKTOP_UNSIGNED_APP_ID = 'com.bobapi.bobwork.harness'

/** Lowercase prefix of installer, update payload and blockmap filenames. */
export const DESKTOP_ARTIFACT_PREFIX = 'bob-work'

/**
 * Name a release artifact without qualification suffix or extension.
 * @param {string} version Build version.
 * @param {string} target Release target, such as `mac-arm64` or `win-x64`.
 * @returns {string} Filename stem shared by installers, update payloads and blockmaps.
 */
export function desktopArtifactBase(version, target) {
  return `${DESKTOP_ARTIFACT_PREFIX}-${version}-${target}`
}
