/** The creators tab: the Douyin sign-in, the add-creator form, and the monitored creators with their settings. */

import { useId, useState, type ReactNode } from 'react'
import { Button, Input, Modal, Tag, type TagTone } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { DouyinChoices, DouyinCreator, DouyinCreatorState, DouyinLogin } from '../types.ts'
import type { DouyinPageInjected } from './DouyinPage.tsx'
import { formatTime } from './format.ts'
import type { OverviewView } from './overview-source.ts'
import {
  type Choice, ChoiceMenu, type DouyinResult, failureText, isFailure, type Note, NoteLine, Picture, type T,
} from './parts.tsx'
import css from './DouyinPage.module.css'

type Operations = Pick<DouyinPageInjected, 'addCreator' | 'updateCreator' | 'removeCreator' | 'checkNow' | 'openDouyin' | 'signOut'>

const STATE_TONES: Readonly<Record<DouyinCreatorState, TagTone>> = {
  'ok': 'success', 'login-required': 'warning', 'verify-required': 'warning', 'error': 'danger',
}

function intervalChoices(intervals: readonly number[], t: T, current?: number): readonly Choice<string>[] {
  const listed = current === undefined || intervals.includes(current)
  const hours = listed ? [...intervals] : [...intervals, current].sort((a, b) => a - b)
  return hours.map(value => ({ id: String(value), label: t('interval.option', { hours: value }) }))
}

/** Run one operation for a control, reporting a failure, or `done` on success. */
function useAction(t: T): {
  readonly busy: boolean
  readonly note: Note | undefined
  readonly run: (call: () => Promise<DouyinResult<object>>, done?: string) => void
} {
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<Note>()
  const run = (call: () => Promise<DouyinResult<object>>, done?: string): void => {
    setBusy(true)
    setNote(undefined)
    void call().then((answer) => {
      if (isFailure(answer)) setNote({ text: failureText(answer, t), failed: true })
      else if (done !== undefined) setNote({ text: done, failed: false })
    }).finally(() => { setBusy(false) })
  }
  return { busy, note, run }
}

/** The sign-in banner: the state, the window and sign-out actions, and what monitoring does with the account. */
function LoginBanner({ login, openDouyin, signOut, t }: Pick<Operations, 'openDouyin' | 'signOut'> & {
  readonly login: DouyinLogin
  readonly t: T
}): ReactNode {
  const [opening, setOpening] = useState(false)
  const { busy, note, run } = useAction(t)
  if (login.status === 'unavailable') return <div className={css.banner} data-login="unavailable"><p className={css.muted}>{t('login.unavailable')}</p></div>
  const open = (): void => {
    setOpening(true)
    run(async () => {
      try {
        return await openDouyin()
      } finally {
        setOpening(false)
      }
    })
  }
  const signedIn = login.status === 'signed-in'
  return (
    <div className={css.banner} data-login={login.status}>
      <div className={css.bannerRow}>
        <span className={css.bannerText}>
          {!signedIn ? t('login.signedOut') : login.expiresAt === undefined ? t('login.signedIn') : t('login.signedInUntil', { time: formatTime(login.expiresAt) })}
        </span>
        <span className={css.spacer} />
        <Button size="sm" variant={signedIn ? 'outline' : 'primary'} disabled={busy} onClick={open}>
          {signedIn ? t('login.openWindow') : t('login.open')}
        </Button>
        {signedIn ? <Button size="sm" variant="ghost" disabled={busy} onClick={() => { run(signOut) }}>{t('login.signOut')}</Button> : null}
      </div>
      <p className={css.muted}>{t('login.notice')}</p>
      {opening ? <p className={css.notice} role="status">{t('login.opening')}</p> : null}
      <NoteLine note={note} />
    </div>
  )
}

