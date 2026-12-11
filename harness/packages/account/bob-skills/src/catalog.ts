/** The signed skill library catalog: key checks, signature and manifest verification, and version order. */
import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto'
import { z } from 'zod'

const SEMVER = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/

/** Skill ids of the catalog and of skill directories Bob Work manages. */
export const SKILL_ID = /^[a-z0-9][a-z0-9-]{0,63}$/

/**
 * Whether a version is a semantic version without build metadata.
 * @param version - the version.
 * @returns whether the catalog accepts it.
 */
export function isVersion(version: string): boolean {
  return version.length <= 64 && SEMVER.test(version)
}

function partsOf(version: string): RegExpExecArray {
  const parts = SEMVER.exec(version)
  if (parts === null) throw new Error(`bob-skills: ${JSON.stringify(version)} is not a semantic version`)
  return parts
}

/**
 * Order two semantic versions by precedence.
 * @param left - a valid version.
 * @param right - a valid version.
 * @returns negative, zero or positive as `left` is lower, equal or higher.
 * @throws {Error} for a version that is not a semantic version.
 */
export function compareVersions(left: string, right: string): number {
  const a = partsOf(left)
  const b = partsOf(right)
  for (let index = 1; index <= 3; index++) {
    const difference = Number(a[index]) - Number(b[index])
    if (difference !== 0) return Math.sign(difference)
  }
  const [pa, pb] = [a[4], b[4]]
  if (pa === pb) return 0
  if (pa === undefined) return 1
  if (pb === undefined) return -1
  const sa = pa.split('.')
  const sb = pb.split('.')
  for (let index = 0; index < Math.min(sa.length, sb.length); index++) {
    const [x, y] = [sa[index] as string, sb[index] as string]
    const [nx, ny] = [/^\d+$/.test(x), /^\d+$/.test(y)]
    if (nx && ny && Number(x) !== Number(y)) return Math.sign(Number(x) - Number(y))
    if (nx !== ny) return nx ? -1 : 1
    if (!nx && x !== y) return x < y ? -1 : 1
  }
  return Math.sign(sa.length - sb.length)
}

/**
 * Id of a public key: the first 16 hex digits of the SHA-256 of its 32 raw bytes.
 * @param raw - the raw Ed25519 public key.
 * @returns the id.
 */
export function keyIdOf(raw: Uint8Array): string {
  return createHash('sha256').update(raw).digest('hex').slice(0, 16)
}

/**
 * Read the configured public keys.
 * @param keys - key id to base64 raw Ed25519 public key.
 * @returns the keys by id.
 * @throws {Error} for a value that is not 32 bytes of base64, or an id that is not the key's.
 */
export function publicKeys(keys: Readonly<Record<string, string>>): ReadonlyMap<string, KeyObject> {
  const result = new Map<string, KeyObject>()
  for (const [id, encoded] of Object.entries(keys)) {
    const raw = Buffer.from(encoded, 'base64')
    if (raw.byteLength !== 32 || raw.toString('base64') !== encoded) {
      throw new Error(`bob-skills: catalog key ${id} is not a base64 32-byte Ed25519 public key`)
    }
    if (keyIdOf(raw) !== id) throw new Error(`bob-skills: catalog key ${id} has id ${keyIdOf(raw)}`)
    result.set(id, createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: raw.toString('base64url') }, format: 'jwk' }))
  }
  return result
}

/** Package names a component may install or switch on: only DSH packages. */
const DSH_PACKAGE = /^@deepseek-ai\/dsh-[a-z0-9][a-z0-9-]{0,127}$/
/** Platforms as `process.platform-process.arch`, for example `darwin-arm64`. */
const PLATFORM = /^[a-z0-9]+-[a-z0-9]+$/
const SHA256 = /^[0-9a-f]{64}$/

const platformsSchema = z.array(z.string().regex(PLATFORM)).min(1).max(16).optional()
const downloadFields = { url: z.string().min(1).max(2048), sha256: z.string().regex(SHA256), size: z.number().int().positive() }

const componentSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('official-bundle'), name: z.string().regex(DSH_PACKAGE), platforms: platformsSchema }),
  z.object({
    kind: z.literal('plugin-tgz'), name: z.string().regex(DSH_PACKAGE), version: z.string().refine(isVersion), platforms: platformsSchema,
    ...downloadFields,
  }),
  z.object({
    kind: z.literal('helper-zip'), id: z.string().regex(SKILL_ID), version: z.string().refine(isVersion), platforms: platformsSchema,
    ...downloadFields,
  }),
  z.object({ kind: z.literal('model'), provider: z.string().regex(SKILL_ID), platforms: platformsSchema }),
  z.object({ kind: z.literal('enable-bundle'), name: z.string().regex(DSH_PACKAGE), platforms: platformsSchema }),
])

const entrySchema = z.object({
  id: z.string().regex(SKILL_ID),
  title: z.string().min(1).max(128),
  summary: z.string().max(1024),
  category: z.string().max(64),
  tags: z.array(z.string().max(32)).max(16),
  version: z.string().refine(isVersion),
  sha256: z.string().regex(SHA256),
  size: z.number().int().nonnegative(),
  url: z.string(),
  /** Platforms the skill installs on; absent, every platform. */
  platforms: platformsSchema,
  /** Lowest Bob Work version the skill installs on. */
  min_app_version: z.string().refine(isVersion).optional(),
  /** What installing the skill sets up besides its files, in order; absent or empty, a skill of files only. */
  components: z.array(componentSchema).max(32).optional(),
})

/** One component of a catalog skill. */
export type Component = z.infer<typeof componentSchema>

/**
 * The running platform as catalog entries name it.
 * @returns `process.platform-process.arch`.
 */
export function currentPlatform(): string {
  return `${process.platform}-${process.arch}`
}

/**
 * Whether a platform list admits a platform.
 * @param platforms - a catalog list; absent admits every platform.
 * @param platform - the platform.
 * @returns whether it is admitted.
 */
export function onPlatform(platforms: readonly string[] | undefined, platform: string): boolean {
  return platforms === undefined || platforms.includes(platform)
}

const manifestSchema = z.object({
  version: z.number().int().positive(),
  issued_at: z.number().int(),
  skills: z.array(entrySchema).max(10_000),
})

const answerSchema = z.object({ manifest: z.string(), signature: z.string(), key_id: z.string() })

/** One skill of a verified catalog. */
export type OnlineEntry = z.infer<typeof entrySchema>

/** A verified catalog. */
export interface OnlineCatalog {
  /** The catalog's version; a later catalog never has a lower one. */
  readonly version: number
  /** Unix seconds the catalog was signed. */
  readonly issuedAt: number
  readonly skills: readonly OnlineEntry[]
}

/**
 * Verify a catalog file: a key of `keys` signed the manifest text, and the manifest lists well-formed skills with
 * unique ids.
 * @param data - the parsed catalog file: `{ manifest, signature, key_id }`.
 * @param keys - trusted keys by id.
 * @returns the catalog, or why it is not trusted.
 */
export function verifyCatalog(data: unknown, keys: ReadonlyMap<string, KeyObject>): OnlineCatalog | { readonly reason: string } {
  const answer = answerSchema.safeParse(data)
  if (!answer.success) return { reason: 'the catalog file has no manifest and signature' }
  const key = keys.get(answer.data.key_id)
  if (key === undefined) return { reason: `the catalog is signed with key ${answer.data.key_id}, which is not trusted` }
  const signature = Buffer.from(answer.data.signature, 'base64')
  if (signature.byteLength !== 64 || !verify(null, Buffer.from(answer.data.manifest, 'utf8'), key, signature)) {
    return { reason: 'the catalog signature does not verify' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(answer.data.manifest)
  } catch (_malformed) {
    // A signed text that is not JSON is the signer's mistake; nothing in it can be listed.
    return { reason: 'the signed manifest is not JSON' }
  }
  const manifest = manifestSchema.safeParse(parsed)
  if (!manifest.success) return { reason: `the signed manifest is malformed: ${z.prettifyError(manifest.error)}` }
  const ids = new Set(manifest.data.skills.map(skill => skill.id))
  if (ids.size !== manifest.data.skills.length) return { reason: 'the signed manifest lists a skill twice' }
  return { version: manifest.data.version, issuedAt: manifest.data.issued_at, skills: manifest.data.skills }
}
