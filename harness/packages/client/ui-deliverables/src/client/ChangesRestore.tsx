/** The changed-files card's restoration footer: the offer, an inline confirmation, progress, and the outcome. */
import { useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ChangesRestoreState } from './changes-restore.ts'
import type { NS } from './locales.ts'
import css from './ChangedFiles.module.css'

/** Lines describing a completed restoration. */
function restoredLines(state: Extract<ChangesRestoreState, { status: 'restored' }>, t: PropsLocale<typeof NS>['t']): string[] {
  const { restored, removed, unavailable, omitted } = state
  const lines: string[] = []
  if (restored.length > 0) lines.push(t('changes.restoreDone', { count: restored.length }))
  if (removed.length > 0) lines.push(t('changes.restoreRemoved', { count: removed.length }))
  if (restored.length === 0 && removed.length === 0) lines.push(t('changes.restoreNothing'))
  if (unavailable.length > 0) lines.push(t('changes.restoreUnavailable', { count: unavailable.length, names: unavailable.join(', ') }))
  if (omitted > 0) lines.push(t('changes.restoreOmitted', { count: omitted }))
  lines.push(t('changes.restoreAgentNote'))
  return lines
}

/**
 * Offer to restore the files this turn and every later turn changed to their content before this turn, confirm
 * inline, and show the Host's outcome until it is dismissed.
 * @param props - the card's restoration state, the request and dismissal actions, and localized copy.
 * @returns the footer.
 */
export function ChangesRestore({ state, restore, dismiss, t }: {
  /** The card's restoration state; undefined offers restoration. */
  state: ChangesRestoreState | undefined
  /** Request restoration; `force` restores over files that changed afterwards. */
  restore: (force: boolean) => void
  /** Forget a settled outcome. */
  dismiss: () => void
} & PropsLocale<typeof NS>) {
  const [confirming, setConfirming] = useState(false)
  const run = (force: boolean): void => {
    setConfirming(false)
    restore(force)
  }
  const done = <Button size="sm" onClick={dismiss}>{t('changes.restoreDismiss')}</Button>
  const cancel = <Button size="sm" onClick={dismiss}>{t('changes.restoreCancel')}</Button>
  if (state === undefined) {
    if (!confirming) {
      return <div className={css.restore} data-changes-restore="idle">
        <Button size="sm" onClick={() => { setConfirming(true) }}>{t('changes.restore')}</Button>
      </div>
    }
    return <div className={css.restore} data-changes-restore="confirm" role="group" aria-label={t('changes.restore')}>
      <p className={css.restoreText}>{t('changes.restoreConfirm')}</p>
      <div className={css.restoreActions}>
        <Button size="sm" onClick={() => { setConfirming(false) }}>{t('changes.restoreCancel')}</Button>
        <Button size="sm" variant="primary" onClick={() => { run(false) }}>{t('changes.restoreRun')}</Button>
      </div>
    </div>
  }
  if (state === 'restoring') {
    return <div className={css.restore} data-changes-restore="restoring" role="status">
      <p className={css.restoreText}>{t('changes.restoring')}</p>
    </div>
  }
  if (state === 'missing' || state === 'error') {
    return <div className={css.restore} data-changes-restore={state} role="status">
      <p className={css.restoreText} data-error>{t(state === 'missing' ? 'changes.restoreMissing' : 'changes.restoreError')}</p>
      <div className={css.restoreActions}>
        {state === 'error' ? <>{cancel}<Button size="sm" onClick={() => { run(false) }}>{t('changes.restoreRetry')}</Button></> : done}
      </div>
    </div>
  }
  switch (state.status) {
    case 'busy': return <div className={css.restore} data-changes-restore="busy" role="status">
      <p className={css.restoreText}>{t('changes.restoreBusy')}</p>
      <div className={css.restoreActions}>{done}</div>
    </div>
    case 'conflict': return <div className={css.restore} data-changes-restore="conflict" role="status">
      <p className={css.restoreText}>{t('changes.restoreConflict')}</p>
      <ul className={css.restoreList}>
        {state.conflicts.map(conflict => <li key={conflict.display}>
          <span className={css.restorePath}>{conflict.display}</span>
          <span className={css.restoreReason}>
            {t(conflict.reason === 'changed' ? 'changes.restoreChanged' : 'changes.restoreUnverifiable')}
          </span>
        </li>)}
      </ul>
      <div className={css.restoreActions}>
        {cancel}
        <Button size="sm" variant="primary" onClick={() => { run(true) }}>{t('changes.restoreForce')}</Button>
      </div>
    </div>
    case 'restored': return <div className={css.restore} data-changes-restore="restored" role="status">
      {restoredLines(state, t).map(line => <p key={line} className={css.restoreText}>{line}</p>)}
      <div className={css.restoreActions}>{done}</div>
    </div>
  }
}
