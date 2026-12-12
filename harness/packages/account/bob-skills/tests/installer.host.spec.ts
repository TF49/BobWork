/**
 * Library skill components through a stand-in plugin manager, a local library server, and the real speech service
 * with a test provider: installs in catalog order with skips, downloads and helper unpacking, rollback on failure and
 * cancellation, undoing changes while keeping shared bundles, the checks of each kind, and the component record.
 */
import { spawn } from 'node:child_process'
import type * as ChildProcess from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import SpeechToText from '@deepseek-ai/dsh-experimental-speech-to-text'
import { currentPlatform } from '../src/catalog.ts'
import type { Component } from '../src/catalog.ts'
import { applicable, ComponentInstaller, componentName, readHelperPointer } from '../src/installer.ts'
import type { Change, SkillRecord } from '../src/installer.ts'
import type { BobSkillInstallStep } from '../src/types.ts'
import { FakePluginManager, FakeSpeechProvider, PROVIDER } from './fixtures/component-fakes.ts'
import type { SpeechOperations } from './fixtures/component-fakes.ts'
import { digest, libraryServer, storedZip, temporaryDir } from './fixtures/skill-fixtures.ts'

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof ChildProcess>()
  return { ...actual, spawn: vi.fn(actual.spawn) }
})

const VOICE = '@deepseek-ai/dsh-experimental-speech-to-text-sensevoice'
const SHORTCUT = '@deepseek-ai/dsh-voice-input'
const WECHAT = '@deepseek-ai/dsh-bob-wechat'
const OTHER = '@deepseek-ai/dsh-bob-calendar'
const HELPER = 'wechat-helper'

const official = (name = VOICE): Component => ({ kind: 'official-bundle', name })
const enable = (name = SHORTCUT): Component => ({ kind: 'enable-bundle', name })
const MODEL: Component = { kind: 'model', provider: PROVIDER }
const RECORD: SkillRecord = { version: '1.0.0', components: [], changes: [], restartRequired: false }

type StepReport = Omit<BobSkillInstallStep, 'kind' | 'name'>
type Report = readonly [number, StepReport]

/** A helper package: a directory entry, a program and a note. */
const HELPER_ZIP = storedZip([['bin/', ''], ['bin/tool', '#!/bin/sh\necho hi\n'], ['README.txt', 'helper']])

async function setup(options: { readonly serviceWaitMs?: number } = {}) {
  const base = await temporaryDir('bob-skills-installer-')
  const root = join(base, 'data')
  const componentsRoot = join(base, 'components')
  const server = await libraryServer()
  const manager = new FakePluginManager()
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const state = { managerRunning: true }
  const installer = new ComponentInstaller({
    // The installer reads four plugin manager operations; the stand-in implements exactly those.
    pluginManager: () => state.managerRunning ? manager as never : undefined,
    speech: () => ctx.get('speechToText'),
  }, {
    root, componentsRoot, transport: { mirrors: [], timeoutMs: 10_000, allowLoopbackHttp: true },
    serviceWaitMs: options.serviceWaitMs ?? 5_000,
  })
  const reports: Report[] = []
  const report = (index: number, step: StepReport) => { reports.push([index, step]) }
  /** Start the speech service, with the provider registered when one is given. */
  const startSpeech = async (provider?: FakeSpeechProvider) => {
    const fiber = ctx.plugin(SpeechToText, { defaultProvider: PROVIDER, autoOrder: [PROVIDER] })
    await fiber
    const speech = ctx.get('speechToText')
    if (speech === undefined) throw new Error('the speech service did not start')
    const unregister = provider === undefined ? async () => {} : speech.register(provider)
    return { fiber, speech, unregister }
  }
  const tgz = (bytes: Uint8Array, version = '1.2.0'): Component => {
    server.serve(`/wechat-${version}.tgz`, bytes)
    return { kind: 'plugin-tgz', name: WECHAT, version, url: `${server.origin}/wechat-${version}.tgz`, sha256: digest(bytes), size: bytes.byteLength }
  }
  const helper = (zip: Uint8Array = HELPER_ZIP, version = '2.0.0'): Component => {
    server.serve(`/helper-${version}.zip`, zip)
    return { kind: 'helper-zip', id: HELPER, version, url: `${server.origin}/helper-${version}.zip`, sha256: digest(zip), size: zip.byteLength }
  }
  const signal = new AbortController().signal
  return { root, componentsRoot, server, manager, installer, reports, report, startSpeech, tgz, helper, state, signal }
}

