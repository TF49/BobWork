import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { UpdateIdentityError } from '../src/updates/github/in-place.ts'
import { MacOSInPlaceInstaller } from '../src/updates/github/macos-in-place.ts'
import { WindowsInPlaceInstaller } from '../src/updates/github/windows-in-place.ts'

const execute = promisify(execFile)
const directories: string[] = []
afterEach(async () => {
  for (const directory of directories.splice(0)) {
    await chmod(directory, 0o700).catch(() => { /* Already removed by the test. */ })
    await rm(directory, { recursive: true, force: true })
  }
})

async function temporary(): Promise<string> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'dsh-in-place-')))
  directories.push(directory)
  return directory
}

/** Write an ad-hoc signed application whose executable records the version it was built with. */
async function application(path: string, version: string, identifier = 'com.example.in-place'): Promise<void> {
  await mkdir(join(path, 'Contents', 'MacOS'), { recursive: true })
  await mkdir(join(path, 'Contents', 'Resources'), { recursive: true })
  await writeFile(join(path, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${identifier}</string>
<key>CFBundleShortVersionString</key><string>${version}</string><key>CFBundleExecutable</key><string>Example</string>
<key>CFBundlePackageType</key><string>APPL</string></dict></plist>
`)
  await writeFile(join(path, 'Contents', 'Resources', 'version.txt'), version)
  await writeFile(join(path, 'Contents', 'MacOS', 'Example'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  await execute('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', path])
}

/** `makehybrid` writes a mountable HFS+ image in milliseconds; `create` needs several seconds. */
async function writeImage(root: string, image: string): Promise<void> {
  await execute('/usr/bin/hdiutil', ['makehybrid', '-quiet', '-hfs', '-hfs-volume-name', 'Example', '-o', image, root])
}

/** Process id that no longer runs, so a replacement starts at once. */
async function exitedProcess(): Promise<number> {
  const child = spawn('/usr/bin/true')
  await once(child, 'exit')
  if (child.pid === undefined) throw new Error('could not start a process')
  return child.pid
}

async function diskImage(directory: string, version: string, identifier?: string): Promise<string> {
  const root = join(directory, `image-${version}`)
  await application(join(root, 'Example.app'), version, identifier)
  const image = join(directory, `Example-${version}.dmg`)
  await writeImage(root, image)
  return image
}

const installedVersion = (path: string): Promise<string> => readFile(join(path, 'Contents', 'Resources', 'version.txt'), 'utf8')

describe.runIf(process.platform === 'darwin')('macOS replacement in place', { timeout: 30_000 }, () => {
  async function installed(running?: number) {
    const pid = running ?? await exitedProcess()
    const directory = await temporary()
    const applications = join(directory, 'Applications')
    const path = join(applications, 'Example.app')
    await application(path, '1.0.0')
    const launch = vi.fn(async (file: string, args: readonly string[]) => { await execute(file, [...args]) })
    const installer = new MacOSInPlaceInstaller({ executable: join(path, 'Contents', 'MacOS', 'Example'), pid, launch })
    return { directory, applications, path, launch, installer }
  }

  it('replaces the installed application only after the running process exits', async () => {
    const running = spawn('/bin/sleep', ['60'])
    try {
      const f = await installed(running.pid)
      expect(await f.installer.available()).toBe(true)
      const image = await diskImage(f.directory, '1.1.0')
      await f.installer.prepare(image, '1.1.0')
      expect(existsSync(image)).toBe(false)
      expect(await installedVersion(f.path)).toBe('1.0.0')
      const swap = f.installer.start(false)
      await new Promise((resolve) => { setTimeout(resolve, 500) })
      expect(await installedVersion(f.path)).toBe('1.0.0')
      running.kill('SIGKILL')
      await swap
      expect(await installedVersion(f.path)).toBe('1.1.0')
      expect(await readdir(f.applications)).toEqual(['Example.app'])
      await execute('/usr/bin/codesign', ['--verify', '--deep', f.path])
      expect(await f.installer.recover()).toBe(false)
    } finally { running.kill('SIGKILL') }
  })

  it('rejects another application, another version, and a broken signature, leaving nothing behind', async () => {
    const f = await installed()
    const other = await diskImage(f.directory, '1.1.0', 'com.example.other')
    await expect(f.installer.prepare(other, '1.1.0')).rejects.toThrow(UpdateIdentityError)
    const older = await diskImage(f.directory, '1.0.5')
    await expect(f.installer.prepare(older, '1.1.0')).rejects.toThrow('holds com.example.in-place 1.0.5 instead of com.example.in-place 1.1.0')
    const root = join(f.directory, 'image-1.0.5')
    await writeFile(join(root, 'Example.app', 'Contents', 'Resources', 'version.txt'), 'altered')
    const altered = join(f.directory, 'altered.dmg')
    await writeImage(root, altered)
    await expect(f.installer.prepare(altered, '1.0.5')).rejects.toThrow('broken code signature')
    expect(await readdir(f.applications)).toEqual(['Example.app'])
    expect(await installedVersion(f.path)).toBe('1.0.0')
  })

  it('keeps the installed application and reports the failure at the next launch when the swap cannot finish', async () => {
    const f = await installed()
    const image = await diskImage(f.directory, '1.1.0')
    await f.installer.prepare(image, '1.1.0')
    await rm(join(f.applications, '.Example.update', 'new.app'), { recursive: true })
    await f.installer.start(false)
    expect(await installedVersion(f.path)).toBe('1.0.0')
    expect(await f.installer.recover()).toBe(true)
    expect(await f.installer.recover()).toBe(false)
    expect(await readdir(f.applications)).toEqual(['Example.app'])
  })

  it('detaches a disk image that an interrupted copy left mounted', async () => {
    const f = await installed()
    const image = await diskImage(f.directory, '1.1.0')
    const mount = join(f.applications, '.Example.update', 'image')
    await mkdir(mount, { recursive: true })
    await execute('/usr/bin/hdiutil', ['attach', image, '-readonly', '-nobrowse', '-mountpoint', mount])
    expect(await f.installer.recover()).toBe(false)
    expect(await readdir(f.applications)).toEqual(['Example.app'])
  })

  it('is unavailable outside an application bundle and in a folder it cannot write', async () => {
    const f = await installed()
    const outside = new MacOSInPlaceInstaller({ executable: '/usr/local/bin/electron', pid: 0 })
    expect(await outside.available()).toBe(false)
    expect(await outside.recover()).toBe(false)
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await chmod(f.applications, 0o500)
    try { expect(await f.installer.available()).toBe(false) } finally { await chmod(f.applications, 0o700) }
    expect(warning).toHaveBeenCalledOnce()
    warning.mockRestore()
  })
})

describe('Windows replacement in place', () => {
  it('runs the setup program silently and reopens the application only on request', async () => {
    const launch = vi.fn(async () => {})
    const installer = new WindowsInPlaceInstaller(launch)
    await expect(installer.start(true)).rejects.toThrow('no prepared setup program')
    expect(await installer.available()).toBe(true)
    await installer.prepare('C:\\updates\\setup.exe')
    await installer.start(true)
    await installer.start(false)
    expect(launch.mock.calls).toEqual([
      ['C:\\updates\\setup.exe', ['--updated', '/S', '--force-run']],
      ['C:\\updates\\setup.exe', ['--updated', '/S']],
    ])
    await installer.discard()
    await expect(installer.start(false)).rejects.toThrow('no prepared setup program')
  })
})
