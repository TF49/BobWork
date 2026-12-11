/**
 * Bob Work skills (`ctx.bobSkills`, Remote namespace `bobSkills`): the catalog of the skills shipped with Bob Work and
 * of the signed skill library on GitHub, installed into, updated in and removed from the skills directory the skill
 * loader scans, with the components a library skill sets up and the checks that say whether they are in place; the
 * `/save-skill` command that writes the finished task of a conversation as a skill; and export of the user's own
 * skills for a pull request to the library.
 * @module @deepseek-ai/dsh-bob-skills
 */
import { mkdir, readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { KeyObject } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { z as zod } from 'zod'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { getDshRuntimeVersion } from '@deepseek-ai/dsh-app-boot'
import type {} from '@deepseek-ai/dsh-plugin-manager'
import type {} from '@deepseek-ai/dsh-skill'
import { principalOf, Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { compareVersions, currentPlatform, isVersion, onPlatform, publicKeys, SKILL_ID, verifyCatalog } from './catalog.ts'
import type { OnlineCatalog, OnlineEntry } from './catalog.ts'
import { applicable, ComponentInstaller, componentName } from './installer.ts'
import type { SkillRecord } from './installer.ts'
import { readBytes } from './library.ts'
import type { LibraryTransport } from './library.ts'
import { checkSkill, listing, pack, readSkillDir, sha256, SkillPackageError, unpack } from './package.ts'
import type { PackageLimits, SkillFiles } from './package.ts'
import { saveSkill } from './save-skill.ts'
import { SkillStore } from './store.ts'
import type {
  BobSkillCatalog, BobSkillCheckResult, BobSkillCheckRow, BobSkillChecks, BobSkillEntry, BobSkillExported, BobSkillFailure,
  BobSkillInstalled, BobSkillInstallProgress, BobSkillInstallStep, BobSkillOnline, BobSkillPreview, BobSkillRemoved,
  BobSkillState, BobUserSkills,
} from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Bob Work's skill catalog, installs, checks and exports. */
    bobSkills: BobSkillsService
  }
}

/**
 * A check a plugin registers for the library skill that installs it, run after install and when the user asks.
 * Its title, details and repair label are shown as written.
 */
export interface BobSkillCheck {
  /** Id of the library skill the check belongs to. */
  readonly skill: string
  /** Id unique within the skill. */
  readonly id: string
  readonly title: string
  /**
   * Run the check.
   * @param signal - cancellation.
   * @returns the outcome.
   */
  run(signal: AbortSignal): Promise<BobSkillCheckResult>
  /** A repair the user can start from the check's row, such as opening a sign-in window. */
  readonly repair?: { readonly label: string; run(): Promise<void> }
}

export type * from './types.ts'
export type { Component, OnlineCatalog, OnlineEntry } from './catalog.ts'
export type { HelperPointer } from './installer.ts'
export { SkillPackageError } from './package.ts'
export type { PackageLimits, SkillFiles } from './package.ts'
export type { Inspection, Marker } from './store.ts'

/** Deployment settings of the skills service. */
export interface Config {
  /** Absolute directory the skill loader scans; skills are installed into it. */
  skillsRoot: string
  /** Absolute directory of staging, backups, downloads, the component record and the highest catalog version seen. */
  root: string
  /** Absolute directory of the shipped skills: `catalog.json` and one directory per skill. */
  bundledDir: string
  /** Absolute directory helper programs of library skills are unpacked into. */
  componentsRoot: string
  /** Addresses of the library's catalog file, tried in order; empty lists only shipped skills. */
  catalogUrls: string[]
  /** Prefixes put before a library address to read it through a mirror, tried after the address itself. */
  mirrors: string[]
  /** Public keys that may sign the library's catalog: key id to base64 raw Ed25519 public key. */
  catalogKeys: Record<string, string>
  /** Milliseconds a read of the library's catalog is reused. */
  catalogMaxAgeMs: number
  /** Milliseconds one library read or download may take. */
  downloadTimeoutMs: number
  /** Milliseconds an install waits for a service a just-installed bundle provides. */
  serviceWaitMs: number
  /** Whether `http:` addresses of this computer are accepted, for tests against a local server. */
  allowLoopbackHttp: boolean
  /** Absolute directory exported skills are written to; empty turns export off. */
  exportDir: string
  /** Page that explains how to propose a skill to the library. */
  contributeUrl: string
  /** Most bytes of one package zip. */
  maxPackageBytes: number
  /** Most bytes of the catalog file. */
  maxCatalogBytes: number
  /** Most files of one skill. */
  maxEntries: number
  /** Most bytes of all files of one skill. */
  maxUnpackedBytes: number
}

