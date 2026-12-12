/**
 * Components of library skills: installing them in catalog order with rollback, removing what an install changed, and
 * the checks that say whether each one is still in place. The record of what each install changed lives in
 * `<root>/components.json`; removal undoes only those changes, and leaves a bundle another installed skill uses.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { unzipSync } from 'fflate'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import type { ChangeResult, PluginManager } from '@deepseek-ai/dsh-plugin-manager'
import type SpeechToText from '@deepseek-ai/dsh-experimental-speech-to-text'
import type { SpeechProviderId } from '@deepseek-ai/dsh-experimental-speech-to-text'
import { currentPlatform, onPlatform } from './catalog.ts'
import type { Component } from './catalog.ts'
import { download } from './library.ts'
import type { LibraryTransport, ReadFailure } from './library.ts'
import { safePath } from './package.ts'
import type { BobSkillCheckResult, BobSkillInstallStep } from './types.ts'

/** Services an install uses; each is looked up when a step needs it, since an earlier step may have just loaded it. */
export interface InstallerServices {
  pluginManager(): PluginManager | undefined
  speech(): SpeechToText | undefined
}

/** Settings of the installer. */
export interface InstallerOptions {
  /** Directory of the record and the download cache. */
  readonly root: string
  /** Directory helper programs are unpacked into, one directory per helper and version. */
  readonly componentsRoot: string
  readonly transport: LibraryTransport
  /** Milliseconds to wait for a service a just-installed bundle provides. */
  readonly serviceWaitMs: number
}

/** What one install step changed, so removal undoes exactly that. */
export type Change =
  | { readonly kind: 'bundle'; readonly name: string; readonly installed: boolean; readonly enabled: boolean }
  | { readonly kind: 'helper'; readonly id: string; readonly version: string; readonly path: string }
  | { readonly kind: 'none' }

/** The record of one installed library skill. */
export interface SkillRecord {
  readonly version: string
  readonly components: readonly Component[]
  readonly changes: readonly Change[]
  /** Whether a bundle change takes effect only after Bob Work restarts. */
  readonly restartRequired: boolean
}

interface Record_ {
  readonly skills: Readonly<Record<string, SkillRecord>>
}

/** Where a helper program's current version is: `<componentsRoot>/<id>/current.json`. */
export interface HelperPointer {
  readonly version: string
  /** Absolute directory the helper was unpacked into. */
  readonly path: string
}

/** Thrown inside a step: the install stops and undoes what it changed. */
class StepFailure extends Error {}

function failure(read: ReadFailure): StepFailure {
  return new StepFailure(read.status === 'too-large' ? 'the download is larger than the catalog says' : read.message)
}

function changeText(result: ChangeResult): string {
  const error = result.error
  if (error === undefined) return result.application
  return error.diagnostic === undefined ? error.code : `${error.code}: ${error.diagnostic}`
}

/** Whether a plugin manager change took effect now or at the next start. */
function applied(result: ChangeResult): boolean {
  return result.error === undefined && (result.application === 'applied' || result.application === 'restart-required')
}

/**
 * The components that apply on this platform.
 * @param components - a catalog entry's components.
 * @param platform - the running platform.
 * @returns those whose platform list admits it.
 */
export function applicable(components: readonly Component[] | undefined, platform = currentPlatform()): Component[] {
  return (components ?? []).filter(component => onPlatform(component.platforms, platform))
}

/**
 * The name a component's step is listed under.
 * @param component - the component.
 * @returns its package, helper or provider name.
 */
export function componentName(component: Component): string {
  switch (component.kind) {
    case 'official-bundle':
    case 'plugin-tgz':
    case 'enable-bundle':
      return component.name
    case 'helper-zip': return component.id
    case 'model': return component.provider
  }
}

/** Whether a download left by an earlier install is the component's file, by size and digest. */
async function cached(file: string, expected: { readonly size: number; readonly sha256: string }): Promise<boolean> {
  if (!existsSync(file) || (await stat(file)).size !== expected.size) return false
  return createHash('sha256').update(await readFile(file)).digest('hex') === expected.sha256
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve() }, ms)
    const stop = (): void => { clearTimeout(timer); reject(signal.reason as Error) }
    signal.addEventListener('abort', stop, { once: true })
  })
}

function run(command: string, args: readonly string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
    child.once('error', reject)
    child.once('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`${command} exited with ${String(code)}: ${stderr.trim()}`))
    })
  })
}

/** Installs, removes and checks the components of library skills. */
export class ComponentInstaller {
  constructor(private readonly services: InstallerServices, private readonly options: InstallerOptions) {}

  private get recordPath(): string { return join(this.options.root, 'components.json') }

