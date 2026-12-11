/** Updater operations the Desktop update coordinator drives; electron-updater's AppUpdater and the GitHub Releases updater both provide them. */

/** Cancels the download that belongs to one check result. */
export interface DesktopUpdateCancellation {
  cancel(): void
}

/** Fields of one check result the coordinator reads. */
export interface DesktopUpdateCheckResult {
  readonly isUpdateAvailable: boolean
  /** Feed version; when no update is available it may equal the installed version. */
  readonly updateInfo: { readonly version: string }
  /** Passed back to {@link DesktopUpdater.downloadUpdate} and cancelled when the target is retired. */
  readonly cancellationToken?: DesktopUpdateCancellation
}

/**
 * Check, download, and installation handoff for one update source.
 * `download-progress` reports percent of the current download; `update-downloaded` fires before `downloadUpdate`
 * resolves once the package is verified; `error` carries failures that happen after `quitAndInstall` returns.
 */
export interface DesktopUpdater {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  channel: string | null
  allowDowngrade: boolean
  allowPrerelease: boolean
  /** @returns The newest feed entry, or null when the source returned no result. */
  checkForUpdates(): Promise<DesktopUpdateCheckResult | null>
  /**
   * @param cancellationToken - Token from the check result whose target is downloaded.
   * @returns Paths of the verified files.
   */
  downloadUpdate(cancellationToken?: DesktopUpdateCancellation): Promise<string[]>
  /**
   * Hand the downloaded package to the platform installer and quit; asynchronous failures arrive as `error` events.
   * @param isSilent - Whether the platform installer runs without its own UI.
   * @param isForceRunAfter - Whether the application starts again after installation.
   */
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void
  on(event: 'download-progress', listener: (progress: { readonly percent: number }) => void): unknown
  on(event: 'update-downloaded', listener: (info: { readonly version: string }) => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
  off(event: 'download-progress', listener: (progress: { readonly percent: number }) => void): unknown
  off(event: 'update-downloaded', listener: (info: { readonly version: string }) => void): unknown
  off(event: 'error', listener: (error: Error) => void): unknown
}
