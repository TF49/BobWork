/**
 * The skills directory as Bob Work sees it: which entries it installed and whether they changed since, installs and
 * updates through a staging directory and a rename, removal into a backup, and the skills the user owns.
 */
import { randomBytes } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { isVersion, SKILL_ID } from './catalog.ts'
import { frontMatterOf, LEGACY_MARKER, MARKER, readSkillDir, sha256 } from './package.ts'
import type { PackageLimits, SkillFiles } from './package.ts'
import type { BobUserSkill } from './types.ts'

const markerSchema = z.object({
  id: z.string(),
  version: z.string().refine(isVersion),
  files: z.record(z.string(), z.string()),
})

/** AI Helper's marker: an integer version and the digest of `SKILL.md`, its only file. */
const legacySchema = z.object({ id: z.string(), version: z.number().int().nonnegative(), sha256: z.string() })

/** What Bob Work recorded about a skill it installed. */
export interface Marker {
  readonly id: string
  readonly version: string
  /** SHA-256 of each file by path at install. */
  readonly files: Readonly<Record<string, string>>
}

/** An entry of the skills directory. */
export type Inspection =
  | { readonly kind: 'absent' }
  /** Not Bob Work's: no marker, a marker of another id, or not a plain directory. */
  | { readonly kind: 'foreign' }
  | { readonly kind: 'owned'; readonly marker: Marker; readonly untouched: boolean }

