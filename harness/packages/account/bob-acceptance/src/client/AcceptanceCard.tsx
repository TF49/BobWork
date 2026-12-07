/** The acceptance card under a turn: checking, the verdict with its findings, or why there is none. */
import { useEffect, useState } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { BobAcceptanceCheck, BobAcceptanceOutcome } from '../types.ts'
import type { AcceptanceTurnData } from './definition.ts'
import type { NS } from './locales.ts'
import css from './AcceptanceCard.module.css'

/** Slack after a request's time limit before the card stops waiting for its outcome, for the Host's own scheduling. */
const OUTCOME_SLACK_MS = 5_000

/** Props of the card. */
export type AcceptanceCardProps = PropsRuntime<'conversation.chat.turnTail'> & PropsLocale<typeof NS>

type T = AcceptanceCardProps['t']

/** What every part of a checked card needs. */
interface PartProps {
  readonly openFile: (path: string) => void
  readonly t: T
}

type CheckedOutcome = Extract<BobAcceptanceOutcome, { kind: 'checked' }>

/** The path a source names, without a `:line` or `:start-end` suffix; undefined for a source that is not a path. */
export function sourcePath(source: string): string | undefined {
  const path = source.replace(/:\d+(?:-\d+)?$/, '')
  return /^(?:\/|~\/|[A-Za-z]:[\\/])/.test(path) ? path : undefined
}

function Sources({ sources, openFile, t }: PartProps & { readonly sources: readonly string[] }) {
  return (
    <div className={css.sources}>
      <span className={css.sourcesLabel}>{t('sources')}</span>
      {sources.map((source, index) => {
        const path = sourcePath(source)
        return path === undefined
          ? <code key={index} className={css.source}>{source}</code>
          : (
            <button key={index} type="button" className={css.sourceLink} aria-label={t('openSource', { path })}
              onClick={() => { openFile(path) }}>
              {source}
            </button>
          )
      })}
    </div>
  )
}

function Finding({ check, openFile, t }: PartProps & { readonly check: BobAcceptanceCheck }) {
  return (
    <li className={css.check}>
      <div className={css.checkHead}>
        <span className={css.result} data-result={check.result}>{t(`result.${check.result}`)}</span>
        <span className={css.requirement}>{check.requirement}</span>
      </div>
      {check.evidence !== '' && <p className={css.evidence}>{check.evidence}</p>}
      {check.sources.length > 0 && <Sources sources={check.sources} openFile={openFile} t={t} />}
    </li>
  )
}

function Checked({ outcome, openFile, t }: PartProps & { readonly outcome: CheckedOutcome }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <div className={css.header}>
        <span className={css.title}>{t('title')}</span>
        <span className={css.verdict} data-verdict={outcome.verdict}>{t(`verdict.${outcome.verdict}`)}</span>
      </div>
      {outcome.summary !== '' && <p className={css.text}>{outcome.summary}</p>}
      {outcome.checks.length > 0 && (
        <button type="button" className={css.toggle} aria-expanded={open} onClick={() => { setOpen(!open) }}>
          {open ? t('details.hide') : t('details.show', { count: outcome.checks.length })}
        </button>
      )}
      {open && (
        <ul className={css.checks}>
          {outcome.checks.map((check, index) => <Finding key={index} check={check} openFile={openFile} t={t} />)}
        </ul>
      )}
      <p className={css.note}>{t('note')}</p>
    </>
  )
}

/** Whether a request still waits for its outcome, re-rendering once its time is up. */
function useWaiting(request: AcceptanceTurnData['request'], settled: boolean): boolean {
  const until = request === undefined || settled ? 0 : request.at + request.timeoutMs + OUTCOME_SLACK_MS
  const [, setExpired] = useState(0)
  useEffect(() => {
    const left = until - Date.now()
    if (left <= 0) return undefined
    const timer = setTimeout(() => { setExpired(until) }, left)
    return () => { clearTimeout(timer) }
  }, [until])
  return until > Date.now()
}

/**
 * Render the check of the closing turn, when there is one.
 * @param props - the turn and its file opener, and the copy.
 * @returns the card, or nothing for a turn that was not checked.
 */
export function AcceptanceCard({ turn, openFile, t }: AcceptanceCardProps) {
  const data = turn.data.get('bobAcceptance')
  const waiting = useWaiting(data?.request, data?.outcome !== undefined)
  if (data === undefined) return null
  const { outcome } = data
  if (outcome?.kind === 'checked') {
    return <section className={css.card} data-bob-acceptance="checked"><Checked outcome={outcome} openFile={openFile} t={t} /></section>
  }
  const state = outcome === undefined ? waiting ? 'checking' : 'interrupted' : outcome.kind
  const text = outcome === undefined
    ? t(waiting ? 'checking' : 'interrupted')
    : t(outcome.kind === 'failed' ? `failed.${outcome.reason}` : 'skipped.spending-cap')
  return (
    <section className={css.card} data-bob-acceptance={state}>
      <div className={css.header}><span className={css.title}>{t('title')}</span></div>
      <p className={css.text} {...state === 'checking' ? { 'aria-live': 'polite' as const } : { 'data-muted': true }}>{text}</p>
    </section>
  )
}
