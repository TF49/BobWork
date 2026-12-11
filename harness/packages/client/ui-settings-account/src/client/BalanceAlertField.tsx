/** Settings row that saves the low-balance threshold. */
import { useEffect, useId, useState } from 'react'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import css from './AccountSection.module.css'

/**
 * @param props.value - saved threshold; null when off.
 * @param props.symbol - currency symbol of the first wallet.
 * @param props.save - saves a new threshold and rejects when the Host did not accept it.
 * @param props.t - account copy.
 * @returns the labelled amount field with its hint and save failure.
 */
export function BalanceAlertField({ value, symbol, save, t }: {
  value: number | null
  symbol: '¥' | '$'
  save: (threshold: number | null) => Promise<void>
  t: TranslateNS<'settings.account'>
}) {
  const id = useId()
  const [draft, setDraft] = useState(value === null ? '' : String(value))
  const [failed, setFailed] = useState(false)
  useEffect(() => { setDraft(value === null ? '' : String(value)) }, [value])
  const commit = (): void => {
    const text = draft.trim()
    const threshold = text === '' ? null : Number(text)
    // Anything but an empty field or a non-negative amount restores the saved value.
    if (threshold !== null && (!Number.isFinite(threshold) || threshold < 0)) {
      setDraft(value === null ? '' : String(value))
      return
    }
    if (threshold === value) return
    setFailed(false)
    void save(threshold).catch(() => { setFailed(true) })
  }
  return <>
    <div className={css.row}>
      <label className={css.secondary} htmlFor={id}>{t('balanceAlert')}</label>
      <Input id={id} className={css.alertInput as string} icon={<span aria-hidden="true">{symbol}</span>} inputMode="decimal"
        value={draft} placeholder={t('balanceAlertPlaceholder')}
        onChange={(event) => { setDraft(event.target.value) }} onBlur={commit}
        onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }} />
    </div>
    <p className={css.alertHint} role={failed ? 'alert' : undefined}>{failed ? t('balanceAlertSaveFailed') : t('balanceAlertHint')}</p>
  </>
}
