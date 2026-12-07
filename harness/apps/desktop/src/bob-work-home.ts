/** Bob Work's own Harness home, kept apart from the `~/.dsh` that an npm-installed dsh uses. */

import { cp, mkdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DSH_HOME_DIR_NAME, DSH_HOME_ENV } from '@deepseek-ai/dsh-home-paths'

/** Path segments of the Bob Work Harness home under the OS home directory. */
export const BOB_WORK_HOME_SEGMENTS = ['.bob-work', 'harness'] as const

/** File written in the Bob Work home once the legacy home has been imported or found absent. */
export const LEGACY_IMPORT_MARKER = '.legacy-import.json'

/**
 * Entries copied from the legacy home, relative to it: conversations, workspace list, attachments, desktop profile
 * settings and overlay, installed skills, and project memory. Credentials, logs, caches, and the anonymous telemetry
 * id stay behind.
 */
export const LEGACY_IMPORT_ENTRIES = [
  'sessions',
  'storages/workspace.json',
  'attachments',
  'profiles/desktop/settings.yaml',
  'profiles/desktop/cordis.patch.yml',
  'skills',
  'data/bob-memory',
] as const

/**
 * Point `DSH_HOME` at the Bob Work home unless the launcher already chose one.
 * @param env - Process environment; `DSH_HOME` is set in place when absent or empty.
 * @param osHome - OS home directory.
 * @returns The Bob Work home when this call set `DSH_HOME`; `undefined` when the launcher's value stays.
 */
export function claimBobWorkHome(env: NodeJS.ProcessEnv, osHome: string): string | undefined {
  if (env[DSH_HOME_ENV] !== undefined && env[DSH_HOME_ENV] !== '') return undefined
  const home = join(osHome, ...BOB_WORK_HOME_SEGMENTS)
  env[DSH_HOME_ENV] = home
  return home
}

/** Outcome of {@link importLegacyHome}. */
export interface LegacyImportResult {
  /** `done` when the marker already existed, `absent` when there was no legacy home, `imported` otherwise. */
  readonly status: 'done' | 'absent' | 'imported'
  /** Entries of {@link LEGACY_IMPORT_ENTRIES} that existed in the legacy home and were copied. */
  readonly copied: readonly string[]
}

/**
 * Copy the legacy `~/.dsh` content into the Bob Work home once. Existing files in the Bob Work home are kept; the
 * legacy home is only read. The marker is written after every entry is copied, so an interrupted import resumes on
 * the next launch.
 * @param osHome - OS home directory that holds `.dsh`.
 * @param home - Bob Work Harness home.
 * @returns What was imported.
 * @throws when an existing entry cannot be read or copied, or the marker cannot be written.
 */
export async function importLegacyHome(osHome: string, home: string): Promise<LegacyImportResult> {
  const marker = join(home, LEGACY_IMPORT_MARKER)
  if (await exists(marker)) return { status: 'done', copied: [] }
  const legacy = join(osHome, DSH_HOME_DIR_NAME)
  const status = await exists(legacy) ? 'imported' : 'absent'
  const copied: string[] = []
  for (const entry of status === 'imported' ? LEGACY_IMPORT_ENTRIES : []) {
    const source = join(legacy, entry)
    if (!await exists(source)) continue
    await cp(source, join(home, entry), { recursive: true, force: false, errorOnExist: false, preserveTimestamps: true })
    copied.push(entry)
  }
  await mkdir(home, { recursive: true })
  await writeFile(marker, `${JSON.stringify({ status, copied, at: new Date().toISOString() })}\n`)
  return { status, copied }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}
