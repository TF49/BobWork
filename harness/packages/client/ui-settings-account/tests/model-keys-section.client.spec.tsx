// @vitest-environment jsdom
/** Models settings page: the account's keys, the choice of one, and the models of the chosen key. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { BobDefaultModel, BobKeySummary, BobModelAccess, BobModelCatalog } from '@deepseek-ai/dsh-bob-account/types'
import { changesOf, ModelKeysSection, type ModelKeysInjected } from '../src/client/ModelKeysSection.tsx'
import type { ExecutionModelForm, ModelRoute } from '../src/client/ModelRolesCard.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

const KEYS_URL = 'https://site.example/keys'
const key = (id: number, name: string, group: string, rest: Partial<BobKeySummary> = {}): BobKeySummary =>
  ({ id, name, group, usable: true, selected: false, own: false, ...rest })
const ready = (keyId: number, catalog: BobModelCatalog, defaultModel?: BobDefaultModel): BobModelAccess => ({
  status: 'ready', keyId, keysUrl: KEYS_URL, catalog,
  models: catalog.claude.length + catalog.gpt.length + catalog.chat.length,
  providers: { claude: 'bob-claude', gpt: 'bob-gpt', chat: 'bob' },
  ...defaultModel === undefined ? {} : { defaultModel },
})

type ExecutionSnapshot = ReturnType<ExecutionModelForm['getSnapshot']>

/** The model route a settings write carries. */
function routeOf(value: unknown): ModelRoute | undefined {
  if (typeof value !== 'object' || value === null || !('provider' in value) || !('model' in value)) return undefined
  return typeof value.provider === 'string' && typeof value.model === 'string' ? { provider: value.provider, model: value.model } : undefined
}

/** A settings form holding the subagents' default model; `mutate` applies the write unless told to refuse it. */
function executionForm(defaultModel?: ModelRoute, status: ExecutionSnapshot['status'] = 'ready') {
  const listeners = new Set<() => void>()
  let snapshot: ExecutionSnapshot = {
    status, value: defaultModel === undefined ? {} : { defaultModel }, base: undefined, user: undefined, revision: 1, writable: true,
  }
  const form = {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    mutate: vi.fn(async (ops: Parameters<ExecutionModelForm['mutate']>[0]) => {
      const [op] = ops
      const route = op?.op === 'set' ? routeOf(op.value) : undefined
      snapshot = { ...snapshot, value: route === undefined ? {} : { defaultModel: route } }
      for (const listener of listeners) listener()
      return true
    }),
  }
  return form
}
const t = (name: keyof typeof en, values: Record<string, string | number> = {}): string =>
  Object.entries(values).reduce<string>((text, [field, value]) => text.replace(`{${field}}`, String(value)), en[name])

async function mount(operations: Partial<ModelKeysInjected>) {
  const injected: ModelKeysInjected = {
    listKeys: vi.fn(async () => ({ status: 'listed' as const, keys: [], truncated: false })),
    selectKey: vi.fn(async () => ready(1, { claude: [], gpt: [], chat: [] })),
    getModelAccess: vi.fn(async () => ready(1, { claude: [], gpt: [], chat: [] })),
    retryModelAccess: vi.fn(async () => ready(1, { claude: [], gpt: [], chat: [] })),
    setDefaultModel: vi.fn(async () => ready(1, { claude: [], gpt: [], chat: [] })),
    listApiNodes: vi.fn(async () => ({ status: 'listed' as const, nodes: [{ id: '', name: '', origin: 'https://site.example', selected: true }] })),
    selectApiNode: vi.fn(async () => ({ status: 'listed' as const, nodes: [] })),
    executionModel: executionForm(),
    ...operations,
  }
  // The slot runtime supplies more props than this component reads.
  const Section = ModelKeysSection as (props: ModelKeysInjected & { t: typeof t }) => ReturnType<typeof ModelKeysSection>
  await act(async () => { render(<Section t={t} {...injected} />) })
  return injected
}

/** Unfold the key choice, which starts folded while the key in use works. */
function openAdvanced() {
  const toggle = screen.getByRole('button', { name: en.keysAdvanced })
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(toggle)
}

