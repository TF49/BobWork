/** Runs the downloaded Windows setup program silently over the installed copy. */
import { launchDetached, type DetachedLauncher, type InPlaceInstaller } from './in-place.ts'

/** {@link InPlaceInstaller} for the per-user NSIS installation, which needs no administrator rights. */
export class WindowsInPlaceInstaller implements InPlaceInstaller {
  private installer: string | undefined

  /** @param launch - Process launcher; tests replace it. */
  constructor(private readonly launch: DetachedLauncher = launchDetached) {}

  /** @returns Always false: a setup program that fails leaves no trace here. */
  recover(): Promise<boolean> { return Promise.resolve(false) }

  /** @returns Always true: the setup program finds the installed copy by its registry entry. */
  available(): Promise<boolean> { return Promise.resolve(true) }

  /** @param installer - Verified setup program, kept until it has run. */
  prepare(installer: string): Promise<void> {
    this.installer = installer
    return Promise.resolve()
  }

  /**
   * Pass the arguments electron-updater uses for a silent update of the same installer.
   * @param relaunch - Whether the setup program opens the application afterwards.
   */
  async start(relaunch: boolean): Promise<void> {
    if (this.installer === undefined) throw /* plain-error: callers must call prepare() first */ new Error('desktop update: no prepared setup program')
    await this.launch(this.installer, ['--updated', '/S', ...relaunch ? ['--force-run'] : []])
  }

  /** @returns After forgetting the setup program; its file stays with the updater's download directory. */
  discard(): Promise<void> {
    this.installer = undefined
    return Promise.resolve()
  }
}
