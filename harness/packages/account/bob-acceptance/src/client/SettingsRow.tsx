/** General settings switch that turns delivery checks on or off; a save the Host refuses or cannot take is reported under it. */
import { useState } from 'react'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { NS } from './locales.ts'
import css from './SettingsRow.module.css'

/** The editable field of the Host plugin's configuration. */
export interface AcceptanceSettings {
  enabled: boolean
}

/** The accepted configuration and its writer. */
export interface SettingsRowInjected {
  readonly hooks: { readonly settings: ObservableSnapshot<ConfigFormSnapshot<AcceptanceSettings>> }
  /**
   * Save the switch; the row shows the value the Host accepted.
   * @param enabled - the requested state.
   * @returns whether the Host accepted it; a rejection means the save did not reach it.
   */
  readonly setEnabled: (enabled: boolean) => Promise<boolean>
}

/** Props of the row. */
export type SettingsRowProps = PropsRuntime<'settings.general.item'> & PropsLocale<typeof NS> & InjectFace<SettingsRowInjected>

/**
 * Render the switch with the accepted value.
 * @param props - the configuration hook, its writer, and the copy.
 * @returns the settings row.
 */
export function SettingsRow({ useSettings, setEnabled, t }: SettingsRowProps) {
  const settings = useSettings(value => value)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  return (
    <div className={css.row}>
      <div>
        <div className={css.title}>{t('settings.title')}</div>
        <div className={css.description}>{t('settings.description')}</div>
        {failed && <div className={css.failed} role="alert">{t('settings.failed')}</div>}
      </div>
      <Switch checked={settings.value?.enabled !== false} label={t('settings.title')}
        disabled={busy || settings.status !== 'ready' || !settings.writable}
        onChange={(enabled) => {
          setBusy(true)
          setFailed(false)
          void setEnabled(enabled).catch(() => false).then((saved) => {
            setFailed(!saved)
            setBusy(false)
          })
        }} />
    </div>
  )
}