it('lists the account keys when the page opens and shows the models of the key in use', async () => {
  await mount({
    listKeys: async () => ({
      status: 'listed', truncated: false,
      keys: [key(1, 'Own key', 'auto', { selected: true, own: true }), key(2, 'Claude only', 'claude'), key(3, 'Old key', '', { usable: false })],
    }),
    getModelAccess: async () => ready(1, { claude: ['claude-sonnet-4-5'], gpt: ['gpt-5'], chat: ['glm-4.6'] }),
  })
  // The models come first; the keys stay folded until asked for.
  expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual(['claude-sonnet-4-5', 'gpt-5', 'glm-4.6'])
  expect(screen.queryByRole('radiogroup')).toBeNull()
  openAdvanced()
  const rows = screen.getAllByRole('radio')
  expect(rows.map(row => row.textContent)).toEqual([
    'Own keyGroup: autoCreated by this appIn use', 'Claude onlyGroup: claude', 'Old keyNo groupUnavailable',
  ])
  expect(rows.map(row => row.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false'])
  // A key the site reports unusable cannot be chosen.
  expect(rows.map(row => row.hasAttribute('disabled'))).toEqual([false, false, true])
  expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual(['claude-sonnet-4-5', 'gpt-5', 'glm-4.6'])
  expect(screen.getByText('3 models')).toBeTruthy()
  expect(screen.getByRole('link', { name: en.keysManage }).getAttribute('href')).toBe(KEYS_URL)
})

it('uses the chosen key and replaces the listed models with that key\'s models', async () => {
  const selectKey = vi.fn(async () => ready(2, { claude: ['claude-opus-4-1'], gpt: [], chat: [] }))
  await mount({
    listKeys: async () => ({ status: 'listed', truncated: false, keys: [key(1, 'Own key', 'auto', { selected: true }), key(2, 'Claude only', 'claude')] }),
    getModelAccess: async () => ready(1, { claude: [], gpt: ['gpt-5'], chat: [] }),
    selectKey,
  })
  openAdvanced()
  await act(async () => { fireEvent.click(screen.getByRole('radio', { name: /Claude only/u })) })
  expect(selectKey).toHaveBeenCalledExactlyOnceWith(2)
  expect(screen.getAllByRole('radio').map(row => row.getAttribute('aria-checked'))).toEqual(['false', 'true'])
  expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual(['claude-opus-4-1'])
})

it('does not ask the Host again for the key already in use', async () => {
  const selectKey = vi.fn(async () => ready(1, { claude: [], gpt: [], chat: [] }))
  await mount({
    listKeys: async () => ({ status: 'listed', truncated: false, keys: [key(1, 'Own key', 'auto', { selected: true })] }),
    selectKey,
  })
  openAdvanced()
  await act(async () => { fireEvent.click(screen.getByRole('radio')) })
  expect(selectKey).not.toHaveBeenCalled()
})

it('explains a key without models and checks it again on request', async () => {
  const retryModelAccess = vi.fn(async () => ready(4, { claude: [], gpt: [], chat: ['glm-4.6'] }))
  await mount({
    listKeys: async () => ({ status: 'listed', truncated: false, keys: [key(4, 'No group', '', { selected: true })] }),
    getModelAccess: async () => ({ status: 'needs-attention', reason: 'no-models', message: 'site said no', keyId: 4, keysUrl: KEYS_URL }),
    retryModelAccess,
  })
  expect(screen.getByRole('alert').textContent).toBe(`${en.keysReasonNoModels}site said no${en.keysRetry}`)
  // A key that needs attention unfolds the key choice by itself.
  expect(screen.getByRole('button', { name: en.keysAdvanced }).getAttribute('aria-expanded')).toBe('true')
  expect(screen.getByRole('radio', { name: /No group/u })).toBeTruthy()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.keysRetry })) })
  expect(retryModelAccess).toHaveBeenCalledOnce()
  expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual(['glm-4.6'])
})

it('shows the site message when the keys cannot be read, and reads them again on refresh', async () => {
  const listKeys = vi.fn<ModelKeysInjected['listKeys']>()
    .mockResolvedValueOnce({ status: 'failed', code: 'rejected', message: 'too many requests' })
    .mockResolvedValueOnce({ status: 'listed', truncated: true, keys: [key(1, 'Own key', 'auto', { selected: true })] })
  await mount({ listKeys })
  expect(screen.getByRole('alert').textContent).toBe('too many requests')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.keysRefresh })) })
  expect(screen.getAllByRole('radio')).toHaveLength(1)
  expect(screen.getByText('Only the first 1 keys are listed.')).toBeTruthy()
})

