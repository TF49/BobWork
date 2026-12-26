/** Replacement of the installed application by a verified installer, without steps for the user. */
import { spawn } from 'node:child_process'

/** One platform's way to replace the installed application after this process exits. */
export interface InPlaceInstaller {
  /**
   * Remove files left by an earlier replacement. Call it once at startup, before {@link prepare}.
   * @returns Whether that replacement failed, so another attempt would probably fail as well.
   */
  recover(): Promise<boolean>
  /** @returns Whether this installation can be replaced; false leaves the installer for the user to open. */
  available(): Promise<boolean>
  /**
   * Make the update ready to be applied. Takes over the installer file, which may be gone afterwards.
   * @param installer - Installer whose SHA-256 digest was verified.
   * @param version - Release version the installer must contain.
   * @throws {UpdateIdentityError} When the installer holds another application or version, or its signature is broken.
   * @throws {Error} On a filesystem or tool failure; the installer file is kept.
   */
  prepare(installer: string, version: string): Promise<void>
  /**
   * Start the replacement, which waits for this process to exit. The child process is created before this method returns.
   * @param relaunch - Whether the application opens again after the replacement.
   * @returns After the replacement process started.
   * @throws {Error} When the replacement process cannot start.
   */
  start(relaunch: boolean): Promise<void>
  /** Remove the files of a prepared replacement that will not be applied. */
  discard(): Promise<void>
}

/** The installer does not contain the expected application, so it must neither be applied nor opened. */
export class UpdateIdentityError extends /* plain-error: only the updater catches this class */ Error {}

/** Starts a process that outlives this one; resolves once it runs. */
export type DetachedLauncher = (file: string, args: readonly string[]) => Promise<void>

/**
 * @param file - Executable path.
 * @param args - Arguments, passed without a shell.
 * @returns After the process started.
 * @throws {Error} When the process cannot be created.
 */
export function launchDetached(file: string, args: readonly string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: true })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}
