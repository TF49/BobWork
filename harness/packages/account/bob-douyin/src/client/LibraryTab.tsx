/** The video library tab: the share box, the search and filters, and the pages of works. */

import { useEffect, useState, type ReactNode } from 'react'
import {
  Button, fileSizeText, IconSearchOutlineRegular, Input,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { DouyinOverview, DouyinWorkPage, DouyinWorkRow, DouyinWorkStatus } from '../types.ts'
import type { DouyinPageInjected } from './DouyinPage.tsx'
import { formatClock, formatTime } from './format.ts'
import {
  type CallFailed, ChoiceMenu, failureText, isFailure, type Note, NoteLine, Picture, StatusTag, type T,
} from './parts.tsx'
import css from './DouyinPage.module.css'

/** Works on one page of the library. */
const PAGE_SIZE = 20

/** Milliseconds the search waits after the last keystroke. */
const SEARCH_DELAY = 300

/** Longest share text the service accepts. */
const SHARE_LIMIT = 5_000

const STATUSES: readonly DouyinWorkStatus[] = ['queued', 'downloading', 'transcribing', 'analyzing', 'done', 'failed']

/** The outcome of the share box: a note, and the work it queued. */
interface ShareNote extends Note {
  readonly awemeId?: string
}

/** The share box: paste a share text or link and queue its work. */
function ShareBox({ analyze, open, t }: Pick<DouyinPageInjected, 'analyze'> & {
  readonly open: (awemeId: string) => void
  readonly t: T
}): ReactNode {
  const [share, setShare] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<ShareNote>()
  const submit = (): void => {
    const text = share.trim()
    if (text === '') return
    setBusy(true)
    setNote(undefined)
    void analyze(text).then((answer) => {
      if (isFailure(answer)) {
        setNote({ text: failureText(answer, t), failed: true })
        return
      }
      setShare('')
      setNote({ text: t('share.queued'), failed: false, awemeId: answer.awemeId })
    }).finally(() => { setBusy(false) })
  }
  return (
    <form className={css.share} onSubmit={(event) => { event.preventDefault(); submit() }}>
      <div className={css.toolbar}>
        <Input className={css.grow as string} value={share} maxLength={SHARE_LIMIT} placeholder={t('share.placeholder')} aria-label={t('share.label')}
          onChange={(event) => { setShare(event.target.value) }} />
        <Button type="submit" size="sm" variant="primary" disabled={busy || share.trim() === ''}>{busy ? t('share.busy') : t('share.submit')}</Button>
      </div>
      <ShareNoteLine note={note} open={open} t={t} />
    </form>
  )
}

/** The share box's outcome, with a link to the detail of the work it queued. */
function ShareNoteLine({ note, open, t }: {
  readonly note: ShareNote | undefined
  readonly open: (awemeId: string) => void
  readonly t: T
}): ReactNode {
  if (note?.awemeId === undefined) return <NoteLine note={note} />
  const { awemeId } = note
  return (
    <p className={css.notice} role="status">
      {note.text}
      <Button size="sm" variant="ghost" onClick={() => { open(awemeId) }}>{t('share.open')}</Button>
    </p>
  )
}

/** One work of the list, opening its detail. */
function WorkRow({ work, open, t }: { readonly work: DouyinWorkRow; readonly open: (awemeId: string) => void; readonly t: T }): ReactNode {
  const meta = [work.author, work.durationMs === undefined ? '' : formatClock(work.durationMs), formatTime(work.addedAt)]
    .filter(part => part !== '').join(' · ')
  const line = work.status === 'failed' ? work.error : work.summary
  return (
    <li data-work={work.awemeId} data-status={work.status}>
      <button type="button" className={css.workRow} onClick={() => { open(work.awemeId) }}>
        <Picture key={work.cover} src={work.cover} kind="video" className={css.cover} />
        <span className={css.main}>
          <span className={css.title}>{work.title === '' ? t('library.untitled') : work.title}</span>
          <span className={css.meta}>{meta}</span>
          {line === undefined ? null : <span className={work.status === 'failed' ? css.lineError : css.line}>{line}</span>}
        </span>
        <StatusTag status={work.status} t={t} />
      </button>
    </li>
  )
}

/** Placeholder rows while the first page loads. */
function Skeleton({ t }: { readonly t: T }): ReactNode {
  return (
    <ul className={css.rows} aria-busy="true" aria-label={t('loading')}>
      {[0, 1, 2].map(index => <li key={index} className={css.skeleton} />)}
    </ul>
  )
}

/** The page of works with its pager, or the empty and failed states. */
function WorkList({ answer, filtered, page, setPage, retry, open, t }: {
  readonly answer: DouyinWorkPage | CallFailed
  readonly filtered: boolean
  readonly page: number
  readonly setPage: (page: number) => void
  readonly retry: () => void
  readonly open: (awemeId: string) => void
  readonly t: T
}): ReactNode {
  if (answer.status === 'error') {
    return (
      <div className={css.failure} role="alert">
        <span>{t('failure.error')}</span>
        <Button size="sm" variant="outline" onClick={retry}>{t('retry')}</Button>
      </div>
    )
  }
  if (answer.works.length === 0) return <p className={css.muted}>{filtered ? t('library.noMatch') : t('library.empty')}</p>
  const pages = Math.max(1, Math.ceil(answer.total / PAGE_SIZE))
  return (
    <>
      <ul className={css.rows} aria-label={t('library.list')}>
        {answer.works.map(work => <WorkRow key={work.awemeId} work={work} open={open} t={t} />)}
      </ul>
      <div className={css.pager}>
        <span className={css.muted}>{t('library.total', { count: answer.total })}</span>
        <span className={css.spacer} />
        <Button size="sm" variant="ghost" disabled={page <= 1} onClick={() => { setPage(page - 1) }}>{t('library.prev')}</Button>
        <span className={css.muted}>{t('library.page', { page, pages })}</span>
        <Button size="sm" variant="ghost" disabled={page >= pages} onClick={() => { setPage(page + 1) }}>{t('library.next')}</Button>
      </div>
    </>
  )
}

/**
 * Render the video library: the share box, the search box with the creator and status filters, the works 20 to a
 * page, and the space the kept videos use. The list reads again whenever the overview's revision changes; until the
 * answer of a changed search, filter or page arrives it shows placeholder rows.
 * @param props - the list and share operations, the overview, the detail opener, and copy.
 * @returns the tab.
 */
export function LibraryTab({ works, analyze, overview, open, t }: Pick<DouyinPageInjected, 'works' | 'analyze'> & {
  readonly overview: DouyinOverview | undefined
  readonly open: (awemeId: string) => void
  readonly t: T
}): ReactNode {
  const [text, setText] = useState('')
  const [search, setSearch] = useState('')
  const [creatorId, setCreatorId] = useState<string>()
  const [status, setStatus] = useState<DouyinWorkStatus>()
  const [page, setPage] = useState(1)
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ readonly key: string; readonly answer: DouyinWorkPage | CallFailed }>()
  const revision = overview?.revision
  useEffect(() => {
    const next = text.trim()
    if (next === search) return
    const timer = setTimeout(() => {
      setSearch(next)
      setPage(1)
    }, SEARCH_DELAY)
    return () => { clearTimeout(timer) }
  }, [text, search])
  const key = JSON.stringify([search, creatorId, status, page])
  useEffect(() => {
    let current = true
    const query = {
      limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE,
      ...search === '' ? {} : { text: search }, ...creatorId === undefined ? {} : { creatorId }, ...status === undefined ? {} : { status },
    }
    const answered = JSON.stringify([search, creatorId, status, page])
    void works(query).then((answer) => { if (current) setResult({ key: answered, answer }) })
    return () => { current = false }
  }, [works, search, creatorId, status, page, revision, attempt])
  const filter = (apply: () => void): void => {
    apply()
    setPage(1)
  }
  const creators = (overview?.creators ?? []).map(creator => ({ id: creator.id, label: creator.nickname ?? creator.url }))
  return (
    <>
      <ShareBox analyze={analyze} open={open} t={t} />
      <div className={css.toolbar}>
        <Input className={css.search as string} type="search" icon={<IconSearchOutlineRegular size={14} />} value={text}
          placeholder={t('search')} aria-label={t('search')} onChange={(event) => { setText(event.target.value) }} />
        <ChoiceMenu name={t('filter.creator')} allLabel={t('filter.creator.all')} value={creatorId} choices={creators} t={t}
          change={(next) => { filter(() => { setCreatorId(next) }) }} />
        <ChoiceMenu name={t('filter.status')} allLabel={t('filter.status.all')} value={status} t={t}
          choices={STATUSES.map(value => ({ id: value, label: t(`status.${value}`) }))}
          change={(next) => { filter(() => { setStatus(next) }) }} />
      </div>
      {result?.key !== key
        ? <Skeleton t={t} />
        : (
          <WorkList answer={result.answer} filtered={search !== '' || creatorId !== undefined || status !== undefined} page={page}
            setPage={setPage} retry={() => { setAttempt(attempt + 1) }} open={open} t={t} />
        )}
      {overview === undefined ? null : (
        <p className={css.muted}>{t('media.usage', { used: fileSizeText(overview.media.bytes), max: fileSizeText(overview.media.maxBytes) })}</p>
      )}
    </>
  )
}
