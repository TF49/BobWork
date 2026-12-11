/**
 * Client-safe types of the `bobSkills` Remote namespace: the skill catalog, previews, installs, checks and exports.
 * @module @deepseek-ai/dsh-bob-skills/types
 */
import type {} from '@deepseek-ai/dsh-typert-protocol'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** Only the owner may manage skills; every other principal is refused. */
    'bobSkills/owner-only': {}
    /** An id or version was malformed; the message names the field. */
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

/** Where a catalog entry comes from: shipped with Bob Work, or the signed skill library on GitHub. */
export type BobSkillSource = 'bundled' | 'online'

/** What a library skill sets up besides its files. */
export type BobSkillComponentKind = 'official-bundle' | 'plugin-tgz' | 'helper-zip' | 'model' | 'enable-bundle'

/** One component of a library skill, as the catalog lists it. */
export interface BobSkillComponent {
  readonly kind: BobSkillComponentKind
  /** Package, helper or speech provider name. */
  readonly name: string
}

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
  /** Components that apply on this computer, in install order; empty for a skill of files only. */
  readonly components: readonly BobSkillComponent[]
  /** Why the skill cannot be installed here: another platform, or a newer Bob Work it needs. */
  readonly unsupported?: { readonly platforms?: readonly string[]; readonly minAppVersion?: string }
}

/** How the skill library on GitHub was read. */
export type BobSkillOnline =
  | { readonly status: 'listed'; readonly issuedAt: number }
  /** No library address, or no public key to verify it, is configured. */
  | { readonly status: 'no-source' | 'no-key' }
  /** No address answered, or the catalog failed verification; the message says why. */
  | { readonly status: 'unavailable' | 'unverified'; readonly message: string }

/** The catalog: bundled skills and, when the library's catalog verified, its skills, ordered by category and title. */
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
  /** Components the install sets up first, in order. */
  readonly components: readonly BobSkillComponent[]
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
  /** Component changes that could not be undone, for a library skill with components. */
  readonly problems?: readonly string[]
}

/**
 * Why a skill operation did not happen:
 * - `unavailable`: no address of the library answered, with the reasons;
 * - `unverified`: a package's digest or contents failed verification, with the reason;
 * - `too-large`: a package or skill exceeds the size limits;
 * - `unknown`: the catalog has no skill of this id, or no longer at the version asked for;
 * - `unsupported`: the skill does not install on this platform or Bob Work version;
 * - `conflict`, `modified`: the skill's directory is not Bob Work's to replace, or was changed since install;
 * - `current`: the installed copy is already at the catalog's version;
 * - `not-installed`: nothing to remove or check;
 * - `failed`: a component step failed and every earlier change was undone, with the step's message;
 * - `invalid`: a user skill to export does not exist or has no valid `SKILL.md`, or export is not configured.
 */
export type BobSkillFailure =
  | { readonly status: 'unknown' | 'unsupported' | 'conflict' | 'modified' | 'current' | 'not-installed' | 'too-large' }
  | { readonly status: 'unavailable' | 'unverified' | 'failed' | 'invalid'; readonly message: string }

/** State of one step of an install: one component, or the skill's files. */
export interface BobSkillInstallStep {
  readonly kind: BobSkillComponentKind | 'files'
  readonly name: string
  readonly state: 'pending' | 'running' | 'done' | 'skipped' | 'failed'
  /** Bytes received so far, while a step downloads. */
  readonly received?: number
  /** Bytes expected, when known. */
  readonly total?: number
  /** Why the step failed. */
  readonly message?: string
}

/** Progress of an install; the last one carries the result. */
export interface BobSkillInstallProgress {
  readonly steps: readonly BobSkillInstallStep[]
  readonly result?: BobSkillInstalled | BobSkillFailure
}

/** Outcome of one check. */
export interface BobSkillCheckResult {
  readonly status: 'ok' | 'warn' | 'fail'
  /** What was found, for `warn` and `fail`. */
  readonly detail?: string
}

/** One row of a skill's checks. */
export interface BobSkillCheckRow extends BobSkillCheckResult {
  /** Check id, unique within the skill. */
  readonly id: string
  /** The component checked, for a component row; the client names it. */
  readonly component?: BobSkillComponent
  /** Title of a check a plugin registered. */
  readonly title?: string
  /** Label of the repair a plugin check offers; component rows repair by installing again. */
  readonly repair?: string
}

/** The checks of an installed skill. */
export interface BobSkillChecks {
  readonly status: 'checked'
  readonly id: string
  readonly rows: readonly BobSkillCheckRow[]
}

/** A user skill written as a zip for a pull request to the skill library. */
export interface BobSkillExported {
  readonly status: 'exported'
  /** Absolute path of the zip. */
  readonly path: string
  /** Page that explains how to propose a skill; empty when none is configured. */
  readonly contributeUrl: string
}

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