/** Report a platform for the rest of the test. */
function onPlatformOf(platform: NodeJS.Platform): void {
  vi.mocked(spawn).mockClear()
  const spy = vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
  onTestFinished(() => { spy.mockRestore() })
}

describe('component lists', () => {
  it('keeps the components of a platform and names each by its package, helper or provider', () => {
    const local: Component = { kind: 'plugin-tgz', name: WECHAT, version: '1.0.0', url: 'https://x.test/a', sha256: 'a'.repeat(64), size: 1, platforms: ['darwin-arm64'] }
    const everywhere: Component = { kind: 'helper-zip', id: HELPER, version: '1.0.0', url: 'https://x.test/b', sha256: 'a'.repeat(64), size: 1 }
    expect(applicable([official(), local], 'win32-x64')).toEqual([official()])
    expect(applicable([official(), local], 'darwin-arm64')).toEqual([official(), local])
    expect(applicable([{ ...enable(), platforms: [currentPlatform()] }, { ...MODEL, platforms: ['none-none'] }])).toEqual([{ ...enable(), platforms: [currentPlatform()] }])
    expect(applicable(undefined)).toEqual([])
    expect([official(), local, everywhere, MODEL, enable()].map(componentName)).toEqual([VOICE, WECHAT, HELPER, PROVIDER, SHORTCUT])
  })
})

describe('installing bundles', () => {
  it('skips components already in place and reports each step', async () => {
    const t = await setup()
    t.manager.has(VOICE, true)
    t.manager.has(SHORTCUT, true)
    t.manager.has(WECHAT, true, '1.2.0')
    await t.startSpeech(new FakeSpeechProvider({ phase: 'ready' }))
    const result = await t.installer.install('voice', [official(), t.tgz(randomBytes(16)), enable(), MODEL], t.report, t.signal)
    expect(result).toEqual({ changes: [{ kind: 'none' }, { kind: 'none' }, { kind: 'none' }, { kind: 'none' }], restartRequired: false })
    expect(t.reports).toEqual([
      [0, { state: 'running' }], [0, { state: 'skipped' }], [1, { state: 'running' }], [1, { state: 'skipped' }],
      [2, { state: 'running' }], [2, { state: 'skipped' }], [3, { state: 'running' }], [3, { state: 'done' }],
    ])
    expect(t.manager.calls).toEqual([])
    expect(t.server.requests).toEqual([])
  })

  it('installs an offered official bundle and switches on installed ones, saying when a restart applies them', async () => {
    const t = await setup()
    t.manager.offer(VOICE, '0.4.0')
    t.manager.has(OTHER, false)
    t.manager.has(SHORTCUT, false)
    t.manager.restart = true
    const result = await t.installer.install('voice', [official(), official(OTHER), enable()], t.report, t.signal)
    expect(result).toEqual({
      changes: [
        { kind: 'bundle', name: VOICE, installed: true, enabled: true },
        { kind: 'bundle', name: OTHER, installed: false, enabled: true },
        { kind: 'bundle', name: SHORTCUT, installed: false, enabled: true },
      ],
      restartRequired: true,
    })
    expect(t.manager.calls).toEqual([
      { op: 'install', spec: `${VOICE}@0.4.0`, options: { enabled: true, saveExact: true, expected: { name: VOICE, version: '0.4.0' } } },
      { op: 'enable', name: OTHER },
      { op: 'enable', name: SHORTCUT },
    ])
    expect(t.reports.filter(([, step]) => step.state === 'done')).toHaveLength(3)
  })

  it('refuses a bundle the installation does not offer or has not installed, and a stopped plugin manager', async () => {
    const t = await setup()
    expect(await t.installer.install('voice', [official(OTHER)], t.report, t.signal)).toEqual({ failed: `${OTHER} is not an official bundle this Bob Work offers` })
    expect(t.reports).toEqual([[0, { state: 'running' }], [0, { state: 'failed', message: `${OTHER} is not an official bundle this Bob Work offers` }]])
    expect(await t.installer.install('voice', [enable()], t.report, t.signal)).toEqual({ failed: `${SHORTCUT} is not installed in this Bob Work` })
    t.state.managerRunning = false
    expect(await t.installer.install('voice', [official()], t.report, t.signal)).toEqual({ failed: 'the plugin manager is not running' })
  })

  it('words a change the plugin manager did not make', async () => {
    const t = await setup()
    t.manager.offer(VOICE)
    t.manager.has(SHORTCUT, false)
    const install = `install ${VOICE}@1.0.0`
    t.manager.answers.set(install, { application: 'failed', error: { code: 'operation-error', diagnostic: 'pnpm exited with 1' } })
    expect(await t.installer.install('voice', [official()], t.report, t.signal)).toEqual({ failed: `install ${VOICE}: operation-error: pnpm exited with 1` })
    t.manager.answers.set(install, { application: 'failed', error: { code: 'not-bundle' } })
    expect(await t.installer.install('voice', [official()], t.report, t.signal)).toEqual({ failed: `install ${VOICE}: not-bundle` })
    t.manager.answers.set(install, { application: 'cancelled' })
    expect(await t.installer.install('voice', [official()], t.report, t.signal)).toEqual({ failed: `install ${VOICE}: cancelled` })
    t.manager.answers.set(`enable ${SHORTCUT}`, { application: 'overridden' })
    expect(await t.installer.install('voice', [enable()], t.report, t.signal)).toEqual({ failed: `enable ${SHORTCUT}: overridden` })
    expect(t.manager.bundles.get(VOICE)?.installed).toBe(false)
  })
})

