/**
 * Models page card naming the models a task uses: the default model each new conversation starts with, whose model
 * plans the task, and the execution model, the default model of the subagents it starts.
 */
import { useId, useState, useSyncExternalStore } from 'react'
import { IconChevronDownOutlineRegular, Menu, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { BobDefaultModel, BobModelCatalog, BobModelChoice } from '@deepseek-ai/dsh-bob-account/types'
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

/** Props of {@link ModelRolesCard}. */
export type ModelRolesCardProps = PropsLocale<'settings.account'> & {
  /** The subagent model settings, which hold the execution model. */
  form: ExecutionModelForm
  /** The models the account's key offers, by route. */
  catalog: BobModelCatalog
  /** The provider id of each route. */
  providers: Readonly<Record<keyof BobModelCatalog, string>>
  /** The model new conversations start with; absent while the Host serves no default model. */
  defaultModel: BobDefaultModel | undefined
  /**
   * Save the default model.
   * @param choice - a model the account offers, or null to follow the model last chosen in a conversation.
   * @returns whether the choice landed. Rejects when the Host is unreachable.
   */
  chooseDefault: (choice: BobModelChoice | null) => Promise<boolean>
}

/** Routes in display order, each with the dictionary key of its heading. */
const ROUTES: readonly (readonly [keyof BobModelCatalog, ModelKeysKey])[] = [
  ['claude', 'keysModelsClaude'], ['gpt', 'keysModelsGpt'], ['chat', 'keysModelsChat'],
]

/** Menu id of following the model last chosen in a conversation. */
const FOLLOW = 'follow'

const keyOf = (route: ModelRoute): string => JSON.stringify([route.provider, route.model])

/** Menu entries of every offered model under its route's heading, and the route behind each entry id. */
function modelEntries(t: ModelRolesCardProps['t'], catalog: BobModelCatalog, providers: ModelRolesCardProps['providers']) {
  const items: MenuEntry[] = []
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
  return { items, routes }
}

/** Props of {@link RoleSelect}. */
interface RoleSelectProps {
  readonly label: string
  /** The current choice as the closed menu shows it. */
  readonly value: string
  readonly items: MenuEntry[]
  readonly selectedId: string
  readonly disabled: boolean
  /** Called with an entry other than the current one. */
  readonly onSelect: (id: string) => void
}

/** One role row: its name and a menu of the models it may use. */
function RoleSelect({ label, value, items, selectedId, disabled, onSelect }: RoleSelectProps) {
  const [open, setOpen] = useState(false)
  const id = useId()
  return (
    <div className={css.role}>
      <span id={`${id}-label`} className={css.routeLabel}>{label}</span>
      <Menu
        className={css.roleMenu}
        portal align="end" autoFocus minWidthFromAnchor
        open={open} onClose={() => { setOpen(false) }}
        items={items} selectedId={selectedId}
        onSelect={(key) => {
          setOpen(false)
          if (key !== selectedId) onSelect(key)
        }}
        anchor={(
          <button type="button" className={css.roleSelect} disabled={disabled}
            aria-haspopup="menu" aria-expanded={open} aria-labelledby={`${id}-label ${id}-value`}
            onClick={() => { setOpen(!open) }}>
            <span id={`${id}-value`} className={css.roleValue}>{value}</span>
            <IconChevronDownOutlineRegular size={12} />
          </button>
        )}
      />
    </div>
  )
}

/**
 * Shows a choice of default model and of execution model. Each row shows while the Host serves its setting; the card
 * renders nothing while it serves neither.
 * @param props - locale bindings, the settings and the account's models.
 * @returns the card, or nothing.
 */
export function ModelRolesCard({ t, form, catalog, providers, defaultModel, chooseDefault }: ModelRolesCardProps) {
  const snapshot = useSyncExternalStore(listener => form.subscribe(listener), () => form.getSnapshot())
  const [savingDefault, setSavingDefault] = useState(false)
  const [defaultFailed, setDefaultFailed] = useState(false)
  const [savingExecution, setSavingExecution] = useState(false)
  const [executionFailed, setExecutionFailed] = useState(false)
  if (defaultModel === undefined && snapshot.status !== 'ready') return null

  const { items, routes } = modelEntries(t, catalog, providers)
  const nameOf = (route: ModelRoute): string =>
    routes.has(keyOf(route)) ? route.model : t('modelsExecutionUnavailable', { model: `${route.provider}/${route.model}` })

  const pickDefault = async (key: string): Promise<void> => {
    setSavingDefault(true)
    setDefaultFailed(false)
    try {
      setDefaultFailed(!await chooseDefault(routes.get(key) ?? null))
    } catch (_unreachable) {
      // The Host connection failed; the choice did not land.
      setDefaultFailed(true)
    } finally {
      setSavingDefault(false)
    }
  }

  const current = snapshot.status === 'ready' ? snapshot.value?.defaultModel : undefined
  const pickExecution = async (key: string): Promise<void> => {
    const route = routes.get(key)
    setSavingExecution(true)
    setExecutionFailed(false)
    try {
      const landed = await form.mutate([route === undefined
        ? { op: 'unset', path: ['defaultModel'] }
        : { op: 'set', path: ['defaultModel'], value: { provider: route.provider, model: route.model } }])
      setExecutionFailed(!landed)
    } catch (_unreachable) {
      // The Host connection failed; the choice did not land.
      setExecutionFailed(true)
    } finally {
      setSavingExecution(false)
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
      {defaultModel !== undefined && <RoleSelect
        label={t('modelsDefault')}
        value={defaultModel.pinned ? nameOf(defaultModel) : t('modelsDefaultFollowing', { model: nameOf(defaultModel) })}
        items={[{ id: FOLLOW, label: t('modelsDefaultFollow') }, ...items]}
        selectedId={defaultModel.pinned ? keyOf(defaultModel) : FOLLOW}
        disabled={savingDefault}
        onSelect={(key) => { void pickDefault(key) }}
      />}
      {snapshot.status === 'ready' && <RoleSelect
        label={t('modelsExecution')}
        value={current === undefined ? t('modelsExecutionSame') : nameOf(current)}
        items={[{ id: '', label: t('modelsExecutionSame') }, ...items]}
        selectedId={current === undefined ? '' : keyOf(current)}
        disabled={!snapshot.writable || savingExecution}
        onSelect={(key) => { void pickExecution(key) }}
      />}
      {defaultFailed && <p className={css.warning} role="alert">{t('modelsDefaultFailed')}</p>}
      {executionFailed && <p className={css.warning} role="alert">{t('modelsExecutionFailed')}</p>}
    </div>
  )
}