/** The form that adds a creator by their page or a share link of it. */
function AddCreator({ addCreator, choices, t }: Pick<Operations, 'addCreator'> & { readonly choices: DouyinChoices; readonly t: T }): ReactNode {
  const id = useId()
  const [link, setLink] = useState('')
  const [hours, setHours] = useState(choices.defaultIntervalHours)
  const [max, setMax] = useState(String(choices.defaultMaxPerCheck))
  const limit = choices.maxPerCheckLimit
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<Note>()
  const submit = (): void => {
    const count = Number(max)
    if (!Number.isInteger(count) || count < 1 || count > limit) {
      setNote({ text: t('add.maxInvalid', { max: limit }), failed: true })
      return
    }
    setBusy(true)
    setNote(undefined)
    void addCreator(link.trim(), hours, count).then((answer) => {
      if (isFailure(answer)) {
        setNote({ text: failureText(answer, t), failed: true })
        return
      }
      setLink('')
      setNote({ text: t('add.done', { name: answer.nickname ?? answer.url }), failed: false })
    }).finally(() => { setBusy(false) })
  }
  return (
    <form className={css.form} aria-labelledby={`${id}-title`} noValidate onSubmit={(event) => { event.preventDefault(); submit() }}>
      <h2 className={css.subheading} id={`${id}-title`}>{t('add.title')}</h2>
      <div className={css.toolbar}>
        <Input className={css.grow as string} value={link} placeholder={t('add.placeholder')} aria-label={t('add.link')} maxLength={2_000}
          onChange={(event) => { setLink(event.target.value) }} />
        <ChoiceMenu name={t('add.interval')} value={String(hours)} choices={intervalChoices(choices.intervals, t)} t={t}
          change={(next) => { setHours(Number(next)) }} />
        <label className={css.inline}>
          <span>{t('add.max')}</span>
          <Input className={css.count as string} type="number" inputMode="numeric" min={1} max={limit} value={max}
            onChange={(event) => { setMax(event.target.value) }} />
        </label>
        <Button type="submit" size="sm" variant="primary" disabled={busy || link.trim() === ''}>{t('add.submit')}</Button>
      </div>
      <NoteLine note={note} />
    </form>
  )
}

/** The hint under a creator whose checks wait for the user. */
function stateHint(state: DouyinCreatorState, t: T): string | undefined {
  if (state === 'login-required') return t('creator.loginHint')
  return state === 'verify-required' ? t('creator.verifyHint') : undefined
}

/** One monitored creator with their state, schedule and actions. */
function CreatorRow({ creator, intervals, updateCreator, checkNow, remove, t }: Pick<Operations, 'updateCreator' | 'checkNow'> & {
  readonly creator: DouyinCreator
  readonly intervals: readonly number[]
  readonly remove: () => void
  readonly t: T
}): ReactNode {
  const { busy, note, run } = useAction(t)
  const name = creator.nickname ?? creator.url
  const schedule = [
    creator.lastCheckAt === undefined ? t('creator.neverChecked') : t('creator.lastCheck', { time: formatTime(creator.lastCheckAt) }),
    creator.enabled && creator.nextCheckAt !== undefined ? t('creator.nextCheck', { time: formatTime(creator.nextCheckAt) }) : '',
    t('creator.works', { count: creator.works }),
    t('creator.max', { count: creator.maxPerCheck }),
  ].filter(part => part !== '').join(' · ')
  const hint = stateHint(creator.state, t)
  return (
    <li className={css.creator} data-creator={creator.id} data-state={creator.state}>
      <Picture key={creator.avatar} src={creator.avatar} kind="user" className={css.avatar} />
      <div className={css.main}>
        <div className={css.titleRow}>
          <a className={css.title} href={creator.url} target="_blank" rel="noreferrer">{name}</a>
          <Tag tone={STATE_TONES[creator.state]}>{t(`creator.state.${creator.state}`)}</Tag>
          {creator.enabled ? null : <Tag tone="quiet">{t('creator.paused')}</Tag>}
        </div>
        <span className={css.meta}>{schedule}</span>
        {creator.message === undefined ? null : <span className={creator.state === 'ok' ? css.line : css.lineError}>{creator.message}</span>}
        {hint === undefined ? null : <span className={css.line}>{hint}</span>}
        <NoteLine note={note} />
      </div>
      <div className={css.rowEnd}>
        <Button size="sm" variant="ghost" disabled={busy || !creator.enabled} aria-label={t('creator.checkNowTitle', { name })}
          onClick={() => { run(() => checkNow(creator.id), t('creator.checkScheduled')) }}>{t('creator.checkNow')}</Button>
        <Button size="sm" variant="ghost" disabled={busy}
          aria-label={creator.enabled ? t('creator.pauseTitle', { name }) : t('creator.resumeTitle', { name })}
          onClick={() => { run(() => updateCreator(creator.id, { enabled: !creator.enabled })) }}>
          {creator.enabled ? t('creator.pause') : t('creator.resume')}
        </Button>
        <ChoiceMenu name={t('creator.interval', { name })} value={String(creator.intervalHours)} disabled={busy} t={t}
          choices={intervalChoices(intervals, t, creator.intervalHours)}
          change={(next) => { run(() => updateCreator(creator.id, { intervalHours: Number(next) })) }} />
        <Button size="sm" variant="ghost" aria-label={t('creator.removeTitle', { name })} onClick={remove}>{t('creator.remove')}</Button>
      </div>
    </li>
  )
}

