/** Group robot settings and the DingTalk robot that takes stop commands, in the Notifications group. */
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Button, Input, SegmentedControl, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  BobNotifyImKind, BobNotifyImSaved, BobNotifyImSent, BobNotifyImTarget, BobNotifyImTargetInput, BobNotifyRemoteStop,
  BobNotifyRemoteStopInput,
} from '../types.ts'
import type { BobNotifyKey, NS } from './locales.ts'
import css from './NotifySettings.module.css'

/** Remote calls of the settings; each resolves to undefined when the call did not reach the Host or failed there. */
export interface RobotSettingsInjected {
  readonly targets: () => Promise<BobNotifyImTarget[] | undefined>
  readonly add: (input: BobNotifyImTargetInput) => Promise<BobNotifyImSaved | undefined>
  /** @returns whether the robot was removed. */
  readonly remove: (id: string) => Promise<boolean>
  readonly test: (id: string) => Promise<BobNotifyImSent | undefined>
  readonly remoteStop: () => Promise<BobNotifyRemoteStop | undefined>
  readonly setRemoteStop: (input: BobNotifyRemoteStopInput | null) => Promise<BobNotifyRemoteStop | undefined>
}

/** Props of the settings. */
export type RobotSettingsProps = PropsRuntime<'settings.general.group.notifications.item'> & PropsLocale<typeof NS>
  & InjectFace<RobotSettingsInjected>

const KINDS: readonly BobNotifyImKind[] = ['wecom', 'feishu', 'dingtalk']

const KIND_KEYS: Readonly<Record<BobNotifyImKind, BobNotifyKey>> = {
  wecom: 'robots.kind.wecom', feishu: 'robots.kind.feishu', dingtalk: 'robots.kind.dingtalk',
}

type Loaded<T> = T | 'loading' | 'error'

/**
 * Render the saved robots with their test and remove actions, the form that adds one, and the remote-stop robot.
 * @param props - the Remote calls and the copy.
 * @returns the settings.
 */
