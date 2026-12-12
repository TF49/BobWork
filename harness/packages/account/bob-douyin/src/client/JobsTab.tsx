/** The queue tab: the works being processed, and the works whose processing failed. */

import { useEffect, useState, type ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { DouyinJob, DouyinOverview, DouyinWorkPage, DouyinWorkRow } from '../types.ts'
import type { DouyinPageInjected } from './DouyinPage.tsx'
import { formatTime } from './format.ts'
import { type CallFailed, failureText, isFailure, type Note, NoteLine, StatusTag, type T } from './parts.tsx'
import css from './DouyinPage.module.css'

/** Failed works the tab lists. */
const FAILED_LIMIT = 50

function titleOf(title: string, t: T): string {
  return title === '' ? t('library.untitled') : title
}

/** One queued or running work. */
function JobRow({ job, now, busy, cancel, open, t }: {
  readonly job: DouyinJob
  readonly now: number
  readonly busy: boolean
  readonly cancel: () => void
  readonly open: () => void
  readonly t: T
}): ReactNode {
  const title = titleOf(job.title, t)
  const meta = [
    job.attempts > 0 ? t('jobs.attempts', { count: job.attempts }) : '',
    job.runAt > now ? t('jobs.runAt', { time: formatTime(job.runAt) }) : '',
  ].filter(part => part !== '').join(' · ')
  return (
    <li className={css.job} data-job={job.awemeId} data-status={job.status}>
      <div className={css.main}>
        <button type="button" className={css.linkButton} onClick={open}>{title}</button>
        {meta === '' ? null : <span className={css.meta}>{meta}</span>}
        {job.error === undefined ? null : <span className={css.lineError}>{job.error}</span>}
      </div>
      <div className={css.rowEnd}>
        <StatusTag status={job.status} t={t} />
        <Button size="sm" variant="ghost" disabled={busy} aria-label={t('jobs.cancelTitle', { title })} onClick={cancel}>{t('jobs.cancel')}</Button>
      </div>
    </li>
  )
}

/** One work whose processing failed. */
function FailedRow({ work, busy, retry, open, t }: {
  readonly work: DouyinWorkRow
  readonly busy: boolean
  readonly retry: () => void
  readonly open: () => void
  readonly t: T
}): ReactNode {
  const title = titleOf(work.title, t)
  return (
    <li className={css.job} data-failed={work.awemeId}>
      <div className={css.main}>
        <button type="button" className={css.linkButton} onClick={open}>{title}</button>
        {work.error === undefined ? null : <span className={css.lineError}>{work.error}</span>}
      </div>
      <div className={css.rowEnd}>
        <Button size="sm" variant="outline" disabled={busy} aria-label={t('jobs.retryTitle', { title })} onClick={retry}>{t('jobs.retry')}</Button>
      </div>
    </li>
  )
}

/**
 * Render the processing queue: each queued or running work with its step, attempts, next run and last error, with a
 * cancel action; then the works whose processing failed, newest first, with a retry action. Titles open the work's
 * detail. The failed list reads again whenever the overview's revision changes.
 * @param props - the overview, the list, cancel and retry operations, the detail opener, and copy.
 * @returns the tab.
 */
export function JobsTab({ overview, works, cancel, retry, open, t }: Pick<DouyinPageInjected, 'works' | 'cancel' | 'retry'> & {
  readonly overview: DouyinOverview | undefined
  readonly open: (awemeId: string) => void
  readonly t: T
}): ReactNode {
  const [failed, setFailed] = useState<DouyinWorkPage | CallFailed>()
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<Note>()
  const revision = overview?.revision
  useEffect(() => {
    let current = true
    void works({ status: 'failed', limit: FAILED_LIMIT, offset: 0 }).then((answer) => { if (current) setFailed(answer) })
    return () => { current = false }
  }, [works, revision])
  const act = (call: () => ReturnType<DouyinPageInjected['cancel'] | DouyinPageInjected['retry']>): void => {
    setBusy(true)
    setNote(undefined)
    void call().then((answer) => {
      if (isFailure(answer)) setNote({ text: failureText(answer, t), failed: true })
    }).finally(() => { setBusy(false) })
  }
  if (overview === undefined) return <p className={css.muted} aria-busy="true">{t('loading')}</p>
  const now = Date.now()
  return (
    <>
      <p className={css.muted}>{t('jobs.intro')}</p>
      <NoteLine note={note} />
      <h2 className={css.subheading}>{t('jobs.queue')}</h2>
      {overview.jobs.length === 0 ? <p className={css.muted}>{t('jobs.empty')}</p> : (
        <ul className={css.rows} aria-label={t('jobs.queue')}>
          {overview.jobs.map(job => (
            <JobRow key={job.awemeId} job={job} now={now} busy={busy} t={t}
              cancel={() => { act(() => cancel(job.awemeId)) }} open={() => { open(job.awemeId) }} />
          ))}
        </ul>
      )}
      <h2 className={css.subheading}>{t('jobs.failed')}</h2>
      {failed === undefined ? <p className={css.muted} aria-busy="true">{t('loading')}</p>
        : failed.status === 'error' ? <p className={css.error} role="alert">{t('failure.error')}</p>
          : failed.works.length === 0 ? <p className={css.muted}>{t('jobs.failedEmpty')}</p> : (
            <ul className={css.rows} aria-label={t('jobs.failed')}>
              {failed.works.map(work => (
                <FailedRow key={work.awemeId} work={work} busy={busy} t={t}
                  retry={() => { act(() => retry(work.awemeId, false)) }} open={() => { open(work.awemeId) }} />
              ))}
            </ul>
          )}
    </>
  )
}
