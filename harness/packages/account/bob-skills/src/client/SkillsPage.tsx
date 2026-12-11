/** The Skills panel: the catalog with install, update, removal and checks, and the user's own skills with export. */

import { useCallback, useEffect, useId, useMemo, useState, type ReactNode } from 'react'
import {
  Button, IconRefreshOutlineRegular, IconSearchOutlineRegular, IconWarningOutlineRegular, Input, Modal, SegmentedTabs, Tag, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import type {
  BobSkillCatalog, BobSkillChecks, BobSkillCheckRow, BobSkillComponent, BobSkillEntry, BobSkillExported, BobSkillFailure,
  BobSkillInstalled, BobSkillInstallStep, BobSkillPreview, BobSkillRemoved, BobUserSkills,
} from '../types.ts'
import type { NS } from './locales.ts'
import css from './SkillsPage.module.css'

/** An answer of the skills service, or `error` when the call itself failed. */
export type SkillsResult<T> = T | BobSkillFailure | { readonly status: 'error' }

/** Operations the page receives. */
export interface SkillsPageInjected {
  readonly catalog: (refresh: boolean) => Promise<SkillsResult<BobSkillCatalog>>
  readonly preview: (id: string, version: string) => Promise<SkillsResult<BobSkillPreview>>
  /** Install with components; `progress` receives each step change before the result returns. */
  readonly install: (id: string, version: string, progress: (steps: readonly BobSkillInstallStep[]) => void)
  => Promise<SkillsResult<BobSkillInstalled>>
  readonly remove: (id: string) => Promise<SkillsResult<BobSkillRemoved>>
  readonly check: (id: string) => Promise<SkillsResult<BobSkillChecks>>
  readonly repair: (id: string, checkId: string) => Promise<SkillsResult<{ readonly status: 'repaired' }>>
  readonly userSkills: () => Promise<SkillsResult<BobUserSkills>>
  readonly exportSkill: (id: string) => Promise<SkillsResult<BobSkillExported>>
}

/** Full props of the page. */
export type SkillsPageProps = PropsRuntime<'main'> & InjectFace<SkillsPageInjected> & PropsLocale<typeof NS>

type T = SkillsPageProps['t']
type Tab = 'catalog' | 'mine'
type Failure = BobSkillFailure | { readonly status: 'error' }

const FAILURES = new Set(['unavailable', 'unverified', 'too-large', 'unknown', 'unsupported', 'conflict', 'modified', 'current',
  'not-installed', 'failed', 'invalid', 'error'])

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
    case 'unavailable': return t('failure.unavailable', { message: failure.message })
    case 'unverified': return t('failure.unverified', { message: failure.message })
    case 'failed': return t('failure.failed', { message: failure.message })
    case 'invalid': return t('failure.invalid', { message: failure.message })
    default: return t(`failure.${failure.status}`)
  }
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`
  return bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function componentText(component: BobSkillComponent | Pick<BobSkillInstallStep, 'kind' | 'name'>, t: T): string {
  return t(`component.${component.kind}`, { name: component.name })
}

/** A pending confirmation: installing or updating after a preview, or removing; or the checks of an installed skill. */
type Pending =
  | {
    readonly kind: 'install'
    readonly entry: BobSkillEntry
    readonly preview?: BobSkillPreview
    readonly failure?: Failure
    readonly steps?: readonly BobSkillInstallStep[]
  }
  | { readonly kind: 'remove'; readonly entry: BobSkillEntry }
  | { readonly kind: 'check'; readonly entry: BobSkillEntry; readonly checks?: BobSkillChecks; readonly failure?: Failure }

function StateAction({ entry, t, onInstall, onRemove, onCheck }: {
  readonly entry: BobSkillEntry
  readonly t: T
  readonly onInstall: () => void
  readonly onRemove: () => void
  readonly onCheck: () => void
}): ReactNode {
  const remove = <Button variant="ghost" size="sm" aria-label={t('action.removeTitle', { title: entry.title })} onClick={onRemove}>{t('action.remove')}</Button>
  const check = entry.components.length === 0 ? null
    : <Button variant="ghost" size="sm" aria-label={t('action.checkTitle', { title: entry.title })} onClick={onCheck}>{t('action.check')}</Button>
  if (entry.unsupported !== undefined && (entry.state === 'not-installed' || entry.state === 'outdated')) {
    return <Tooltip label={t('state.unsupportedHint')} side="top" portal maxWidth={260}><span tabIndex={0}><Tag>{t('state.unsupported')}</Tag></span></Tooltip>
  }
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
      return <>{remove}{check}<Tag>{t('state.installed')}</Tag></>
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

function SkillCard({ entry, t, onInstall, onRemove, onCheck }: {
  readonly entry: BobSkillEntry
  readonly t: T
  readonly onInstall: () => void
  readonly onRemove: () => void
  readonly onCheck: () => void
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
        <StateAction entry={entry} t={t} onInstall={onInstall} onRemove={onRemove} onCheck={onCheck} />
      </div>
    </li>
  )
}

function StepList({ steps, t }: { readonly steps: readonly BobSkillInstallStep[]; readonly t: T }): ReactNode {
  return (
    <ul className={css.files} aria-label={t('confirm.stepsLabel')}>
      {steps.map((step, index) => (
        <li key={`${step.kind}-${String(index)}`} className={css.file} data-step-state={step.state}>
          <span>{step.kind === 'files' ? t('component.files') : componentText(step, t)}</span>
          <Tag>{t(`step.${step.state}`)}</Tag>
          {step.received === undefined || step.state !== 'running' ? null
            : <span className={css.size}>{step.total === undefined ? formatSize(step.received) : t('step.progress', { received: formatSize(step.received), total: formatSize(step.total) })}</span>}
          {step.message === undefined ? null : <span className={css.size}>{step.message}</span>}
        </li>
      ))}
    </ul>
  )
}

function CheckRows({ rows, t, busy, onRepair, onReinstall }: {
  readonly rows: readonly BobSkillCheckRow[]
  readonly t: T
  readonly busy: boolean
  readonly onRepair: (row: BobSkillCheckRow) => void
  readonly onReinstall: () => void
}): ReactNode {
  const problems = rows.filter(row => row.status !== 'ok').length
  return (
    <>
      <p className={css.muted}>{problems === 0 ? t('check.allOk') : t('check.problems', { count: problems })}</p>
      <ul className={css.files} aria-label={t('check.label')}>
        {rows.map(row => (
          <li key={row.id} className={css.file} data-check-status={row.status}>
            <span>{row.component === undefined ? row.title : componentText(row.component, t)}</span>
            <Tag>{t(`check.${row.status}`)}</Tag>
            {row.detail === undefined ? null : <span className={css.size}>{row.detail}</span>}
            {row.status === 'ok' ? null : row.repair !== undefined
              ? <Button variant="outline" size="sm" disabled={busy} onClick={() => { onRepair(row) }}>{row.repair}</Button>
              : row.component === undefined ? null
                : <Button variant="outline" size="sm" disabled={busy} onClick={onReinstall}>{t('check.reinstall')}</Button>}
          </li>
        ))}
      </ul>
    </>
  )
}

function ConfirmDialog({ pending, t, busy, onCancel, onConfirm, onRecheck, onRepair, onReinstall }: {
  readonly pending: Pending
  readonly t: T
  readonly busy: boolean
  readonly onCancel: () => void
  readonly onConfirm: () => void
  readonly onRecheck: () => void
  readonly onRepair: (row: BobSkillCheckRow) => void
  readonly onReinstall: () => void
}): ReactNode {
  const { entry } = pending
  if (pending.kind === 'remove') {
    return (
      <Modal open onClose={onCancel} title={t('action.removeTitle', { title: entry.title })} closeLabel={t('confirm.close')}
        description={entry.components.length === 0 ? t('remove.description') : t('remove.componentsDescription')} footer={(
          <>
            <Button variant="ghost" onClick={onCancel}>{t('confirm.cancel')}</Button>
            <Button variant="primary" disabled={busy} data-modal-autofocus="" onClick={onConfirm}>{t('remove.confirm')}</Button>
          </>
        )} />
    )
  }
  if (pending.kind === 'check') {
    const { checks, failure } = pending
    return (
      <Modal open onClose={onCancel} title={t('check.title', { title: entry.title })} closeLabel={t('confirm.close')}
        contentClassName={css.dialogBody as string} footer={(
          <>
            <Button variant="ghost" onClick={onCancel}>{t('confirm.close')}</Button>
            <Button variant="primary" disabled={busy || checks === undefined} data-modal-autofocus="" onClick={onRecheck}>{t('check.again')}</Button>
          </>
        )}>
        {failure !== undefined
          ? <p className={css.error} role="alert">{failureText(failure, t)}</p>
          : checks === undefined
            ? <p className={css.muted}>{t('check.loading')}</p>
            : <CheckRows rows={checks.rows} t={t} busy={busy} onRepair={onRepair} onReinstall={onReinstall} />}
      </Modal>
    )
  }
  const update = entry.state === 'outdated'
  const { preview, failure, steps } = pending
  const installing = steps !== undefined
  return (
    <Modal open onClose={installing && busy ? () => {} : onCancel} closeLabel={t('confirm.close')}
      title={update ? t('action.updateTitle', { title: entry.title, version: entry.version }) : t('action.installTitle', { title: entry.title })}
      description={entry.summary} contentClassName={css.dialogBody as string} footer={(
        <>
          <Button variant="ghost" disabled={installing && busy} onClick={onCancel}>{installing ? t('confirm.close') : t('confirm.cancel')}</Button>
          {installing ? null : (
            <Button variant="primary" disabled={busy || preview === undefined} data-modal-autofocus="" onClick={onConfirm}>
              {update ? t('confirm.update') : t('confirm.install')}
            </Button>
          )}
        </>
      )}>
      {failure !== undefined ? <p className={css.error} role="alert">{failureText(failure, t)}</p> : null}
      {steps !== undefined
        ? (
          <>
            {busy ? <p className={css.muted} role="status">{t('confirm.installing')}</p> : null}
            <StepList steps={steps} t={t} />
          </>
        )
        : failure !== undefined ? null
          : preview === undefined
            ? <p className={css.muted}>{t('confirm.loading')}</p>
            : (
              <>
                {preview.components.length === 0 ? null : (
                  <>
                    <p className={css.muted}>{t('confirm.components')}</p>
                    <ul className={css.files} aria-label={t('confirm.componentsLabel')}>
                      {preview.components.map((component, index) => (
                        <li key={`${component.kind}-${String(index)}`} className={css.file}><span>{componentText(component, t)}</span></li>
                      ))}
                    </ul>
                  </>
                )}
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
  const { catalog, preview, install, remove, check, repair } = props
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
  const inspect = (entry: BobSkillEntry) => {
    setNotice(undefined)
    setPending({ kind: 'check', entry })
    void check(entry.id).then((answer) => {
      setPending(current => current?.kind !== 'check' || current.entry.id !== entry.id ? current
        : isFailure(answer) ? { kind: 'check', entry, failure: answer } : { kind: 'check', entry, checks: answer })
    })
  }
  const runInstall = async (entry: BobSkillEntry, target: Extract<Pending, { kind: 'install' }>): Promise<void> => {
    setBusy(true)
    setPending({ ...target, steps: [] })
    const answer = await install(entry.id, entry.version, (steps) => {
      setPending(current => current?.kind === 'install' && current.entry === entry ? { ...current, steps } : current)
    })
    setBusy(false)
    if (isFailure(answer)) {
      setPending(current => current?.kind === 'install' && current.entry === entry ? { ...current, failure: answer } : current)
      load(false)
      return
    }
    load(false)
    // `inspect` clears the notice, so the notice follows it.
    if (answer.entry.components.length > 0) inspect(answer.entry)
    else setPending(undefined)
    setNotice(t('done.installed', { title: entry.title }))
  }
  const confirm = async (target: Pending): Promise<void> => {
    const { entry } = target
    if (target.kind === 'install') {
      await runInstall(entry, target)
      return
    }
    /* v8 ignore next 4 -- the checks dialog has no confirm button; checking again goes through onRecheck */
    if (target.kind === 'check') {
      inspect(entry)
      return
    }
    setBusy(true)
    const answer = await remove(entry.id)
    setBusy(false)
    setPending(undefined)
    if (isFailure(answer)) setNotice(failureText(answer, t))
    else setNotice(answer.problems === undefined ? t('done.removed', { path: answer.backup }) : t('done.removedProblems', { path: answer.backup, problems: answer.problems.join('; ') }))
    load(false)
  }
  const onRepair = async (entry: BobSkillEntry, row: BobSkillCheckRow): Promise<void> => {
    setBusy(true)
    const answer = await repair(entry.id, row.id)
    setBusy(false)
    inspect(entry)
    if (isFailure(answer)) setNotice(failureText(answer, t))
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
                <SkillCard key={entry.id} entry={entry} t={t} onInstall={() => { open(entry) }} onCheck={() => { inspect(entry) }}
                  onRemove={() => { setNotice(undefined); setPending({ kind: 'remove', entry }) }} />
              ))}
            </ul>
          )}
        </>
      )}
      {pending === undefined ? null
        : (
          <ConfirmDialog pending={pending} t={t} busy={busy}
            onCancel={() => { setPending(undefined) }} onConfirm={() => { void confirm(pending) }}
            onRecheck={() => { inspect(pending.entry) }}
            onRepair={(row) => { void onRepair(pending.entry, row) }}
            onReinstall={() => { open(pending.entry) }} />
        )}
    </>
  )
}

function MineTab({ props, t }: { readonly props: SkillsPageProps; readonly t: T }): ReactNode {
  const { userSkills, exportSkill } = props
  const [skills, setSkills] = useState<SkillsResult<BobUserSkills> | undefined>()
  const [notice, setNotice] = useState<{ readonly text: string; readonly url?: string } | undefined>()
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let current = true
    void userSkills().then((answer) => { if (current) setSkills(answer) })
    return () => { current = false }
  }, [userSkills])
  const onExport = async (id: string): Promise<void> => {
    setBusy(true)
    const answer = await exportSkill(id)
    setBusy(false)
    if (isFailure(answer)) setNotice({ text: failureText(answer, t) })
    else setNotice({ text: t('export.done', { path: answer.path }), ...answer.contributeUrl === '' ? {} : { url: answer.contributeUrl } })
  }
  return (
    <>
      <p className={css.note}>{t('mine.intro')}</p>
      {notice === undefined ? null : (
        <p className={css.notice} role="status">
          {notice.text}
          {notice.url === undefined ? null : <> <a href={notice.url} target="_blank" rel="noreferrer">{t('export.contribute')}</a></>}
        </p>
      )}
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
                <Button variant="outline" size="sm" disabled={busy} aria-label={t('mine.exportTitle', { name: skill.name })}
                  onClick={() => { setNotice(undefined); void onExport(skill.id) }}>{t('mine.export')}</Button>
              </div>
            </li>
          ))}
        </ul>
      )}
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