/** Config as written in a Loader row: the four directories are required and every other field has a default. */
export type ConfigInput = Pick<Config, 'skillsRoot' | 'root' | 'bundledDir' | 'componentsRoot'>
  & Partial<Omit<Config, 'skillsRoot' | 'root' | 'bundledDir' | 'componentsRoot'>>

/** Bytes in a mebibyte. */
const MIB = 1_048_576

/** Previews whose verified files are kept for the install that follows. */
const KEPT_PACKAGES = 4

/** Metadata of a catalog entry. */
interface Listed {
  readonly id: string
  readonly title: string
  readonly summary: string
  readonly category: string
  readonly tags: readonly string[]
  readonly version: string
}

/** A shipped skill. */
interface Bundled extends Listed {
  readonly files: SkillFiles
}

/** A catalog entry before its state is read: shipped, or from the library with its package. */
type Candidate = (Bundled & { readonly source: 'bundled' }) | (OnlineEntry & { readonly source: 'online' })

const bundledSchema = zod.array(zod.object({
  id: zod.string().regex(SKILL_ID),
  title: zod.string().min(1),
  summary: zod.string(),
  category: zod.string(),
  tags: zod.array(zod.string()),
  version: zod.string().refine(isVersion),
}))

const idSchema = zod.string().regex(SKILL_ID)
const versionSchema = zod.string().refine(isVersion)

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function invalid(error: zod.ZodError): never {
  throw new RemoteError('bobSkills/invalid', zod.prettifyError(error), {})
}

/** The highest catalog version verified before, from its record; 0 without a readable record. */
async function seenVersion(path: string): Promise<number> {
  let parsed: unknown
  try {
    parsed = JSON.parse(await readFile(path, 'utf8'))
  } catch (_unreadable) {
    // No catalog verified before, or an unreadable record of one: any signed catalog is new.
    return 0
  }
  const version = record(parsed)?.version
  return typeof version === 'number' ? version : 0
}

function failureOf(error: unknown): BobSkillFailure {
  if (!(error instanceof SkillPackageError)) throw error
  return error.tooLarge ? { status: 'too-large' } : { status: 'unverified', message: error.message }
}

/** Whether a library entry installs on this platform and Bob Work version; absent when it does. */
function unsupportedOf(candidate: Candidate, appVersion: string): BobSkillEntry['unsupported'] {
  if (candidate.source === 'bundled') return undefined
  const platform = !onPlatform(candidate.platforms, currentPlatform())
  const app = candidate.min_app_version !== undefined && compareVersions(appVersion, candidate.min_app_version) < 0
  if (!platform && !app) return undefined
  return {
    ...platform && candidate.platforms !== undefined ? { platforms: candidate.platforms } : {},
    ...app && candidate.min_app_version !== undefined ? { minAppVersion: candidate.min_app_version } : {},
  }
}

