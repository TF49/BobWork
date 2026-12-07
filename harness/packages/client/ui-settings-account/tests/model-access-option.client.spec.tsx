// @vitest-environment jsdom
/** Model-menu row of the Bob API account: the refresh of the model list and why the models are missing. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { BobModelAccess } from '@deepseek-ai/dsh-bob-account/types'
import { ModelAccessOption, type ModelAccessOptionProps } from '../src/client/ModelAccessOption.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

const KEYS_URL = 'https://site.example/keys'
const ready: BobModelAccess = { status: 'ready', keyId: 1, keysUrl: KEYS_URL, models: 1, catalog: { claude: ['claude-sonnet-4-5'], gpt: [], chat: [] } }
const t = ((name: keyof typeof en, values: Record<string, string | number> = {}): string =>
  Object.entries(values).reduce<string>((text, [field, value]) => text.replace(`{${field}}`, String(value)), en[name])) as ModelAccessOptionProps['t']

async function mount(operations: Partial<Pick<ModelAccessOptionProps, 'getModelAccess' | 'retryModelAccess'>>, locked = false) {
  const props = {
    t,
    locked,
    dismiss: vi.fn(),
    openPane: vi.fn(),
    reportFailure: vi.fn(),
    getModelAccess: vi.fn(async () => ready),
    retryModelAccess: vi.fn(async () => ready),
    ...operations,
  }
  // The slot runtime supplies more props than this component reads.
  const Option = ModelAccessOption as (props: object) => ReturnType<typeof ModelAccessOption>
  await act(async () => { render(<Option {...props} />) })
  return props
}

it('refreshes the model list and prices from the model menu', async () => {
  let finish!: (state: BobModelAccess) => void
  const props = await mount({ retryModelAccess: vi.fn(() => new Promise<BobModelAccess>((resolve) => { finish = resolve })) })
  const row = screen.getByRole('menuitem', { name: en.keysMenuRefresh })
  fireEvent.click(row)
  expect(props.retryModelAccess).toHaveBeenCalledOnce()
  expect(screen.getByRole('menuitem', { name: en.keysMenuRefreshing }).hasAttribute('disabled')).toBe(true)
  await act(async () => { finish(ready) })
  expect(screen.getByRole('menuitem', { name: en.keysMenuRefresh }).hasAttribute('disabled')).toBe(false)
  expect(props.reportFailure).not.toHaveBeenCalled()
})

it('says why the account models are missing, and reports a refresh that still finds them unusable', async () => {
  const unusable: BobModelAccess = { status: 'needs-attention', reason: 'key-unusable', keysUrl: KEYS_URL }
  const props = await mount({ getModelAccess: async () => ({ status: 'needs-attention', keysUrl: KEYS_URL }), retryModelAccess: vi.fn(async () => unusable) })
  const unavailable = (reason: string): string => t('keysMenuUnavailable', { reason })
  expect(screen.getByRole('menuitem').textContent).toContain(unavailable(en.keysReasonNetwork))
  await act(async () => { fireEvent.click(screen.getByRole('menuitem')) })
  expect(props.reportFailure).toHaveBeenCalledWith(unavailable(en.keysReasonUnusable))
  expect(screen.getByRole('menuitem').textContent).toContain(unavailable(en.keysReasonUnusable))
})

it('names a network problem when the refresh gives no reason', async () => {
  const props = await mount({ retryModelAccess: vi.fn(async (): Promise<BobModelAccess> => ({ status: 'needs-attention', keysUrl: KEYS_URL })) })
  await act(async () => { fireEvent.click(screen.getByRole('menuitem')) })
  expect(props.reportFailure).toHaveBeenCalledWith(t('keysMenuUnavailable', { reason: en.keysReasonNetwork }))
})

it('suggests another line after model requests failed to connect', async () => {
  await mount({ getModelAccess: async () => ({ ...ready, connectionTrouble: true }) })
  expect(screen.getByRole('menuitem').textContent).toContain(en.keysMenuTrouble)
})

it('reports a refresh the Host did not answer', async () => {
  const props = await mount({ retryModelAccess: vi.fn(async () => { throw new Error('offline') }) })
  await act(async () => { fireEvent.click(screen.getByRole('menuitem')) })
  expect(props.reportFailure).toHaveBeenCalledWith(en.keysMenuRefreshFailed)
})

it('stays disabled while the composer is locked', async () => {
  await mount({}, true)
  expect(screen.getByRole('menuitem').hasAttribute('disabled')).toBe(true)
})

it('shows nothing while signed out or when the Host does not answer', async () => {
  await mount({ getModelAccess: async () => ({ status: 'signed-out', keysUrl: KEYS_URL }) })
  expect(screen.queryByRole('menuitem')).toBeNull()
  cleanup()
  await mount({ getModelAccess: async () => { throw new Error('offline') } })
  expect(screen.queryByRole('menuitem')).toBeNull()
})

it('ignores an access read that answers after the menu closed', async () => {
  let answer!: (state: BobModelAccess) => void
  const props = {
    t, locked: false, dismiss: vi.fn(), openPane: vi.fn(), reportFailure: vi.fn(),
    getModelAccess: () => new Promise<BobModelAccess>((resolve) => { answer = resolve }), retryModelAccess: vi.fn(async () => ready),
  }
  const { unmount } = render(<ModelAccessOption {...props as ModelAccessOptionProps} />)
  unmount()
  await act(async () => { answer(ready) })
  expect(screen.queryByRole('menuitem')).toBeNull()
})
