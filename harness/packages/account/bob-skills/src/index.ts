/**
 * Bob Work skills (`ctx.bobSkills`, Remote namespace `bobSkills`): the catalog of the skills shipped with Bob Work and
 * of the Bob API site's signed catalog, installed into, updated in and removed from the skills directory the skill
 * loader scans; the `/save-skill` command that writes the finished task of a conversation as a skill; and submissions
 * of the user's own skills to the site's catalog.
 * @module @deepseek-ai/dsh-bob-skills
 */
import { readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { KeyObject } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { z as zod } from 'zod'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import type {} from '@deepseek-ai/dsh-bob-account'
import type {} from '@deepseek-ai/dsh-skill'
import { principalOf, Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { compareVersions, isVersion, publicKeys, SKILL_ID, verifyCatalog } from './catalog.ts'
import type { OnlineCatalog, OnlineEntry } from './catalog.ts'
import { checkSkill, listing, pack, readSkillDir, sha256, SkillPackageError, unpack } from './package.ts'
import type { PackageLimits, SkillFiles } from './package.ts'
import { saveSkill } from './save-skill.ts'
import { SkillStore } from './store.ts'
import type {
  BobSkillCatalog, BobSkillEntry, BobSkillFailure, BobSkillInstalled, BobSkillOnline, BobSkillPreview, BobSkillRemoved,
  BobSkillState, BobSkillSubmission, BobSkillSubmissionInput, BobSkillSubmissions, BobSkillSubmitted, BobUserSkills,
} from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Bob Work's skill catalog, installs and submissions. */
    bobSkills: BobSkillsService
  }
}

export type * from './types.ts'
export { compareVersions, isVersion, keyIdOf, publicKeys, verifyCatalog } from './catalog.ts'
export type { OnlineCatalog, OnlineEntry } from './catalog.ts'
export { checkSkill, frontMatterOf, isScript, LEGACY_MARKER, listing, MARKER, pack, safePath, SkillPackageError, unpack } from './package.ts'
export type { PackageLimits, SkillFiles } from './package.ts'
export { SAVE_SKILL, saveSkill } from './save-skill.ts'
export { SkillStore } from './store.ts'
export type { Inspection, Marker } from './store.ts'

/** Deployment settings of the skills service. */
export interface Config {
  /** Absolute directory the skill loader scans; skills are installed into it. */
  skillsRoot: string
  /** Absolute directory of staging, backups and the highest catalog version seen, on the file system of `skillsRoot`. */
  root: string
  /** Absolute directory of the shipped skills: `catalog.json` and one directory per skill. */
  bundledDir: string
  /** Public keys that may sign the site's catalog: key id to base64 raw Ed25519 public key. */
  catalogKeys: Record<string, string>
  /** Milliseconds a read of the site's catalog is reused. */
  catalogMaxAgeMs: number
  /** Most bytes of one package zip. */
  maxPackageBytes: number
  /** Most files of one skill. */
  maxEntries: number
  /** Most bytes of all files of one skill. */
  maxUnpackedBytes: number
}

/** Config as written in a Loader row: the three directories are required and every other field has a default. */
export type ConfigInput = Pick<Config, 'skillsRoot' | 'root' | 'bundledDir'> & Partial<Omit<Config, 'skillsRoot' | 'root' | 'bundledDir'>>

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

/** A catalog entry before its state is read: shipped, or from the site with its package. */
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
const submissionSchema = zod.object({
  id: zod.string().regex(SKILL_ID),
  title: zod.string().trim().min(1).max(128),
  summary: zod.string().trim().min(1).max(1024),
  category: zod.string().trim().min(1).max(64),
  tags: zod.array(zod.string().trim().min(1).max(32)).max(8),
})

const viewSchema = zod.object({
  id: zod.number().int(),
  title: zod.string(),
  skill_id: zod.string(),
  version: zod.string(),
  status: zod.enum(['pending', 'approved', 'rejected']),
  reject_reason: zod.string().optional(),
  created_at: zod.number(),
  reviewed_at: zod.number().optional(),
})

