/** The Skills panel: the catalog with install, update and removal, and the user's own skills with submissions. */

import { useCallback, useEffect, useId, useMemo, useState, type ReactNode } from 'react'
import {
  Button, IconRefreshOutlineRegular, IconSearchOutlineRegular, IconWarningOutlineRegular, Input, Modal, SegmentedTabs, Tag, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import type {
  BobSkillCatalog, BobSkillEntry, BobSkillFailure, BobSkillInstalled, BobSkillPreview, BobSkillRemoved, BobSkillSubmission,
  BobSkillSubmissionInput, BobSkillSubmissions, BobSkillSubmitted, BobUserSkill, BobUserSkills,
} from '../types.ts'
import type { NS } from './locales.ts'
import css from './SkillsPage.module.css'

/** An answer of the skills service, or `error` when the call itself failed. */
export type SkillsResult<T> = T | BobSkillFailure | { readonly status: 'error' }

/** Operations the page receives. */
export interface SkillsPageInjected {
  readonly catalog: (refresh: boolean) => Promise<SkillsResult<BobSkillCatalog>>
  readonly preview: (id: string, version: string) => Promise<SkillsResult<BobSkillPreview>>
  readonly install: (id: string, version: string) => Promise<SkillsResult<BobSkillInstalled>>
  readonly remove: (id: string) => Promise<SkillsResult<BobSkillRemoved>>
  readonly userSkills: () => Promise<SkillsResult<BobUserSkills>>
  readonly submit: (input: BobSkillSubmissionInput) => Promise<SkillsResult<BobSkillSubmitted>>
  readonly submissions: () => Promise<SkillsResult<BobSkillSubmissions>>
}

/** Full props of the page. */
export type SkillsPageProps = PropsRuntime<'main'> & InjectFace<SkillsPageInjected> & PropsLocale<typeof NS>

type T = SkillsPageProps['t']
type Tab = 'catalog' | 'mine'
type Failure = BobSkillFailure | { readonly status: 'error' }

const FAILURES = new Set(['signed-out', 'unavailable', 'refused', 'unverified', 'too-large', 'unknown', 'conflict', 'modified', 'current',
  'not-installed', 'invalid', 'error'])

function isFailure<V extends { readonly status: string }>(result: SkillsResult<V>): result is Failure {
  return FAILURES.has(result.status)
}

/**
 * The sentence for a failed operation.
 * @param failure - the failure.
 * @param t - the page's copy.
 * @returns the localized sentence.
 */
export function failureText(failure: Failure, t: T): string {
  switch (failure.status) {
    case 'refused': return t('failure.refused', { message: failure.message })
    case 'unverified': return t('failure.unverified', { message: failure.message })
    case 'invalid': return t('failure.invalid', { message: failure.message })
    default: return t(`failure.${failure.status}`)
  }
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`
  return bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function formatDate(seconds: number): string {
  const date = new Date(seconds * 1000)
  return `${String(date.getFullYear())}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

/** A pending confirmation: installing or updating after a preview, or removing. */
type Pending =
  | { readonly kind: 'install'; readonly entry: BobSkillEntry; readonly preview?: BobSkillPreview; readonly failure?: Failure }
  | { readonly kind: 'remove'; readonly entry: BobSkillEntry }

function StateAction({ entry, t, onInstall, onRemove }: {
  readonly entry: BobSkillEntry
  readonly t: T
  readonly onInstall: () => void
  readonly onRemove: () => void
}): ReactNode {
  const remove = <Button variant="ghost" size="sm" aria-label={t('action.removeTitle', { title: entry.title })} onClick={onRemove}>{t('action.remove')}</Button>
  switch (entry.state) {
    case 'not-installed':
      return <Button variant="outline" size="sm" aria-label={t('action.installTitle', { title: entry.title })} onClick={onInstall}>{t('action.install')}</Button>
    case 'outdated':
      return (
        <>
          {remove}
          <Button variant="outline" size="sm" aria-label={t('action.updateTitle', { title: entry.title, version: entry.version })} onClick={onInstall}>
            {t('action.update', { version: entry.version })}
          </Button>
        </>
      )
    case 'installed':
      return <>{remove}<Tag>{t('state.installed')}</Tag></>
    case 'modified':
      return (
        <>
          {remove}
          <Tooltip label={t('state.modifiedHint')} side="top" portal maxWidth={260}><span tabIndex={0}><Tag>{t('state.modified')}</Tag></span></Tooltip>
        </>
      )
    case 'conflict':
      return <Tooltip label={t('state.conflictHint')} side="top" portal maxWidth={260}><span tabIndex={0}><Tag>{t('state.conflict')}</Tag></span></Tooltip>
  }
}

function SkillCard({ entry, t, onInstall, onRemove }: {
  readonly entry: BobSkillEntry
  readonly t: T
  readonly onInstall: () => void
  readonly onRemove: () => void
}): ReactNode {
  return (
    <li className={css.card} data-bob-skill={entry.id} data-state={entry.state}>
      <div className={css.main}>
        <div className={css.titleRow}>
          <span className={css.title}>{entry.title}</span>
          <span className={css.meta}>{t('card.meta', { source: t(`source.${entry.source}`), version: entry.installedVersion ?? entry.version })}</span>
        </div>
        <span className={css.description}>{entry.summary}</span>
        {entry.tags.length === 0 ? null : <span className={css.tags}>{entry.tags.map(tag => <Tag key={tag}>{tag}</Tag>)}</span>}
      </div>
      <div className={css.cardEnd}>
        <StateAction entry={entry} t={t} onInstall={onInstall} onRemove={onRemove} />
      </div>
    </li>
  )
}

function ConfirmDialog({ pending, t, busy, onCancel, onConfirm }: {
  readonly pending: Pending
  readonly t: T
  readonly busy: boolean
  readonly onCancel: () => void
  readonly onConfirm: () => void
}): ReactNode {
  const { entry } = pending
  if (pending.kind === 'remove') {
    return (
      <Modal open onClose={onCancel} title={t('action.removeTitle', { title: entry.title })} closeLabel={t('confirm.close')}
        description={t('remove.description')} footer={(
          <>
            <Button variant="ghost" onClick={onCancel}>{t('confirm.cancel')}</Button>
            <Button variant="primary" disabled={busy} data-modal-autofocus="" onClick={onConfirm}>{t('remove.confirm')}</Button>
          </>
        )} />
    )
  }
  const update = entry.state === 'outdated'
  const { preview, failure } = pending
  return (
    <Modal open onClose={onCancel} closeLabel={t('confirm.close')}
      title={update ? t('action.updateTitle', { title: entry.title, version: entry.version }) : t('action.installTitle', { title: entry.title })}
      description={entry.summary} contentClassName={css.dialogBody as string} footer={(
        <>
          <Button variant="ghost" onClick={onCancel}>{t('confirm.cancel')}</Button>
          <Button variant="primary" disabled={busy || preview === undefined} data-modal-autofocus="" onClick={onConfirm}>
            {update ? t('confirm.update') : t('confirm.install')}
          </Button>
        </>
      )}>
      {failure !== undefined
        ? <p className={css.error} role="alert">{failureText(failure, t)}</p>
        : preview === undefined
          ? <p className={css.muted}>{t('confirm.loading')}</p>
          : (
            <>
              <p className={css.muted}>{t('confirm.files', { count: preview.files.length })}</p>
              <ul className={css.files} aria-label={t('confirm.filesLabel')}>
                {preview.files.map(file => (
                  <li key={file.path} className={css.file} data-script={file.script ? '' : undefined}>
                    <code>{file.path}</code>
                    {file.script ? <Tag>{t('confirm.script')}</Tag> : null}
                    <span className={css.size}>{formatSize(file.size)}</span>
                  </li>
                ))}
              </ul>
              {preview.scripts
                ? <p className={css.warning} role="note"><IconWarningOutlineRegular size={14} aria-hidden="true" />{t('confirm.scripts')}</p>
                : null}
            </>
          )}
    </Modal>
  )
}

function CatalogTab({ props, t }: { readonly props: SkillsPageProps; readonly t: T }): ReactNode {
  const { catalog, preview, install, remove } = props
  const [listing, setListing] = useState<SkillsResult<BobSkillCatalog> | undefined>()
  const [text, setText] = useState('')
  const [category, setCategory] = useState<string | undefined>()
  const [pending, setPending] = useState<Pending | undefined>()
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | undefined>()
  const load = useCallback((refresh: boolean) => {
    let current = true
    setListing(undefined)
    void catalog(refresh).then((answer) => { if (current) setListing(answer) })
    return () => { current = false }
  }, [catalog])
  useEffect(() => load(false), [load])
  const skills = listing === undefined || isFailure(listing) ? [] : listing.skills
  const index = useMemo(() => new TextSearchIndex(skills, skill => ({
    fuzzy: [skill.title, skill.id, ...skill.tags], substring: [skill.summary],
  })), [skills])
  const categories = [...new Set(skills.map(skill => skill.category))]
  const shown = index.search(text).filter(skill => category === undefined || skill.category === category)
  const open = (entry: BobSkillEntry) => {
    setNotice(undefined)
    setPending({ kind: 'install', entry })
    void preview(entry.id, entry.version).then((answer) => {
      setPending(current => current?.entry !== entry ? current
        : isFailure(answer) ? { kind: 'install', entry, failure: answer } : { kind: 'install', entry, preview: answer })
    })
  }
  const confirm = async (target: Pending): Promise<void> => {
    setBusy(true)
    const { entry } = target
    const answer = target.kind === 'install' ? await install(entry.id, entry.version) : await remove(entry.id)
    setBusy(false)
    setPending(undefined)
    if (isFailure(answer)) setNotice(failureText(answer, t))
    else setNotice(answer.status === 'removed' ? t('done.removed', { path: answer.backup }) : t('done.installed', { title: entry.title }))
    load(false)
  }
  return (
    <>
      <div className={css.toolbar}>
        <Input className={css.search as string} type="search" icon={<IconSearchOutlineRegular size={14} />} value={text}
          placeholder={t('search')} aria-label={t('search')} onChange={(event) => { setText(event.target.value) }} />
        <Button variant="ghost" size="sm" icon={<IconRefreshOutlineRegular size={14} />} onClick={() => { load(true) }}>{t('refresh')}</Button>
      </div>
      {categories.length < 2 ? null : (
        <div className={css.categories} role="group" aria-label={t('category.label')}>
          {[undefined, ...categories].map(value => (
            <button key={value ?? ''} type="button" className={css.category} aria-pressed={category === value}
              onClick={() => { setCategory(value) }}>{value ?? t('category.all')}</button>
          ))}
        </div>
      )}
      <p className={css.note}>{t('note.sessions')}</p>
      {notice === undefined ? null : <p className={css.notice} role="status">{notice}</p>}
      {listing === undefined ? <p className={css.muted}>{t('loading')}</p> : isFailure(listing) ? (
        <p className={css.error} role="alert">{failureText(listing, t)}</p>
      ) : (
        <>
          {listing.online.status === 'listed' ? null : (
            <p className={css.muted} data-online={listing.online.status}>
              {'message' in listing.online
                ? t(`online.${listing.online.status}`, { message: listing.online.message })
                : t(`online.${listing.online.status}`)}
            </p>
          )}
          {shown.length === 0 ? <p className={css.muted}>{t('catalog.empty')}</p> : (
            <ul className={css.cards} aria-label={t('tab.catalog')}>
              {shown.map(entry => (
                <SkillCard key={entry.id} entry={entry} t={t} onInstall={() => { open(entry) }}
                  onRemove={() => { setNotice(undefined); setPending({ kind: 'remove', entry }) }} />
              ))}
            </ul>
          )}
        </>
      )}
      {pending === undefined ? null
        : (
          <ConfirmDialog pending={pending} t={t} busy={busy}
            onCancel={() => { setPending(undefined) }} onConfirm={() => { void confirm(pending) }} />
        )}
    </>
  )
}

function SubmitDialog({ skill, t, onCancel, onSubmit }: {
  readonly skill: BobUserSkill
  readonly t: T
  readonly onCancel: () => void
  readonly onSubmit: (input: BobSkillSubmissionInput) => Promise<string | undefined>
}): ReactNode {
  const [title, setTitle] = useState(skill.name)
  const [summary, setSummary] = useState(skill.description)
  const [category, setCategory] = useState('')
  const [tags, setTags] = useState('')
  const [error, setError] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const send = async (): Promise<void> => {
    if (title.trim() === '' || summary.trim() === '' || category.trim() === '') {
      setError(t('submit.invalid'))
      return
    }
    setBusy(true)
    const list = tags.split(/[,，]/).map(tag => tag.trim()).filter(tag => tag !== '').slice(0, 8)
    const failure = await onSubmit({ id: skill.id, title: title.trim(), summary: summary.trim(), category: category.trim(), tags: list })
    setBusy(false)
    setError(failure)
  }
  const field = (label: string, value: string, set: (value: string) => void, hint?: string) => (
    <label className={css.field}>
      <span>{label}</span>
      <Input value={value} placeholder={hint} onChange={(event) => { set(event.target.value) }} />
    </label>
  )
  return (
    <Modal open onClose={onCancel} title={t('mine.submitTitle', { name: skill.name })} closeLabel={t('confirm.close')}
      description={t('submit.description')} contentClassName={css.dialogBody as string} footer={(
        <>
          <Button variant="ghost" onClick={onCancel}>{t('confirm.cancel')}</Button>
          <Button variant="primary" disabled={busy} onClick={() => { void send() }}>{t('submit.send')}</Button>
        </>
      )}>
      <form className={css.form} onSubmit={(event) => { event.preventDefault(); void send() }}>
        {field(t('submit.title'), title, setTitle)}
        {field(t('submit.summary'), summary, setSummary)}
        {field(t('submit.category'), category, setCategory, t('submit.categoryHint'))}
        {field(t('submit.tags'), tags, setTags, t('submit.tagsHint'))}
        {error === undefined ? null : <p className={css.error} role="alert">{error}</p>}
      </form>
    </Modal>
  )
}

function SubmissionRow({ submission, t }: { readonly submission: BobSkillSubmission; readonly t: T }): ReactNode {
  return (
    <li className={css.row} data-submission={submission.id} data-status={submission.status}>
      <div className={css.main}>
        <div className={css.titleRow}>
          <span className={css.title}>{submission.title}</span>
          <Tag>{t(`submissions.${submission.status}`)}</Tag>
        </div>
        <span className={css.meta}>
          {t('submissions.meta', { id: submission.skillId, version: submission.version, date: formatDate(submission.createdAt) })}
        </span>
        {submission.rejectReason === undefined ? null
          : <span className={css.description}>{t('submissions.reason', { reason: submission.rejectReason })}</span>}
      </div>
    </li>
  )
}

function MineTab({ props, t }: { readonly props: SkillsPageProps; readonly t: T }): ReactNode {
  const { userSkills, submissions, submit } = props
  const [skills, setSkills] = useState<SkillsResult<BobUserSkills> | undefined>()
  const [sent, setSent] = useState<SkillsResult<BobSkillSubmissions> | undefined>()
  const [submitting, setSubmitting] = useState<BobUserSkill | undefined>()
  const [notice, setNotice] = useState<string | undefined>()
  const load = useCallback(() => {
    let current = true
    void userSkills().then((answer) => { if (current) setSkills(answer) })
    void submissions().then((answer) => { if (current) setSent(answer) })
    return () => { current = false }
  }, [userSkills, submissions])
  useEffect(() => load(), [load])
  const onSubmit = async (input: BobSkillSubmissionInput): Promise<string | undefined> => {
    const answer = await submit(input)
    if (isFailure(answer)) return failureText(answer, t)
    setSubmitting(undefined)
    setNotice(t('submit.done'))
    load()
    return undefined
  }
  return (
    <>
      <p className={css.note}>{t('mine.intro')}</p>
      {notice === undefined ? null : <p className={css.notice} role="status">{notice}</p>}
      {skills === undefined ? <p className={css.muted}>{t('loading')}</p> : isFailure(skills) ? (
        <p className={css.error} role="alert">{failureText(skills, t)}</p>
      ) : skills.skills.length === 0 ? <p className={css.muted}>{t('mine.empty')}</p> : (
        <ul className={css.cards} aria-label={t('tab.mine')}>
          {skills.skills.map(skill => (
            <li key={skill.id} className={css.card} data-user-skill={skill.id}>
              <div className={css.main}>
                <div className={css.titleRow}>
                  <span className={css.title}>{skill.name}</span>
                  <span className={css.meta}>{t('mine.files', { count: skill.files })} · {formatSize(skill.bytes)}</span>
                </div>
                <span className={css.description}>{skill.description}</span>
              </div>
              <div className={css.cardEnd}>
                <Button variant="outline" size="sm" aria-label={t('mine.submitTitle', { name: skill.name })}
                  onClick={() => { setNotice(undefined); setSubmitting(skill) }}>{t('mine.submit')}</Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <h2 className={css.sectionTitle}>{t('submissions.title')}</h2>
      {sent === undefined ? <p className={css.muted}>{t('loading')}</p> : isFailure(sent) ? (
        <p className={css.muted}>{failureText(sent, t)}</p>
      ) : sent.submissions.length === 0 ? <p className={css.muted}>{t('submissions.empty')}</p> : (
        <ul className={css.cards} aria-label={t('submissions.title')}>
          {sent.submissions.map(submission => <SubmissionRow key={submission.id} submission={submission} t={t} />)}
        </ul>
      )}
      {submitting === undefined ? null
        : <SubmitDialog skill={submitting} t={t} onCancel={() => { setSubmitting(undefined) }} onSubmit={onSubmit} />}
    </>
  )
}

/**
 * The Skills panel.
 * @param props - the main area's share, the skills operations, and the page's copy.
 * @returns the page.
 */
export function SkillsPage(props: SkillsPageProps): ReactNode {
  const { t } = props
  const id = useId()
  const [tab, setTab] = useState<Tab>('catalog')
  const tabOf = (value: Tab) => ({ value, label: t(`tab.${value}`), id: `${id}-${value}`, panelId: `${id}-${value}-panel` })
  const tabs = [tabOf('catalog'), tabOf('mine')] as const
  const selected = tabOf(tab)
  return (
    <section className={css.page} data-bob-skills-page="" aria-labelledby={`${id}-title`} aria-describedby={`${id}-intro`}>
      <div className={css.scroll}>
        <div className={css.content}>
          <header className={css.heading} data-window-drag="">
            <h1 id={`${id}-title`}>{t('title')}</h1>
          </header>
          <p className={css.intro} id={`${id}-intro`}>{t('intro')}</p>
          <SegmentedTabs items={tabs} value={tab} onChange={setTab} label={t('tabs')} className={css.tabs} />
          <div role="tabpanel" id={selected.panelId} aria-labelledby={selected.id} className={css.panel}>
            {tab === 'catalog' ? <CatalogTab props={props} t={t} /> : <MineTab props={props} t={t} />}
          </div>
        </div>
      </div>
    </section>
  )
}
