/** Models settings page: the person chooses the account's API key that model requests use and sees its models. */
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Button, IconChevronDownOutlineRegular, IconChevronUpOutlineRegular, IconRightUpOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  BobFailure, BobKeyList, BobKeySummary, BobModelAccess, BobModelAccessReason, BobModelCatalog,
} from '@deepseek-ai/dsh-bob-account/types'
import type { PropsRuntime, PropsLocale, InjectFace } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ModelKeysKey } from './locales/model-keys.ts'
import { ApiNodeCard, type ApiNodeCardOperations } from './ApiNodeCard.tsx'
import { ExecutionModelCard, type ExecutionModelForm } from './ExecutionModelCard.tsx'
import css from './ModelKeysSection.module.css'

/** Host operations injected into the Cordis-free key page. */
export interface ModelKeysInjected extends ApiNodeCardOperations {
  /** @returns the account's keys, or why they could not be read. Rejects when the Host is unreachable. */
  listKeys: () => Promise<BobKeyList | BobFailure>
  /**
   * Use one key for model requests.
   * @param id - the key's id on the site.
   * @returns the model access with that key, or why the key could not be read. Rejects when the Host is unreachable.
   */
  selectKey: (id: number) => Promise<BobModelAccess | BobFailure>
  /** @returns the current model access. Rejects when the Host is unreachable. */
  getModelAccess: () => Promise<BobModelAccess>
  /** @returns the model access after the key was checked again. Rejects when the Host is unreachable. */
  retryModelAccess: () => Promise<BobModelAccess>
  /** The subagents' default model setting, which the page shows as the execution model. */
  executionModel: ExecutionModelForm
}

/** Props assembled by the `settings.section` slot. */
export type ModelKeysSectionProps =
  PropsRuntime<'settings.section'> & PropsLocale<'settings.account'> & InjectFace<ModelKeysInjected>

/** Delay between reads while the Host is still checking the key. */
const PREPARING_POLL_MS = 1200
/** Reads of a check that stays unfinished before the page stops asking. */
const PREPARING_POLL_LIMIT = 50

/** Dictionary key of the explanation of each reason the account's models cannot be used. */
export const REASON_COPY: Record<BobModelAccessReason, ModelKeysKey> = {
  'network': 'keysReasonNetwork',
  'key-status-unknown': 'keysReasonStatusUnknown',
  'key-unusable': 'keysReasonUnusable',
  'key-creation-pending': 'keysReasonCreationPending',
  'key-duplicated': 'keysReasonDuplicated',
  'key-refused': 'keysReasonRefused',
  'no-models': 'keysReasonNoModels',
  'storage': 'keysReasonStorage',
}

/** Model routes in display order, each with the dictionary key of its heading. */
const ROUTES: readonly (readonly [keyof BobModelCatalog, ModelKeysKey])[] = [
  ['claude', 'keysModelsClaude'], ['gpt', 'keysModelsGpt'], ['chat', 'keysModelsChat'],
]

type Keys = { status: 'loading' } | { status: 'failed'; message: string } | BobKeyList

/**
 * The page reads the keys when it opens and lists the models of the key in use. The keys sit in a folded Advanced
 * part, which opens by itself when the keys cannot be read or the key in use needs attention. Choosing a key makes
 * the Host use it and lists its models.
 * @param props - locale bindings and the injected Host operations.
 * @returns the page.
 */
