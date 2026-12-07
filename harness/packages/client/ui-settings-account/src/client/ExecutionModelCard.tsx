/**
 * Models page card naming the two models a task uses: the planning model is the one each conversation selects, and
 * the execution model is the default model of the subagents it starts.
 */
import { useId, useState, useSyncExternalStore } from 'react'
import { IconChevronDownOutlineRegular, Menu, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { BobModelCatalog } from '@deepseek-ai/dsh-bob-account/types'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { ModelKeysKey } from './locales/model-keys.ts'
import css from './ModelKeysSection.module.css'

/** Settings namespace of the subagents' default model. */
export const EXECUTION_MODEL_NAMESPACE = 'subagent-model-selection-settings'

/** One provider and model a model selection names. */
export interface ModelRoute {
  readonly provider: string
  readonly model: string
}

/** The part of the subagent model settings this card reads and writes. */
export type ExecutionModelForm = Pick<ConfigForm<{ defaultModel?: ModelRoute }>, 'getSnapshot' | 'subscribe' | 'mutate'>

/** Props of {@link ExecutionModelCard}. */
export type ExecutionModelCardProps = PropsLocale<'settings.account'> & {
  /** The subagent model settings. */
  form: ExecutionModelForm
  /** The models the account's key offers, by route. */
  catalog: BobModelCatalog
  /** The provider id of each route. */
  providers: Readonly<Record<keyof BobModelCatalog, string>>
}

/** Routes in display order, each with the dictionary key of its heading. */
const ROUTES: readonly (readonly [keyof BobModelCatalog, ModelKeysKey])[] = [
  ['claude', 'keysModelsClaude'], ['gpt', 'keysModelsGpt'], ['chat', 'keysModelsChat'],
]

const keyOf = (route: ModelRoute): string => JSON.stringify([route.provider, route.model])

/**
 * Shows the planning model and a choice of execution model; renders nothing while the Host does not serve the
 * subagent model settings.
 * @param props - locale bindings, the settings and the account's models.
 * @returns the card, or nothing.
 */
export function ExecutionModelCard({ t, form, catalog, providers }: ExecutionModelCardProps) {
  const snapshot = useSyncExternalStore(listener => form.subscribe(listener), () => form.getSnapshot())
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const id = useId()
  if (snapshot.status !== 'ready') return null

  const current = snapshot.value?.defaultModel
  const items: MenuEntry[] = [{ id: '', label: t('modelsExecutionSame') }]
  const routes = new Map<string, ModelRoute>()
  for (const [kind, heading] of ROUTES) {
    if (catalog[kind].length === 0) continue
    items.push({ type: 'label', id: `route:${kind}`, text: t(heading) })
    for (const model of catalog[kind]) {
      const route = { provider: providers[kind], model }
      routes.set(keyOf(route), route)
      items.push({ id: keyOf(route), label: model })
    }
  }
  const selectedId = current === undefined ? '' : keyOf(current)
  const label = current === undefined
    ? t('modelsExecutionSame')
    : routes.has(selectedId) ? current.model : t('modelsExecutionUnavailable', { model: `${current.provider}/${current.model}` })

  const choose = async (key: string): Promise<void> => {
    setOpen(false)
    if (key === selectedId) return
    const route = routes.get(key)
    setSaving(true)
    setFailed(false)
    try {
      const landed = await form.mutate([route === undefined
        ? { op: 'unset', path: ['defaultModel'] }
        : { op: 'set', path: ['defaultModel'], value: { provider: route.provider, model: route.model } }])
      setFailed(!landed)
    } catch (_unreachable) {
      // The Host connection failed; the choice did not land.
      setFailed(true)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className={css.card}>
      <div className={css.header}>
        <div className={css.headerCopy}>
          <span className={css.title}>{t('modelsRolesTitle')}</span>
          <span className={css.description}>{t('modelsRolesDescription')}</span>
        </div>
      </div>
      <div className={css.role}>
        <span className={css.routeLabel}>{t('modelsPlanning')}</span>
        <span className={css.roleValue}>{t('modelsPlanningValue')}</span>
      </div>
      <div className={css.role}>
        <span id={`${id}-label`} className={css.routeLabel}>{t('modelsExecution')}</span>
        <Menu
          className={css.roleMenu}
          portal align="end" autoFocus minWidthFromAnchor
          open={open} onClose={() => { setOpen(false) }}
          items={items} selectedId={selectedId}
          onSelect={(key) => { void choose(key) }}
          anchor={(
            <button type="button" className={css.roleSelect} disabled={!snapshot.writable || saving}
              aria-haspopup="menu" aria-expanded={open} aria-labelledby={`${id}-label ${id}-value`}
              onClick={() => { setOpen(!open) }}>
              <span id={`${id}-value`} className={css.roleValue}>{label}</span>
              <IconChevronDownOutlineRegular size={12} />
            </button>
          )}
        />
      </div>
      {failed && <p className={css.warning} role="alert">{t('modelsExecutionFailed')}</p>}
    </div>
  )
}
