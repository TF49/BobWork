/**
 * Client-safe types of the `bobSkills` Remote namespace: the skill catalog, previews, installs and submissions.
 * @module @deepseek-ai/dsh-bob-skills/types
 */
import type {} from '@deepseek-ai/dsh-typert-protocol'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** Only the owner may manage skills; every other principal is refused. */
    'bobSkills/owner-only': {}
    /** An id, version or submission was malformed; the message names the field. */
    'bobSkills/invalid': {}
  }
}

/**
 * Where a catalog skill stands in the skills directory:
 * - `not-installed`: no entry of its id;
 * - `installed`: installed by Bob Work at the catalog's version or later, unchanged since;
 * - `outdated`: installed by Bob Work at an older version, unchanged since;
 * - `modified`: installed by Bob Work, then changed, so neither updates nor removal without backup touch it silently;
 * - `conflict`: an entry of the same name that Bob Work did not install, which it never touches.
 */
export type BobSkillState = 'not-installed' | 'installed' | 'outdated' | 'modified' | 'conflict'

/** Where a catalog entry comes from: shipped with Bob Work, or the site's signed catalog. */
export type BobSkillSource = 'bundled' | 'online'

/** One skill of the catalog. */
export interface BobSkillEntry {
  /** Skill id, the name of its directory. */
  readonly id: string
  readonly title: string
  readonly summary: string
  readonly category: string
  readonly tags: readonly string[]
  /** Catalog version, a semantic version. */
  readonly version: string
  readonly source: BobSkillSource
  readonly state: BobSkillState
  /** Version the installed copy carries, when Bob Work installed it. */
  readonly installedVersion?: string
}

/** How the site's signed catalog was read. */
export type BobSkillOnline =
  | { readonly status: 'listed'; readonly issuedAt: number }
  /** No account is signed in, or the site cannot be reached. */
  | { readonly status: 'signed-out' | 'unavailable' }
  /** The site has no skill catalog. */
  | { readonly status: 'missing' }
  /** No public key to verify a catalog is configured. */
  | { readonly status: 'no-key' }
  /** The site refused, or the catalog failed verification; the message says why. */
  | { readonly status: 'refused' | 'unverified'; readonly message: string }

/** The catalog: bundled skills and, when the site's catalog verified, its skills, ordered by category and title. */
export interface BobSkillCatalog {
  readonly status: 'listed'
  readonly skills: readonly BobSkillEntry[]
  readonly online: BobSkillOnline
}

/** One file of a skill package. */
export interface BobSkillFile {
  /** Path inside the skill directory, with `/` separators. */
  readonly path: string
  readonly size: number
  /** Whether the file could run: a script or binary by its extension, or a file that starts with `#!`. */
  readonly script: boolean
}

/** What installing a catalog skill would write. */
export interface BobSkillPreview {
  readonly status: 'previewed'
  readonly id: string
  readonly version: string
  readonly files: readonly BobSkillFile[]
  /** Whether any file could run. */
  readonly scripts: boolean
}

/** A completed install or update. */
export interface BobSkillInstalled {
  readonly status: 'installed'
  readonly entry: BobSkillEntry
}

/** A completed removal; the directory was moved to the backup path. */
export interface BobSkillRemoved {
  readonly status: 'removed'
  /** Absolute path of the backup. */
  readonly backup: string
}

/**
 * Why a skill operation did not happen:
 * - `signed-out`, `unavailable`: the online catalog or package needs the site;
 * - `refused`: the site refused, with its message;
 * - `unverified`: a package's digest or contents failed verification, with the reason;
 * - `too-large`: a package or skill exceeds the size limits;
 * - `unknown`: the catalog has no skill of this id, or no longer at the version asked for;
 * - `conflict`, `modified`: the skill's directory is not Bob Work's to replace, or was changed since install;
 * - `current`: the installed copy is already at the catalog's version;
 * - `not-installed`: nothing to remove;
 * - `invalid`: a user skill to submit does not exist or has no valid `SKILL.md`.
 */
export type BobSkillFailure =
  | { readonly status: 'signed-out' | 'unavailable' | 'unknown' | 'conflict' | 'modified' | 'current' | 'not-installed' | 'too-large' }
  | { readonly status: 'refused' | 'unverified' | 'invalid'; readonly message: string }

/** A skill in the skills directory that the user owns: one Bob Work did not install. */
export interface BobUserSkill {
  /** Directory name. */
  readonly id: string
  /** Front matter name. */
  readonly name: string
  readonly description: string
  readonly files: number
  readonly bytes: number
  /** Absolute path of its `SKILL.md`. */
  readonly path: string
}

/** The user's own skills. */
export interface BobUserSkills {
  readonly status: 'listed'
  readonly skills: readonly BobUserSkill[]
}

/** What the user says about a skill they submit; the site's reviewers read it. */
export interface BobSkillSubmissionInput {
  /** Directory name of the user skill. */
  readonly id: string
  readonly title: string
  readonly summary: string
  readonly category: string
  readonly tags: readonly string[]
}

/** Review status of a submission. */
export type BobSkillSubmissionStatus = 'pending' | 'approved' | 'rejected'

/** One submission of the user. */
export interface BobSkillSubmission {
  readonly id: number
  readonly title: string
  readonly skillId: string
  readonly version: string
  readonly status: BobSkillSubmissionStatus
  /** The reviewer's reason, for a rejected submission. */
  readonly rejectReason?: string
  /** Unix seconds. */
  readonly createdAt: number
  /** Unix seconds, once reviewed. */
  readonly reviewedAt?: number
}

/** A submission the site accepted for review. */
export interface BobSkillSubmitted {
  readonly status: 'submitted'
  readonly submission: BobSkillSubmission
}

/** The user's submissions, newest first. */
export interface BobSkillSubmissions {
  readonly status: 'listed'
  readonly submissions: readonly BobSkillSubmission[]
}