/** The skill catalog, installs into the skills directory with their components, checks, and exports. */
export default class BobSkillsService extends TypertRemoteService {
  static inject = ['skills']
  static Config: z<ConfigInput, Config> = z.object({
    skillsRoot: z.string().required().description('Absolute directory the skill loader scans; skills are installed into it.'),
    root: z.string().required().description(
      'Absolute directory of staging, backups, downloads, the component record and the highest catalog version seen, on the file system of `skillsRoot`.'),
    bundledDir: z.string().required().description('Absolute directory of the shipped skills: `catalog.json` and one directory per skill.'),
    componentsRoot: z.string().required().description('Absolute directory helper programs of library skills are unpacked into.'),
    catalogUrls: z.array(z.string()).default([]).description('Addresses of the library\'s catalog file, tried in order; empty lists only shipped skills.'),
    mirrors: z.array(z.string()).default([])
      .description('Prefixes put before a library address to read it through a mirror, tried after the address itself.'),
    catalogKeys: z.dict(z.string()).default({})
      .description('Public keys that may sign the library\'s catalog: key id to base64 raw Ed25519 public key.'),
    catalogMaxAgeMs: z.number().step(1).min(0).max(86_400_000).default(600_000).description('Milliseconds a read of the library\'s catalog is reused.'),
    downloadTimeoutMs: z.number().step(1).min(1000).max(3_600_000).default(300_000).description('Milliseconds one library read or download may take.'),
    serviceWaitMs: z.number().step(1).min(0).max(600_000).default(60_000)
      .description('Milliseconds an install waits for a service a just-installed bundle provides.'),
    allowLoopbackHttp: z.boolean().default(false).description('Whether `http:` addresses of this computer are accepted, for tests against a local server.'),
    exportDir: z.string().default('').description('Absolute directory exported skills are written to; empty turns export off.'),
    contributeUrl: z.string().default('').description('Page that explains how to propose a skill to the library.'),
    maxPackageBytes: z.number().step(1).min(1024).max(100 * MIB).default(5 * MIB).description('Most bytes of one package zip.'),
    maxCatalogBytes: z.number().step(1).min(1024).max(100 * MIB).default(4 * MIB).description('Most bytes of the catalog file.'),
    maxEntries: z.number().step(1).min(1).max(10_000).default(200).description('Most files of one skill.'),
    maxUnpackedBytes: z.number().step(1).min(1024).max(500 * MIB).default(20 * MIB).description('Most bytes of all files of one skill.'),
  })