function stamp(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${String(now.getFullYear())}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

/** Whether a file system error means the path names no file of the kind read. */
function missing(error: unknown): boolean {
  const code: unknown = error instanceof Error ? Reflect.get(error, 'code') : undefined
  return code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR'
}

/** The skills directory and Bob Work's staging and backup directories. */
export class SkillStore {
  /**
   * @param skillsRoot - the directory the skill loader scans.
   * @param dataRoot - Bob Work's directory for staging and backups, on the same file system.
   * @param limits - bounds of a skill directory read for a submission.
   */
  constructor(readonly skillsRoot: string, readonly dataRoot: string, private readonly limits: PackageLimits) {}

  /**
   * Inspect the entry of an id.
   * @param id - the skill id.
   * @returns whether it is absent, foreign, or Bob Work's, and then whether it is unchanged.
   */
  async inspect(id: string): Promise<Inspection> {
    const dir = join(this.skillsRoot, id)
    try {
      const stats = await lstat(dir)
      if (!stats.isDirectory()) return { kind: 'foreign' }
    } catch (error) {
      if (missing(error)) return { kind: 'absent' }
      throw error
    }
    const marker = await this.marker(dir)
    if (marker?.id !== id) return { kind: 'foreign' }
    return { kind: 'owned', marker, untouched: await this.untouched(dir, marker) }
  }

  private async marker(dir: string): Promise<Marker | undefined> {
    for (const [name, read] of [[MARKER, (value: unknown) => markerSchema.safeParse(value).data], [LEGACY_MARKER, legacy]] as const) {
      let text: string
      try {
        text = await readFile(join(dir, name), 'utf8')
      } catch (error) {
        if (missing(error)) continue
        throw error
      }
      try {
        return read(JSON.parse(text))
      } catch (_malformed) {
        // A marker that is not JSON proves nothing; the entry then belongs to the user.
        return undefined
      }
    }
    return undefined
  }

  private async untouched(dir: string, marker: Marker): Promise<boolean> {
    const files = await readSkillDir(dir, { maxEntries: Number.MAX_SAFE_INTEGER, maxUnpackedBytes: Number.MAX_SAFE_INTEGER })
    if (files === 'link') return false
    const recorded = Object.entries(marker.files)
    return files.size === recorded.length && recorded.every(([path, digest]) => {
      const bytes = files.get(path)
      return bytes !== undefined && sha256(bytes) === digest
    })
  }

  /**
   * Write a skill: into a staging directory first, then into place with one rename. An entry already in place, which
   * the caller found to be Bob Work's and unchanged, is moved aside first and put back when the rename fails.
   * @param id - the skill id.
   * @param version - the version the marker records.
   * @param files - checked files.
   * @param replace - whether an entry of this id is in place.
   */
  async install(id: string, version: string, files: SkillFiles, replace: boolean): Promise<void> {
    const staging = join(this.dataRoot, 'staging')
    const temporary = join(staging, `${id}-${String(process.pid)}-${randomBytes(4).toString('hex')}`)
    const target = join(this.skillsRoot, id)
    await mkdir(staging, { recursive: true })
    await mkdir(this.skillsRoot, { recursive: true })
    try {
      for (const [path, bytes] of files) {
        await mkdir(dirname(join(temporary, path)), { recursive: true })
        await writeFile(join(temporary, path), bytes)
      }
      const marker: Marker = { id, version, files: Object.fromEntries([...files].map(([path, bytes]) => [path, sha256(bytes)])) }
      await writeFile(join(temporary, MARKER), `${JSON.stringify(marker, null, 2)}\n`)
      if (!replace) {
        await rename(temporary, target)
        return
      }
      const retired = `${temporary}-old`
      await rename(target, retired)
      try {
        await rename(temporary, target)
      } catch (error) {
        await rename(retired, target)
        throw error
      }
      await rm(retired, { recursive: true, force: true })
    } finally {
      await rm(temporary, { recursive: true, force: true })
    }
  }

  /**
   * Move a skill's directory into the backups.
   * @param id - the skill id.
   * @param now - the time the backup is named after.
   * @returns the backup's absolute path.
   */
  async remove(id: string, now: Date): Promise<string> {
    const backups = join(this.dataRoot, 'backups')
    await mkdir(backups, { recursive: true })
    const base = join(backups, `${id}-${stamp(now)}`)
    for (let attempt = 0; ; attempt++) {
      const backup = attempt === 0 ? base : `${base}-${String(attempt)}`
      try {
        await lstat(backup)
      } catch (error) {
        if (!missing(error)) throw error
        await rename(join(this.skillsRoot, id), backup)
        return backup
      }
    }
  }

  /**
   * List the skills the user owns: directories with a valid `SKILL.md` and no marker of Bob Work's.
   * @returns them by id.
   */
  async userSkills(): Promise<BobUserSkill[]> {
    let entries: string[]
    try {
      entries = await readdir(this.skillsRoot)
    } catch (error) {
      if (missing(error)) return []
      throw error
    }
    const skills: BobUserSkill[] = []
    for (const id of entries.sort()) {
      const skill = await this.userSkill(id)
      if (skill !== undefined) skills.push(skill)
    }
    return skills
  }

  /**
   * Describe one skill the user owns.
   * @param id - its directory name.
   * @returns it, or undefined when there is no such directory, it is Bob Work's, or it has no valid `SKILL.md`.
   */
  async userSkill(id: string): Promise<BobUserSkill | undefined> {
    if (!SKILL_ID.test(id)) return undefined
    const dir = join(this.skillsRoot, id)
    let text: string
    try {
      if (!(await lstat(dir)).isDirectory() || await this.marker(dir) !== undefined) return undefined
      text = await readFile(join(dir, 'SKILL.md'), 'utf8')
    } catch (error) {
      if (missing(error)) return undefined
      throw error
    }
    const front = frontMatterOf(text)
    if (front === undefined) return undefined
    const files = await readSkillDir(dir, { maxEntries: Number.MAX_SAFE_INTEGER, maxUnpackedBytes: Number.MAX_SAFE_INTEGER })
    if (files === 'link') return undefined
    let bytes = 0
    for (const content of files.values()) bytes += content.byteLength
    return { id, name: front.name, description: front.description, files: files.size, bytes, path: join(dir, 'SKILL.md') }
  }

  /**
   * Read the files of a skill the user owns, for a submission.
   * @param id - its directory name.
   * @returns the files, or `link` for a directory holding a link.
   * @throws {SkillPackageError} past the limits.
   */
  async userFiles(id: string): Promise<Map<string, Uint8Array> | 'link'> {
    return await readSkillDir(join(this.skillsRoot, id), this.limits)
  }
}

function legacy(value: unknown): Marker | undefined {
  const parsed = legacySchema.safeParse(value)
  if (!parsed.success) return undefined
  return { id: parsed.data.id, version: `${String(parsed.data.version)}.0.0`, files: { 'SKILL.md': parsed.data.sha256 } }
}
