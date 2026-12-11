/** The Usage panel: the account's requests, daily usage and spending caps, with CSV export. */

import { useEffect, useId, useState, type ReactNode } from 'react'
import {
  Button, IconChevronDownOutlineRegular, IconDownloadOutlineRegular, Input, Menu, SegmentedControl, SegmentedTabs, Switch,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  BobSpendingLimits, BobUsageCurrency, BobUsageDaily, BobUsageDailyQuery, BobUsageExport, BobUsageExportQuery, BobUsageFailure,
  BobUsageLogPage, BobUsageLogQuery,
} from '../types.ts'
import { formatCount, formatMoney, formatTime, utcOffsetMinutes } from './format.ts'
import type { NS } from './locales.ts'
import css from './UsagePage.module.css'

/** An answer of the usage service, or `error` when the call itself failed. */
export type UsageResult<T> = T | BobUsageFailure | { readonly status: 'error' }

/** Operations the page receives. */
export interface UsagePageInjected {
  readonly logs: (query: BobUsageLogQuery) => Promise<UsageResult<BobUsageLogPage>>
  readonly daily: (query: BobUsageDailyQuery) => Promise<UsageResult<BobUsageDaily>>
  readonly exportLogs: (query: BobUsageExportQuery, columns: readonly string[]) => Promise<UsageResult<BobUsageExport>>
  readonly exportDaily: (query: BobUsageDailyQuery, columns: readonly string[]) => Promise<UsageResult<BobUsageExport>>
  /** The saved caps; undefined when they could not be read. */
  readonly limits: () => Promise<BobSpendingLimits | undefined>
  /** Save the caps; resolves whether they were saved. */
  readonly setLimits: (limits: BobSpendingLimits) => Promise<boolean>
  /** Save a CSV file through the platform's save; resolves whether it was saved or its download started. */
  readonly saveCsv: (csv: string, name: string) => Promise<'saved' | 'cancelled' | 'failed'>
}

/** Full props of the page. */
export type UsagePageProps = PropsRuntime<'main'> & InjectFace<UsagePageInjected> & PropsLocale<typeof NS>

type Tab = 'logs' | 'daily' | 'limits'
type Period = 'today' | 'week' | 'month'
type T = UsagePageProps['t']

const PAGE_DAYS: Record<Period, number> = { today: 1, week: 7, month: 30 }

/** The Unix-second range of a period that ends now, starting at a local midnight. */
function rangeOf(period: Period, now = Date.now()): { start: number; end: number } {
  const midnight = new Date(now)
  midnight.setHours(0, 0, 0, 0)
  midnight.setDate(midnight.getDate() - PAGE_DAYS[period] + 1)
  return { start: Math.floor(midnight.getTime() / 1000), end: Math.floor(now / 1000) }
}