describe('installing plugin packages', () => {
  it('downloads a package once, verified, and installs it in place of another version', async () => {
    const t = await setup()
    const bytes = randomBytes(4096)
    const component = t.tgz(bytes)
    const file = join(t.root, 'downloads', 'wechat-_deepseek-ai_dsh-bob-wechat-1.2.0.tgz')
    expect(await t.installer.install('wechat', [component], t.report, t.signal))
      .toEqual({ changes: [{ kind: 'bundle', name: WECHAT, installed: true, enabled: true }], restartRequired: false })
    expect(digest(await readFile(file))).toBe(digest(bytes))
    expect(t.reports).toContainEqual([0, { state: 'running', received: 4096, total: 4096 }])
    expect(t.manager.calls).toEqual([{ op: 'install', spec: file, options: { enabled: true, expected: { name: WECHAT, version: '1.2.0' } } }])
    expect(t.manager.bundles.get(WECHAT)).toMatchObject({ installed: true, enabled: true, version: '1.2.0' })

    t.manager.calls.length = 0
    t.manager.has(WECHAT, true, '1.0.0')
    t.manager.answers.set(`remove ${WECHAT}`, { application: 'restart-required' })
    expect(await t.installer.install('wechat', [component], t.report, t.signal)).toMatchObject({ restartRequired: true })
    t.manager.has(WECHAT, false, '1.2.0')
    t.manager.answers.set(`install ${file}`, { application: 'restart-required' })
    expect(await t.installer.install('wechat', [component], t.report, t.signal)).toMatchObject({ restartRequired: true })
    t.manager.has(WECHAT, true)
    t.manager.answers.set(`remove ${WECHAT}`, { application: 'failed', error: { code: 'bundle-in-use' } })
    expect(await t.installer.install('wechat', [component], t.report, t.signal)).toEqual({ failed: `remove ${WECHAT} : bundle-in-use` })
    expect(t.manager.calls.map(call => call.op)).toEqual(['remove', 'install', 'remove', 'install', 'remove'])
    expect(t.server.requests).toEqual(['/wechat-1.2.0.tgz'])
  })

  it('downloads again over a cached file of another size, and refuses a package the catalog did not sign', async () => {
    const t = await setup()
    const bytes = randomBytes(64)
    const component = t.tgz(bytes)
    const file = join(t.root, 'downloads', 'wechat-_deepseek-ai_dsh-bob-wechat-1.2.0.tgz')
    await mkdir(join(t.root, 'downloads'), { recursive: true })
    await writeFile(file, 'stale')
    expect(await t.installer.install('wechat', [component], t.report, t.signal)).toMatchObject({ changes: [{ kind: 'bundle' }] })
    expect(digest(await readFile(file))).toBe(digest(bytes))
    t.server.serve('/wechat-2.0.0.tgz', randomBytes(64))
    const forged = { ...component, version: '2.0.0', url: `${t.server.origin}/wechat-2.0.0.tgz` }
    expect(await t.installer.install('wechat', [forged], t.report, t.signal)).toEqual({ failed: expect.stringMatching(/not the signed file$/) as string })
    t.server.serve('/wechat-3.0.0.tgz', randomBytes(65))
    const larger = { ...component, version: '3.0.0', url: `${t.server.origin}/wechat-3.0.0.tgz` }
    expect(await t.installer.install('wechat', [larger], t.report, t.signal)).toEqual({ failed: 'the download is larger than the catalog says' })
  })

  it('downloads again over a cached file of the right size but other bytes', async () => {
    const t = await setup()
    const bytes = randomBytes(64)
    const component = t.tgz(bytes)
    const file = join(t.root, 'downloads', 'wechat-_deepseek-ai_dsh-bob-wechat-1.2.0.tgz')
    await mkdir(join(t.root, 'downloads'), { recursive: true })
    await writeFile(file, randomBytes(64))
    expect(await t.installer.install('wechat', [component], t.report, t.signal)).toMatchObject({ changes: [{ kind: 'bundle' }] })
    expect(digest(await readFile(file))).toBe(digest(bytes))
    expect(t.server.requests).toEqual(['/wechat-1.2.0.tgz'])
  })
})

