/** One-time notice, when the workspace first opens, of what Bob Work sends off the machine. */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { MessageBoxOptions, MessageBoxReturnValue } from 'electron'
import type { DesktopLocale } from './locale.ts'

/** Persistent acknowledgement, the telemetry state the notice reports, and the shared shell dialog. */
export interface DesktopPrivacyNoticeOptions {
  /** Acknowledgement under Electron userData; updates retain it and uninstall removes it. */
  readonly markerPath: string
  readonly locale: () => DesktopLocale
  /** Whether this run reports product analytics or Session telemetry to a collector its environment configures. */
  readonly telemetry: () => boolean
  readonly show: (options: MessageBoxOptions) => Promise<MessageBoxReturnValue>
}

/** Only an explicit acknowledgement is recorded; a notice that another dialog replaces or that closes shows again on the next launch. */
export class DesktopPrivacyNotice {
  private acknowledged = false
  private pending: Promise<void> | undefined
  private disposed = false

  /** @param options - Marker path, localized copy, telemetry state, and shell dialog. */
  constructor(private readonly options: DesktopPrivacyNoticeOptions) {}

  /**
   * Show the notice unless it was acknowledged; repeated calls while it is open join it.
   * @returns a promise that settles when the notice closes, or at once when there is nothing to show.
   */
  present(): Promise<void> {
    if (this.disposed || this.acknowledged || existsSync(this.options.markerPath)) return Promise.resolve()
    this.pending ??= this.confirm().finally(() => { this.pending = undefined })
    return this.pending
  }

  /** Ignore late dialog responses after application shutdown begins. */
  dispose(): void { this.disposed = true }

  private async confirm(): Promise<void> {
    try {
      const { messages } = this.options.locale()
      const telemetry = this.options.telemetry() ? messages.privacyNoticeTelemetryOn : messages.privacyNoticeTelemetryOff
      const result = await this.options.show({ type: 'info', title: messages.aboutProduct, message: messages.privacyNoticeTitle,
        detail: [telemetry, messages.privacyNoticeModel, messages.privacyNoticeWebSearch].join('\n\n'),
        buttons: [messages.privacyNoticeConfirm], defaultId: 0, cancelId: -1 })
      if (this.disposed || result.response !== 0) return
      this.acknowledged = true
      try {
        mkdirSync(dirname(this.options.markerPath), { recursive: true })
        writeFileSync(this.options.markerPath, '')
      } catch (error) { console.warn('desktop privacy: could not record the notice', error) }
    } catch (error) { console.warn('desktop privacy: notice unavailable', error) }
  }
}
