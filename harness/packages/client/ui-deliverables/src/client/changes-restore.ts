/** Restoration requests for announced turns, with the outcome each changed-files card shows until it is dismissed. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { changesRestoreUrl, changesSummaryUrl, isChangesRestoreResult, type ChangesRestoreResult } from '../changes.ts'
import { HostReadStore } from './host-read-store.ts'

/**
 * A card's restoration state: the request is running, the Host's outcome, `missing` once the Host no longer keeps
 * the turn, or `error` for a failed request, after which some files may already be restored.
 */
export type ChangesRestoreState = 'restoring' | ChangesRestoreResult | 'missing' | 'error'

/** Turn a settled restore response into the card's state. */
async function decode(response: Response): Promise<ChangesRestoreState> {
  if (response.status === 404) return 'missing'
  if (!response.ok) return 'error'
  const value: unknown = await response.json()
  return isChangesRestoreResult(value) ? value : 'error'
}

/**
 * One browser plugin's restoration requests, keyed by the announcing event's summary URL. A settled outcome stays
 * until it is dismissed, another request for the turn replaces it, or the connection is replaced.
 */
export class ChangesRestoreController extends HostReadStore<ChangesRestoreState> {
  constructor() {
    super({ loading: 'restoring', failed: 'error', retryable: state => state !== 'restoring', decode })
  }

  /**
   * Restore the files one announced turn and the Session's later turns changed, once while a request for the same
   * turn runs.
   * @param sessionId - viewed Session.
   * @param seq - the announcing event's sequence.
   * @param force - restore over files that changed after those turns.
   * @returns after the outcome is published.
   */
  restore(sessionId: SessionId, seq: number, force: boolean): Promise<void> {
    return this.loadUrl(changesRestoreUrl(sessionId, seq, force), { key: changesSummaryUrl(sessionId, seq), method: 'POST' })
  }

  /**
   * Forget a settled outcome, so the card offers restoration again; a running request is kept.
   * @param sessionId - viewed Session.
   * @param seq - the announcing event's sequence.
   */
  dismiss(sessionId: SessionId, seq: number): void {
    const key = changesSummaryUrl(sessionId, seq)
    if (this.state.getSnapshot()[key] === 'restoring') return
    this.state.update((state) => { state[key] = undefined })
  }
}
