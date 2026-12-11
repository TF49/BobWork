/**
 * Stand-ins for the services library skill components use: a plugin manager that keeps its bundles in memory, and a
 * speech recognition provider whose model preparation the test drives.
 */
import { brandString } from '@deepseek-ai/dsh-brand'
import type SpeechToText from '@deepseek-ai/dsh-experimental-speech-to-text'
import type {
  SpeechPreparation, SpeechPreparationState, SpeechProvider, SpeechProviderId, Transcript,
} from '@deepseek-ai/dsh-experimental-speech-to-text'
import type { BundleInfo, ChangeResult, InstallBundleOptions, PluginManager } from '@deepseek-ai/dsh-plugin-manager'

/** The plugin manager operations components use. */
export type ManagerOperations = Pick<PluginManager, 'listBundles' | 'installBundle' | 'setBundleEnabled' | 'removeBundle'>

/** A recorded plugin manager call. */
export type ManagerCall =
  | { readonly op: 'install'; readonly spec: string; readonly options: InstallBundleOptions }
  | { readonly op: 'enable' | 'disable' | 'remove'; readonly name: string }

/** A plugin manager over an in-memory bundle list; each change applies unless an answer for it was queued. */
export class FakePluginManager implements ManagerOperations {
  readonly bundles = new Map<string, BundleInfo>()
  readonly calls: ManagerCall[] = []
  /** Answers by call key (`install <spec>`, `enable <name>`, `disable <name>`, `remove <name>`), each used once. */
  readonly answers = new Map<string, Partial<ChangeResult>>()
  /** Report successful changes as taking effect at the next start. */
  restart = false
  /** Values thrown by the next call of a key (`list`, or a change's key as for `answers`), each used once. */
  readonly throws = new Map<string, unknown>()

  /**
   * Add an official bundle the installation offers but has not installed.
   * @param name - package name.
   * @param version - version of its install target.
   */
  offer(name: string, version = '1.0.0'): void {
    this.bundles.set(name, { ...this.row(name), installTarget: { spec: `${name}@${version}`, version } })
  }

  /**
   * Add an installed bundle.
   * @param name - package name.
   * @param enabled - whether it is switched on.
   * @param version - its manifest version.
   */
  has(name: string, enabled: boolean, version?: string): void {
    this.bundles.set(name, { ...this.row(name), installed: true, enabled, ...version === undefined ? {} : { version } })
  }

  async listBundles(): Promise<BundleInfo[]> {
    this.thrown('list')
    return [...this.bundles.values()].map(row => ({ ...row }))
  }

  async installBundle(spec: string, options: InstallBundleOptions = {}): Promise<ChangeResult> {
    this.calls.push({ op: 'install', spec, options })
    const name = options.expected?.name ?? spec
    return this.answer(`install ${spec}`, 'install', spec, () => {
      const { installTarget: _target, ...row } = this.bundles.get(name) ?? this.row(name)
      this.bundles.set(name, {
        ...row, installed: true, enabled: options.enabled ?? true,
        ...options.expected === undefined ? {} : { version: options.expected.version },
      })
    })
  }

  async setBundleEnabled(name: string, enabled: boolean): Promise<ChangeResult> {
    const op = enabled ? 'enable' : 'disable'
    this.calls.push({ op, name })
    return this.answer(`${op} ${name}`, 'enable', name, () => {
      const row = this.bundles.get(name)
      if (row !== undefined) this.bundles.set(name, { ...row, enabled })
    })
  }

  async removeBundle(name: string): Promise<ChangeResult> {
    this.calls.push({ op: 'remove', name })
    return this.answer(`remove ${name}`, 'remove', name, () => { this.bundles.delete(name) })
  }

  private thrown(key: string): void {
    if (!this.throws.has(key)) return
    const value = this.throws.get(key)
    this.throws.delete(key)
    throw value
  }

  private answer(key: string, stage: ChangeResult['stage'], target: string, apply: () => void): ChangeResult {
    this.thrown(key)
    const over = this.answers.get(key)
    this.answers.delete(key)
    const result: ChangeResult = { changed: true, application: this.restart ? 'restart-required' : 'applied', stage, target, ...over }
    if (result.error === undefined && (result.application === 'applied' || result.application === 'restart-required')) apply()
    return result
  }

  private row(name: string): BundleInfo {
    return {
      name, official: true, availability: 'installation', enabled: false, installed: false, optional: false, removable: true,
      rows: [], overrides: [],
    }
  }
}

/** Speech provider id of the test provider. */
export const PROVIDER = 'sensevoice'

/** A speech recognition provider whose preparation state the test sets. */
export class FakeSpeechProvider implements SpeechProvider {
  readonly info = { id: brandString<SpeechProviderId>(PROVIDER), name: 'SenseVoice', location: 'host-local' as const, languages: ['auto'] }
  /** Times preparation was started and cancelled. */
  prepares = 0
  cancels = 0
  /** What starting preparation does; by default the model downloads, then is ready on the next turn. */
  onPrepare: () => void = () => {
    this.set({ phase: 'downloading', resource: 'model', completedBytes: 5, totalBytes: 10 })
    setTimeout(() => { this.set({ phase: 'ready' }) }, 0)
  }

  private state: SpeechPreparationState
  private readonly listeners = new Set<() => void>()

  readonly preparation: SpeechPreparation = {
    snapshot: () => this.state,
    subscribe: (listener) => {
      this.listeners.add(listener)
      return () => { this.listeners.delete(listener) }
    },
    prepare: () => {
      this.prepares++
      this.onPrepare()
    },
    cancel: async () => {
      this.cancels++
      this.set({ phase: 'cancelled' })
    },
  }

  /** @param state - the initial preparation state. */
  constructor(state: SpeechPreparationState = { phase: 'unprepared' }) {
    this.state = state
  }

  /**
   * Change the preparation state and tell the speech service.
   * @param state - the new state.
   */
  set(state: SpeechPreparationState): void {
    this.state = state
    for (const listener of this.listeners) listener()
  }

  transcribe(): Promise<Transcript> {
    return Promise.reject(new Error('the test provider does not transcribe'))
  }
}

/** The speech operations components use. */
export type SpeechOperations = Pick<SpeechToText, 'follow' | 'prepare' | 'cancelPreparation'>