  /**
   * Read the record of installed library skills.
   * @returns each skill's record by id; an absent or unreadable record reads as empty.
   */
  async records(): Promise<Readonly<Record<string, SkillRecord>>> {
    let text: string
    try {
      text = await readFile(this.recordPath, 'utf8')
    } catch (_absent) {
      // No library skill with components was installed yet.
      return {}
    }
    const parsed = JSON.parse(text) as Record_
    return parsed.skills
  }

  private async save(skills: Readonly<Record<string, SkillRecord>>): Promise<void> {
    await writeFileAtomic(this.recordPath, `${JSON.stringify({ skills } satisfies Record_, null, 2)}\n`, { mode: 0o600 })
  }

  /**
   * Record a skill as installed, or forget it.
   * @param id - the skill id.
   * @param record - its record; absent forgets it.
   */
  async record(id: string, record: SkillRecord | undefined): Promise<void> {
    const { [id]: _previous, ...rest } = await this.records()
    await this.save(record === undefined ? rest : { ...rest, [id]: record })
  }

  private manager(): PluginManager {
    const manager = this.services.pluginManager()
    if (manager === undefined) throw new StepFailure('the plugin manager is not running')
    return manager
  }

  private async bundle(
    name: string,
  ): Promise<{ installed: boolean; enabled: boolean; version?: string; target?: { spec: string; version: string } } | undefined> {
    const row = (await this.manager().listBundles()).find(item => item.name === name)
    if (row === undefined) return undefined
    return {
      installed: row.installed, enabled: row.enabled, ...row.version === undefined ? {} : { version: row.version },
      ...row.installTarget === undefined ? {} : { target: row.installTarget },
    }
  }

  private async change(operation: Promise<ChangeResult>, what: string): Promise<boolean> {
    const result = await operation
    if (!applied(result)) throw new StepFailure(`${what}: ${changeText(result)}`)
    return result.application === 'restart-required'
  }

  /**
   * Install components in order. A failed or cancelled step undoes every earlier change before the failure returns.
   * @param id - the skill id, naming the download cache files.
   * @param components - the components that apply on this platform.
   * @param report - receives each step's state as it changes.
   * @param signal - cancellation.
   * @returns the changes and whether a restart is needed, or the failed step's message.
   */
  async install(
    id: string, components: readonly Component[], report: (index: number, step: Omit<BobSkillInstallStep, 'kind' | 'name'>) => void, signal: AbortSignal,
  ): Promise<{ readonly changes: Change[]; readonly restartRequired: boolean } | { readonly failed: string }> {
    const changes: Change[] = []
    let restartRequired = false
    for (const [index, component] of components.entries()) {
      // The model's provider starts only once a restart applies the bundles before it; the skill's checks offer its download then.
      if (component.kind === 'model' && restartRequired) {
        report(index, { state: 'skipped' })
        continue
      }
      report(index, { state: 'running' })
      try {
        signal.throwIfAborted()
        const outcome = await this.step(id, component, (received, total) => {
          report(index, { state: 'running', received, ...total === undefined ? {} : { total } })
        }, signal)
        changes.push(outcome.change)
        restartRequired ||= outcome.restart
        report(index, { state: outcome.change.kind === 'none' && outcome.skipped ? 'skipped' : 'done' })
      } catch (error) {
        const message = signal.aborted ? 'cancelled' : error instanceof Error ? error.message : String(error)
        report(index, { state: 'failed', message })
        await this.undo(changes.toReversed(), new Set())
        if (!(error instanceof StepFailure) && !signal.aborted) throw error
        return { failed: message }
      }
    }
    return { changes, restartRequired }
  }