describe('installing helper programs', () => {
  async function unpacked(t: Awaited<ReturnType<typeof setup>>) {
    const home = join(t.componentsRoot, HELPER)
    const path = join(home, '2.0.0')
    expect(await t.installer.install('wechat', [t.helper()], t.report, t.signal))
      .toEqual({ changes: [{ kind: 'helper', id: HELPER, version: '2.0.0', path }], restartRequired: false })
    expect(await readHelperPointer(join(home, 'current.json'))).toEqual({ version: '2.0.0', path })
    expect((await readdir(home)).sort()).toEqual(['2.0.0', 'current.json'])
    return path
  }

  it('unpacks a helper in process off macOS, replacing an earlier copy of the version', async () => {
    onPlatformOf('linux')
    const t = await setup()
    await mkdir(join(t.componentsRoot, HELPER, '2.0.0'), { recursive: true })
    await writeFile(join(t.componentsRoot, HELPER, '2.0.0', 'stale.txt'), 'old')
    await mkdir(join(t.componentsRoot, HELPER, '2.0.0.staging'), { recursive: true })
    const path = await unpacked(t)
    expect(await readFile(join(path, 'bin', 'tool'), 'utf8')).toBe('#!/bin/sh\necho hi\n')
    expect((await readdir(path)).sort()).toEqual(['README.txt', 'bin'])
    expect(vi.mocked(spawn)).not.toHaveBeenCalled()
  })

  it.runIf(process.platform === 'darwin')('unpacks a helper with ditto on macOS', async () => {
    vi.mocked(spawn).mockClear()
    const t = await setup()
    const path = await unpacked(t)
    expect(await readFile(join(path, 'README.txt'), 'utf8')).toBe('helper')
    expect(vi.mocked(spawn)).toHaveBeenCalledWith('/usr/bin/ditto', ['-x', '-k', expect.any(String), `${path}.staging`], expect.anything())
  })

  it('passes on a failed ditto run on macOS', async () => {
    onPlatformOf('darwin')
    const { spawn: realSpawn } = await vi.importActual<typeof ChildProcess>('node:child_process')
    // Stand-ins for ditto, so every host runs the macOS branch: one that succeeds without unpacking, one that fails.
    const stub = (script: string) => (_command: string, _args: readonly string[], options: ChildProcess.SpawnOptions) => realSpawn(process.execPath, ['-e', script], options)
    vi.mocked(spawn).mockImplementationOnce(stub('process.exit(0)'))
    const t = await setup()
    expect(await t.installer.install('wechat', [t.helper()], t.report, t.signal)).toMatchObject({ changes: [{ kind: 'helper' }] })
    vi.mocked(spawn).mockImplementationOnce(stub('process.stderr.write("bad zip\\n"); process.exit(3)'))
    await expect(t.installer.install('wechat', [t.helper(HELPER_ZIP, '2.1.0')], t.report, t.signal)).rejects.toThrow('/usr/bin/ditto exited with 3: bad zip')
    expect(t.reports.at(-1)).toEqual([0, { state: 'failed', message: '/usr/bin/ditto exited with 3: bad zip' }])
  })

  it('refuses a helper package the catalog did not sign', async () => {
    const t = await setup()
    const component = t.helper()
    t.server.serve('/helper-2.0.0.zip', storedZip([['bin/tool', 'forged']]))
    expect(await t.installer.install('wechat', [component], t.report, t.signal)).toEqual({ failed: expect.stringMatching(/not the signed file$/) as string })
    expect(existsSync(join(t.componentsRoot, HELPER))).toBe(false)
  })

  it('refuses a helper package holding a path outside its directory', async () => {
    const t = await setup()
    expect(await t.installer.install('wechat', [t.helper(storedZip([['bin/tool', 'x'], ['../escape', 'x']]))], t.report, t.signal))
      .toEqual({ failed: 'the helper package holds the unsafe path ../escape' })
    expect(existsSync(join(t.componentsRoot, HELPER))).toBe(false)
  })
})

