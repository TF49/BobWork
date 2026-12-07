/** Notification switches of the Notifications group; a save the Host refuses or cannot take is reported under them. */
import { useState } from 'react'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { BobNotifyKey, NS } from './locales.ts'
import css from './NotifySettings.module.css'

/** The switch fields of the Host service's configuration. */
export interface NotifySettings {
  taskDone: boolean
  scheduleFailures: boolean
}

/** The accepted configuration and its writer. */
export interface NotifySwitchesInjected {
  readonly hooks: { readonly settings: ObservableSnapshot<ConfigFormSnapshot<NotifySettings>> }
  /**
   * Save one switch; the row shows the value the Host accepted.
   * @param field - the switch.
   * @param enabled - the requested state.
   * @returns whether the Host accepted it; a rejection means the save did not reach it.
   */
  readonly setEnabled: (field: keyof NotifySettings, enabled: boolean) => Promise<boolean>
}

/** Props of the switches. */
export type NotifySwitchesProps = PropsRuntime<'settings.general.group.notifications.item'> & PropsLocale<typeof NS>
  & InjectFace<NotifySwitchesInjected>

const FIELDS: readonly { field: keyof NotifySettings; title: BobNotifyKey; description: BobNotifyKey }[] = [
  { field: 'taskDone', title: 'switches.taskDone', description: 'switches.taskDone.description' },
  { field: 'scheduleFailures', title: 'switches.scheduleFailures', description: 'switches.scheduleFailures.description' },
]

/**
 * Render each switch with its accepted value.
 * @param props - the configuration hook, its writer, and the copy.
 * @returns the switch rows.
 */
export function NotifySwitches({ useSettings, setEnabled, t }: NotifySwitchesProps) {
  const settings = useSettings(value => value)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<keyof NotifySettings>()
  return <>
    {FIELDS.map(({ field, title, description }) => (
      <div key={field} className={css.row}>
        <div>
          <div className={css.title}>{t(title)}</div>
          <div className={css.description}>{t(description)}</div>
          {failed === field && <div className={css.failed} role="alert">{t('switches.failed')}</div>}
        </div>
        <Switch checked={settings.value?.[field] !== false} label={t(title)}
          disabled={busy || settings.status !== 'ready' || !settings.writable}
          onChange={(enabled) => {
            setBusy(true)
            setFailed(undefined)
            void setEnabled(field, enabled).catch(() => false).then((saved) => {
              if (!saved) setFailed(field)
              setBusy(false)
            })
          }} />
      </div>
    ))}
  </>
}