  private async step(
    skill: string, component: Component, progress: (received: number, total: number | undefined) => void, signal: AbortSignal,
  ): Promise<{ readonly change: Change; readonly restart: boolean; readonly skipped: boolean }> {
    switch (component.kind) {
      case 'official-bundle': {
        const row = await this.bundle(component.name)
        if (row?.installed === true) {
          if (row.enabled) return { change: { kind: 'none' }, restart: false, skipped: true }
          const restart = await this.change(this.manager().setBundleEnabled(component.name, true), `enable ${component.name}`)
          return { change: { kind: 'bundle', name: component.name, installed: false, enabled: true }, restart, skipped: false }
        }
        if (row?.target === undefined) throw new StepFailure(`${component.name} is not an official bundle this Bob Work offers`)
        const restart = await this.change(this.manager().installBundle(row.target.spec, {
          enabled: true, saveExact: true, expected: { name: component.name, version: row.target.version },
        }), `install ${component.name}`)
        return { change: { kind: 'bundle', name: component.name, installed: true, enabled: true }, restart, skipped: false }
      }
      case 'plugin-tgz': {
        const row = await this.bundle(component.name)
        if (row?.installed === true && row.version === component.version && row.enabled) {
          return { change: { kind: 'none' }, restart: false, skipped: true }
        }
        const file = join(this.options.root, 'downloads', `${skill}-${component.name.replace(/[@/]/gu, '_')}-${component.version}.tgz`)
        const fetched = await cached(file, component)
          ? file
          : await download(component.url, component, file, this.options.transport, progress, signal)
        if (typeof fetched !== 'string') throw failure(fetched)
        const removal = row?.installed === true
          && await this.change(this.manager().removeBundle(component.name), `remove ${component.name} ${row.version ?? ''}`)
        // The install runs even when the removal waits for a restart.
        const install = await this.change(this.manager().installBundle(fetched, {
          enabled: true, expected: { name: component.name, version: component.version },
        }), `install ${component.name}`)
        return { change: { kind: 'bundle', name: component.name, installed: true, enabled: true }, restart: removal || install, skipped: false }
      }
      case 'helper-zip': {
        const zip = join(this.options.root, 'downloads', `${skill}-${component.id}-${component.version}.zip`)
        const fetched = await download(component.url, component, zip, this.options.transport, progress, signal)
        if (typeof fetched !== 'string') throw failure(fetched)
        const path = await this.unpackHelper(component.id, component.version, fetched)
        return { change: { kind: 'helper', id: component.id, version: component.version, path }, restart: false, skipped: false }
      }
      case 'model': {
        await this.prepareModel(component.provider, progress, signal)
        return { change: { kind: 'none' }, restart: false, skipped: false }
      }
      case 'enable-bundle': {
        const row = await this.bundle(component.name)
        if (row?.installed !== true) throw new StepFailure(`${component.name} is not installed in this Bob Work`)
        if (row.enabled) return { change: { kind: 'none' }, restart: false, skipped: true }
        const restart = await this.change(this.manager().setBundleEnabled(component.name, true), `enable ${component.name}`)
        return { change: { kind: 'bundle', name: component.name, installed: false, enabled: true }, restart, skipped: false }
      }
    }
  }

  /** Unpack a verified helper zip into its version directory and point `current.json` at it. */
  private async unpackHelper(id: string, version: string, zip: string): Promise<string> {
    const bytes = await readFile(zip)
    // List names first: every path must stay inside the helper's directory.
    const names: string[] = []
    unzipSync(bytes, { filter: (file) => { names.push(file.name); return false } })
    const unsafe = names.find(name => !safePath(name.endsWith('/') ? name.slice(0, -1) : name))
    if (unsafe !== undefined) throw new StepFailure(`the helper package holds the unsafe path ${unsafe}`)
    const home = join(this.options.componentsRoot, id)
    const target = join(home, version)
    const staging = `${target}.staging`
    await rm(staging, { recursive: true, force: true })
    await mkdir(staging, { recursive: true })
    if (process.platform === 'darwin') {
      // ditto keeps the modes, extended attributes and code signatures an app bundle needs.
      await run('/usr/bin/ditto', ['-x', '-k', zip, staging])
    } else {
      const files = unzipSync(bytes)
      for (const [name, data] of Object.entries(files)) {
        if (name.endsWith('/')) continue
        const path = join(staging, name)
        await mkdir(join(path, '..'), { recursive: true })
        await writeFileAtomic(path, data, { mode: 0o644 })
      }
    }
    await rm(target, { recursive: true, force: true })
    await rename(staging, target)
    await writeFileAtomic(join(home, 'current.json'), `${JSON.stringify({ version, path: target } satisfies HelperPointer)}\n`, { mode: 0o644 })
    return target
  }

  private async speech(signal: AbortSignal): Promise<SpeechToText> {
    const deadline = Date.now() + this.options.serviceWaitMs
    for (;;) {
      const speech = this.services.speech()
      if (speech !== undefined) return speech
      if (Date.now() > deadline) throw new StepFailure('speech recognition did not start after its bundle was installed')
      await delay(250, signal)
    }
  }

  private async prepareModel(
    provider: string, progress: (received: number, total: number | undefined) => void, signal: AbortSignal,
  ): Promise<void> {
    const speech = await this.speech(signal)
    const id = provider as SpeechProviderId
    const watch = new AbortController()
    const stop = (): void => { watch.abort() }
    signal.addEventListener('abort', stop, { once: true })
    try {
      let started = false
      for await (const snapshot of speech.follow(watch.signal)) {
        const view = snapshot.providers.find(item => item.id === id)
        if (view === undefined) throw new StepFailure(`speech provider ${provider} is not registered`)
        const state = view.preparation
        if (state.phase === 'ready') return
        if (state.phase === 'failed') throw new StepFailure(state.message)
        if (state.phase === 'unavailable') throw new StepFailure(`speech provider ${provider} is unavailable: ${state.reason}`)
        if (state.phase === 'downloading') progress(state.completedBytes, state.totalBytes)
        if (!started && (state.phase === 'unprepared' || state.phase === 'cancelled' || state.phase === 'standby')) {
          started = true
          speech.prepare(id)
        } else if (started && state.phase === 'cancelled') {
          throw new StepFailure('the model download was cancelled')
        }
      }
      signal.throwIfAborted()
      throw new StepFailure('speech recognition stopped while the model was being prepared')
    } catch (error) {
      if (signal.aborted) await speech.cancelPreparation(id).catch(() => undefined)
      throw error
    } finally {
      signal.removeEventListener('abort', stop)
    }
  }