it('reports a lost Host connection and an account that is signed out', async () => {
  await mount({ listKeys: async () => { throw new Error('disconnected') } })
  expect(screen.getByRole('alert').textContent).toBe(en.keysFailed)
  cleanup()
  await mount({ getModelAccess: async () => ({ status: 'signed-out', keysUrl: KEYS_URL }) })
  expect(screen.getByRole('status').textContent).toBe(en.keysSignedOut)
  expect(screen.queryByRole('radiogroup')).toBeNull()
  expect(screen.queryByRole('button', { name: en.keysAdvanced })).toBeNull()
})

it('keeps reading while the Host is still checking the key', async () => {
  vi.useFakeTimers()
  try {
    const getModelAccess = vi.fn<ModelKeysInjected['getModelAccess']>()
      .mockResolvedValueOnce({ status: 'preparing', keysUrl: KEYS_URL })
      .mockResolvedValue(ready(1, { claude: ['claude-sonnet-4-5'], gpt: [], chat: [] }))
    await mount({ getModelAccess })
    expect(screen.getByText(en.keysModelsLoading)).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(1200) })
    expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual(['claude-sonnet-4-5'])
  } finally {
    vi.useRealTimers()
  }
})

it('folds the key choice again on request', async () => {
  await mount({ listKeys: async () => ({ status: 'listed', truncated: false, keys: [key(1, 'Own key', 'auto', { selected: true })] }) })
  openAdvanced()
  expect(screen.getByRole('radiogroup')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en.keysAdvanced }))
  expect(screen.queryByRole('radiogroup')).toBeNull()
})

it('lists the lines the site offers and sends model requests through the chosen one', async () => {
  const site = { id: '', name: '', origin: 'https://site.example', selected: true }
  const node = { id: 'hk', name: 'Hong Kong', origin: 'https://hk.site.example', selected: false }
  const operations = await mount({
    getModelAccess: async () => ({ ...ready(1, { claude: ['claude-sonnet-4-5'], gpt: [], chat: [] }), connectionTrouble: true }),
    listApiNodes: async () => ({ status: 'listed', nodes: [site, node] }),
    selectApiNode: vi.fn(async () => ({ status: 'listed' as const, nodes: [{ ...site, selected: false }, { ...node, selected: true }] })),
  })
  const lines = screen.getByRole('radiogroup', { name: en.keysNodesTitle })
  expect(screen.getByRole('alert').textContent).toBe(en.keysNodesTrouble)
  expect([...lines.querySelectorAll('[role="radio"]')].map(row => row.textContent))
    .toEqual([`${en.keysNodeDefault}site.example${en.keysInUse}`, 'Hong Konghk.site.example'])
  await act(async () => { fireEvent.click(screen.getByRole('radio', { name: /Hong Kong/ })) })
  expect(operations.selectApiNode).toHaveBeenCalledWith('hk')
  expect(screen.getByRole('radio', { name: /Hong Kong/ }).getAttribute('aria-checked')).toBe('true')
  // Choosing the line in use again sends nothing.
  await act(async () => { fireEvent.click(screen.getByRole('radio', { name: /Hong Kong/ })) })
  expect(operations.selectApiNode).toHaveBeenCalledOnce()
})

it('reports a line the Host refused or did not answer, and hides the card while only the site is offered', async () => {
  const lines = { status: 'listed' as const, nodes: [
    { id: '', name: '', origin: 'https://site.example', selected: true },
    { id: 'hk', name: 'Hong Kong', origin: 'https://hk.site.example', selected: false },
  ] }
  const operations = await mount({
    listApiNodes: async () => lines,
    selectApiNode: vi.fn()
      .mockResolvedValueOnce({ status: 'failed', code: 'rejected', message: '' })
      .mockRejectedValueOnce(new Error('offline')),
  })
  await act(async () => { fireEvent.click(screen.getByRole('radio', { name: /Hong Kong/ })) })
  expect(screen.getByRole('alert').textContent).toBe(en.keysNodeFailed)
  await act(async () => { fireEvent.click(screen.getByRole('radio', { name: /Hong Kong/ })) })
  expect(operations.selectApiNode).toHaveBeenCalledTimes(2)
  expect(screen.getByRole('alert').textContent).toBe(en.keysNodeFailed)
  cleanup()
  await mount({ listApiNodes: async () => { throw new Error('offline') } })
  expect(screen.queryByRole('radiogroup', { name: en.keysNodesTitle })).toBeNull()
})

