/** The one release version the user chose to skip; automatic checks stay silent about it until a newer one appears. */
import { readFile } from 'node:fs/promises'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { valid } from 'semver'
import { z } from 'zod'

const documentSchema = z.object({ version: z.literal(1), skippedVersion: z.string().optional() })

/** Persisted in Electron userData; an unreadable or invalid file means nothing is skipped. */
export class DesktopUpdateSkip {
  private skipped: string | undefined

  /** @param path - JSON file, created on the first skip. */
  constructor(private readonly path: string) {}

  /** Skipped version loaded by {@link load} or recorded by {@link skip}. */
  get version(): string | undefined { return this.skipped }

  /**
   * Read the persisted choice once at startup.
   * @returns The skipped version, if any.
   */
  async load(): Promise<string | undefined> {
    let text: string
    try { text = await readFile(this.path, 'utf8') } catch (error) {
      // Nothing has been skipped yet; other read failures are reported and treated the same way.
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) console.warn('desktop update: skip file unreadable', error)
      return undefined
    }
    let document: unknown
    try { document = JSON.parse(text) } catch (error) {
      console.warn('desktop update: skip file is not JSON', error)
      return undefined
    }
    const parsed = documentSchema.safeParse(document)
    const version = parsed.success ? parsed.data.skippedVersion : undefined
    this.skipped = version !== undefined && valid(version) === version ? version : undefined
    return this.skipped
  }

  /**
   * Record a skip, or clear it with undefined. The choice applies to this process even when saving fails.
   * @param version - Exact release version, or undefined to clear.
   * @returns After the file write was attempted.
   */
  async skip(version: string | undefined): Promise<void> {
    this.skipped = version
    const document = { version: 1, ...version === undefined ? {} : { skippedVersion: version } }
    try { await writeFileAtomic(this.path, `${JSON.stringify(document)}\n`, { mode: 0o600, dirMode: 0o700 }) } catch (error) {
      console.warn('desktop update: could not save skipped version', error)
    }
  }
}
