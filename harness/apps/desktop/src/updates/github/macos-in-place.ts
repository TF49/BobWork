/**
 * Replaces an installed macOS application with the one in a downloaded DMG.
 * Squirrel.Mac accepts only Developer ID signatures, so ad-hoc signed Bob Work builds copy the new application next to
 * the installed one while the application runs, and a detached shell script swaps the two after the process exits.
 */
import { execFile } from 'node:child_process'
import { constants, existsSync } from 'node:fs'
import { access, lstat, mkdir, readdir, rm, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { launchDetached, UpdateIdentityError, type DetachedLauncher, type InPlaceInstaller } from './in-place.ts'

/** Runs a system tool and returns its standard output. */
export type ToolRunner = (file: string, args: readonly string[]) => Promise<string>

/** Process facts and tools; tests replace the tools. */
export interface MacOSInPlaceInstallerOptions {
  /** `process.execPath` of the running application. */
  readonly executable: string
  /** Process whose exit the replacement waits for. */
  readonly pid: number
  readonly run?: ToolRunner
  readonly launch?: DetachedLauncher
}

/**
 * Arguments: process id, application path, staging directory, and `1` to open the application afterwards.
 * Both renames stay on one volume. If the second one fails, the previous application returns to its place. A failure
 * leaves a `failed` file for the next launch. The script gives up when the process still runs after two minutes.
 */
const SWAP_SCRIPT = `
pid=$1; app=$2; staging=$3; relaunch=$4; waited=0
while kill -0 "$pid" 2>/dev/null; do
  [ "$waited" -ge 600 ] && exit 1
  waited=$((waited + 1))
  sleep 0.2
done
swapped=0
if [ -d "$staging/new.app" ] && mv "$app" "$staging/old.app"; then
  if mv "$staging/new.app" "$app"; then swapped=1; else mv "$staging/old.app" "$app"; fi
fi
if [ "$swapped" = 0 ]; then : > "$staging/failed"; fi
if [ "$relaunch" = 1 ]; then open "$app"; fi
if [ "$swapped" = 1 ]; then rm -rf "$staging"; fi
`

const execute = promisify(execFile)

async function runTool(file: string, args: readonly string[]): Promise<string> {
  return (await execute(file, [...args], { maxBuffer: 16 * 1024 * 1024 })).stdout
}

/** {@link InPlaceInstaller} for an application bundle the current user owns in a writable folder. */
export class MacOSInPlaceInstaller implements InPlaceInstaller {
  private readonly run: ToolRunner
  private readonly launch: DetachedLauncher
  /** Installed bundle, or undefined when the process does not run from one. */
  private readonly application: string | undefined

  /** @param options - Running process and system tools. */
  constructor(private readonly options: MacOSInPlaceInstallerOptions) {
    this.run = options.run ?? runTool
    this.launch = options.launch ?? launchDetached
    this.application = /^(.+\.app)\/Contents\/MacOS\/[^/]+$/u.exec(options.executable)?.[1]
  }

  /** @returns Whether the last swap script reported a failure. */
  async recover(): Promise<boolean> {
    if (this.application === undefined) return false
    const failed = existsSync(join(this.paths().staging, 'failed'))
    await this.discard()
    return failed
  }

  /**
   * An application opened from its DMG, or one macOS runs from a read-only copy because it was never moved out of the
   * download folder, fails the write check.
   * @returns Whether the current user owns the installed bundle and can write its folder.
   */
  async available(): Promise<boolean> {
    if (this.application === undefined) return false
    try {
      const bundle = await lstat(this.application)
      if (!bundle.isDirectory() || bundle.uid !== process.getuid?.()) return false
      await access(this.application, constants.W_OK)
      await access(dirname(this.application), constants.W_OK)
      return true
    } catch (error) {
      console.warn('desktop update: the installed application cannot be replaced in place', error)
      return false
    }
  }

  /**
   * Copy the application out of the DMG, then check its bundle identifier, version, and code signature.
   * @param installer - Verified DMG, deleted after a successful copy.
   * @param version - Expected `CFBundleShortVersionString`.
   */
  async prepare(installer: string, version: string): Promise<void> {
    const { application, staging } = this.paths()
    const image = join(staging, 'image')
    const next = join(staging, 'new.app')
    await this.discard()
    await mkdir(image, { recursive: true, mode: 0o700 })
    try {
      // The caller verified the SHA-256 digest, so hdiutil does not checksum the image again.
      await this.run('/usr/bin/hdiutil', ['attach', installer, '-readonly', '-nobrowse', '-noautoopen', '-noverify', '-mountpoint', image])
      try {
        const applications = (await readdir(image, { withFileTypes: true })).filter(entry => entry.isDirectory() && entry.name.endsWith('.app'))
        const [source] = applications
        if (source === undefined || applications.length > 1) throw new UpdateIdentityError('desktop update: the DMG does not hold exactly one application')
        await this.run('/usr/bin/ditto', [join(image, source.name), next])
      } finally {
        await this.run('/usr/bin/hdiutil', ['detach', image, '-force'])
      }
      const expected = await this.property(application, 'CFBundleIdentifier')
      const identifier = await this.property(next, 'CFBundleIdentifier')
      const found = await this.property(next, 'CFBundleShortVersionString')
      if (identifier !== expected || found !== version) {
        throw new UpdateIdentityError(`desktop update: the DMG holds ${identifier} ${found} instead of ${expected} ${version}`)
      }
      // `--strict` would also reject Finder metadata that disk image tools add without changing the signed content.
      try { await this.run('/usr/bin/codesign', ['--verify', '--deep', next]) } catch (error) {
        throw new UpdateIdentityError('desktop update: the downloaded application has a broken code signature', { cause: error })
      }
    } catch (error) {
      await this.discard()
      throw error
    }
    await rm(installer, { force: true })
  }

  /** @param relaunch - Whether the replaced application opens afterwards. */
  async start(relaunch: boolean): Promise<void> {
    const { application, staging } = this.paths()
    await this.launch('/bin/sh', ['-c', SWAP_SCRIPT, 'bob-work-update', String(this.options.pid), application, staging, relaunch ? '1' : '0'])
  }

  /** Remove the staging directory next to the installed application, detaching a DMG that an interrupted copy left mounted in it. */
  async discard(): Promise<void> {
    if (this.application === undefined) return
    const { staging } = this.paths()
    const image = join(staging, 'image')
    if (existsSync(image) && (await stat(image)).dev !== (await stat(staging)).dev) {
      await this.run('/usr/bin/hdiutil', ['detach', image, '-force'])
    }
    await rm(staging, { recursive: true, force: true })
  }

  private paths(): { application: string; staging: string } {
    if (this.application === undefined) throw /* plain-error: callers must check available() first */ new Error('desktop update: not running from an application bundle')
    // Staging on the application's own volume makes both renames of the swap atomic.
    return { application: this.application,
      staging: join(dirname(this.application), `.${basename(this.application, '.app')}.update`) }
  }

  private async property(application: string, key: string): Promise<string> {
    return (await this.run('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', join(application, 'Contents', 'Info.plist')])).trim()
  }
}