describe('preparing a speech model', () => {
  it('starts preparation and reports the download until the model is ready', async () => {
    const t = await setup()
    const provider = new FakeSpeechProvider()
    await t.startSpeech(provider)
    expect(await t.installer.install('voice', [MODEL], t.report, t.signal)).toEqual({ changes: [{ kind: 'none' }], restartRequired: false })
    expect(t.reports).toEqual([[0, { state: 'running' }], [0, { state: 'running', received: 5, total: 10 }], [0, { state: 'done' }]])
    expect(provider.prepares).toBe(1)
  })

  it('follows preparation already under way, and starts it from standby or after a cancellation', async () => {
    const t = await setup()
    const provider = new FakeSpeechProvider({ phase: 'downloading', resource: 'model', completedBytes: 3 })
    await t.startSpeech(provider)
    const following = t.installer.install('voice', [MODEL], t.report, t.signal)
    await vi.waitFor(() => { expect(t.reports).toContainEqual([0, { state: 'running', received: 3 }]) })
    provider.set({ phase: 'checking', startedAt: 1 })
    provider.set({ phase: 'ready' })
    expect(await following).toMatchObject({ changes: [{ kind: 'none' }] })
    expect(provider.prepares).toBe(0)
    for (const phase of ['standby', 'cancelled'] as const) {
      provider.set({ phase })
      expect(await t.installer.install('voice', [MODEL], t.report, t.signal)).toMatchObject({ changes: [{ kind: 'none' }] })
    }
    expect(provider.prepares).toBe(2)
  })

  it('skips the model when an earlier step applies only after a restart', async () => {
    const t = await setup()
    t.manager.offer(VOICE, '0.4.0')
    t.manager.restart = true
    const result = await t.installer.install('voice', [official(), MODEL], t.report, t.signal)
    expect(result).toEqual({ changes: [{ kind: 'bundle', name: VOICE, installed: true, enabled: true }], restartRequired: true })
    expect(t.reports).toContainEqual([1, { state: 'skipped' }])
    expect(t.reports.filter(([index]) => index === 1)).toEqual([[1, { state: 'skipped' }]])
  })

  it('waits for the speech service a bundle installed just before', async () => {
    const t = await setup()
    const started = t.installer.install('voice', [MODEL], t.report, t.signal)
    setTimeout(() => { void t.startSpeech(new FakeSpeechProvider({ phase: 'ready' })) }, 100)
    expect(await started).toMatchObject({ changes: [{ kind: 'none' }] })
  })

  it('gives up when the speech service does not start', async () => {
    const t = await setup({ serviceWaitMs: 0 })
    expect(await t.installer.install('voice', [MODEL], t.report, t.signal)).toEqual({ failed: 'speech recognition did not start after its bundle was installed' })
  })

  it('fails when the provider is missing, unavailable, failing, or cancelled by someone else', async () => {
    const outcome = async (provider: FakeSpeechProvider | undefined) => {
      const t = await setup()
      await t.startSpeech(provider)
      return await t.installer.install('voice', [MODEL], t.report, t.signal)
    }
    expect(await outcome(undefined)).toEqual({ failed: `speech provider ${PROVIDER} is not registered` })
    expect(await outcome(new FakeSpeechProvider({ phase: 'unavailable', reason: 'sign-in-required' })))
      .toEqual({ failed: `speech provider ${PROVIDER} is unavailable: sign-in-required` })
    const failing = new FakeSpeechProvider()
    failing.onPrepare = () => { failing.set({ phase: 'failed', message: 'not enough disk space' }) }
    expect(await outcome(failing)).toEqual({ failed: 'not enough disk space' })
    const cancelled = new FakeSpeechProvider()
    cancelled.onPrepare = () => { cancelled.set({ phase: 'cancelled' }) }
    expect(await outcome(cancelled)).toEqual({ failed: 'the model download was cancelled' })
  })

  it('fails when the speech service stops during preparation', async () => {
    const t = await setup()
    const provider = new FakeSpeechProvider()
    provider.onPrepare = () => {}
    const { fiber } = await t.startSpeech(provider)
    const installing = t.installer.install('voice', [MODEL], t.report, t.signal)
    await vi.waitFor(() => { expect(provider.prepares).toBe(1) })
    await fiber.dispose()
    expect(await installing).toEqual({ failed: 'speech recognition stopped while the model was being prepared' })
  })

  it('cancels the preparation it started when the install is cancelled, even when the provider has gone', async () => {
    for (const unregistered of [false, true]) {
      const t = await setup()
      const provider = new FakeSpeechProvider()
      provider.onPrepare = () => {}
      const { unregister } = await t.startSpeech(provider)
      const controller = new AbortController()
      const installing = t.installer.install('voice', [MODEL], t.report, controller.signal)
      await vi.waitFor(() => { expect(provider.prepares).toBe(1) })
      controller.abort(new Error('closed'))
      if (unregistered) void unregister()
      expect(await installing).toEqual({ failed: 'cancelled' })
      expect(t.reports.at(-1)).toEqual([0, { state: 'failed', message: 'cancelled' }])
      expect(provider.cancels).toBe(unregistered ? 0 : 1)
    }
  })
})