export function RobotSettings({ targets: readTargets, add, remove, test, remoteStop, setRemoteStop, t }: RobotSettingsProps) {
  const kindId = useId()
  const live = useRef(true)
  const [targets, setTargets] = useState<Loaded<BobNotifyImTarget[]>>('loading')
  const [notes, setNotes] = useState<Readonly<Record<string, string>>>({})
  const [kind, setKind] = useState<BobNotifyImKind>('wecom')
  const [url, setUrl] = useState('')
  const [secret, setSecret] = useState('')
  const [formError, setFormError] = useState<BobNotifyKey>()
  const [busy, setBusy] = useState(false)
  const [stop, setStop] = useState<Loaded<BobNotifyRemoteStop>>('loading')
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const [stopError, setStopError] = useState(false)

  const loadTargets = useCallback(async () => {
    setTargets('loading')
    const listed = await readTargets()
    if (live.current) setTargets(listed ?? 'error')
  }, [readTargets])
  const loadStop = useCallback(async () => {
    const read = await remoteStop()
    if (live.current) setStop(read ?? 'error')
  }, [remoteStop])
  useEffect(() => {
    live.current = true
    void loadTargets()
    void loadStop()
    return () => { live.current = false }
  }, [loadTargets, loadStop])

  const note = (id: string, text: string) => { setNotes(current => ({ ...current, [id]: text })) }
  const submit = async () => {
    setBusy(true)
    setFormError(undefined)
    const saved = await add({ kind, url, ...secret.trim() === '' ? {} : { secret } })
    if (!live.current) return
    setBusy(false)
    if (saved?.status !== 'saved') {
      setFormError(saved === undefined ? 'robots.error' : 'robots.invalid')
      return
    }
    setUrl('')
    setSecret('')
    setTargets(current => Array.isArray(current) ? [...current, saved.target] : [saved.target])
  }
  const sendTest = async (id: string) => {
    const sent = await test(id)
    if (!live.current) return
    if (sent === undefined) note(id, t('robots.error'))
    else if (sent.status === 'sent') note(id, t('robots.sent'))
    else if (sent.status === 'failed') note(id, t('robots.sendFailed', { message: sent.message }))
    else note(id, t('robots.missing'))
  }
  const removeTarget = async (id: string) => {
    const removed = await remove(id)
    if (!live.current) return
    if (removed) setTargets(current => Array.isArray(current) ? current.filter(target => target.id !== id) : current)
    else note(id, t('robots.error'))
  }
  const saveStop = async (input: BobNotifyRemoteStopInput | null) => {
    setStopError(false)
    const changed = await setRemoteStop(input)
    if (!live.current) return
    if (changed === undefined) {
      setStopError(true)
      return
    }
    setClientId('')
    setClientSecret('')
    setStop(changed)
  }

  return <>
    <section className={css.section} aria-label={t('robots.title')}>
      <div className={css.title}>{t('robots.title')}</div>
      <div className={css.description}>{t('robots.description')}</div>
      {targets === 'loading' && <div role="status" aria-label={t('robots.title')}><StateDot state="ongoing" /></div>}
      {targets === 'error' && <div className={css.notice}>
        <span role="alert">{t('robots.loadError')}</span>
        <Button size="sm" variant="outline" onClick={() => { void loadTargets() }}>{t('robots.retry')}</Button>
      </div>}
      {Array.isArray(targets) && targets.length === 0 && <p className={css.empty}>{t('robots.empty')}</p>}
      {Array.isArray(targets) && targets.length > 0 && <ul className={css.list}>
        {targets.map(target => <li key={target.id} className={css.robot}>
          <div className={css.robotLine}>
            <span className={css.kind}>{t(KIND_KEYS[target.kind])}</span>
            <span className={css.address}>{target.address}</span>
            {target.signed && <span className={css.tag}>{t('robots.signed')}</span>}
            <Button size="sm" variant="outline" onClick={() => { void sendTest(target.id) }}>{t('robots.test')}</Button>
            <Button size="sm" onClick={() => { void removeTarget(target.id) }}>{t('robots.remove')}</Button>
          </div>
          {notes[target.id] !== undefined && <p className={css.note} role="status">{notes[target.id]}</p>}
        </li>)}
      </ul>}
      <form className={css.form} onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}>
        <SegmentedControl id={kindId} value={kind} label={t('robots.kind')} onChange={setKind}
          options={KINDS.map(value => ({ value, label: t(KIND_KEYS[value]) }))} />
        <Input aria-label={t('robots.url')} placeholder={t('robots.urlPlaceholder')} value={url} autoComplete="off"
          onChange={(event) => { setUrl(event.target.value) }} />
        <Input aria-label={t('robots.secret')} placeholder={t('robots.secretPlaceholder')} value={secret} type="password"
          autoComplete="off" onChange={(event) => { setSecret(event.target.value) }} />
        <Button type="submit" size="sm" variant="primary" disabled={busy || url.trim() === ''}>{t('robots.add')}</Button>
        {formError !== undefined && <p className={css.failed} role="alert">{t(formError)}</p>}
      </form>
    </section>
    <section className={css.section} aria-label={t('stop.title')}>
      <div className={css.title}>{t('stop.title')}</div>
      <div className={css.description}>{t('stop.description')}</div>
      {stop === 'loading' && <div role="status" aria-label={t('stop.title')}><StateDot state="ongoing" /></div>}
      {stop === 'error' && <div className={css.notice}>
        <span role="alert">{t('stop.error')}</span>
        <Button size="sm" variant="outline" onClick={() => { void loadStop() }}>{t('stop.refresh')}</Button>
      </div>}
      {typeof stop === 'object' && <>
        <p className={css.state} data-state={stop.state} role="status">
          {stop.state === 'failed' ? t('stop.state.failed', { message: stop.message ?? '' }) : t(`stop.state.${stop.state}`)}
        </p>
        {stop.clientId === undefined
          ? <form className={css.form} onSubmit={(event) => {
            event.preventDefault()
            void saveStop({ clientId, clientSecret })
          }}>
            <Input aria-label={t('stop.clientId')} placeholder={t('stop.clientId')} value={clientId} autoComplete="off"
              onChange={(event) => { setClientId(event.target.value) }} />
            <Input aria-label={t('stop.clientSecret')} placeholder={t('stop.clientSecret')} value={clientSecret} type="password"
              autoComplete="off" onChange={(event) => { setClientSecret(event.target.value) }} />
            <Button type="submit" size="sm" variant="primary" disabled={clientId.trim() === '' || clientSecret.trim() === ''}>
              {t('stop.save')}
            </Button>
          </form>
          : <div className={css.robotLine}>
            <span className={css.address}>{stop.clientId}</span>
            <Button size="sm" variant="outline" onClick={() => { void loadStop() }}>{t('stop.refresh')}</Button>
            <Button size="sm" onClick={() => { void saveStop(null) }}>{t('stop.remove')}</Button>
          </div>}
        {stopError && <p className={css.failed} role="alert">{t('stop.error')}</p>}
      </>}
    </section>
  </>
}
