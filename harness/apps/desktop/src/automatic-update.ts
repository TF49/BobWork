/** Downloads a found release in the background and offers the restart that installs it. */
import type { DesktopUpdateState } from './ipc.ts'
import type { DesktopUpdateCoordinator } from './update-coordinator.ts'

/** Progress of an automatic update, for the local log. */
export type AutomaticUpdateEvent = 'download' | 'ready' | 'failed'

/** Update operations and the shell conditions that decide when they may run. */
export interface AutomaticUpdateOptions {
  readonly updates: Pick<DesktopUpdateCoordinator, 'state' | 'revision' | 'download'>
  /** Whether this version may be downloaded or offered now; false for a skipped version, while quitting, or while a prompt is open. */
  readonly allowed: (version: string) => boolean
  /** Whether a restart prompt would be seen and would not interrupt running sessions or background tasks. */
  readonly canPrompt: () => Promise<boolean>
  /** Opens the restart prompt for the prepared update. */
  readonly prompt: () => void
  readonly report: (event: AutomaticUpdateEvent, version: string, detail?: string) => void
  /** Delay after the first failed download in a row; later failures double it. */
  readonly retryMs: number
  readonly maxRetryMs: number
}

/**
 * Reacts to coordinator states without dialogs until an update is ready. A failed download is retried in the background.
 * Each version is offered once per process; the updater installs an unanswered one when the application quits.
 */
export class AutomaticUpdate {
  private operation: Promise<void> | undefined
  private failed: DesktopUpdateState | undefined
  private offered: string | undefined
  private offering = false
  private retry: ReturnType<typeof setTimeout> | undefined
  private delay: number
  private disposed = false

  /** @param options - Update operations and shell conditions. */
  constructor(private readonly options: AutomaticUpdateOptions) { this.delay = options.retryMs }

  /** Act on the current state; call it after every state change and whenever a window becomes visible or focused. */
  announce(): void {
    const { state } = this.options.updates
    const { version } = state
    if (this.disposed || version === undefined || !this.options.allowed(version)) return
    if (state.phase === 'available') {
      if (this.operation === undefined && state !== this.failed) {
        this.operation = this.download(version).finally(() => { this.operation = undefined })
      }
    } else if (state.phase === 'ready' && this.offered !== version && !this.offering) {
      this.offering = true
      void this.offer(version).catch((error: unknown) => { console.error(error) }).finally(() => { this.offering = false })
    }
  }

  /**
   * Leave the restart prompt of a version to the caller, such as a download the user started.
   * @param version - Version that must not be offered again by this process.
   */
  claim(version: string): void { this.offered = version }

  /** Stop retries and later prompts; the coordinator owns a running download. */
  dispose(): void {
    this.disposed = true
    clearTimeout(this.retry)
  }

  private async download(version: string): Promise<void> {
    const { updates, report } = this.options
    clearTimeout(this.retry)
    report('download', version)
    const result = await updates.download(version, updates.revision, true)
    if (this.disposed) return
    if (result.phase === 'ready') {
      this.delay = this.options.retryMs
      report('ready', version)
    } else if (result.phase === 'error') {
      report('failed', version, result.message)
      this.failed = updates.state
      this.retry = setTimeout(() => {
        this.failed = undefined
        this.announce()
      }, this.delay)
      this.delay = Math.min(this.options.maxRetryMs, this.delay * 2)
    }
  }

  private async offer(version: string): Promise<void> {
    if (!await this.options.canPrompt()) return
    const { state } = this.options.updates
    if (this.disposed || state.phase !== 'ready' || state.version !== version || !this.options.allowed(version)) return
    this.offered = version
    this.options.prompt()
  }
}