describe('rollback', () => {
  it('undoes earlier changes, latest first, when a step fails', async () => {
    const t = await setup()
    t.manager.offer(VOICE)
    t.manager.has(SHORTCUT, false)
    t.server.serve('/forged.tgz', randomBytes(32))
    const forged: Component = { kind: 'plugin-tgz', name: WECHAT, version: '1.0.0', url: `${t.server.origin}/forged.tgz`, sha256: 'f'.repeat(64), size: 32 }
    const result = await t.installer.install('wechat', [official(), enable(), t.helper(), forged], t.report, t.signal)
    expect(result).toEqual({ failed: expect.stringMatching(/not the signed file$/) as string })
    expect(t.manager.calls.map(call => call.op === 'install' ? `install ${call.spec}` : `${call.op} ${call.name}`))
      .toEqual([`install ${VOICE}@1.0.0`, `enable ${SHORTCUT}`, `disable ${SHORTCUT}`, `remove ${VOICE}`])
    expect(existsSync(join(t.componentsRoot, HELPER, '2.0.0'))).toBe(false)
    expect(existsSync(join(t.componentsRoot, HELPER, 'current.json'))).toBe(false)
    expect(t.reports.at(-1)).toEqual([3, { state: 'failed', message: expect.stringMatching(/not the signed file$/) as string }])
  })

  it('undoes earlier changes when cancelled between steps, and does nothing when cancelled before', async () => {
    const t = await setup()
    t.manager.offer(VOICE)
    const controller = new AbortController()
    const report = (index: number, step: StepReport) => {
      t.report(index, step)
      if (index === 0 && step.state === 'done') controller.abort(new Error('closed'))
    }
    expect(await t.installer.install('voice', [official(), enable()], report, controller.signal)).toEqual({ failed: 'cancelled' })
    expect(t.manager.calls.map(call => call.op)).toEqual(['install', 'remove'])
    expect(await t.installer.install('voice', [official()], t.report, controller.signal)).toEqual({ failed: 'cancelled' })
    expect(t.manager.calls).toHaveLength(2)
  })

  it('passes on an unexpected failure after undoing earlier changes', async () => {
    const t = await setup()
    t.manager.offer(VOICE)
    const report = (index: number, step: StepReport) => {
      if (index === 0 && step.state === 'done') t.manager.throws.set('list', new Error('the plugin list is unreadable'))
    }
    await expect(t.installer.install('voice', [official(), enable()], report, t.signal)).rejects.toThrow('the plugin list is unreadable')
    expect(t.manager.calls.map(call => call.op)).toEqual(['install', 'remove'])
    t.manager.throws.set('list', 'unreadable')
    await expect(t.installer.install('voice', [official()], t.report, t.signal)).rejects.toBe('unreadable')
    expect(t.reports.at(-1)).toEqual([0, { state: 'failed', message: 'unreadable' }])
  })

  it('undoes earlier changes when cancelled while waiting for the speech service', async () => {
    const t = await setup()
    t.manager.offer(VOICE)
    const controller = new AbortController()
    const installing = t.installer.install('voice', [official(), MODEL], t.report, controller.signal)
    await vi.waitFor(() => { expect(t.reports).toContainEqual([1, { state: 'running' }]) })
    controller.abort(new Error('closed'))
    expect(await installing).toEqual({ failed: 'cancelled' })
    expect(t.manager.calls.map(call => call.op)).toEqual(['install', 'remove'])
  })
})

