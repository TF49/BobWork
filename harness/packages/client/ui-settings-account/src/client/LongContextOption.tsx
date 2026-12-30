/**
 * Long context of a conversation: the model menu's row and settings pane, and the note under a turn billed at the
 * second price. They show only for a model billed at a higher price past an input length.
 */
import { useCallback, useEffect, useId, useState } from 'react'
import { IconChevronRightOutlineRegular, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ModelSelectionProjection } from '@deepseek-ai/dsh-agent/types'
import type { BobModelAccess, BobModelTiers, BobUsagePrice } from '@deepseek-ai/dsh-bob-account/types'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type {} from '@deepseek-ai/dsh-token-meter/client'
import css from './LongContextOption.module.css'

/** Registration key of the pane, which the row opens. */
export const LONG_CONTEXT_PANE = 'long-context'

/** Host operations of the row and the pane. */
export interface LongContextInjected {
  getModelAccess: () => Promise<BobModelAccess>
}

/** Host operations of the pane alone. */
export interface LongContextPaneInjected extends LongContextInjected {
  /** Open or close long context for the pane's conversation; rejects when the Host did not record it. */
  setLongContext: (enabled: boolean) => Promise<void>
}

type Copy = PropsLocale<'settings.account'>

/** Props assembled by the `conversation.input.model.options` slot. */
export type LongContextOptionProps = PropsRuntime<'conversation.input.model.options'> & Copy & InjectFace<LongContextInjected>
/** Props assembled by the `conversation.input.model.pane` slot. */
export type LongContextPaneProps = PropsRuntime<'conversation.input.model.pane'> & Copy & InjectFace<LongContextPaneInjected>
/** Props assembled by the `conversation.chat.turnTail` slot. */
export type LongContextNoteProps = PropsRuntime<'conversation.chat.turnTail'> & Copy

/** The token count in thousands, as the model list writes it. */
function thousands(tokens: number): string {
  return `${String(Math.round(tokens / 1000))}K`
}

/** Tokens past a limit, rounded up so that they read as more than it. */
function above(tokens: number): string {
  return `${String(Math.ceil(tokens / 1000))}K`
}

/** The tiers of the model the conversation's next request goes to; undefined for a model with one price. */
function useTiers(getModelAccess: () => Promise<BobModelAccess>, selection: ModelSelectionProjection | undefined):
  BobModelTiers | undefined {
  const [access, setAccess] = useState<BobModelAccess | undefined>()
  useEffect(() => {
    let live = true
    getModelAccess().then((state) => { if (live) setAccess(state) }, (_unreachable: unknown) => {
      // The row stays hidden, and the menu's own catalog error reports the unreachable Host.
    })
    return () => { live = false }
  }, [getModelAccess])
  const route = selection?.next ?? selection?.lastUsed ?? access?.defaultModel
  if (route === undefined || !Object.values(access?.providers ?? {}).includes(route.provider)) return undefined
  return access?.tiers?.[route.model]
}

/**
 * Show whether long context is open and lead to its settings.
 * @param props - session projections, pane navigation, copy and the account's model access.
 * @returns the row, or nothing for a subagent and for a model with one price.
 */
export function LongContextOption(props: LongContextOptionProps) {
  const addressedChild = props.useSession(snapshot => snapshot.subagent !== null)
  const listedChild = props.useSessions(state => state.byId[props.sessionId]?.origin === 'subagent')
  if (addressedChild || listedChild) return null
  return <LongContextRow {...props} />
}

function LongContextRow({ useProjection, locked, openPane, getModelAccess, t }: LongContextOptionProps) {
  const longContext = useProjection('longContext')
  const current = useTiers(getModelAccess, useProjection('modelSelection'))
  if (longContext === undefined || current === undefined) return null
  return (
    <button type="button" role="menuitem" className={css.summary} data-model-menu-pane={LONG_CONTEXT_PANE} disabled={locked}
      onClick={() => { openPane({ key: LONG_CONTEXT_PANE, title: t('longContext') }) }}>
      <span className={css.summaryLabel}>{t('longContext')}</span>
      <span className={css.state}>{t(longContext.enabled ? 'longContextOn' : 'longContextOff')}</span>
      <IconChevronRightOutlineRegular className={css.chevron} aria-hidden="true" />
    </button>
  )
}

function Rate({ label, price, rate, t }: {
  label: string
  price: Extract<BobUsagePrice, { unit: 'million-tokens' }>
  rate: { readonly input: number; readonly output: number }
  t: Copy['t']
}) {
  const money = (amount: number): string => new Intl.NumberFormat(undefined, {
    style: 'currency', currency: price.currency, currencyDisplay: 'narrowSymbol', minimumFractionDigits: 0, maximumFractionDigits: 4,
  }).format(amount)
  return (
    <div className={css.rate}>
      <dt>{label}</dt>
      <dd>{t('longContextRate', { input: money(rate.input), output: money(rate.output) })}</dd>
    </div>
  )
}

/**
 * Switch long context for the conversation, with the limit and both prices beside it.
 * @param props - session projections, copy, failure report and the Host operations.
 * @returns the pane's content, or nothing for a model with one price.
 */
export function LongContextPane({ useProjection, locked, reportFailure, getModelAccess, setLongContext, t }: LongContextPaneProps) {
  const longContext = useProjection('longContext')
  const pressure = useProjection('contextPressure')
  const current = useTiers(getModelAccess, useProjection('modelSelection'))
  const [pending, setPending] = useState(false)
  const descriptionId = useId()
  const select = useCallback((enabled: boolean): void => {
    setPending(true)
    setLongContext(enabled).catch(() => { reportFailure(t('longContextFailed')) }).finally(() => { setPending(false) })
  }, [setLongContext, reportFailure, t])
  if (longContext === undefined || current === undefined) return null
  const { inputLimit, price } = current
  const limit = thousands(inputLimit)
  const used = pressure?.projectedTokens ?? pressure?.pressureTokens ?? 0
  return (
    <div className={css.pane}>
      <div className={css.row}>
        <span className={css.label}>{t('longContext')}</span>
        <Switch className={css.toggle} checked={longContext.enabled} disabled={locked || pending} label={t('longContext')} onChange={select} autoFocus describedBy={descriptionId} />
      </div>
      <div id={descriptionId} className={css.description}>
        <p>{t('longContextLimit', { limit })}</p>
        <p>{t('longContextOpen', { limit })}</p>
        {longContext.enabled && used > inputLimit && <p className={css.warning}>{t('longContextClosing', { used: above(used) })}</p>}
      </div>
      {price?.unit === 'million-tokens' && price.longInput !== undefined && (
        <dl className={css.rates} aria-label={t('longContextRates')}>
          <div className={css.ratesTitle} aria-hidden="true">{t('longContextRates')}</div>
          <Rate label={t('longContextFirst')} price={price} rate={price} t={t} />
          <Rate label={t('longContextSecond')} price={price} rate={price.longInput} t={t} />
        </dl>
      )}
    </div>
  )
}

/**
 * Say that a request of the turn was billed at the second price although long context was off.
 * @param props - the turn, session projections and copy.
 * @returns the note, or nothing for a turn that stayed within the limit.
 */
export function LongContextNote({ turn, useProjection, t }: LongContextNoteProps) {
  const overrun = useProjection('longContext', state => state?.overruns.find(entry => entry.turn === turn.turn))
  if (overrun === undefined) return null
  return <p className={css.note}>{t('longContextOverrun', { tokens: above(overrun.tokens), limit: thousands(overrun.limit) })}</p>
}
