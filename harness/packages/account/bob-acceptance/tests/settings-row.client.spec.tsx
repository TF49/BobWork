// @vitest-environment jsdom
/** The general settings switch follows the accepted Host value and reports a save that did not land. */
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import { en } from '../src/client/locales.ts'
import { SettingsRow, type AcceptanceSettings, type SettingsRowProps } from '../src/client/SettingsRow.tsx'

afterEach(cleanup)

function fixture(snapshot: Partial<ConfigFormSnapshot<AcceptanceSettings>> = {}) {
  const state = createSnapshotStore<ConfigFormSnapshot<AcceptanceSettings>>({
    status: 'ready', value: { enabled: true }, base: {}, user: {}, revision: 0, writable: true, ...snapshot,
  })
  const setEnabled = vi.fn(async (enabled: boolean) => {
    state.update((draft) => { draft.value = { enabled } })
    return true
  })
  const props = { useSettings: bindSnapshotSelector(state), setEnabled, t: makeTranslate(en) } as Pick<SettingsRowProps, 'useSettings' | 'setEnabled' | 't'> as SettingsRowProps
  return { props, setEnabled }
}

const toggle = () => screen.getByRole('switch', { name: en['settings.title'] })

it('shows the accepted value and saves a change', async () => {
  const { props, setEnabled } = fixture()
  render(<SettingsRow {...props} />)
  expect(screen.getByText(en['settings.description'])).toBeTruthy()
  expect(toggle().getAttribute('aria-checked')).toBe('true')
  fireEvent.click(toggle())
  expect(setEnabled).toHaveBeenCalledWith(false)
  await waitFor(() => { expect(toggle().getAttribute('aria-checked')).toBe('false') })
  expect(screen.queryByRole('alert')).toBeNull()
})

it('reads a missing value as on', () => {
  const { props } = fixture({ value: undefined })
  render(<SettingsRow {...props} />)
  expect(toggle().getAttribute('aria-checked')).toBe('true')
})

it.each(['refused', 'rejected'] as const)('keeps the accepted value and says so when a save is %s', async (failure) => {
  const { props, setEnabled } = fixture()
  if (failure === 'refused') setEnabled.mockResolvedValue(false)
  else setEnabled.mockRejectedValue(new Error('Disconnected'))
  render(<SettingsRow {...props} />)
  fireEvent.click(toggle())
  expect((await screen.findByRole('alert')).textContent).toBe(en['settings.failed'])
  expect(toggle().getAttribute('aria-checked')).toBe('true')
  setEnabled.mockResolvedValue(true)
  fireEvent.click(toggle())
  await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
})

it('disables the switch while a save runs, before the settings load, and when they are read-only', async () => {
  const { props, setEnabled } = fixture()
  const pending = Promise.withResolvers<boolean>()
  setEnabled.mockReturnValue(pending.promise)
  render(<SettingsRow {...props} />)
  fireEvent.click(toggle())
  expect(toggle().hasAttribute('disabled')).toBe(true)
  pending.resolve(true)
  await waitFor(() => { expect(toggle().hasAttribute('disabled')).toBe(false) })
  cleanup()

  render(<SettingsRow {...fixture({ status: 'loading' }).props} />)
  expect(toggle().hasAttribute('disabled')).toBe(true)
  cleanup()
  render(<SettingsRow {...fixture({ writable: false }).props} />)
  expect(toggle().hasAttribute('disabled')).toBe(true)
})