  /** The skills directory. */
  readonly store: SkillStore
  private readonly keys: ReadonlyMap<string, KeyObject>
  private readonly limits: PackageLimits
  private readonly transport: LibraryTransport
  private readonly installer: ComponentInstaller
  private bundled: Promise<readonly Bundled[]> | undefined
  private online: { readonly at: number; readonly result: Promise<OnlineCatalog | BobSkillOnline> } | undefined
  /** Verified files of recent previews and installs, by `id@version`. */
  private readonly packages = new Map<string, SkillFiles>()
  /** Checks plugins registered, by skill id and check id. */
  private readonly checks = new Map<string, Map<string, BobSkillCheck>>()
  /** Installs and removals run one at a time. */
  private queue: Promise<unknown> = Promise.resolve()

  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'bobSkills', { namespace: 'bobSkills' })
    for (const field of ['skillsRoot', 'root', 'bundledDir', 'componentsRoot'] as const) {
      if (!isAbsolute(config[field])) throw new Error(`bob-skills: ${field} must be an absolute directory, got ${JSON.stringify(config[field])}`)
    }
    if (config.exportDir !== '' && !isAbsolute(config.exportDir)) {
      throw new Error(`bob-skills: exportDir must be an absolute directory, got ${JSON.stringify(config.exportDir)}`)
    }
    this.keys = publicKeys(config.catalogKeys)
    this.limits = { maxEntries: config.maxEntries, maxUnpackedBytes: config.maxUnpackedBytes }
    this.store = new SkillStore(config.skillsRoot, config.root, this.limits)
    this.transport = { mirrors: config.mirrors, timeoutMs: config.downloadTimeoutMs, allowLoopbackHttp: config.allowLoopbackHttp }
    this.installer = new ComponentInstaller({
      pluginManager: () => ctx.get('pluginManager'),
      // The speech service is provided by an on-demand bundle a library skill installs; its package is not a dependency.
      speech: () => ctx.get('speechToText'),
    }, { root: config.root, componentsRoot: config.componentsRoot, transport: this.transport, serviceWaitMs: config.serviceWaitMs })
    ctx.skills.register(saveSkill(config.skillsRoot))
  }

  /**
   * Register a check of a library skill; its plugin calls this inside `ctx.effect()`.
   * @param check - the check.
   * @returns the disposer that withdraws it.
   */
  registerCheck(check: BobSkillCheck): () => void {
    let byId = this.checks.get(check.skill)
    if (byId === undefined) {
      byId = new Map<string, BobSkillCheck>()
      this.checks.set(check.skill, byId)
    }
    if (byId.has(check.id)) throw new Error(`bob-skills: check ${check.skill}/${check.id} is already registered`)
    byId.set(check.id, check)
    return () => {
      if (byId.get(check.id) === check) byId.delete(check.id)
      if (byId.size === 0 && this.checks.get(check.skill) === byId) this.checks.delete(check.skill)
    }
  }

  private owner(): void {
    if (principalOf(this.ctx.invocation) !== undefined) throw new RemoteError('bobSkills/owner-only', 'only the owner may manage skills', {})
  }

  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation)
    this.queue = result.catch((_failed: unknown) => {
      // The caller receives the failure; the next operation runs regardless.
    })
    return result
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Catalog

  private async shipped(): Promise<readonly Bundled[]> {
    this.bundled ??= (async () => {
      const listed = bundledSchema.parse(JSON.parse(await readFile(join(this.config.bundledDir, 'catalog.json'), 'utf8')))
      return await Promise.all(listed.map(async (skill) => {
        const files = await readSkillDir(join(this.config.bundledDir, skill.id), this.limits)
        if (files === 'link') throw new Error(`bob-skills: shipped skill ${skill.id} holds a link`)
        checkSkill(files, this.limits)
        return { ...skill, files }
      }))
    })()
    return await this.bundled
  }

  private async readOnline(signal: AbortSignal | undefined): Promise<OnlineCatalog | BobSkillOnline> {
    if (this.config.catalogUrls.length === 0) return { status: 'no-source' }
    if (this.keys.size === 0) return { status: 'no-key' }
    const problems: string[] = []
    for (const url of this.config.catalogUrls) {
      const read = await readBytes(url, this.config.maxCatalogBytes, this.transport, signal)
      if (!(read instanceof Uint8Array)) {
        problems.push(read.status === 'too-large' ? `${url}: the catalog is larger than ${String(this.config.maxCatalogBytes)} bytes` : read.message)
        continue
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(Buffer.from(read).toString('utf8'))
      } catch (_malformed) {
        // A file that is not JSON cannot carry a signature; the next address may serve the real one.
        problems.push(`${url}: the catalog file is not JSON`)
        continue
      }
      const verified = verifyCatalog(parsed, this.keys)
      if ('reason' in verified) return { status: 'unverified', message: verified.reason }
      const seenPath = join(this.config.root, 'catalog-version.json')
      const seen = await seenVersion(seenPath)
      if (verified.version < seen) {
        return { status: 'unverified', message: `the catalog is version ${String(verified.version)}, older than version ${String(seen)} seen before` }
      }
      if (verified.version > seen) await writeFileAtomic(seenPath, `${JSON.stringify({ version: verified.version })}\n`, { mode: 0o600 })
      return verified
    }
    return { status: 'unavailable', message: problems.join('; ') }
  }

  private async candidates(
    refresh: boolean, signal?: AbortSignal,
  ): Promise<{ readonly list: readonly Candidate[]; readonly online: BobSkillOnline }> {
    const now = Date.now()
    if (refresh || this.online === undefined || now - this.online.at > this.config.catalogMaxAgeMs) {
      const read = { at: now, result: this.readOnline(signal) }
      this.online = read
      // Only this read is forgotten when it fails; a newer read stays.
      read.result.catch((_failed: unknown) => { if (this.online === read) this.online = undefined })
    }
    const [shipped, online] = await Promise.all([this.shipped(), this.online.result])
    const byId = new Map<string, Candidate>(shipped.map(skill => [skill.id, { ...skill, source: 'bundled' }]))
    if ('skills' in online) {
      for (const skill of online.skills) {
        const current = byId.get(skill.id)
        if (current === undefined || compareVersions(skill.version, current.version) > 0) byId.set(skill.id, { ...skill, source: 'online' })
      }
    }
    return { list: [...byId.values()], online: 'skills' in online ? { status: 'listed', issuedAt: online.issuedAt } : online }
  }

  private async entryOf(candidate: Candidate, records?: Readonly<Record<string, SkillRecord>>): Promise<BobSkillEntry> {
    const inspection = await this.store.inspect(candidate.id)
    const components = candidate.source === 'online' ? applicable(candidate.components) : []
    let state: BobSkillState
    if (inspection.kind === 'absent') state = 'not-installed'
    else if (inspection.kind === 'foreign') state = 'conflict'
    else if (!inspection.untouched) state = 'modified'
    else if (compareVersions(inspection.marker.version, candidate.version) < 0) state = 'outdated'
    // A copy whose components were never recorded is completed by installing again.
    else state = components.length > 0 && (records ?? await this.installer.records())[candidate.id] === undefined ? 'outdated' : 'installed'
    const unsupported = unsupportedOf(candidate, getDshRuntimeVersion())
    return {
      id: candidate.id, title: candidate.title, summary: candidate.summary, category: candidate.category, tags: candidate.tags,
      version: candidate.version, source: candidate.source, state,
      components: components.map(component => ({ kind: component.kind, name: componentName(component) })),
      ...inspection.kind === 'owned' ? { installedVersion: inspection.marker.version } : {},
      ...unsupported === undefined ? {} : { unsupported },
    }
  }

  /**
   * List the catalog: shipped skills and the library's verified catalog, where a skill both list comes from the one of
   * the higher version, each with its state in the skills directory.
   * @param options - `refresh` reads the library's catalog again instead of reusing a recent read.
   * @param signal - Client cancellation.
   * @returns the catalog and how the library's catalog was read.
   * @throws {RemoteError} `bobSkills/owner-only` for a caller that is not the owner.
   */
  @Remote
  async catalog(options: { readonly refresh: boolean }, signal: AbortSignal): Promise<BobSkillCatalog> {
    this.owner()
    const { list, online } = await this.candidates(options.refresh, signal)
    const records = await this.installer.records()
    const skills = await Promise.all(list.map(candidate => this.entryOf(candidate, records)))
    skills.sort((left, right) => left.category.localeCompare(right.category, 'zh') || left.title.localeCompare(right.title, 'zh'))
    return { status: 'listed', skills, online }
  }

  /** The candidate of an id at the version the caller saw. */
  private async candidate(id: string, version: string, signal?: AbortSignal): Promise<Candidate | undefined> {
    const { list } = await this.candidates(false, signal)
    const found = list.find(candidate => candidate.id === id)
    return found?.version === version ? found : undefined
  }

  /** The verified files of a candidate: shipped ones, or the library's package checked against its signed digest. */
  private async filesOf(candidate: Candidate, signal?: AbortSignal): Promise<SkillFiles | BobSkillFailure> {
    if (candidate.source === 'bundled') return candidate.files
    const key = `${candidate.id}@${candidate.version}`
    const kept = this.packages.get(key)
    if (kept !== undefined) return kept
    if (candidate.size > this.config.maxPackageBytes) return { status: 'too-large' }
    const read = await readBytes(candidate.url, candidate.size, this.transport, signal)
    if (!(read instanceof Uint8Array)) return read.status === 'too-large' ? { status: 'unverified', message: 'the package is larger than the signed catalog says' } : read
    if (sha256(read) !== candidate.sha256) return { status: 'unverified', message: 'the package differs from the signed catalog' }
    let files: SkillFiles
    try {
      files = unpack(read, this.limits)
    } catch (error) {
      return failureOf(error)
    }
    this.packages.set(key, files)
    for (const old of this.packages.keys()) if (this.packages.size > KEPT_PACKAGES) this.packages.delete(old)
    return files
  }

  /**
   * List what installing a catalog skill would write and set up.
   * @param id - the skill id.
   * @param version - the catalog version the caller saw.
   * @param signal - Client cancellation.
   * @returns every file, marking the ones that could run, and the components, or why there is no preview.
   * @throws {RemoteError} `bobSkills/owner-only` for a caller that is not the owner, `bobSkills/invalid` for a malformed
   * id or version.
   */
  @Remote
  async preview(id: string, version: string, signal: AbortSignal): Promise<BobSkillPreview | BobSkillFailure> {
    this.owner()
    const target = await this.target(id, version, signal)
    if ('status' in target) return target
    const rows = listing(target.files)
    const components = target.candidate.source === 'online' ? applicable(target.candidate.components) : []
    return {
      status: 'previewed', id, version, files: rows, scripts: rows.some(row => row.script),
      components: components.map(component => ({ kind: component.kind, name: componentName(component) })),
    }
  }

  /** The catalog entry of an id at the version the caller saw, with its verified files. */
  private async target(
    id: string, version: string, signal: AbortSignal,
  ): Promise<{ readonly candidate: Candidate; readonly files: SkillFiles } | BobSkillFailure> {
    const parsed = zod.tuple([idSchema, versionSchema]).safeParse([id, version])
    if (!parsed.success) invalid(parsed.error)
    const candidate = await this.candidate(id, version, signal)
    if (candidate === undefined) return { status: 'unknown' }
    if (unsupportedOf(candidate, getDshRuntimeVersion()) !== undefined) return { status: 'unsupported' }
    const files = await this.filesOf(candidate, signal)
    return 'status' in files ? files : { candidate, files }
  }

  /**
   * Install a catalog skill, or update a copy Bob Work installed at an older version and nobody changed since: first
   * the components that apply on this platform, in catalog order, then the skill's files. A failed or cancelled
   * component undoes every earlier change. An entry Bob Work did not install, or one changed since install, is left
   * as it is.
   * @param id - the skill id.
   * @param version - the catalog version the caller previewed.
   * @param signal - Client cancellation; it stops the install at the next step and undoes it.
   * @returns progress after each change; the last carries the installed entry or why nothing was kept.
   * @throws {RemoteError} `bobSkills/owner-only` for a caller that is not the owner, `bobSkills/invalid` for a malformed
   * id or version.
   */
  @Remote({ mode: 'stream' })
  async *installSkill(id: string, version: string, signal: AbortSignal): AsyncIterable<BobSkillInstallProgress> {
    this.owner()
    const target = await this.target(id, version, signal)
    if ('status' in target) {
      yield { steps: [], result: target }
      return
    }
    const { candidate, files } = target
    const components = candidate.source === 'online' ? applicable(candidate.components) : []
    const steps: BobSkillInstallStep[] = [
      ...components.map(component => ({ kind: component.kind, name: componentName(component), state: 'pending' as const })),
      { kind: 'files', name: id, state: 'pending' },
    ]
    const updates: BobSkillInstallProgress[] = []
    // Resolves the wait below; a call while nothing waits is harmless.
    let wake: (() => void) | undefined
    const push = (progress: BobSkillInstallProgress): void => { updates.push(progress); wake?.() }
    const report = (index: number, change: Omit<BobSkillInstallStep, 'kind' | 'name'>): void => {
      const step = steps[index]
      /* v8 ignore next -- the installer reports only indexes of its components, and the files step is the last index */
      if (step === undefined) return
      steps[index] = { kind: step.kind, name: step.name, state: change.state,
        ...change.received === undefined ? {} : { received: change.received },
        ...change.total === undefined ? {} : { total: change.total },
        ...change.message === undefined ? {} : { message: change.message } }
      push({ steps: [...steps] })
    }
    const done = this.serial(async (): Promise<BobSkillInstalled | BobSkillFailure> => {
      const inspection = await this.store.inspect(id)
      if (inspection.kind === 'foreign') return { status: 'conflict' }
      const records = await this.installer.records()
      if (inspection.kind === 'owned') {
        if (!inspection.untouched) return { status: 'modified' }
        if (compareVersions(inspection.marker.version, version) >= 0 && (components.length === 0 || records[id] !== undefined)) return { status: 'current' }
      }
      const installed = await this.installer.install(id, components, report, signal)
      if ('failed' in installed) return { status: 'failed', message: installed.failed }
      const filesIndex = components.length
      report(filesIndex, { state: 'running' })
      try {
        await this.store.install(id, version, files, inspection.kind === 'owned')
      } catch (error) {
        report(filesIndex, { state: 'failed', message: error instanceof Error ? error.message : String(error) })
        await this.installer.undo(installed.changes.toReversed(), new Set())
        throw error
      }
      report(filesIndex, { state: 'done' })
      if (components.length > 0) {
        await this.installer.record(id, { version, components, changes: installed.changes, restartRequired: installed.restartRequired })
      }
      this.ctx.logger.info('bob-skills: installed %s %s from the %s catalog with %d components', id, version, candidate.source, components.length)
      return { status: 'installed', entry: await this.entryOf(candidate) }
    })
    const settled: { outcome?: { readonly value: BobSkillInstalled | BobSkillFailure } | { readonly error: unknown } } = {}
    void done
      .then((value) => { settled.outcome = { value } }, (error: unknown) => { settled.outcome = { error } })
      .finally(() => { wake?.() })
    for (;;) {
      const next = updates.shift()
      if (next !== undefined) {
        yield next
        continue
      }
      if (settled.outcome !== undefined) break
      await new Promise<void>((resolve) => { wake = resolve })
    }
    const { outcome } = settled
    if ('error' in outcome) throw outcome.error
    yield { steps: [...steps], result: outcome.value }
  }

  /**
   * Remove a skill Bob Work installed by moving its directory into the backups, changed or not, and undo what its
   * components changed: bundles it installed or switched on, unless another installed skill uses them, and helper
   * programs it unpacked. Downloaded speech models and the data of the skill's plugins stay.
   * @param id - the skill id.
   * @returns the backup path and changes that could not be undone, or why nothing was moved.
   * @throws {RemoteError} `bobSkills/owner-only` for a caller that is not the owner, `bobSkills/invalid` for a malformed id.
   */
  @Remote
  async removeSkill(id: string): Promise<BobSkillRemoved | BobSkillFailure> {
    this.owner()
    const parsed = idSchema.safeParse(id)
    if (!parsed.success) invalid(parsed.error)
    return await this.serial(async () => {
      const inspection = await this.store.inspect(id)
      if (inspection.kind === 'absent') return { status: 'not-installed' }
      if (inspection.kind === 'foreign') return { status: 'conflict' }
      const records = await this.installer.records()
      const own = records[id]
      let problems: string[] = []
      if (own !== undefined) {
        const keep = new Set(Object.entries(records).filter(([other]) => other !== id)
          .flatMap(([, record]) => record.components.flatMap(component => 'name' in component ? [component.name] : [])))
        problems = await this.installer.undo(own.changes.toReversed(), keep)
        await this.installer.record(id, undefined)
      }
      const backup = await this.store.remove(id, new Date())
      this.ctx.logger.info('bob-skills: removed %s into %s', id, backup)
      return { status: 'removed', backup, ...problems.length === 0 ? {} : { problems } }
    })
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Checks

  /**
   * Check an installed library skill: each component that applies on this platform, then each check its plugins
   * registered. A check that throws reads as failed; a check's own run bounds its time.
   * @param id - the skill id.
   * @param signal - Client cancellation.
   * @returns a row per check, or `not-installed` for a skill with neither a component record nor a registered check.
   * @throws {RemoteError} `bobSkills/owner-only` for a caller that is not the owner, `bobSkills/invalid` for a malformed id.
   */
  @Remote
  async checkSkill(id: string, signal: AbortSignal): Promise<BobSkillChecks | BobSkillFailure> {
    this.owner()
    const parsed = idSchema.safeParse(id)
    if (!parsed.success) invalid(parsed.error)
    const record = (await this.installer.records())[id]
    const registered = [...this.checks.get(id)?.values() ?? []]
    if (record === undefined && registered.length === 0) return { status: 'not-installed' }
    const settle = async (run: () => Promise<BobSkillCheckResult>): Promise<BobSkillCheckResult> => {
      try {
        return await run()
      } catch (error) {
        if (signal.aborted) throw error
        return { status: 'fail', detail: error instanceof Error ? error.message : String(error) }
      }
    }
    const components = record === undefined ? [] : applicable(record.components)
    const rows: BobSkillCheckRow[] = await Promise.all([
      ...components.map(async (component, index) => ({
        id: `component-${String(index)}`, component: { kind: component.kind, name: componentName(component) },
        ...await settle(() => this.installer.check(component, record as SkillRecord)),
      })),
      ...registered.map(async check => ({
        id: check.id, title: check.title, ...check.repair === undefined ? {} : { repair: check.repair.label },
        ...await settle(() => check.run(signal)),
      })),
    ])
    return { status: 'checked', id, rows }
  }

  /**
   * Start the repair a registered check offers, such as opening a sign-in window.
   * @param id - the skill id.
   * @param checkId - the check id.
   * @returns once the repair returns, or `unknown` for a check without a repair.
   * @throws {RemoteError} `bobSkills/owner-only` for a caller that is not the owner, `bobSkills/invalid` for a malformed id.
   */
  @Remote
  async repairCheck(id: string, checkId: string): Promise<{ readonly status: 'repaired' } | BobSkillFailure> {
    this.owner()
    const parsed = idSchema.safeParse(id)
    if (!parsed.success) invalid(parsed.error)
    const repair = this.checks.get(id)?.get(checkId)?.repair
    if (repair === undefined) return { status: 'unknown' }
    await repair.run()
    return { status: 'repaired' }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The user's skills

  /**
   * List the skills the user owns in the skills directory, such as the ones `/save-skill` wrote.
   * @returns them by id.
   * @throws {RemoteError} `bobSkills/owner-only` for a caller that is not the owner.
   */
  @Remote
  async userSkills(): Promise<BobUserSkills> {
    this.owner()
    return { status: 'listed', skills: await this.store.userSkills() }
  }

  /**
   * Write a skill the user owns as `<exportDir>/<id>.zip`, checked against the package limits, to propose it to the
   * library in a pull request.
   * @param id - the skill's directory name.
   * @returns the zip's path and the page that explains the pull request, or why nothing was written.
   * @throws {RemoteError} `bobSkills/owner-only` for a caller that is not the owner, `bobSkills/invalid` for a malformed id.
   */
  @Remote
  async exportSkill(id: string): Promise<BobSkillExported | BobSkillFailure> {
    this.owner()
    const parsed = idSchema.safeParse(id)
    if (!parsed.success) invalid(parsed.error)
    if (this.config.exportDir === '') return { status: 'invalid', message: 'export is not configured' }
    if (await this.store.userSkill(id) === undefined) return { status: 'invalid', message: `${id} is not a skill of yours with a valid SKILL.md` }
    let zip: Uint8Array
    try {
      const files = await this.store.userFiles(id)
      if (files === 'link') return { status: 'invalid', message: `${id} holds a link or a special file` }
      checkSkill(files, this.limits)
      zip = pack(files)
    } catch (error) {
      const failure = failureOf(error)
      return failure.status === 'unverified' ? { status: 'invalid', message: failure.message } : failure
    }
    if (zip.byteLength > this.config.maxPackageBytes) return { status: 'too-large' }
    await mkdir(this.config.exportDir, { recursive: true })
    const path = join(this.config.exportDir, `${id}.zip`)
    await writeFileAtomic(path, zip, { mode: 0o644 })
    return { status: 'exported', path, contributeUrl: this.config.contributeUrl }
  }
}