it('drops a line choice answered after a newer one', async () => {
  let answer!: (list: { status: 'listed'; nodes: never[] }) => void
  const lines = { status: 'listed' as const, nodes: [
    { id: '', name: '', origin: 'https://site.example', selected: true },
    { id: 'hk', name: 'Hong Kong', origin: 'https://hk.site.example', selected: false },
  ] }
  await mount({
    listApiNodes: async () => lines,
    selectApiNode: () => new Promise((resolve) => { answer = resolve }),
  })
  fireEvent.click(screen.getByRole('radio', { name: /Hong Kong/ }))
  expect(screen.getByRole('radio', { name: new RegExp(en.keysNodeDefault) }).hasAttribute('disabled')).toBe(true)
  cleanup()
  await act(async () => { answer({ status: 'listed', nodes: [] }) })
  expect(screen.queryByRole('radiogroup')).toBeNull()
})

it('drops a line list or a failed choice answered after the page closed', async () => {
  let list!: (value: { status: 'listed'; nodes: never[] }) => void
  await mount({ listApiNodes: () => new Promise((resolve) => { list = resolve }) })
  cleanup()
  await act(async () => { list({ status: 'listed', nodes: [] }) })
  let refuse!: (error: Error) => void
  await mount({
    listApiNodes: async () => ({ status: 'listed', nodes: [
      { id: '', name: '', origin: 'https://site.example', selected: true },
      { id: 'hk', name: 'Hong Kong', origin: 'https://hk.site.example', selected: false },
    ] }),
    selectApiNode: () => new Promise((_resolve, reject) => { refuse = reject }),
  })
  fireEvent.click(screen.getByRole('radio', { name: /Hong Kong/ }))
  cleanup()
  await act(async () => { refuse(new Error('offline')) })
  expect(screen.queryByRole('alert')).toBeNull()
})

it('saves the execution model as the subagents\' default model', async () => {
  const form = executionForm()
  await mount({ getModelAccess: async () => ready(1, { claude: ['claude-sonnet-4-5'], gpt: [], chat: ['deepseek-chat'] }), executionModel: form })
  expect(screen.getByText(en.modelsRolesDescription)).toBeTruthy()
  // Without a default model from the Host, the card offers the execution model alone.
  expect(screen.queryByRole('button', { name: new RegExp(`^${en.modelsDefault}`, 'u') })).toBeNull()
  const choice = screen.getByRole('button', { name: `${en.modelsExecution} ${en.modelsExecutionSame}` })
  fireEvent.click(choice)
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'deepseek-chat' })) })
  expect(form.mutate).toHaveBeenCalledWith([{ op: 'set', path: ['defaultModel'], value: { provider: 'bob', model: 'deepseek-chat' } }])
  expect(screen.getByRole('button', { name: `${en.modelsExecution} deepseek-chat` })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: `${en.modelsExecution} deepseek-chat` }))
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: en.modelsExecutionSame })) })
  expect(form.mutate).toHaveBeenLastCalledWith([{ op: 'unset', path: ['defaultModel'] }])
  // Choosing the model already in use writes nothing.
  fireEvent.click(screen.getByRole('button', { name: `${en.modelsExecution} ${en.modelsExecutionSame}` }))
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: en.modelsExecutionSame })) })
  expect(form.mutate).toHaveBeenCalledTimes(2)
  // Escape closes the menu without a choice.
  fireEvent.click(screen.getByRole('button', { name: `${en.modelsExecution} ${en.modelsExecutionSame}` }))
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
  expect(screen.queryByRole('menu')).toBeNull()
  expect(form.mutate).toHaveBeenCalledTimes(2)
})

