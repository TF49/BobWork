/**
 * Shell-locale copy for GitHub release prompts: the available-release choice, the downloaded-installer confirmation,
 * and the up-to-date detail.
 */
import { desktopUpdateReadyConfirmation, formatDesktopMessage, type DesktopLocale } from './locale.ts'
import { summarizeReleaseNotes, type GitHubReleaseCandidate } from './updates/github/releases.ts'

/** Choices offered for an available release, in button order; closing the dialog means `later`. */
export const RELEASE_PROMPT_CHOICES = ['download', 'page', 'skip', 'later'] as const

/** One answer to the available-release prompt. */
export type ReleasePromptChoice = typeof RELEASE_PROMPT_CHOICES[number]

/**
 * @param iso - ISO 8601 publication time from GitHub.
 * @param locale - Shell locale.
 * @returns Local calendar date, such as `2026年12月7日`, or the raw value when it does not parse.
 */
export function formatReleaseDate(iso: string | undefined, locale: DesktopLocale): string {
  if (iso === undefined) return '—'
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : new Intl.DateTimeFormat(locale.id, { dateStyle: 'long' }).format(date)
}

/**
 * Dialog content announcing a newer release: version, publication date, installed version, and summarized notes.
 * @param locale - Shell locale.
 * @param release - Checked release newer than the installed version.
 * @param currentVersion - Installed version.
 * @param inPlace - Whether the application installs the download itself instead of handing the user an installer.
 * @returns Message, detail, and buttons whose indexes follow {@link RELEASE_PROMPT_CHOICES}; the close control is `later`.
 */
export function releaseAvailablePrompt(locale: DesktopLocale, release: GitHubReleaseCandidate, currentVersion: string, inPlace = false): {
  message: string
  detail: string
  buttons: string[]
  cancelId: number
} {
  const { messages } = locale
  const notes = summarizeReleaseNotes(release.notes)
  const date = formatReleaseDate(release.publishedAt, locale)
  const facts = formatDesktopMessage(messages.updateReleaseDetail, { date, current: currentVersion })
  return {
    message: formatDesktopMessage(messages.updateAvailable, { version: release.version }),
    detail: notes === '' ? facts : `${facts}\n\n${messages.updateReleaseNotes}\n${notes}`,
    buttons: [
      inPlace ? messages.updateDownload : messages.updateDownloadInstaller, messages.updateOpenReleasePage, messages.updateSkipVersion,
    ],
    cancelId: RELEASE_PROMPT_CHOICES.indexOf('later'),
  }
}

/**
 * @param response - Button index returned by the update dialog.
 * @returns The chosen action; unknown indexes mean `later`.
 */
export function releasePromptChoice(response: number): ReleasePromptChoice {
  return RELEASE_PROMPT_CHOICES[response] ?? 'later'
}

/**
 * Confirmation for an update the application installs itself: what the restart does, what happens without it, and the summarized notes.
 * @param locale - Shell locale.
 * @param version - Prepared version.
 * @param release - Details of that version, when the last check still holds them.
 * @param platform - Operating system presenting the confirmation.
 * @returns Title and detail.
 */
export function updateReadyConfirmation(locale: DesktopLocale, version: string, release: GitHubReleaseCandidate | undefined,
  platform: NodeJS.Platform): { message: string; detail: string } {
  const { message, detail } = desktopUpdateReadyConfirmation(locale.messages, version, platform)
  const notes = release === undefined ? '' : summarizeReleaseNotes(release.notes)
  return { message, detail: [`${detail}\n${locale.messages.updateOnQuitDetail}`,
    ...notes === '' ? [] : [`${locale.messages.updateReleaseNotes}\n${notes}`]].join('\n\n') }
}

/**
 * Confirmation shown after the installer was downloaded and verified.
 * @param locale - Shell locale.
 * @param version - Downloaded version.
 * @param folder - Directory holding the installer, as displayed to the user.
 * @param application - Application name the user drags out of a macOS DMG.
 * @param platform - Platform of the installer: Windows runs a setup program, other platforms open a DMG.
 * @returns Title and replacement instructions.
 */
export function installerReadyConfirmation(locale: DesktopLocale, version: string, folder: string, application: string,
  platform: NodeJS.Platform): { message: string; detail: string } {
  return {
    message: formatDesktopMessage(locale.messages.updateInstallerReadyTitle, { version }),
    detail: platform === 'win32'
      ? formatDesktopMessage(locale.messages.updateInstallerReadyDetailWindows, { folder })
      : formatDesktopMessage(locale.messages.updateInstallerReadyDetail, { folder, app: application }),
  }
}

/**
 * Detail for the up-to-date result, naming the newest published release when one is known.
 * @param locale - Shell locale.
 * @param currentVersion - Installed version.
 * @param latest - Newest applicable release from the last check.
 * @returns Detail text.
 */
export function upToDateDetail(locale: DesktopLocale, currentVersion: string, latest: GitHubReleaseCandidate | undefined): string {
  return latest === undefined
    ? formatDesktopMessage(locale.messages.updateCurrentDetail, { version: currentVersion })
    : formatDesktopMessage(locale.messages.updateLatestReleaseDetail,
      { version: currentVersion, latest: latest.version, date: formatReleaseDate(latest.publishedAt, locale) })
}

/**
 * @param executable - `process.execPath` of the running application.
 * @param fallback - Name used outside a macOS application bundle.
 * @returns The `.app` bundle name without its extension, which is the item the DMG asks the user to drag.
 */
export function applicationBundleName(executable: string, fallback: string): string {
  return /([^/]+)\.app\/Contents\/MacOS\/[^/]+$/u.exec(executable)?.[1] ?? fallback
}

/**
 * @param path - Absolute directory.
 * @param home - User home directory.
 * @returns The path with the home directory shortened to `~`.
 */
export function displayFolder(path: string, home: string): string {
  return home !== '' && (path === home || path.startsWith(`${home}/`)) ? `~${path.slice(home.length)}` : path
}
