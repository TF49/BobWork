/** Model-menu row of the Bob API account: why the account's models are missing, and a refresh of the model list. */
import { useEffect, useState } from 'react'
import { IconRefreshOutlineRegular, MenuItemButton } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { BobModelAccess } from '@deepseek-ai/dsh-bob-account/types'
import type { InjectFace, OwnerOf, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-model-selection/client'
import { REASON_COPY, type ModelKeysInjected } from './ModelKeysSection.tsx'
import css from './ModelKeysSection.module.css'

/** Props assembled by the `conversation.input.model.options` slot. */
export type ModelAccessOptionProps =
  OwnerOf<'conversation.input.model.options'> & PropsLocale<'settings.account'>
  & InjectFace<Pick<ModelKeysInjected, 'getModelAccess' | 'retryModelAccess'>>

/**
 * Reads the model access when the menu opens. While the account is signed in the row refreshes the model list and
 * prices; its label says why the account's models cannot be used, or that recent requests failed to connect.
 * @param props - menu controls, locale bindings and the injected Host operations.
 * @returns the row, or nothing while signed out or before the access is read.
 */
export function ModelAccessOption({ t, locked, reportFailure, getModelAccess, retryModelAccess }: ModelAccessOptionProps) {
  const [access, setAccess] = useState<BobModelAccess | undefined>()
  const [refreshing, setRefreshing] = useState(false)

  useEffect(() => {
    let live = true
    getModelAccess().then((state) => { if (live) setAccess(state) }, () => {
      // The Host is unreachable; the row stays hidden and the menu's own catalog error reports it.
    })
    return () => { live = false }
  }, [getModelAccess])

  if (access === undefined || access.status === 'signed-out') return null
  const problem = access.status === 'needs-attention'
    ? t('keysMenuUnavailable', { reason: t(REASON_COPY[access.reason ?? 'network']) })
    : access.connectionTrouble === true ? t('keysMenuTrouble') : undefined

  const refresh = (): void => {
    setRefreshing(true)
    retryModelAccess().then((state) => {
      setAccess(state)
      if (state.status === 'needs-attention') reportFailure(t('keysMenuUnavailable', { reason: t(REASON_COPY[state.reason ?? 'network']) }))
    }, () => { reportFailure(t('keysMenuRefreshFailed')) }).finally(() => { setRefreshing(false) })
  }

  return (
    <MenuItemButton icon={<IconRefreshOutlineRegular />} disabled={locked || refreshing} onSelect={refresh}>
      <span className={css.menuRow}>
        <span>{t(refreshing ? 'keysMenuRefreshing' : 'keysMenuRefresh')}</span>
        {problem === undefined ? null : <span className={css.menuProblem}>{problem}</span>}
      </span>
    </MenuItemButton>
  )
}