it('names a saved execution model the key no longer offers, and reports a refused or lost save', async () => {
  const form = executionForm({ provider: 'bob', model: 'retired-model' })
  form.mutate.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('offline'))
  await mount({ getModelAccess: async () => ready(1, { claude: ['claude-sonnet-4-5'], gpt: [], chat: [] }), executionModel: form })
  const label = t('modelsExecutionUnavailable', { model: 'bob/retired-model' })
  fireEvent.click(screen.getByRole('button', { name: `${en.modelsExecution} ${label}` }))
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'claude-sonnet-4-5' })) })
  expect(screen.getByRole('alert').textContent).toBe(en.modelsExecutionFailed)
  fireEvent.click(screen.getByRole('button', { name: `${en.modelsExecution} ${label}` }))
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'claude-sonnet-4-5' })) })
  expect(screen.getByRole('alert').textContent).toBe(en.modelsExecutionFailed)
})

it('leaves the model roles out while the Host serves neither the default model nor the subagent model setting', async () => {
  await mount({ getModelAccess: async () => ready(1, { claude: ['claude-sonnet-4-5'], gpt: [], chat: [] }), executionModel: executionForm(undefined, 'unavailable') })
  expect(screen.queryByText(en.modelsRolesTitle)).toBeNull()
  cleanup()
  const followed: BobDefaultModel = { provider: 'bob-claude', model: 'claude-sonnet-4-5', pinned: false }
  await mount({
    getModelAccess: async () => ready(1, { claude: ['claude-sonnet-4-5'], gpt: [], chat: [] }, followed),
    executionModel: executionForm(undefined, 'unavailable'),
  })
  expect(screen.getByText(en.modelsRolesTitle)).toBeTruthy()
  expect(screen.getByRole('button', { name: `${en.modelsDefault} ${t('modelsDefaultFollowing', { model: 'claude-sonnet-4-5' })}` })).toBeTruthy()
  expect(screen.queryByRole('button', { name: new RegExp(`^${en.modelsExecution}`, 'u') })).toBeNull()
})

it('pins the default model of new conversations, and follows the model last chosen again on request', async () => {
  const catalog: BobModelCatalog = { claude: ['claude-sonnet-4-5'], gpt: [], chat: ['deepseek-chat'] }
  const followed: BobDefaultModel = { provider: 'bob-claude', model: 'claude-sonnet-4-5', pinned: false }
  const setDefaultModel = vi.fn<ModelKeysInjected['setDefaultModel']>()
    .mockResolvedValueOnce(ready(1, catalog, { provider: 'bob', model: 'deepseek-chat', pinned: true }))
    .mockResolvedValueOnce(ready(1, catalog, { provider: 'bob', model: 'deepseek-chat', pinned: false }))
  await mount({ getModelAccess: async () => ready(1, catalog, followed), setDefaultModel })
  const following = `${en.modelsDefault} ${t('modelsDefaultFollowing', { model: 'claude-sonnet-4-5' })}`
  fireEvent.click(screen.getByRole('button', { name: following }))
  expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual([en.modelsDefaultFollow, 'claude-sonnet-4-5', 'deepseek-chat'])
  // Following is the current choice, so choosing it again sends nothing.
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: en.modelsDefaultFollow })) })
  expect(setDefaultModel).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: following }))
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'deepseek-chat' })) })
  expect(setDefaultModel).toHaveBeenCalledWith({ provider: 'bob', model: 'deepseek-chat' })
  fireEvent.click(screen.getByRole('button', { name: `${en.modelsDefault} deepseek-chat` }))
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: en.modelsDefaultFollow })) })
  expect(setDefaultModel).toHaveBeenLastCalledWith(null)
  expect(screen.getByRole('button', { name: `${en.modelsDefault} ${t('modelsDefaultFollowing', { model: 'deepseek-chat' })}` })).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('names a default model the key no longer offers, and reports a refused or lost choice', async () => {
  const catalog: BobModelCatalog = { claude: ['claude-sonnet-4-5'], gpt: [], chat: [] }
  const retired: BobDefaultModel = { provider: 'bob', model: 'retired-model', pinned: true }
  const setDefaultModel = vi.fn<ModelKeysInjected['setDefaultModel']>()
    .mockResolvedValueOnce({ status: 'failed', code: 'rejected', message: '' })
    .mockRejectedValueOnce(new Error('offline'))
  await mount({ getModelAccess: async () => ready(1, catalog, retired), setDefaultModel })
  const label = `${en.modelsDefault} ${t('modelsExecutionUnavailable', { model: 'bob/retired-model' })}`
  fireEvent.click(screen.getByRole('button', { name: label }))
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'claude-sonnet-4-5' })) })
  expect(screen.getByRole('alert').textContent).toBe(en.modelsDefaultFailed)
  fireEvent.click(screen.getByRole('button', { name: label }))
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'claude-sonnet-4-5' })) })
  expect(screen.getByRole('alert').textContent).toBe(en.modelsDefaultFailed)
})