export function ModelKeysSection(
  { t, listKeys, selectKey, getModelAccess, retryModelAccess, listApiNodes, selectApiNode, executionModel }: ModelKeysSectionProps,
) {
  const [keys, setKeys] = useState<Keys>({ status: 'loading' })
  const [access, setAccess] = useState<BobModelAccess | undefined>()
  const [pending, setPending] = useState<number | 'retry' | undefined>()
  // Every request carries the number of the load or choice it belongs to; a superseded answer is dropped.
  const generation = useRef(0)

  const load = useCallback(async () => {
    const current = ++generation.current
    setKeys({ status: 'loading' })
    try {
      const [listed, state] = await Promise.all([listKeys(), getModelAccess()])
      if (current !== generation.current) return
      setKeys(listed.status === 'listed' ? listed : { status: 'failed', message: listed.message })
      setAccess(state)
    } catch (_unreachable) {
      // The Host connection failed; the page shows its retry.
      if (current === generation.current) setKeys({ status: 'failed', message: '' })
    }
  }, [listKeys, getModelAccess])

  useEffect(() => {
    void load()
    return () => { generation.current++ }
  }, [load])

  // The Host may still be checking the key, right after sign-in or after a choice made elsewhere.
  useEffect(() => {
    if (access?.status !== 'preparing' || pending !== undefined) return
    const current = generation.current
    let reads = 0
    const timer = setInterval(() => {
      if (++reads > PREPARING_POLL_LIMIT) {
        clearInterval(timer)
        return
      }
      void getModelAccess().then((state) => {
        if (current === generation.current) setAccess(state)
      }).catch((_unreachable: unknown) => {
        // The next read reports the state; a lost read changes nothing shown.
      })
    }, PREPARING_POLL_MS)
    return () => { clearInterval(timer) }
  }, [access?.status, pending, getModelAccess])

  const choose = async (key: BobKeySummary, listed: BobKeyList) => {
    if (pending !== undefined || key.selected) return
    const current = ++generation.current
    setPending(key.id)
    try {
      const result = await selectKey(key.id)
      if (current !== generation.current) return
      if (result.status === 'failed') {
        setKeys({ status: 'failed', message: result.message })
        return
      }
      setAccess(result)
      setKeys({ ...listed, keys: listed.keys.map(item => ({ ...item, selected: item.id === key.id })) })
    } catch (_unreachable) {
      // The Host connection failed; the page shows its retry.
      if (current === generation.current) setKeys({ status: 'failed', message: '' })
    } finally {
      if (current === generation.current) setPending(undefined)
    }
  }

  // The check is offered only while nothing is pending.
  const retry = async () => {
    const current = ++generation.current
    setPending('retry')
    try {
      const state = await retryModelAccess()
      if (current === generation.current) setAccess(state)
    } catch (_unreachable) {
      // The Host connection failed; the page shows its retry.
      if (current === generation.current) setKeys({ status: 'failed', message: '' })
    } finally {
      if (current === generation.current) setPending(undefined)
    }
  }

  const [advanced, setAdvanced] = useState(false)
  const keysNeedAttention = keys.status === 'failed' || access?.status === 'needs-attention'
  useEffect(() => { if (keysNeedAttention) setAdvanced(true) }, [keysNeedAttention])

  const signedOut = access?.status === 'signed-out'
  const catalog = access?.status === 'ready' ? access.catalog : undefined
  const checking = pending !== undefined || access?.status === 'preparing'
  return (
    <section className={css.section} aria-label={t('keysNav')}>
      {signedOut && <p className={css.note} role="status">{t('keysSignedOut')}</p>}
      {!signedOut && access !== undefined && <div className={css.card}>
        <div className={css.header}>
          <span className={css.title}>{t('keysModelsTitle')}</span>
          {catalog !== undefined && !checking
            && <span className={css.count}>{t('keysModelsCount', { count: access.models ?? 0 })}</span>}
        </div>
        {checking && <p className={css.note} role="status">{t('keysModelsLoading')}</p>}
        {!checking && access.status === 'needs-attention' && <div className={css.attention} role="alert">
          <p className={css.warning}>{t(REASON_COPY[access.reason ?? 'network'])}</p>
          {access.message !== undefined && access.message !== '' && <p className={css.note}>{access.message}</p>}
          <Button variant="outline" onClick={() => { void retry() }}>{t('keysRetry')}</Button>
        </div>}
        {!checking && catalog !== undefined && ROUTES.map(([route, label]) => catalog[route].length > 0 && (
          <div key={route} className={css.route}>
            <span className={css.routeLabel}>{t(label)}</span>
            <ul className={css.models}>
              {catalog[route].map(model => <li key={model} className={css.model}>{model}</li>)}
            </ul>
          </div>
        ))}
      </div>}
      {!checking && catalog !== undefined && access?.providers !== undefined
        && <ExecutionModelCard t={t} form={executionModel} catalog={catalog} providers={access.providers} />}
      {!signedOut && access !== undefined
        && <ApiNodeCard t={t} listApiNodes={listApiNodes} selectApiNode={selectApiNode} trouble={access.connectionTrouble === true} />}
      {!signedOut && <button type="button" className={css.advanced} aria-expanded={advanced}
        onClick={() => { setAdvanced(open => !open) }}>
        {t('keysAdvanced')}
        {advanced ? <IconChevronUpOutlineRegular size={12} /> : <IconChevronDownOutlineRegular size={12} />}
      </button>}
      {!signedOut && advanced && <div className={css.card}>
        <div className={css.header}>
          <div className={css.headerCopy}>
            <span className={css.title}>{t('keysTitle')}</span>
            <span className={css.description}>{t('keysDescription')}</span>
          </div>
          <Button variant="outline" disabled={keys.status === 'loading' || pending !== undefined}
            onClick={() => { void load() }}>{t('keysRefresh')}</Button>
        </div>
        {keys.status === 'loading' && <p className={css.note} role="status">{t('keysLoading')}</p>}
        {keys.status === 'failed' && <p className={css.warning} role="alert">
          {keys.message === '' ? t('keysFailed') : keys.message}
        </p>}
        {keys.status === 'listed' && keys.keys.length === 0
          && <p className={css.note} role="status">{t('keysEmpty')}</p>}
        {keys.status === 'listed' && keys.keys.length > 0 && <div className={css.keys} role="radiogroup" aria-label={t('keysTitle')}>
          {keys.keys.map(key => (
            <button key={key.id} type="button" role="radio" aria-checked={key.selected} className={css.key}
              data-selected={key.selected} data-busy={pending === key.id}
              disabled={(pending !== undefined && pending !== key.id) || (!key.usable && !key.selected)}
              onClick={() => { void choose(key, keys) }}>
              <span className={css.radio} aria-hidden="true" />
              <span className={css.keyCopy}>
                <span className={css.keyName}>{key.name}</span>
                <span className={css.keyMeta}>
                  {key.group === '' ? t('keysNoGroup') : t('keysGroup', { group: key.group })}
                  {key.own && <span className={css.badge}>{t('keysOwn')}</span>}
                </span>
              </span>
              {!key.usable && <span className={css.unusable}>{t('keysUnusable')}</span>}
              {key.selected && <span className={css.inUse}>{t('keysInUse')}</span>}
            </button>
          ))}
        </div>}
        {keys.status === 'listed' && keys.truncated
          && <p className={css.note}>{t('keysTruncated', { count: keys.keys.length })}</p>}
        {access !== undefined && <a className={css.link} href={access.keysUrl} target="_blank" rel="noreferrer">
          {t('keysManage')}<IconRightUpOutlineRegular size={12} />
        </a>}
      </div>}
    </section>
  )
}
