/** Skill packages: reading a zip into checked files, reading a skill directory, and zipping one for submission. */
import { createHash } from 'node:crypto'
import { lstat, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { unzipSync, zipSync } from 'fflate'
import { parse as parseYaml } from 'yaml'
import { isSkillName } from '@deepseek-ai/dsh-skill'
import type { BobSkillFile } from './types.ts'

/** Marker Bob Work writes into each skill it installs. */
export const MARKER = '.bobwork-skill.json'
/** Marker AI Helper writes into each skill it installs; Bob Work reads it as its own. */
export const LEGACY_MARKER = '.aihelper-skill.json'
/** Files an operating system leaves in folders; they neither count as changes nor travel in a package. */
const SYSTEM_FILES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini'])
/** Extensions of files a skill could run. */
const SCRIPT_EXTENSIONS = new Set([
  'sh', 'bash', 'zsh', 'fish', 'ps1', 'psm1', 'bat', 'cmd', 'vbs', 'py', 'js', 'mjs', 'cjs', 'ts', 'mts', 'cts', 'rb', 'pl', 'php',
  'lua', 'exe', 'dll', 'so', 'dylib', 'jar', 'applescript', 'scpt',
])
const MAX_PATH_LENGTH = 255

/** Files of a skill by path inside its directory, with `/` separators. */
export type SkillFiles = ReadonlyMap<string, Uint8Array>

/** Bounds a package or skill directory must stay within. */
export interface PackageLimits {
  /** Most files. */
  readonly maxEntries: number
  /** Most bytes of all files together. */
  readonly maxUnpackedBytes: number
}

/** Why files are not a usable skill. */
export class SkillPackageError extends Error {
  override name = 'SkillPackageError'

  /**
   * @param tooLarge - whether a size or count limit was exceeded.
   * @param message - what is wrong.
   */
  constructor(readonly tooLarge: boolean, message: string) {
    super(message)
  }
}

/**
 * Hex SHA-256 of bytes.
 * @param bytes - the bytes.
 * @returns the digest.
 */
export function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * Whether a package path stays inside the skill directory on every system: relative, no backslash, colon, control
 * character, or empty, `.` or `..` segment.
 * @param path - the path.
 * @returns whether it is safe.
 */
export function safePath(path: string): boolean {
  if (path === '' || path.length > MAX_PATH_LENGTH || path.startsWith('/')) return false
  for (const char of path) {
    const code = char.charCodeAt(0)
    if (code < 0x20 || code === 0x7f || char === '\\' || char === ':') return false
  }
  return path.split('/').every(segment => segment !== '' && segment !== '.' && segment !== '..')
}

/**
 * Whether a file could run, by its extension or a `#!` first line.
 * @param path - path inside the skill.
 * @param bytes - its contents.
 * @returns whether it could run.
 */
export function isScript(path: string, bytes: Uint8Array): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  return (dot > 0 && SCRIPT_EXTENSIONS.has(name.slice(dot + 1).toLowerCase())) || (bytes[0] === 0x23 && bytes[1] === 0x21)
}

/**
 * The file listing of skill files, ordered by path.
 * @param files - the files.
 * @returns one row per file.
 */
export function listing(files: SkillFiles): BobSkillFile[] {
  return [...files].map(([path, bytes]) => ({ path, size: bytes.byteLength, script: isScript(path, bytes) }))
    .sort((left, right) => left.path < right.path ? -1 : 1)
}

/**
 * The `name` and `description` of a `SKILL.md` front matter.
 * @param text - the file's text.
 * @returns both, or undefined when the front matter is missing, malformed, or names no valid skill.
 */
export function frontMatterOf(text: string): { readonly name: string; readonly description: string } | undefined {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/)
  if (lines[0] !== '---') return undefined
  const end = lines.indexOf('---', 1)
  if (end < 0) return undefined
  let data: unknown
  try {
    data = parseYaml(lines.slice(1, end).join('\n'))
  } catch (_malformed) {
    // A front matter YAML cannot parse names no skill; the caller reports the file as invalid.
    return undefined
  }
  if (typeof data !== 'object' || data === null) return undefined
  const name: unknown = Reflect.get(data, 'name')
  const description: unknown = Reflect.get(data, 'description')
  if (typeof name !== 'string' || !isSkillName(name) || typeof description !== 'string' || description.trim() === '') return undefined
  return { name, description: description.trim() }
}