it('keeps a default model choice but drops its answer after a newer read', async () => {
  const catalog: BobModelCatalog = { claude: ['claude-sonnet-4-5'], gpt: [], chat: ['deepseek-chat'] }
  const answer = Promise.withResolvers<BobModelAccess>()
  await mount({
    getModelAccess: async () => ready(1, catalog, { provider: 'bob-claude', model: 'claude-sonnet-4-5', pinned: true }),
    listKeys: async () => ({ status: 'listed', truncated: false, keys: [key(1, 'Own key', 'auto', { selected: true })] }),
    setDefaultModel: () => answer.promise,
  })
  fireEvent.click(screen.getByRole('button', { name: `${en.modelsDefault} claude-sonnet-4-5` }))
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'deepseek-chat' })) })
  openAdvanced()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.keysRefresh })) })
  await act(async () => { answer.resolve(ready(1, catalog, { provider: 'bob', model: 'deepseek-chat', pinned: true })) })
  // The newer read named the default before the choice; the choice itself reported no failure.
  expect(screen.getByRole('button', { name: `${en.modelsDefault} claude-sonnet-4-5` })).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('lists the models of the key\'s group again on refresh, keeps the old list in view meanwhile, and marks the new ones', async () => {
  const check = Promise.withResolvers<BobModelAccess>()
  const retryModelAccess = vi.fn<ModelKeysInjected['retryModelAccess']>()
    .mockReturnValueOnce(check.promise)
    .mockResolvedValueOnce(ready(1, { claude: ['claude-opus-5'], gpt: [], chat: ['glm-5'] }))
    .mockRejectedValueOnce(new Error('offline'))
  await mount({ getModelAccess: async () => ready(1, { claude: ['claude-sonnet-4-5'], gpt: [], chat: ['glm-4.6'] }), retryModelAccess })
  fireEvent.click(screen.getByRole('button', { name: en.keysMenuRefresh }))
  expect(retryModelAccess).toHaveBeenCalledOnce()
  const busy = screen.getByRole('button', { name: en.keysMenuRefreshing })
  expect(busy.hasAttribute('disabled')).toBe(true)
  expect(busy.getAttribute('aria-busy')).toBe('true')
  expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual(['claude-sonnet-4-5', 'glm-4.6'])
  await act(async () => { check.resolve(ready(1, { claude: ['claude-opus-5', 'claude-sonnet-4-5'], gpt: [], chat: ['glm-4.6'] })) })
  expect(screen.getByRole('status').textContent).toBe(t('keysModelsUpdated', { added: 1, removed: 0 }))
  const items = screen.getAllByRole('listitem')
  expect(items.map(item => [item.textContent, item.getAttribute('data-added')])).toEqual([
    ['claude-opus-5', 'true'], ['claude-sonnet-4-5', 'false'], ['glm-4.6', 'false'],
  ])
  expect(screen.getByText(t('keysModelsCount', { count: 3 }))).toBeTruthy()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.keysMenuRefresh })) })
  expect(screen.getByRole('status').textContent).toBe(t('keysModelsUpdated', { added: 1, removed: 2 }))
  // A refresh the Host did not answer keeps the listed models.
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.keysMenuRefresh })) })
  expect(screen.getByRole('alert').textContent).toBe(en.keysMenuRefreshFailed)
  expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual(['claude-opus-5', 'glm-5'])
  expect(screen.queryByRole('status')).toBeNull()
})