/** The confirmation before a creator stops being monitored. */
function RemoveCreator({ creator, removeCreator, close, t }: Pick<Operations, 'removeCreator'> & {
  readonly creator: DouyinCreator
  readonly close: () => void
  readonly t: T
}): ReactNode {
  const { busy, note, run } = useAction(t)
  const confirm = (): void => {
    run(async () => {
      const answer = await removeCreator(creator.id)
      if (!isFailure(answer)) close()
      return answer
    })
  }
  return (
    <Modal open onClose={close} title={t('creator.removeConfirmTitle', { name: creator.nickname ?? creator.url })}
      description={t('creator.removeDescription')} closeLabel={t('close')} footer={(
        <>
          <Button variant="ghost" onClick={close}>{t('cancel')}</Button>
          <Button variant="primary" disabled={busy} data-modal-autofocus="" onClick={confirm}>{t('creator.removeConfirm')}</Button>
        </>
      )}>
      <NoteLine note={note} />
    </Modal>
  )
}

/**
 * Render creator monitoring: the Douyin sign-in banner, the add-creator form, and each monitored creator with their
 * state, last and next check, works found, and actions to check now, pause or resume, change the interval, and stop
 * monitoring after a confirmation. Without a built-in browser, as in the Web app, the banner says monitoring needs
 * the desktop app and the form is hidden.
 * @param props - the overview, the creator and sign-in operations, and copy.
 * @returns the tab.
 */
export function CreatorsTab({ view, t, ...operations }: Operations & { readonly view: OverviewView; readonly t: T }): ReactNode {
  const [removing, setRemoving] = useState<DouyinCreator>()
  if (view.state === 'loading') return <p className={css.muted} aria-busy="true">{t('loading')}</p>
  if (view.overview === undefined) return null
  const { login, creators, choices } = view.overview
  return (
    <>
      <LoginBanner login={login} openDouyin={operations.openDouyin} signOut={operations.signOut} t={t} />
      {login.status === 'unavailable' ? null : <AddCreator addCreator={operations.addCreator} choices={choices} t={t} />}
      {creators.length === 0 ? <p className={css.muted}>{t('creators.empty')}</p> : (
        <ul className={css.rows} aria-label={t('creators.list')}>
          {creators.map(creator => (
            <CreatorRow key={creator.id} creator={creator} intervals={choices.intervals} updateCreator={operations.updateCreator}
              checkNow={operations.checkNow} t={t} remove={() => { setRemoving(creator) }} />
          ))}
        </ul>
      )}
      {removing === undefined ? null : (
        <RemoveCreator creator={removing} removeCreator={operations.removeCreator} close={() => { setRemoving(undefined) }} t={t} />
      )}
    </>
  )
}