function today(): string {
  const now = new Date()
  return `${String(now.getFullYear())}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

function failureText(result: BobUsageFailure | { readonly status: 'error' }, t: T): string {
  if (result.status === 'refused') return t('failure.refused', { message: result.message })
  return result.status === 'signed-out' ? t('failure.signed-out') : t('failure.unavailable')
}

function isFailure<V extends { readonly status: string }>(result: UsageResult<V>): result is BobUsageFailure | { readonly status: 'error' } {
  return result.status === 'signed-out' || result.status === 'unavailable' || result.status === 'refused' || result.status === 'error'
}

/** A failure line with a retry button. */
function Failure({ result, retry, t }: { readonly result: BobUsageFailure | { readonly status: 'error' }; readonly retry: () => void; readonly t: T }): ReactNode {
  return (
    <div className={css.failure} role="alert">
      <span>{failureText(result, t)}</span>
      {result.status !== 'signed-out' && <Button size="sm" variant="outline" onClick={retry}>{t('retry')}</Button>}
    </div>
  )
}

/** The loading line before the first answer, or the failure line of a failed one. */
function Waiting({ result, retry, t }: {
  readonly result: UsageResult<{ readonly status: 'listed' }> | undefined
  readonly retry: () => void
  readonly t: T
}): ReactNode {
  if (result === undefined) return <p className={css.note} aria-busy="true">{t('loading')}</p>
  return isFailure(result) ? <Failure result={result} t={t} retry={retry} /> : null
}

/** Props of {@link ExportButton}. */
interface ExportButtonProps {
  /** Make the file. */
  readonly run: () => Promise<UsageResult<BobUsageExport>>
  /** What the file holds, for its name. */
  readonly file: 'requests' | 'daily'
  readonly saveCsv: UsagePageInjected['saveCsv']
  readonly t: T
}

/** Make a file and save it: the export's failure, the save's outcome, or the export once it was saved. */
async function exportAndSave({ run, file, saveCsv }: ExportButtonProps): Promise<UsageResult<BobUsageExport> | 'cancelled' | 'failed'> {
  const answer = await run()
  if (isFailure(answer)) return answer
  const saved = await saveCsv(answer.csv, `bob-usage-${file}-${today()}.csv`)
  return saved === 'saved' ? answer : saved
}

/** The export button and the line that reports its outcome. */
function ExportButton(props: ExportButtonProps): ReactNode {
  const { t } = props
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ readonly text: string; readonly failed: boolean } | undefined>()
  const start = (): void => {
    setBusy(true)
    setNote(undefined)
    void exportAndSave(props).then((result) => {
      if (result === 'cancelled') return
      if (result === 'failed' || isFailure(result)) setNote({ text: result === 'failed' ? t('export.failed') : failureText(result, t), failed: true })
      else setNote({ text: t(result.truncated ? 'export.truncated' : 'export.done', { count: result.rows }), failed: false })
    }).finally(() => { setBusy(false) })
  }
  return (
    <>
      <Button size="sm" variant="outline" icon={<IconDownloadOutlineRegular size={13} />} disabled={busy} onClick={start}>{t('export')}</Button>
      {note !== undefined && <span className={note.failed ? css.exportFailed : css.exportNote} role="status">{note.text}</span>}
    </>
  )
}

/** The model filter: every model, or one model of the last 30 days. */
function ModelFilter({ models, value, change, t }: {
  readonly models: readonly string[]
  readonly value: string | undefined
  readonly change: (model: string | undefined) => void
  readonly t: T
}): ReactNode {
  const [open, setOpen] = useState(false)
  return (
    <Menu open={open} onClose={() => { setOpen(false) }} portal align="start" selectedId={value ?? ''}
      anchor={(
        <Button size="sm" variant="outline" aria-label={t('model')} aria-haspopup="menu" aria-expanded={open}
          onClick={() => { setOpen(!open) }}>
          {value ?? t('model.all')}
          <IconChevronDownOutlineRegular size={12} />
        </Button>
      )}
      items={[{ id: '', label: t('model.all') }, ...models.map(model => ({ id: model, label: model }))]}
      onSelect={(id) => {
        setOpen(false)
        change(id === '' ? undefined : id)
      }} />
  )
}

/** The request log tab. */
function LogsTab({ logs, exportLogs, saveCsv, models, t }: Pick<UsagePageInjected, 'logs' | 'exportLogs' | 'saveCsv'> & {
  readonly models: readonly string[]
  readonly t: T
}): ReactNode {
  const periodId = useId()
  const [period, setPeriod] = useState<Period>('week')
  const [model, setModel] = useState<string>()
  const [onlyBobWork, setOnlyBobWork] = useState(true)
  const [page, setPage] = useState(1)
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<UsageResult<BobUsageLogPage>>()
  useEffect(() => {
    let current = true
    setResult(undefined)
    void logs({ page, ...rangeOf(period), ...model === undefined ? {} : { model }, onlyBobWork })
      .then((answer) => { if (current) setResult(answer) })
    return () => { current = false }
  }, [logs, period, model, onlyBobWork, page, attempt])
  const filter = (apply: () => void): void => {
    apply()
    setPage(1)
  }
  const columns = [t('col.time'), t('col.model'), t('col.key'), t('col.input'), t('col.output'), t('col.cost'), t('col.seconds'), t('col.request')]
  const pages = result === undefined || isFailure(result) ? 1 : Math.max(1, Math.ceil(result.total / result.pageSize))
  return (
    <>
      <div className={css.toolbar}>
        <SegmentedControl id={periodId} label={t('period')} value={period}
          options={[{ value: 'today', label: t('period.today') }, { value: 'week', label: t('period.week') }, { value: 'month', label: t('period.month') }]}
          onChange={(next) => { filter(() => { setPeriod(next) }) }} />
        <ModelFilter models={models} value={model} change={(next) => { filter(() => { setModel(next) }) }} t={t} />
        <Switch label={t('onlyBobWork')} checked={onlyBobWork} onChange={(next) => { filter(() => { setOnlyBobWork(next) }) }} />
        <span className={css.label} aria-hidden="true">{t('onlyBobWork')}</span>
        <span className={css.spacer} />
        <ExportButton t={t} file="requests" saveCsv={saveCsv} run={() => exportLogs(
          { ...rangeOf(period), ...model === undefined ? {} : { model }, onlyBobWork, utcOffsetMinutes: utcOffsetMinutes() }, columns,
        )} />
      </div>
      <Waiting result={result} t={t} retry={() => { setAttempt(attempt + 1) }} />
      {result !== undefined && !isFailure(result) && (result.rows.length === 0
        ? <p className={css.note}>{t('logs.empty')}</p>
        : (
          <>
            <table className={css.table}>
              <thead>
                <tr>
                  <th scope="col">{t('col.time')}</th>
                  <th scope="col">{t('col.model')}</th>
                  <th scope="col" className={css.number}>{t('col.input')}</th>
                  <th scope="col" className={css.number}>{t('col.output')}</th>
                  <th scope="col" className={css.number}>{t('col.cost')}</th>
                </tr>
              </thead>
              <tbody>
                {result.rows.map(row => (
                  <tr key={row.id} title={row.requestId === '' ? undefined : `${t('col.request')}: ${row.requestId}`}>
                    <td>{formatTime(row.at * 1000)}</td>
                    <td className={css.model}>{row.model}</td>
                    <td className={css.number}>{formatCount(row.inputTokens)}</td>
                    <td className={css.number}>{formatCount(row.outputTokens)}</td>
                    <td className={css.number}>{formatMoney(row.cost, result.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className={css.pager}>
              <span className={css.note}>{t('logs.total', { count: result.total })}</span>
              <span className={css.spacer} />
              <Button size="sm" variant="ghost" disabled={page <= 1} onClick={() => { setPage(page - 1) }}>{t('logs.prev')}</Button>
              <span className={css.note}>{t('logs.page', { page, pages })}</span>
              <Button size="sm" variant="ghost" disabled={page >= pages} onClick={() => { setPage(page + 1) }}>{t('logs.next')}</Button>
            </div>
          </>
        ))}
    </>
  )
}

/** Bars of each day's spending, tallest at the period's most expensive day. */
function DailyBars({ daily, t }: { readonly daily: BobUsageDaily; readonly t: T }): ReactNode {
  const most = Math.max(...daily.days.map(day => day.cost))
  return (
    <figure className={css.chart}>
      <figcaption className={css.label}>{t('daily.chart')}</figcaption>
      <ol className={css.bars}>
        {daily.days.map((day) => {
          const label = t('daily.bar', { date: day.date, cost: formatMoney(day.cost, daily.currency), requests: day.requests })
          return (
            <li key={day.date} className={css.bar} title={label} aria-label={label}>
              <span className={css.barFill} style={{ height: `${String(most > 0 ? Math.max(day.cost > 0 ? 2 : 0, day.cost / most * 100) : 0)}%` }} />
            </li>
          )
        })}
      </ol>
    </figure>
  )
}

/** The daily usage tab. */
function DailyTab({ daily, exportDaily, saveCsv, t }: Pick<UsagePageInjected, 'daily' | 'exportDaily' | 'saveCsv'> & { readonly t: T }): ReactNode {
  const periodId = useId()
  const [days, setDays] = useState<'7' | '30'>('30')
  const [onlyBobWork, setOnlyBobWork] = useState(true)
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<UsageResult<BobUsageDaily>>()
  const query = { days: Number(days), utcOffsetMinutes: utcOffsetMinutes(), onlyBobWork }
  useEffect(() => {
    let current = true
    setResult(undefined)
    void daily({ days: Number(days), utcOffsetMinutes: utcOffsetMinutes(), onlyBobWork })
      .then((answer) => { if (current) setResult(answer) })
    return () => { current = false }
  }, [daily, days, onlyBobWork, attempt])
  const columns = [t('col.date'), t('col.model'), t('col.requests'), t('col.tokens'), t('col.cost')]
  return (
    <>
      <div className={css.toolbar}>
        <SegmentedControl id={periodId} label={t('period')} value={days}
          options={[{ value: '7', label: t('period.week') }, { value: '30', label: t('period.month') }]} onChange={setDays} />
        <Switch label={t('onlyBobWork')} checked={onlyBobWork} onChange={setOnlyBobWork} />
        <span className={css.label} aria-hidden="true">{t('onlyBobWork')}</span>
        <span className={css.spacer} />
        <ExportButton t={t} file="daily" saveCsv={saveCsv} run={() => exportDaily(query, columns)} />
      </div>
      <Waiting result={result} t={t} retry={() => { setAttempt(attempt + 1) }} />
      {result !== undefined && !isFailure(result) && <DailyView daily={result} onlyBobWork={onlyBobWork} t={t} />}
    </>
  )
}

function DailyView({ daily, onlyBobWork, t }: { readonly daily: BobUsageDaily; readonly onlyBobWork: boolean; readonly t: T }): ReactNode {
  const requests = daily.days.reduce((sum, day) => sum + day.requests, 0)
  const cost = daily.days.reduce((sum, day) => sum + day.cost, 0)
  return (
    <>
      {onlyBobWork && !daily.onlyBobWork && <p className={css.note}>{t('daily.account')}</p>}
      <p className={css.summary}>{t('daily.summary', { days: daily.days.length, requests, cost: formatMoney(cost, daily.currency) })}</p>
      {requests === 0 ? <p className={css.note}>{t('daily.empty')}</p> : (
        <>
          <DailyBars daily={daily} t={t} />
          <h2 className={css.subheading}>{t('daily.models')}</h2>
          <table className={css.table}>
            <thead>
              <tr>
                <th scope="col">{t('col.model')}</th>
                <th scope="col" className={css.number}>{t('col.requests')}</th>
                <th scope="col" className={css.number}>{t('col.tokens')}</th>
                <th scope="col" className={css.number}>{t('col.cost')}</th>
              </tr>
            </thead>
            <tbody>
              {daily.models.map(model => (
                <tr key={model.model}>
                  <td className={css.model}>{model.model}</td>
                  <td className={css.number}>{formatCount(model.requests)}</td>
                  <td className={css.number}>{formatCount(model.tokens)}</td>
                  <td className={css.number}>{formatMoney(model.cost, daily.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </>
  )
}

/** The caps' input text, or undefined when it is not a valid cap; an empty field is no cap. */
function capOf(text: string): number | null | undefined {
  const trimmed = text.trim()
  if (trimmed === '') return null
  const value = Number(trimmed)
  return Number.isFinite(value) && value > 0 && value <= 1_000_000 ? value : undefined
}

/** The spending caps tab. */
function LimitsTab({ limits, setLimits, t }: Pick<UsagePageInjected, 'limits' | 'setLimits'> & { readonly t: T }): ReactNode {
  const taskId = useId()
  const dailyId = useId()
  const [currency, setCurrency] = useState<BobUsageCurrency>()
  const [task, setTask] = useState('')
  const [daily, setDaily] = useState('')
  const [note, setNote] = useState<{ readonly text: string; readonly failed: boolean }>()
  const [attempt, setAttempt] = useState(0)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let current = true
    setFailed(false)
    void limits().then((saved) => {
      if (!current) return
      if (saved === undefined) {
        setFailed(true)
        return
      }
      setCurrency(saved.currency)
      setTask(saved.task === null ? '' : String(saved.task))
      setDaily(saved.daily === null ? '' : String(saved.daily))
    })
    return () => { current = false }
  }, [limits, attempt])
  if (failed) return <Failure result={{ status: 'error' }} t={t} retry={() => { setAttempt(attempt + 1) }} />
  if (currency === undefined) return <p className={css.note} aria-busy="true">{t('loading')}</p>
  const save = (): void => {
    const next = { task: capOf(task), daily: capOf(daily) }
    if (next.task === undefined || next.daily === undefined) {
      setNote({ text: t('limits.invalid'), failed: true })
      return
    }
    setNote(undefined)
    void setLimits({ task: next.task, daily: next.daily, currency }).then((saved) => {
      setNote(saved ? { text: t('limits.saved'), failed: false } : { text: t('limits.failed'), failed: true })
    })
  }
  const symbol = currency === 'CNY' ? '¥' : '$'
  return (
    <form className={css.limits} onSubmit={(event) => { event.preventDefault(); save() }}>
      <p className={css.note}>{t('limits.intro')}</p>
      <label className={css.field} htmlFor={taskId}>
        <span className={css.fieldLabel}>{t('limits.task')}</span>
        <span className={css.note}>{t('limits.taskHint')}</span>
        <Input id={taskId} inputMode="decimal" icon={symbol} placeholder={t('limits.placeholder')} value={task}
          onChange={(event) => { setTask(event.target.value) }} />
      </label>
      <label className={css.field} htmlFor={dailyId}>
        <span className={css.fieldLabel}>{t('limits.daily')}</span>
        <span className={css.note}>{t('limits.dailyHint')}</span>
        <Input id={dailyId} inputMode="decimal" icon={symbol} placeholder={t('limits.placeholder')} value={daily}
          onChange={(event) => { setDaily(event.target.value) }} />
      </label>
      <div className={css.toolbar}>
        <Button type="submit" size="sm" variant="primary">{t('limits.save')}</Button>
        {note !== undefined && <span className={note.failed ? css.exportFailed : css.exportNote} role="status">{note.text}</span>}
      </div>
    </form>
  )
}

/**
 * Render the Usage panel: the page title and a note on where the data comes from, then three tabs. Requests lists
 * the account's billed requests 100 to a page, filtered by period, model and whether Bob Work's own key sent them.
 * Daily usage shows each day's spending as bars and the period's usage per model. Both export what they show as a CSV
 * file. Spending caps edits the per-task and daily caps.
 * @param props - the usage operations and copy.
 * @returns the page.
 */
export function UsagePage(props: UsagePageProps): ReactNode {
  const { t } = props
  const id = useId()
  const [tab, setTab] = useState<Tab>('logs')
  const [models, setModels] = useState<readonly string[]>([])
  const { daily } = props
  useEffect(() => {
    let current = true
    void daily({ days: 30, utcOffsetMinutes: utcOffsetMinutes(), onlyBobWork: false }).then((answer) => {
      if (current && !isFailure(answer)) setModels(answer.models.map(model => model.model))
    })
    return () => { current = false }
  }, [daily])
  const tabOf = (value: Tab) => ({ value, label: t(`tab.${value}`), id: `${id}-${value}`, panelId: `${id}-${value}-panel` })
  const tabs = [tabOf('logs'), tabOf('daily'), tabOf('limits')] as const
  const selected = tabOf(tab)
  return (
    <section className={css.page} data-bob-usage-page="">
      <div className={css.scroll}>
        <div className={css.content}>
          <header className={css.heading} data-window-drag="">
            <h1>{t('title')}</h1>
          </header>
          <p className={css.intro}>{t('intro')}</p>
          <SegmentedTabs items={tabs} value={tab} onChange={setTab} label={t('tabs')} className={css.tabs} />
          <div role="tabpanel" id={selected.panelId} aria-labelledby={selected.id} className={css.panel}>
            {tab === 'logs' && <LogsTab logs={props.logs} exportLogs={props.exportLogs} saveCsv={props.saveCsv} models={models} t={t} />}
            {tab === 'daily' && <DailyTab daily={props.daily} exportDaily={props.exportDaily} saveCsv={props.saveCsv} t={t} />}
            {tab === 'limits' && <LimitsTab limits={props.limits} setLimits={props.setLimits} t={t} />}
          </div>
        </div>
      </div>
    </section>
  )
}
