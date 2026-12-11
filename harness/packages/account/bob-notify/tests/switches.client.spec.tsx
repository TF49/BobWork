// @vitest-environment jsdom
/** The notification switches follow the accepted Host values and report a save that did not land. */
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import { en } from '../src/client/locales.ts'
import { NotifySwitches, type NotifySettings, type NotifySwitchesProps } from '../src/client/NotifySwitches.tsx'

afterEach(cleanup)

function fixture(snapshot: Partial<ConfigFormSnapshot<NotifySettings>> = {}) {
  const state = createSnapshotStore<ConfigFormSnapshot<NotifySettings>>({
    status: 'ready', value: { taskDone: true, scheduleFailures: true }, base: {}, user: {}, revision: 0, writable: true, ...snapshot,
  })
  const setEnabled = vi.fn(async (field: keyof NotifySettings, enabled: boolean) => {
    state.update((draft) => { draft.value = { ...draft.value!, [field]: enabled } })
    return true
  })
  const props = { useSettings: bindSnapshotSelector(state), setEnabled, t: makeTranslate(en) } as
    Pick<NotifySwitchesProps, 'useSettings' | 'setEnabled' | 't'> as NotifySwitchesProps
  return { props, setEnabled }
}

const toggle = (name: string) => screen.getByRole('switch', { name })

it('shows each accepted value and saves a change of one switch', async () => {
  const { props, setEnabled } = fixture({ value: { taskDone: true, scheduleFailures: false } })
  render(<NotifySwitches {...props} />)
  expect(screen.getByText(en['switches.taskDone.description'])).toBeTruthy()
  expect(toggle(en['switches.taskDone']).getAttribute('aria-checked')).toBe('true')
  expect(toggle(en['switches.scheduleFailures']).getAttribute('aria-checked')).toBe('false')
  fireEvent.click(toggle(en['switches.scheduleFailures']))
  expect(setEnabled).toHaveBeenCalledWith('scheduleFailures', true)
  await waitFor(() => { expect(toggle(en['switches.scheduleFailures']).getAttribute('aria-checked')).toBe('true') })
  expect(screen.queryByRole('alert')).toBeNull()
})

it('reads missing values as on', () => {
  render(<NotifySwitches {...fixture({ value: undefined }).props} />)
  expect(toggle(en['switches.taskDone']).getAttribute('aria-checked')).toBe('true')
})

it.each(['refused', 'rejected'] as const)('keeps the accepted value and says so under the switch when a save is %s', async (failure) => {
  const { props, setEnabled } = fixture()
  if (failure === 'refused') setEnabled.mockResolvedValue(false)
  else setEnabled.mockRejectedValue(new Error('Disconnected'))
  render(<NotifySwitches {...props} />)
  fireEvent.click(toggle(en['switches.taskDone']))
  expect((await screen.findByRole('alert')).textContent).toBe(en['switches.failed'])
  expect(toggle(en['switches.taskDone']).getAttribute('aria-checked')).toBe('true')
  setEnabled.mockResolvedValue(true)
  fireEvent.click(toggle(en['switches.taskDone']))
  await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
})

it('disables the switches while a save runs, before the settings load, and when they are read-only', async () => {
  const { props, setEnabled } = fixture()
  const pending = Promise.withResolvers<boolean>()
  setEnabled.mockReturnValue(pending.promise)
  render(<NotifySwitches {...props} />)
  fireEvent.click(toggle(en['switches.taskDone']))
  expect(toggle(en['switches.scheduleFailures']).hasAttribute('disabled')).toBe(true)
  pending.resolve(true)
  await waitFor(() => { expect(toggle(en['switches.taskDone']).hasAttribute('disabled')).toBe(false) })
  cleanup()
  render(<NotifySwitches {...fixture({ status: 'loading' }).props} />)
  expect(toggle(en['switches.taskDone']).hasAttribute('disabled')).toBe(true)
  cleanup()
  render(<NotifySwitches {...fixture({ writable: false }).props} />)
  expect(toggle(en['switches.taskDone']).hasAttribute('disabled')).toBe(true)
})