it('says the model list is up to date, and explains a key that needs attention after a refresh', async () => {
  const catalog: BobModelCatalog = { claude: ['claude-sonnet-4-5'], gpt: [], chat: [] }
  const retryModelAccess = vi.fn<ModelKeysInjected['retryModelAccess']>()
    .mockResolvedValueOnce(ready(1, catalog))
    .mockResolvedValueOnce({ status: 'needs-attention', reason: 'key-unusable', keyId: 1, keysUrl: KEYS_URL })
  await mount({ getModelAccess: async () => ready(1, catalog), retryModelAccess })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.keysMenuRefresh })) })
  expect(screen.getByRole('status').textContent).toBe(en.keysModelsUpToDate)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.keysMenuRefresh })) })
  expect(screen.getAllByRole('alert')[0]?.textContent).toBe(`${en.keysReasonUnusable}${en.keysRetry}`)
  expect(screen.queryByRole('button', { name: en.keysMenuRefresh })).toBeNull()
})

it('drops a refresh answered after the page closed', async () => {
  const check = Promise.withResolvers<BobModelAccess>()
  const lost = Promise.withResolvers<BobModelAccess>()
  await mount({ getModelAccess: async () => ready(1, { claude: ['claude-sonnet-4-5'], gpt: [], chat: [] }), retryModelAccess: () => check.promise })
  fireEvent.click(screen.getByRole('button', { name: en.keysMenuRefresh }))
  cleanup()
  await act(async () => { check.resolve(ready(1, { claude: [], gpt: [], chat: ['glm-5'] })) })
  await mount({ getModelAccess: async () => ready(1, { claude: ['claude-sonnet-4-5'], gpt: [], chat: [] }), retryModelAccess: () => lost.promise })
  fireEvent.click(screen.getByRole('button', { name: en.keysMenuRefresh }))
  cleanup()
  await act(async () => { lost.reject(new Error('offline')) })
  expect(document.body.textContent).toBe('')
})

it('compares model lists across routes', () => {
  const before: BobModelCatalog = { claude: ['a'], gpt: ['b'], chat: ['c'] }
  // A model that moves to another route is neither added nor removed.
  expect(changesOf(before, { claude: [], gpt: ['b', 'a'], chat: ['d'] })).toEqual({ added: new Set(['d']), removed: 1 })
})

it('drops key reads answered after the page closed', async () => {
  const late = Promise.withResolvers<Awaited<ReturnType<ModelKeysInjected['listKeys']>>>()
  const lost = Promise.withResolvers<Awaited<ReturnType<ModelKeysInjected['listKeys']>>>()
  await mount({ listKeys: () => late.promise })
  cleanup()
  await act(async () => { late.resolve({ status: 'listed', truncated: false, keys: [] }) })
  await mount({ listKeys: () => lost.promise })
  cleanup()
  await act(async () => { lost.reject(new Error('disconnected')) })
  expect(document.body.textContent).toBe('')
})

it('stops reading after the Host has checked the key for too long, and ignores a lost or late read', async () => {
  vi.useFakeTimers()
  try {
    const getModelAccess = vi.fn<ModelKeysInjected['getModelAccess']>()
      .mockResolvedValueOnce({ status: 'preparing', keysUrl: KEYS_URL })
      .mockRejectedValueOnce(new Error('disconnected'))
      .mockResolvedValue({ status: 'preparing', keysUrl: KEYS_URL })
    await mount({ getModelAccess })
    await act(async () => { await vi.advanceTimersByTimeAsync(1200 * 60) })
    // One read when the page opens, then fifty while the key is checked.
    expect(getModelAccess).toHaveBeenCalledTimes(51)
    expect(screen.getByText(en.keysModelsLoading)).toBeTruthy()
    cleanup()

    const late = Promise.withResolvers<BobModelAccess>()
    const slow = vi.fn<ModelKeysInjected['getModelAccess']>()
      .mockResolvedValueOnce({ status: 'preparing', keysUrl: KEYS_URL })
      .mockReturnValueOnce(late.promise)
    await mount({ getModelAccess: slow, listKeys: async () => ({ status: 'listed', truncated: false, keys: [key(1, 'Own key', 'auto', { selected: true })] }) })
    await act(async () => { await vi.advanceTimersByTimeAsync(1200) })
    // A refresh starts a newer read, so the poll's answer is dropped.
    slow.mockResolvedValue({ status: 'preparing', keysUrl: KEYS_URL })
    openAdvanced()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.keysRefresh })) })
    await act(async () => { late.resolve(ready(1, { claude: ['claude-sonnet-4-5'], gpt: [], chat: [] })) })
    expect(screen.queryByRole('listitem')).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})

