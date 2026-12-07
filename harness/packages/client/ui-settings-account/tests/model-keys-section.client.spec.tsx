// @vitest-environment jsdom
/** Models settings page: the account's keys, the choice of one, and the models of the chosen key. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { BobKeySummary, BobModelAccess, BobModelCatalog } from '@deepseek-ai/dsh-bob-account/types'
import { ModelKeysSection, type ModelKeysInjected } from '../src/client/ModelKeysSection.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

const KEYS_URL = 'https://site.example/keys'
const key = (id: number, name: string, group: string, rest: Partial<BobKeySummary> = {}): BobKeySummary =>
  ({ id, name, group, usable: true, selected: false, own: false, ...rest })
const ready = (keyId: number, catalog: BobModelCatalog): BobModelAccess => ({
  status: 'ready', keyId, keysUrl: KEYS_URL, catalog,
  models: catalog.claude.length + catalog.gpt.length + catalog.chat.length,
})
const t = (name: keyof typeof en, values: Record<string, string | number> = {}): string =>
  Object.entries(values).reduce((text, [field, value]) => text.replace(`{${field}}`, String(value)), en[name] as string)

async function mount(operations: Partial<ModelKeysInjected>) {
  const injected: ModelKeysInjected = {
    listKeys: vi.fn(async () => ({ status: 'listed' as const, keys: [], truncated: false })),
    selectKey: vi.fn(async () => ready(1, { claude: [], gpt: [], chat: [] })),
    getModelAccess: vi.fn(async () => ready(1, { claude: [], gpt: [], chat: [] })),
    retryModelAccess: vi.fn(async () => ready(1, { claude: [], gpt: [], chat: [] })),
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