describe('undoing changes', () => {
  it('undoes each change, keeps bundles another skill uses, and reports what could not be undone', async () => {
    const t = await setup()
    for (const name of [VOICE, WECHAT, SHORTCUT, OTHER]) t.manager.has(name, true)
    const current = join(t.componentsRoot, HELPER, '2.0.0')
    const older = join(t.componentsRoot, 'old-helper', '1.0.0')
    for (const dir of [current, older, join(t.componentsRoot, 'old-helper', '2.0.0')]) await mkdir(dir, { recursive: true })
    await writeFile(join(t.componentsRoot, HELPER, 'current.json'), JSON.stringify({ version: '2.0.0', path: current }))
    await writeFile(join(t.componentsRoot, 'old-helper', 'current.json'), JSON.stringify({ version: '2.0.0', path: join(t.componentsRoot, 'old-helper', '2.0.0') }))
    t.manager.answers.set(`remove ${WECHAT}`, { application: 'failed', error: { code: 'bundle-in-use' } })
    const changes: Change[] = [
      { kind: 'none' },
      { kind: 'helper', id: 'old-helper', version: '1.0.0', path: older },
      { kind: 'helper', id: HELPER, version: '2.0.0', path: current },
      { kind: 'bundle', name: OTHER, installed: false, enabled: false },
      { kind: 'bundle', name: SHORTCUT, installed: false, enabled: true },
      { kind: 'bundle', name: WECHAT, installed: true, enabled: true },
      { kind: 'bundle', name: VOICE, installed: true, enabled: true },
    ]
    expect(await t.installer.undo(changes, new Set([VOICE]))).toEqual([`remove ${WECHAT}: bundle-in-use`])
    expect(t.manager.calls).toEqual([{ op: 'disable', name: SHORTCUT }, { op: 'remove', name: WECHAT }])
    expect(existsSync(older)).toBe(false)
    expect(existsSync(current)).toBe(false)
    expect(existsSync(join(t.componentsRoot, HELPER, 'current.json'))).toBe(false)
    expect(await readHelperPointer(join(t.componentsRoot, 'old-helper', 'current.json'))).toMatchObject({ version: '2.0.0' })
    t.manager.throws.set(`remove ${OTHER}`, 'the profile is locked')
    expect(await t.installer.undo([{ kind: 'bundle', name: OTHER, installed: true, enabled: true }], new Set())).toEqual(['the profile is locked'])
    t.state.managerRunning = false
    expect(await t.installer.undo([{ kind: 'bundle', name: OTHER, installed: true, enabled: true }], new Set())).toEqual(['the plugin manager is not running'])
  })
})