  /**
   * Undo changes, latest first, leaving bundles listed in `keep`. Failures are logged by the caller's report only;
   * each change is attempted.
   * @param changes - the changes, latest first.
   * @param keep - bundle names another installed skill still uses.
   * @returns the messages of changes that could not be undone.
   */
  async undo(changes: readonly Change[], keep: ReadonlySet<string>): Promise<string[]> {
    const problems: string[] = []
    for (const change of changes) {
      try {
        switch (change.kind) {
          case 'bundle':
            if (keep.has(change.name)) break
            if (change.installed) await this.change(this.manager().removeBundle(change.name), `remove ${change.name}`)
            else if (change.enabled) await this.change(this.manager().setBundleEnabled(change.name, false), `disable ${change.name}`)
            break
          case 'helper': {
            await rm(change.path, { recursive: true, force: true })
            const pointer = join(this.options.componentsRoot, change.id, 'current.json')
            const current = await readHelperPointer(pointer)
            if (current?.path === change.path) await rm(pointer, { force: true })
            break
          }
          case 'none': break
        }
      } catch (error) {
        problems.push(error instanceof Error ? error.message : String(error))
      }
    }
    return problems
  }

  /**
   * Check one component of an installed skill.
   * @param component - the component.
   * @param record - the skill's record.
   * @returns whether it is in place.
   */
  async check(component: Component, record: SkillRecord): Promise<BobSkillCheckResult> {
    switch (component.kind) {
      case 'official-bundle':
      case 'plugin-tgz':
      case 'enable-bundle': {
        if (this.services.pluginManager() === undefined) return { status: 'warn', detail: 'plugin manager is not running' }
        const row = await this.bundle(component.name)
        if (row?.installed !== true) return { status: 'fail', detail: `${component.name} is not installed` }
        if (!row.enabled) return { status: 'fail', detail: `${component.name} is switched off` }
        if (component.kind === 'plugin-tgz' && row.version !== component.version) {
          return { status: 'fail', detail: `${component.name} is version ${row.version ?? '?'}, not ${component.version}` }
        }
        return record.restartRequired ? { status: 'warn', detail: 'takes effect after Bob Work restarts' } : { status: 'ok' }
      }
      case 'helper-zip': {
        const pointer = await readHelperPointer(join(this.options.componentsRoot, component.id, 'current.json'))
        if (pointer === undefined || !existsSync(pointer.path)) return { status: 'fail', detail: `${component.id} is missing` }
        return pointer.version === component.version ? { status: 'ok' } : { status: 'warn', detail: `${component.id} is version ${pointer.version}` }
      }
      case 'model': {
        const speech = this.services.speech()
        if (speech === undefined) return { status: 'fail', detail: 'speech recognition is not running' }
        const watch = new AbortController()
        try {
          for await (const snapshot of speech.follow(watch.signal)) {
            const state = snapshot.providers.find(item => item.id === component.provider)?.preparation
            if (state === undefined) return { status: 'fail', detail: `speech provider ${component.provider} is not registered` }
            if (state.phase === 'ready') return { status: 'ok' }
            if (state.phase === 'failed') return { status: 'fail', detail: state.message }
            if (state.phase === 'downloading' || state.phase === 'checking' || state.phase === 'loading' || state.phase === 'waking') {
              return { status: 'warn', detail: state.phase }
            }
            return { status: 'fail', detail: `the model is ${state.phase}` }
          }
        } finally {
          watch.abort()
        }
        return { status: 'fail', detail: 'speech recognition stopped' }
      }
    }
  }
}

/**
 * Read a helper pointer.
 * @param path - `<componentsRoot>/<id>/current.json`.
 * @returns the pointer, or undefined when absent or malformed.
 */
export async function readHelperPointer(path: string): Promise<HelperPointer | undefined> {
  try {
    const value = JSON.parse(await readFile(path, 'utf8')) as Partial<HelperPointer>
    return typeof value.version === 'string' && typeof value.path === 'string' ? { version: value.version, path: value.path } : undefined
  } catch (_absent) {
    // No helper of this id is installed.
    return undefined
  }
}
