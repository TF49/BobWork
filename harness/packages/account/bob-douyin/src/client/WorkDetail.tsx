/** One work's detail: its facts, analysis and transcript, with the copy, export, reveal, retry and delete actions. */

import { useEffect, useState, type ReactNode } from 'react'
import { Button, IconChevronLeftOutlineRegular, Modal, Tag, writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { DouyinAnalysis, DouyinStats, DouyinWorkDetail } from '../types.ts'
import type { DouyinPageInjected } from './DouyinPage.tsx'
import { formatClock, formatCount, formatTime } from './format.ts'
import { type DouyinResult, failureText, isFailure, type Note, NoteLine, Picture, StatusTag, type T } from './parts.tsx'
import css from './DouyinPage.module.css'

type Operations = Pick<DouyinPageInjected, 'work' | 'retry' | 'cancel' | 'removeWork' | 'markdown' | 'reveal' | 'saveMarkdown'>

const STATS = ['play', 'digg', 'comment', 'collect', 'share'] as const satisfies readonly (keyof DouyinStats)[]

const RUNNING = new Set(['queued', 'downloading', 'transcribing', 'analyzing'])

/** A titled section of the analysis. */
function Section({ title, children }: { readonly title: string; readonly children: ReactNode }): ReactNode {
  return (
    <section className={css.section}>
      <h3 className={css.sectionTitle}>{title}</h3>
      {children}
    </section>
  )
}

/** A list of short texts, or nothing when it is empty. */
function Items({ title, items }: { readonly title: string; readonly items: readonly string[] }): ReactNode {
  if (items.length === 0) return null
  return <Section title={title}><ul className={css.bullets}>{items.map(item => <li key={item}>{item}</li>)}</ul></Section>
}

/** The analysis of a processed work. */
function Analysis({ analysis, t }: { readonly analysis: DouyinAnalysis; readonly t: T }): ReactNode {
  return (
    <div className={css.analysis}>
      <h2 className={css.subheading}>{t('analysis.title')}</h2>
      <Section title={t('analysis.summary')}><p className={css.body}>{analysis.summary}</p></Section>
      <Section title={t('analysis.hook')}>
        <p className={css.body}>
          {analysis.hook.text}
          {' '}
          <Tag tone="info">{t('analysis.score', { score: analysis.hook.score })}</Tag>
        </p>
      </Section>
      {analysis.structure.length === 0 ? null : (
        <Section title={t('analysis.structure')}>
          <ol className={css.structure}>
            {analysis.structure.map((part, index) => (
              <li key={`${String(index)}-${part.part}`}>
                {part.atMs === undefined ? null : <span className={css.time}>[{formatClock(part.atMs)}]</span>}
                <span className={css.part}>{part.part}</span>
                <span>{part.text}</span>
              </li>
            ))}
          </ol>
        </Section>
      )}
      <Items title={t('analysis.quotes')} items={analysis.quotes} />
      <Section title={t('analysis.emotion')}><p className={css.body}>{analysis.emotion}</p></Section>
      <Section title={t('analysis.audience')}><p className={css.body}>{analysis.audience}</p></Section>
      <Items title={t('analysis.topics')} items={analysis.topics} />
      {analysis.tags.length === 0 ? null : (
        <Section title={t('analysis.tags')}>
          <span className={css.tags}>{analysis.tags.map(tag => <Tag key={tag}>{tag}</Tag>)}</span>
        </Section>
      )}
      <p className={css.muted}>{t('analysis.by', { model: analysis.model, time: formatTime(analysis.createdAt) })}</p>
    </div>
  )
}

/** The recognized speech, one line per segment with its start time. */
function Transcript({ detail, t }: { readonly detail: DouyinWorkDetail; readonly t: T }): ReactNode {
  const segments = detail.segments.filter(segment => segment.text !== '')
  return (
    <div className={css.analysis}>
      <h2 className={css.subheading}>{t('transcript.title')}</h2>
      {segments.length > 0 ? (
        <ol className={css.transcript}>
          {segments.map(segment => (
            <li key={segment.startMs}>
              <span className={css.time}>[{formatClock(segment.startMs)}]</span>
              <span>{segment.text}</span>
            </li>
          ))}
        </ol>
      ) : detail.transcript !== undefined && detail.transcript !== ''
        ? <p className={css.body}>{detail.transcript}</p>
        : <p className={css.muted}>{detail.status === 'done' ? t('transcript.silent') : t('transcript.none')}</p>}
    </div>
  )
}

/** The facts of a work: cover, title, author, times, counts, status, link and hashtags. */
function Facts({ detail, t }: { readonly detail: DouyinWorkDetail; readonly t: T }): ReactNode {
  const meta = [
    detail.author,
    detail.createTime === undefined ? '' : t('detail.published', { time: formatTime(detail.createTime * 1000) }),
    detail.durationMs === undefined ? '' : formatClock(detail.durationMs),
    t('detail.added', { time: formatTime(detail.addedAt) }),
  ].filter(part => part !== '').join(' · ')
  const stats = STATS.flatMap((stat) => {
    const count = detail.stats[stat]
    return count === undefined ? [] : [t(`stats.${stat}`, { count: formatCount(count) })]
  }).join(' · ')
  return (
    <header className={css.facts}>
      <Picture key={detail.cover} src={detail.cover} kind="video" className={css.poster} />
      <div className={css.main}>
        <h2 className={css.detailTitle}>{detail.title === '' ? t('library.untitled') : detail.title}</h2>
        <span className={css.meta}>{meta}</span>
        {stats === '' ? null : <span className={css.meta}>{stats}</span>}
        <span className={css.titleRow}>
          <StatusTag status={detail.status} t={t} />
          <a className={css.link} href={detail.canonicalUrl} target="_blank" rel="noreferrer">{t('detail.openDouyin')}</a>
        </span>
        {detail.hashtags.length === 0 ? null : <span className={css.tags}>{detail.hashtags.map(tag => <Tag key={tag}>#{tag}</Tag>)}</span>}
      </div>
    </header>
  )
}

/** The actions on a work and the line reporting their outcome. */
function Actions({ detail, canReveal, markdown, saveMarkdown, reveal, retry, cancel, remove, t }: Pick<Operations, 'markdown' | 'saveMarkdown' | 'reveal' | 'retry' | 'cancel'> & {
  readonly detail: DouyinWorkDetail
  readonly canReveal: boolean
  readonly remove: () => void
  readonly t: T
}): ReactNode {
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<Note>()
  const { awemeId } = detail
  const run = (call: () => Promise<Note | undefined>): void => {
    setBusy(true)
    setNote(undefined)
    void call().then(setNote).finally(() => { setBusy(false) })
  }
  const failed = (answer: DouyinResult<object>): Note | undefined =>
    isFailure(answer) ? { text: failureText(answer, t), failed: true } : undefined
  const copy = async (): Promise<Note> => {
    const answer = await markdown(awemeId)
    if (isFailure(answer)) return { text: failureText(answer, t), failed: true }
    return await writeClipboard(answer.text) ? { text: t('detail.copied'), failed: false } : { text: t('detail.copyFailed'), failed: true }
  }
  const save = async (): Promise<Note | undefined> => {
    const answer = await markdown(awemeId)
    if (isFailure(answer)) return { text: failureText(answer, t), failed: true }
    const saved = await saveMarkdown(answer.text, `douyin-${awemeId}.md`)
    if (saved === 'cancelled') return undefined
    return saved === 'saved' ? { text: t('detail.exported'), failed: false } : { text: t('detail.exportFailed'), failed: true }
  }
  const show = async (): Promise<Note | undefined> => {
    const answer = await reveal(awemeId)
    if (isFailure(answer)) return { text: answer.status === 'not-found' ? t('detail.revealMissing') : failureText(answer, t), failed: true }
    return undefined
  }
  const queue = async (reanalyze: boolean): Promise<Note | undefined> => {
    const answer = await retry(awemeId, reanalyze)
    return failed(answer) ?? { text: t('detail.queued'), failed: false }
  }
  return (
    <>
      <div className={css.toolbar}>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => { run(copy) }}>{t('detail.copy')}</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => { run(save) }}>{t('detail.export')}</Button>
        {detail.videoPath === undefined || !canReveal ? null
          : <Button size="sm" variant="outline" disabled={busy} onClick={() => { run(show) }}>{t('detail.reveal')}</Button>}
        {detail.status === 'done'
          ? <Button size="sm" variant="outline" disabled={busy} onClick={() => { run(() => queue(true)) }}>
            {t(detail.analysis === undefined ? 'detail.analyze' : 'detail.reanalyze')}
          </Button>
          : null}
        {detail.status === 'failed'
          ? <Button size="sm" variant="outline" disabled={busy} onClick={() => { run(() => queue(false)) }}>{t('detail.retry')}</Button>
          : null}
        {RUNNING.has(detail.status)
          ? <Button size="sm" variant="outline" disabled={busy} onClick={() => { run(async () => failed(await cancel(awemeId))) }}>{t('detail.cancel')}</Button>
          : null}
        <Button size="sm" variant="ghost" disabled={busy} onClick={remove}>{t('detail.remove')}</Button>
      </div>
      <NoteLine note={note} />
    </>
  )
}

/** The confirmation before a work is deleted. */
function RemoveWork({ awemeId, removeWork, close, removed, t }: Pick<Operations, 'removeWork'> & {
  readonly awemeId: string
  readonly close: () => void
  readonly removed: () => void
  readonly t: T
}): ReactNode {
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<Note>()
  const confirm = (): void => {
    setBusy(true)
    setNote(undefined)
    void removeWork(awemeId).then((answer) => {
      setBusy(false)
      if (isFailure(answer)) setNote({ text: failureText(answer, t), failed: true })
      else removed()
    })
  }
  return (
    <Modal open onClose={close} title={t('detail.removeTitle')} description={t('detail.removeDescription')} closeLabel={t('close')} footer={(
      <>
        <Button variant="ghost" onClick={close}>{t('cancel')}</Button>
        <Button variant="primary" disabled={busy} data-modal-autofocus="" onClick={confirm}>{t('detail.removeConfirm')}</Button>
      </>
    )}>
      <NoteLine note={note} />
    </Modal>
  )
}

/**
 * Render one work: a back button, its facts, the actions (copy or export the Markdown, show the video in Finder,
 * analyze again, retry, cancel, delete after a confirmation), the error of a failed work, the analysis sections, and
 * the transcript with each segment's start time. The work reads again whenever the overview's revision changes.
 * Deleting it goes back.
 * @param props - the work id, the overview revision, whether a video can be revealed, the work operations, the back action, and copy.
 * @returns the detail.
 */
export function WorkDetail({ awemeId, revision, canReveal, back, t, ...operations }: Operations & {
  readonly awemeId: string
  readonly revision: number | undefined
  /** Whether this computer can show a video in the file manager. */
  readonly canReveal: boolean
  readonly back: () => void
  readonly t: T
}): ReactNode {
  const { work } = operations
  const [answer, setAnswer] = useState<DouyinResult<DouyinWorkDetail>>()
  const [attempt, setAttempt] = useState(0)
  const [removing, setRemoving] = useState(false)
  useEffect(() => {
    let current = true
    void work(awemeId).then((next) => { if (current) setAnswer(next) })
    return () => { current = false }
  }, [work, awemeId, revision, attempt])
  return (
    <article className={css.detail} data-work-detail={awemeId}>
      <div>
        <Button size="sm" variant="ghost" icon={<IconChevronLeftOutlineRegular size={14} />} onClick={back}>{t('detail.back')}</Button>
      </div>
      {answer === undefined ? <p className={css.muted} aria-busy="true">{t('loading')}</p>
        : isFailure(answer) ? (
          <div className={css.failure} role="alert">
            <span>{answer.status === 'not-found' ? t('detail.notFound') : failureText(answer, t)}</span>
            {answer.status === 'not-found' ? null : <Button size="sm" variant="outline" onClick={() => { setAttempt(attempt + 1) }}>{t('retry')}</Button>}
          </div>
        ) : (
          <>
            <Facts detail={answer} t={t} />
            <Actions detail={answer} canReveal={canReveal} markdown={operations.markdown} saveMarkdown={operations.saveMarkdown}
              reveal={operations.reveal} retry={operations.retry} cancel={operations.cancel} remove={() => { setRemoving(true) }} t={t} />
            {answer.status === 'failed' && answer.error !== undefined
              ? <p className={css.error}>{t('detail.error', { message: answer.error })}</p>
              : null}
            {answer.analysis === undefined
              ? <p className={css.muted}>{t('analysis.none')}</p>
              : <Analysis analysis={answer.analysis} t={t} />}
            <Transcript detail={answer} t={t} />
          </>
        )}
      {removing
        ? <RemoveWork awemeId={awemeId} removeWork={operations.removeWork} close={() => { setRemoving(false) }} removed={back} t={t} />
        : null}
    </article>
  )
}