it('reports a key choice the site refused or the Host did not answer', async () => {
  const keys = [key(1, 'Own key', 'auto', { selected: true }), key(2, 'Team key', 'vip')]
  await mount({
    listKeys: async () => ({ status: 'listed', truncated: false, keys }),
    selectKey: async () => ({ status: 'failed', code: 'rejected', message: 'key disabled' }),
  })
  openAdvanced()
  await act(async () => { fireEvent.click(screen.getByRole('radio', { name: /Team key/u })) })
  expect(screen.getByRole('alert').textContent).toBe('key disabled')
  cleanup()
  await mount({ listKeys: async () => ({ status: 'listed', truncated: false, keys }), selectKey: async () => { throw new Error('disconnected') } })
  openAdvanced()
  await act(async () => { fireEvent.click(screen.getByRole('radio', { name: /Team key/u })) })
  expect(screen.getByRole('alert').textContent).toBe(en.keysFailed)
})

it('drops a key choice or a check answered after the page closed, and offers no check while a choice is pending', async () => {
  const keys = [key(1, 'Own key', 'auto', { selected: true }), key(2, 'Team key', 'vip')]
  const attention: BobModelAccess = { status: 'needs-attention', reason: 'no-models', keyId: 1, keysUrl: KEYS_URL }
  const choice = Promise.withResolvers<BobModelAccess>()
  await mount({ listKeys: async () => ({ status: 'listed', truncated: false, keys }), getModelAccess: async () => attention, selectKey: () => choice.promise })
  fireEvent.click(screen.getByRole('radio', { name: /Team key/u }))
  expect(screen.queryByRole('button', { name: en.keysRetry })).toBeNull()
  cleanup()
  await act(async () => { choice.resolve(ready(2, { claude: [], gpt: [], chat: [] })) })

  const lostChoice = Promise.withResolvers<BobModelAccess>()
  await mount({ listKeys: async () => ({ status: 'listed', truncated: false, keys }), getModelAccess: async () => attention, selectKey: () => lostChoice.promise })
  fireEvent.click(screen.getByRole('radio', { name: /Team key/u }))
  cleanup()
  await act(async () => { lostChoice.reject(new Error('disconnected')) })

  const check = Promise.withResolvers<BobModelAccess>()
  await mount({ getModelAccess: async () => attention, retryModelAccess: () => check.promise })
  fireEvent.click(screen.getByRole('button', { name: en.keysRetry }))
  cleanup()
  await act(async () => { check.resolve(ready(1, { claude: [], gpt: [], chat: [] })) })

  const lostCheck = Promise.withResolvers<BobModelAccess>()
  await mount({ getModelAccess: async () => attention, retryModelAccess: () => lostCheck.promise })
  fireEvent.click(screen.getByRole('button', { name: en.keysRetry }))
  cleanup()
  await act(async () => { lostCheck.reject(new Error('disconnected')) })
  expect(document.body.textContent).toBe('')
})

it('reports a check the Host did not answer, and a key that needs attention for an unknown reason', async () => {
  await mount({
    getModelAccess: async () => ({ status: 'needs-attention', keyId: 1, keysUrl: KEYS_URL }),
    retryModelAccess: async () => { throw new Error('disconnected') },
  })
  expect(screen.getByRole('alert').textContent).toBe(`${en.keysReasonNetwork}${en.keysRetry}`)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.keysRetry })) })
  expect(screen.getAllByRole('alert').map(alert => alert.textContent)).toContain(en.keysFailed)
})

it('counts no models while the Host has not counted them', async () => {
  await mount({ getModelAccess: async () => ({ status: 'ready', keyId: 1, keysUrl: KEYS_URL, catalog: { claude: [], gpt: [], chat: [] } }) })
  expect(screen.getByText(t('keysModelsCount', { count: 0 }))).toBeTruthy()
})