function submissionOf(view: zod.infer<typeof viewSchema>): BobSkillSubmission {
  return {
    id: view.id, title: view.title, skillId: view.skill_id, version: view.version, status: view.status, createdAt: view.created_at,
    ...view.reject_reason === undefined || view.reject_reason === '' ? {} : { rejectReason: view.reject_reason },
    ...view.reviewed_at === undefined || view.reviewed_at === 0 ? {} : { reviewedAt: view.reviewed_at },
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function messageOf(body: unknown, httpStatus: number): string {
  const message = record(body)?.message
  return typeof message === 'string' && message !== '' ? message : `HTTP ${String(httpStatus)}`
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

/** The skill catalog, installs into the skills directory, and submissions. */
export default class BobSkillsService extends TypertRemoteService {
  static inject = ['bobAccount', 'skills']
  static Config: z<ConfigInput, Config> = z.object({
    skillsRoot: z.string().required().description('Absolute directory the skill loader scans; skills are installed into it.'),
    root: z.string().required()
      .description('Absolute directory of staging, backups and the highest catalog version seen, on the file system of `skillsRoot`.'),
    bundledDir: z.string().required().description('Absolute directory of the shipped skills: `catalog.json` and one directory per skill.'),
    catalogKeys: z.dict(z.string()).default({})
      .description('Public keys that may sign the site\'s catalog: key id to base64 raw Ed25519 public key.'),
    catalogMaxAgeMs: z.number().step(1).min(0).max(86_400_000).default(600_000).description('Milliseconds a read of the site\'s catalog is reused.'),
    maxPackageBytes: z.number().step(1).min(1024).max(100 * MIB).default(5 * MIB).description('Most bytes of one package zip.'),
    maxEntries: z.number().step(1).min(1).max(10_000).default(200).description('Most files of one skill.'),
    maxUnpackedBytes: z.number().step(1).min(1024).max(500 * MIB).default(20 * MIB).description('Most bytes of all files of one skill.'),
  })

  /** The skills directory. */
  readonly store: SkillStore
  private readonly keys: ReadonlyMap<string, KeyObject>
  private readonly limits: PackageLimits
  private bundled: Promise<readonly Bundled[]> | undefined
  private online: { readonly at: number; readonly result: Promise<OnlineCatalog | BobSkillOnline> } | undefined
  /** Verified files of recent previews and installs, by `id@version`. */
  private readonly packages = new Map<string, SkillFiles>()
  /** Installs and removals run one at a time. */
  private queue: Promise<unknown> = Promise.resolve()

  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'bobSkills', { namespace: 'bobSkills' })
    for (const field of ['skillsRoot', 'root', 'bundledDir'] as const) {
      if (!isAbsolute(config[field])) throw new Error(`bob-skills: ${field} must be an absolute directory, got ${JSON.stringify(config[field])}`)
    }
    this.keys = publicKeys(config.catalogKeys)
    this.limits = { maxEntries: config.maxEntries, maxUnpackedBytes: config.maxUnpackedBytes }
    this.store = new SkillStore(config.skillsRoot, config.root, this.limits)
    ctx.skills.register(saveSkill(config.skillsRoot))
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
    if (this.keys.size === 0) return { status: 'no-key' }
    const read = await this.ctx.bobAccount.skillRequest({ kind: 'catalog' }, signal)
    if (read.status !== 'answered') return { status: read.status === 'too-large' ? 'unavailable' : read.status }
    if (read.httpStatus === 404) return { status: 'missing' }
    const body = record(read.body)
    if (read.httpStatus < 200 || read.httpStatus >= 300 || body?.success !== true) {
      return { status: 'refused', message: messageOf(read.body, read.httpStatus) }
    }
    const verified = verifyCatalog(body.data, this.keys)
    if ('reason' in verified) return { status: 'unverified', message: verified.reason }
    const seenPath = join(this.config.root, 'catalog-version.json')
    const seen = await seenVersion(seenPath)
    if (verified.version < seen) {
      return { status: 'unverified', message: `the catalog is version ${String(verified.version)}, older than version ${String(seen)} seen before` }
    }
    if (verified.version > seen) await writeFileAtomic(seenPath, `${JSON.stringify({ version: verified.version })}\n`, { mode: 0o600 })
    return verified
  }

  private async candidates(
    refresh: boolean, signal?: AbortSignal,
  ): Promise<{ readonly list: readonly Candidate[]; readonly online: BobSkillOnline }> {
    const now = Date.now()
    if (refresh || this.online === undefined || now - this.online.at > this.config.catalogMaxAgeMs) {
      const result = this.readOnline(signal)
      this.online = { at: now, result }
      result.catch((_failed: unknown) => { this.online = undefined })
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

  private async entryOf(candidate: Candidate): Promise<BobSkillEntry> {
    const inspection = await this.store.inspect(candidate.id)
    let state: BobSkillState
    if (inspection.kind === 'absent') state = 'not-installed'
    else if (inspection.kind === 'foreign') state = 'conflict'
    else if (!inspection.untouched) state = 'modified'
    else state = compareVersions(inspection.marker.version, candidate.version) < 0 ? 'outdated' : 'installed'
    return {
      id: candidate.id, title: candidate.title, summary: candidate.summary, category: candidate.category, tags: candidate.tags,
      version: candidate.version, source: candidate.source, state,
      ...inspection.kind === 'owned' ? { installedVersion: inspection.marker.version } : {},
    }
  }

  /**
   * List the catalog: shipped skills and the site's verified catalog, where a skill both list comes from the one of
   * the higher version, each with its state in the skills directory.
   * @param options - `refresh` reads the site's catalog again instead of reusing a recent read.
   * @param signal - Client cancellation.
   * @returns the catalog and how the site's catalog was read.
   * @throws {RemoteError} `bobSkills/owner-only` for a caller that is not the owner.
   */
  @Remote
  async catalog(options: { readonly refresh: boolean }, signal: AbortSignal): Promise<BobSkillCatalog> {
    this.owner()
    const { list, online } = await this.candidates(options.refresh, signal)
    const skills = await Promise.all(list.map(candidate => this.entryOf(candidate)))
    skills.sort((left, right) => left.category.localeCompare(right.category, 'zh') || left.title.localeCompare(right.title, 'zh'))
    return { status: 'listed', skills, online }
  }

  /** The candidate of an id at the version the caller saw. */
  private async candidate(id: string, version: string, signal?: AbortSignal): Promise<Candidate | undefined> {
    const { list } = await this.candidates(false, signal)
    const found = list.find(candidate => candidate.id === id)
    return found?.version === version ? found : undefined
  }

  /** The verified files of a candidate: shipped ones, or the site's package checked against its signed digest. */
  private async filesOf(candidate: Candidate, signal?: AbortSignal): Promise<SkillFiles | BobSkillFailure> {
    if (candidate.source === 'bundled') return candidate.files
    const key = `${candidate.id}@${candidate.version}`
    const kept = this.packages.get(key)
    if (kept !== undefined) return kept
    const read = await this.ctx.bobAccount.skillRequest({ kind: 'package', path: candidate.url, maxBytes: this.config.maxPackageBytes }, signal)
    if (read.status !== 'answered') return { status: read.status }
    if (read.bytes === undefined) return { status: 'refused', message: messageOf(read.body, read.httpStatus) }
    if (sha256(read.bytes) !== candidate.sha256) return { status: 'unverified', message: 'the package differs from the signed catalog' }
    let files: SkillFiles
    try {
      files = unpack(read.bytes, this.limits)
    } catch (error) {
      return failureOf(error)
    }
    this.packages.set(key, files)
    for (const old of this.packages.keys()) if (this.packages.size > KEPT_PACKAGES) this.packages.delete(old)
    return files
  }

  /**
   * List what installing a catalog skill would write.
   * @param id - the skill id.
   * @param version - the catalog version the caller saw.
   * @param signal - Client cancellation.
   * @returns every file, marking the ones that could run, or why there is no preview.
   * @throws {RemoteError} `bobSkills/owner-only` for a caller that is not the owner, `bobSkills/invalid` for a malformed
   * id or version.
   */
  @Remote
  async preview(id: string, version: string, signal: AbortSignal): Promise<BobSkillPreview | BobSkillFailure> {
    this.owner()
    const target = await this.target(id, version, signal)
    if ('status' in target) return target
    const rows = listing(target.files)
    return { status: 'previewed', id, version, files: rows, scripts: rows.some(row => row.script) }
  }

  /** The catalog entry of an id at the version the caller saw, with its verified files. */
  private async target(
    id: string, version: string, signal: AbortSignal,
  ): Promise<{ readonly candidate: Candidate; readonly files: SkillFiles } | BobSkillFailure> {
    const parsed = zod.tuple([idSchema, versionSchema]).safeParse([id, version])
    if (!parsed.success) invalid(parsed.error)
    const candidate = await this.candidate(id, version, signal)
    if (candidate === undefined) return { status: 'unknown' }
    const files = await this.filesOf(candidate, signal)
    return 'status' in files ? files : { candidate, files }
  }

  /**
   * Install a catalog skill, or update a copy Bob Work installed at an older version and nobody changed since. An
   * entry Bob Work did not install, or one changed since install, is left as it is.
   * @param id - the skill id.
   * @param version - the catalog version the caller previewed.
   * @param signal - Client cancellation.
   * @returns the installed entry, or why nothing was written.
   * @throws {RemoteError} `bobSkills/owner-only` for a caller that is not the owner, `bobSkills/invalid` for a malformed
   * id or version.
   */
  @Remote
  async installSkill(id: string, version: string, signal: AbortSignal): Promise<BobSkillInstalled | BobSkillFailure> {
    this.owner()
    const target = await this.target(id, version, signal)
    if ('status' in target) return target
    const { candidate, files } = target
    return await this.serial(async () => {
      const inspection = await this.store.inspect(id)
      if (inspection.kind === 'foreign') return { status: 'conflict' }
      if (inspection.kind === 'owned') {
        if (!inspection.untouched) return { status: 'modified' }
        if (compareVersions(inspection.marker.version, version) >= 0) return { status: 'current' }
      }
      await this.store.install(id, version, files, inspection.kind === 'owned')
      this.ctx.logger.info('bob-skills: installed %s %s from the %s catalog', id, version, candidate.source)
      return { status: 'installed', entry: await this.entryOf(candidate) }
    })
  }

  /**
   * Remove a skill Bob Work installed by moving its directory into the backups, changed or not.
   * @param id - the skill id.
   * @returns the backup path, or why nothing was moved.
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
      const backup = await this.store.remove(id, new Date())
      this.ctx.logger.info('bob-skills: removed %s into %s', id, backup)
      return { status: 'removed', backup }
    })
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The user's skills and submissions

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
   * Submit a skill the user owns to the site's catalog for review: its files zipped, with what the user says about it.
   * @param input - the skill's directory name, title, summary, category and tags.
   * @param signal - Client cancellation.
   * @returns the submission, or why it was not made.
   * @throws {RemoteError} `bobSkills/owner-only` for a caller that is not the owner, `bobSkills/invalid` for malformed input.
   */
  @Remote
  async submit(input: BobSkillSubmissionInput, signal: AbortSignal): Promise<BobSkillSubmitted | BobSkillFailure> {
    this.owner()
    const parsed = submissionSchema.safeParse(input)
    if (!parsed.success) invalid(parsed.error)
    const { id, title, summary, category, tags } = parsed.data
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
    const form = new FormData()
    form.set('file', new Blob([new Uint8Array(zip)], { type: 'application/zip' }), `${id}.zip`)
    form.set('title', title)
    form.set('summary', summary)
    form.set('category', category)
    form.set('tags', tags.join(','))
    form.set('skill_id', id)
    const read = await this.ctx.bobAccount.skillRequest({ kind: 'submit', form }, signal)
    if (read.status !== 'answered') return { status: read.status === 'too-large' ? 'unavailable' : read.status }
    const body = record(read.body)
    const view = viewSchema.safeParse(body?.data)
    if (body?.success !== true || !view.success) return { status: 'refused', message: messageOf(read.body, read.httpStatus) }
    this.ctx.logger.info('bob-skills: submitted %s as submission %d', id, view.data.id)
    return { status: 'submitted', submission: submissionOf(view.data) }
  }

  /**
   * List the user's submissions, newest first.
   * @param signal - Client cancellation.
   * @returns them, or why they could not be read.
   * @throws {RemoteError} `bobSkills/owner-only` for a caller that is not the owner.
   */
  @Remote
  async submissions(signal: AbortSignal): Promise<BobSkillSubmissions | BobSkillFailure> {
    this.owner()
    const read = await this.ctx.bobAccount.skillRequest({ kind: 'submissions', page: 1 }, signal)
    if (read.status !== 'answered') return { status: read.status === 'too-large' ? 'unavailable' : read.status }
    const body = record(read.body)
    const items = zod.array(viewSchema).safeParse(record(body?.data)?.items)
    if (body?.success !== true || !items.success) return { status: 'refused', message: messageOf(read.body, read.httpStatus) }
    return { status: 'listed', submissions: items.data.map(submissionOf) }
  }
}