/**
 * Check skill files: safe paths within the limits, no marker, and a `SKILL.md` naming a valid skill.
 * @param files - the files.
 * @param limits - count and size bounds.
 * @returns the front matter of `SKILL.md`.
 * @throws {SkillPackageError} naming the first problem.
 */
export function checkSkill(files: SkillFiles, limits: PackageLimits): { readonly name: string; readonly description: string } {
  if (files.size > limits.maxEntries) throw new SkillPackageError(true, `more than ${String(limits.maxEntries)} files`)
  let total = 0
  for (const [path, bytes] of files) {
    if (!safePath(path)) throw new SkillPackageError(false, `unsafe path ${JSON.stringify(path)}`)
    if (path === MARKER || path === LEGACY_MARKER) throw new SkillPackageError(false, `reserved file ${path}`)
    total += bytes.byteLength
  }
  if (total > limits.maxUnpackedBytes) throw new SkillPackageError(true, `more than ${String(limits.maxUnpackedBytes)} bytes`)
  const skill = files.get('SKILL.md')
  if (skill === undefined) throw new SkillPackageError(false, 'no SKILL.md at the top level')
  const front = frontMatterOf(new TextDecoder().decode(skill))
  if (front === undefined) throw new SkillPackageError(false, 'SKILL.md has no front matter with a valid name and a description')
  return front
}

/**
 * Read a skill package zip. Directory entries are skipped; the declared sizes bound what is inflated.
 * @param data - the zip's bytes.
 * @param limits - count and size bounds.
 * @returns the files, checked by {@link checkSkill}.
 * @throws {SkillPackageError} for a zip that cannot be read or files that do not form a skill.
 */
export function unpack(data: Uint8Array, limits: PackageLimits): SkillFiles {
  const seen = new Set<string>()
  let entries = 0
  let declared = 0
  let rejected: SkillPackageError | undefined
  let unzipped: Record<string, Uint8Array>
  try {
    unzipped = unzipSync(data, {
      filter: (file) => {
        if (file.name.endsWith('/')) return false
        entries++
        declared += file.originalSize
        if (seen.has(file.name)) rejected ??= new SkillPackageError(false, `duplicate path ${JSON.stringify(file.name)}`)
        if (entries > limits.maxEntries) rejected ??= new SkillPackageError(true, `more than ${String(limits.maxEntries)} files`)
        if (declared > limits.maxUnpackedBytes) rejected ??= new SkillPackageError(true, `more than ${String(limits.maxUnpackedBytes)} bytes`)
        seen.add(file.name)
        return rejected === undefined
      },
    })
  } catch (error) {
    throw new SkillPackageError(false, `not a readable zip (${error instanceof Error ? error.message : String(error)})`)
  }
  if (rejected !== undefined) throw rejected
  const files = new Map(Object.entries(unzipped))
  checkSkill(files, limits)
  return files
}

/**
 * Read every file of a skill directory, leaving out markers and operating-system files.
 * @param dir - the directory.
 * @param limits - count and size bounds, checked while reading.
 * @returns the files, or `link` when the directory holds a symbolic link or another entry that is not a file.
 * @throws {SkillPackageError} past a limit.
 */
export async function readSkillDir(dir: string, limits: PackageLimits): Promise<Map<string, Uint8Array> | 'link'> {
  const files = new Map<string, Uint8Array>()
  let total = 0
  const walk = async (relative: string): Promise<boolean> => {
    for (const entry of await readdir(join(dir, relative), { withFileTypes: true })) {
      const path = relative === '' ? entry.name : `${relative}/${entry.name}`
      if (SYSTEM_FILES.has(entry.name) || (relative === '' && (entry.name === MARKER || entry.name === LEGACY_MARKER))) continue
      if (entry.isDirectory()) {
        if (!await walk(path)) return false
        continue
      }
      if (!entry.isFile()) return false
      if (files.size >= limits.maxEntries) throw new SkillPackageError(true, `more than ${String(limits.maxEntries)} files`)
      total += (await lstat(join(dir, path))).size
      if (total > limits.maxUnpackedBytes) throw new SkillPackageError(true, `more than ${String(limits.maxUnpackedBytes)} bytes`)
      files.set(path, await readFile(join(dir, path)))
    }
    return true
  }
  return await walk('') ? files : 'link'
}

/**
 * Zip skill files for a submission.
 * @param files - the files.
 * @returns the zip's bytes.
 */
export function pack(files: SkillFiles): Uint8Array {
  return zipSync(Object.fromEntries(files), { level: 6, mtime: new Date('2000-01-01T00:00:00Z') })
}
