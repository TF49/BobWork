/** Cost section of the Session panel: what the task, the conversation with its subagents, spent through Bob API. */

import { useEffect, type ReactNode } from 'react'
import { HoverCard, HoverCardGroup, IconDataOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRenderFactories, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { BobTaskRequest } from '../types.ts'
import { formatCount, formatMoney, formatTime } from './format.ts'
import type { NS } from './locales.ts'
import type { createFoldStore } from './fold-store.ts'
import type { TaskCostViews } from './task-source.ts'
import css from './TaskCost.module.css'

/** The mirrored costs and the watch operation the section receives. */
export interface TaskCostInjected {
  readonly hooks: { readonly bobUsageTasks: SnapshotStore<TaskCostViews> }
  /** Watch a Session's cost until the returned release runs. */
  readonly watch: (sessionId: SessionId) => () => void
}

/** Full props of the Cost section. */
export type TaskCostProps =
  PropsRuntime<'conversation.session.panel.section'>
  & PropsRenderFactories
  & InjectFace<TaskCostInjected>
  & PropsStore<ReturnType<typeof createFoldStore>>
  & PropsLocale<typeof NS>

/** Full props of the total beside the section title. */
export type TaskCostTotalProps =
  PropsRuntime<'conversation.session.panel.section.actions'>
  & InjectFace<Pick<TaskCostInjected, 'hooks'>>
  & PropsLocale<typeof NS>

/** Rows the list shows before its fold control holds the rest back. */
const FOLD_LIMIT = 5

function costText(request: BobTaskRequest, currency: Parameters<typeof formatMoney>[1], t: TaskCostProps['t']): string {
  if (request.cost === undefined) return t('task.unpriced')
  return t(request.estimated ? 'task.costEstimated' : 'task.cost', { cost: formatMoney(request.cost, currency) })
}

/**
 * Render what the Session's task spent: a summary line, a note when estimates are included, and one row per model
 * request, newest first, whose hover card shows its time, tokens and request id. The list shows five rows and then a
 * fold control once that holds back two rows or more. The section renders nothing before the first answer, and
 * nothing for a task without Bob API requests.
 * @param props - Session id, the mirrored costs, the fold store, and copy.
 * @returns the section body, or null.
 */
export function TaskCost(props: TaskCostProps): ReactNode {
  const { sessionId, watch, useBobUsageTasks, useStore, actions, renderFactorySlot, t } = props
  useEffect(() => watch(sessionId), [sessionId, watch])
  const view = useBobUsageTasks(views => views[sessionId])
  const unfolded = useStore(state => state.unfolded)
  if (view === undefined || view.state === 'loading' || view.cost === undefined) return null
  const cost = view.cost
  if (cost.status !== 'ready') {
    return cost.status === 'signed-out' ? <p className={css.note}>{t('task.signedOut')}</p> : null
  }
  if (cost.requests.length === 0) return null
  const newest = [...cost.requests].reverse()
  const foldable = newest.length > FOLD_LIMIT + 1
  const shown = foldable && !unfolded ? newest.slice(0, FOLD_LIMIT) : newest
  const label = unfolded ? t('task.less') : t('task.more', { count: newest.length - FOLD_LIMIT })
  return (
    <div className={css.body} data-bob-usage-task="">
      <p className={css.summary}>{t('task.summary', { count: cost.requests.length, cost: formatMoney(cost.total, cost.currency) })}</p>
      {cost.estimated && <p className={css.note} title={t('task.estimatedDetail')}>{t('task.estimated')}</p>}
      <HoverCardGroup>
        <ul className={css.list}>
          {shown.map(request => (
            <li key={request.requestId} className={css.item}>
              <HoverCard grouped
                content={renderFactorySlot('conversation.session.panel.details', {
                  title: request.model,
                  lines: [
                    t('task.details', { time: formatTime(request.at), input: formatCount(request.inputTokens), output: formatCount(request.outputTokens) }),
                    t('task.requestId', { id: request.requestId }),
                    ...request.estimated ? [t('task.estimatedDetail')] : [],
                  ],
                })}
                anchor={(
                  <div data-session-panel-row="" data-bob-usage-request={request.requestId}>
                    <span data-row-part="body" tabIndex={0}>
                      <span data-row-part="icon" aria-hidden="true"><IconDataOutlineRegular size={16} /></span>
                      <span data-row-part="content">{request.model}</span>
                      <span className={css.cost}>{costText(request, cost.currency, t)}</span>
                    </span>
                  </div>
                )} />
            </li>
          ))}
        </ul>
      </HoverCardGroup>
      {foldable && renderFactorySlot('conversation.session.panel.fold', {
        expanded: unfolded,
        label,
        name: t('task.foldName', { label }),
        onToggle: () => { actions.unfoldedSet(!unfolded) },
      })}
    </div>
  )
}

/**
 * Render the task's total beside the section title.
 * @param props - Session id and the mirrored costs.
 * @returns the total, or null before one is known or without requests.
 */
export function TaskCostTotal(props: TaskCostTotalProps): ReactNode {
  const view = props.useBobUsageTasks(views => views[props.sessionId])
  const cost = view === undefined || view.state === 'loading' ? undefined : view.cost
  if (cost?.status !== 'ready' || cost.requests.length === 0) return null
  return <span className={css.total}>{formatMoney(cost.total, cost.currency)}</span>
}