describe('checks', () => {
  it('checks a bundle component: running, installed, switched on, at its version, and applied', async () => {
    const t = await setup()
    const tgz: Component = { kind: 'plugin-tgz', name: WECHAT, version: '1.2.0', url: 'https://x.test/a', sha256: 'a'.repeat(64), size: 1 }
    for (const component of [official(), enable(WECHAT), tgz]) {
      expect(await t.installer.check(component, RECORD)).toEqual({ status: 'fail', detail: `${componentName(component)} is not installed` })
    }
    t.manager.has(WECHAT, false, '1.2.0')
    expect(await t.installer.check(tgz, RECORD)).toEqual({ status: 'fail', detail: `${WECHAT} is switched off` })
    t.manager.has(WECHAT, true, '1.0.0')
    expect(await t.installer.check(tgz, RECORD)).toEqual({ status: 'fail', detail: `${WECHAT} is version 1.0.0, not 1.2.0` })
    t.manager.has(WECHAT, true)
    expect(await t.installer.check(tgz, RECORD)).toEqual({ status: 'fail', detail: `${WECHAT} is version ?, not 1.2.0` })
    expect(await t.installer.check(enable(WECHAT), RECORD)).toEqual({ status: 'ok' })
    expect(await t.installer.check(enable(WECHAT), { ...RECORD, restartRequired: true })).toEqual({ status: 'warn', detail: 'takes effect after Bob Work restarts' })
    t.state.managerRunning = false
    expect(await t.installer.check(official(), RECORD)).toEqual({ status: 'warn', detail: 'plugin manager is not running' })
  })

  it('checks a helper: its pointer, its directory and its version', async () => {
    const t = await setup()
    const helper: Component = { kind: 'helper-zip', id: HELPER, version: '2.0.0', url: 'https://x.test/a', sha256: 'a'.repeat(64), size: 1 }
    expect(await t.installer.check(helper, RECORD)).toEqual({ status: 'fail', detail: `${HELPER} is missing` })
    const path = join(t.componentsRoot, HELPER, '2.0.0')
    await mkdir(join(t.componentsRoot, HELPER), { recursive: true })
    await writeFile(join(t.componentsRoot, HELPER, 'current.json'), JSON.stringify({ version: '2.0.0', path }))
    expect(await t.installer.check(helper, RECORD)).toEqual({ status: 'fail', detail: `${HELPER} is missing` })
    await mkdir(path)
    expect(await t.installer.check(helper, RECORD)).toEqual({ status: 'ok' })
    expect(await t.installer.check({ ...helper, version: '2.1.0' }, RECORD)).toEqual({ status: 'warn', detail: `${HELPER} is version 2.0.0` })
  })

  it('checks a speech model by its preparation state', async () => {
    const t = await setup()
    expect(await t.installer.check(MODEL, RECORD)).toEqual({ status: 'fail', detail: 'speech recognition is not running' })
    const provider = new FakeSpeechProvider({ phase: 'ready' })
    const { unregister } = await t.startSpeech(provider)
    expect(await t.installer.check(MODEL, RECORD)).toEqual({ status: 'ok' })
    provider.set({ phase: 'failed', message: 'the model file is damaged' })
    expect(await t.installer.check(MODEL, RECORD)).toEqual({ status: 'fail', detail: 'the model file is damaged' })
    provider.set({ phase: 'downloading', resource: 'model', completedBytes: 1 })
    expect(await t.installer.check(MODEL, RECORD)).toEqual({ status: 'warn', detail: 'downloading' })
    for (const phase of ['checking', 'loading', 'waking'] as const) {
      provider.set({ phase, startedAt: 1 })
      expect(await t.installer.check(MODEL, RECORD)).toEqual({ status: 'warn', detail: phase })
    }
    provider.set({ phase: 'unprepared' })
    expect(await t.installer.check(MODEL, RECORD)).toEqual({ status: 'fail', detail: 'the model is unprepared' })
    await unregister()
    expect(await t.installer.check(MODEL, RECORD)).toEqual({ status: 'fail', detail: `speech provider ${PROVIDER} is not registered` })
  })

  it('fails a model check when the speech service ends its updates', async () => {
    const base = await temporaryDir('bob-skills-installer-')
    const stopped: SpeechOperations = { follow: async function* () {}, prepare: () => {}, cancelPreparation: async () => {} }
    const installer = new ComponentInstaller({ pluginManager: () => undefined, speech: () => stopped as never }, {
      root: base, componentsRoot: base, transport: { mirrors: [], timeoutMs: 1_000, allowLoopbackHttp: false }, serviceWaitMs: 0,
    })
    expect(await installer.check(MODEL, RECORD)).toEqual({ status: 'fail', detail: 'speech recognition stopped' })
  })
})

describe('the component record', () => {
  it('records installed skills by id and forgets removed ones', async () => {
    const t = await setup()
    expect(await t.installer.records()).toEqual({})
    const voice: SkillRecord = { version: '1.0.0', components: [official()], changes: [{ kind: 'bundle', name: VOICE, installed: true, enabled: true }], restartRequired: true }
    await t.installer.record('voice', voice)
    await t.installer.record('wechat', RECORD)
    expect(await t.installer.records()).toEqual({ voice, wechat: RECORD })
    await t.installer.record('voice', undefined)
    expect(await t.installer.records()).toEqual({ wechat: RECORD })
    const file = join(t.root, 'components.json')
    expect(await readFile(file, 'utf8')).toBe(`${JSON.stringify({ skills: { wechat: RECORD } }, null, 2)}\n`)
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600)
  })

  it('reads a helper pointer only when it names a version and a path', async () => {
    const dir = await temporaryDir('bob-skills-pointer-')
    const file = join(dir, 'current.json')
    expect(await readHelperPointer(file)).toBeUndefined()
    await writeFile(file, 'not json')
    expect(await readHelperPointer(file)).toBeUndefined()
    await writeFile(file, JSON.stringify({ version: 2, path: dir }))
    expect(await readHelperPointer(file)).toBeUndefined()
    await writeFile(file, JSON.stringify({ version: '2.0.0', path: dir, extra: true }))
    expect(await readHelperPointer(file)).toEqual({ version: '2.0.0', path: dir })
  })
})
