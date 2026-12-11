// @vitest-environment jsdom
/** The robot settings list, add, test, and remove group robots, and connect or remove the DingTalk stop robot. */
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { en } from '../src/client/locales.ts'
import { RobotSettings, type RobotSettingsInjected, type RobotSettingsProps } from '../src/client/RobotSettings.tsx'
import type { BobNotifyImTarget, BobNotifyRemoteStop } from '../src/types.ts'

afterEach(cleanup)

const WECOM: BobNotifyImTarget = { id: 'a', kind: 'wecom', address: 'qyapi.weixin.qq.com · …key1', signed: false }
const FEISHU: BobNotifyImTarget = { id: 'b', kind: 'feishu', address: 'open.feishu.cn · …key2', signed: true }

function fixture(overrides: Partial<RobotSettingsInjected> = {}) {
  const calls = {
    targets: vi.fn<RobotSettingsInjected['targets']>(overrides.targets ?? (async () => [WECOM])),
    add: vi.fn<RobotSettingsInjected['add']>(overrides.add ?? (async input => ({
      status: 'saved', target: { id: 'new', kind: input.kind, address: 'new.example · …1234', signed: input.secret !== undefined },
    }))),
    remove: vi.fn<RobotSettingsInjected['remove']>(overrides.remove ?? (async () => true)),
    test: vi.fn<RobotSettingsInjected['test']>(overrides.test ?? (async () => ({ status: 'sent' }))),
    remoteStop: vi.fn<RobotSettingsInjected['remoteStop']>(overrides.remoteStop ?? (async () => ({ state: 'off' }))),
    setRemoteStop: vi.fn<RobotSettingsInjected['setRemoteStop']>(overrides.setRemoteStop
      ?? (async input => input === null ? { state: 'off' } : { state: 'connecting', clientId: input.clientId })),
  }
  const props = { ...calls, t: makeTranslate(en) } as Pick<RobotSettingsProps, keyof RobotSettingsInjected | 't'> as RobotSettingsProps
  return { props, calls }
}

const robots = () => screen.getByRole('region', { name: en['robots.title'] })
const stopSection = () => screen.getByRole('region', { name: en['stop.title'] })

it('lists the saved robots and tests and removes one', async () => {
  const { props, calls } = fixture({ targets: async () => [WECOM, FEISHU] })
  render(<RobotSettings {...props} />)
  expect(within(robots()).getByRole('status', { name: en['robots.title'] })).toBeTruthy()
  const row = (await screen.findByText(WECOM.address)).closest('li')!
  expect(within(row).getByText(en['robots.kind.wecom'])).toBeTruthy()
  expect(within(screen.getByText(FEISHU.address).closest('li')!).getByText(en['robots.signed'])).toBeTruthy()
  expect(within(row).queryByText(en['robots.signed'])).toBeNull()

  fireEvent.click(within(row).getByRole('button', { name: en['robots.test'] }))
  expect(await within(row).findByText(en['robots.sent'])).toBeTruthy()
  calls.test.mockResolvedValueOnce({ status: 'failed', message: 'invalid webhook' })
  fireEvent.click(within(row).getByRole('button', { name: en['robots.test'] }))
  expect(await within(row).findByText('Sending failed: invalid webhook')).toBeTruthy()
  calls.test.mockResolvedValueOnce({ status: 'missing' })
  fireEvent.click(within(row).getByRole('button', { name: en['robots.test'] }))
  expect(await within(row).findByText(en['robots.missing'])).toBeTruthy()
  calls.test.mockResolvedValueOnce(undefined)
  fireEvent.click(within(row).getByRole('button', { name: en['robots.test'] }))
  expect(await within(row).findByText(en['robots.error'])).toBeTruthy()

  calls.remove.mockResolvedValueOnce(false)
  fireEvent.click(within(row).getByRole('button', { name: en['robots.remove'] }))
  await waitFor(() => { expect(calls.remove).toHaveBeenCalledWith('a') })
  expect(screen.getByText(WECOM.address)).toBeTruthy()
  fireEvent.click(within(row).getByRole('button', { name: en['robots.remove'] }))
  await waitFor(() => { expect(screen.queryByText(WECOM.address)).toBeNull() })
  expect(screen.getByText(FEISHU.address)).toBeTruthy()
})

it('adds a robot of the chosen platform and reports an address the Host refuses', async () => {
  const { props, calls } = fixture({ targets: async () => [] })
  render(<RobotSettings {...props} />)
  expect(await screen.findByText(en['robots.empty'])).toBeTruthy()
  const add = screen.getByRole('button', { name: en['robots.add'] })
  expect(add.hasAttribute('disabled')).toBe(true)
  fireEvent.click(screen.getByRole('tab', { name: en['robots.kind.dingtalk'] }))
  fireEvent.change(screen.getByLabelText(en['robots.url']), { target: { value: 'https://oapi.dingtalk.com/robot/send?access_token=x' } })
  fireEvent.change(screen.getByLabelText(en['robots.secret']), { target: { value: 'SEC1' } })
  calls.add.mockResolvedValueOnce({ status: 'invalid' })
  fireEvent.click(add)
  expect((await within(robots()).findByRole('alert')).textContent).toBe(en['robots.invalid'])
  expect(calls.add).toHaveBeenCalledWith({ kind: 'dingtalk', url: 'https://oapi.dingtalk.com/robot/send?access_token=x', secret: 'SEC1' })
  calls.add.mockResolvedValueOnce(undefined)
  fireEvent.click(add)
  await waitFor(() => { expect(within(robots()).getByRole('alert').textContent).toBe(en['robots.error']) })
  fireEvent.change(screen.getByLabelText(en['robots.secret']), { target: { value: ' ' } })
  fireEvent.click(add)
  expect(await screen.findByText('new.example · …1234')).toBeTruthy()
  expect(calls.add).toHaveBeenLastCalledWith({ kind: 'dingtalk', url: 'https://oapi.dingtalk.com/robot/send?access_token=x' })
  expect(screen.getByLabelText(en['robots.url'])).toHaveProperty('value', '')
  expect(within(robots()).queryByRole('alert')).toBeNull()
  fireEvent.change(screen.getByLabelText(en['robots.url']), { target: { value: 'https://second.example' } })
  fireEvent.click(add)
  await waitFor(() => { expect(screen.getAllByText('new.example · …1234')).toHaveLength(2) })
})

it('reports robots it could not read and reads them again', async () => {
  const { props, calls } = fixture({ targets: async () => undefined })
  render(<RobotSettings {...props} />)
  expect((await within(robots()).findByRole('alert')).textContent).toBe(en['robots.loadError'])
  calls.targets.mockResolvedValueOnce([WECOM])
  fireEvent.click(screen.getByRole('button', { name: en['robots.retry'] }))
  expect(await screen.findByText(WECOM.address)).toBeTruthy()
  calls.add.mockResolvedValueOnce({ status: 'saved', target: FEISHU })
  calls.targets.mockResolvedValueOnce(undefined)
  cleanup()
  render(<RobotSettings {...props} />)
  await within(robots()).findByRole('alert')
  fireEvent.change(screen.getByLabelText(en['robots.url']), { target: { value: 'https://open.feishu.cn/x' } })
  fireEvent.click(screen.getByRole('button', { name: en['robots.add'] }))
  expect(await screen.findByText(FEISHU.address)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en['robots.remove'] }))
  await waitFor(() => { expect(screen.queryByText(FEISHU.address)).toBeNull() })
})

it('connects the stop robot, shows its state, and removes it', async () => {
  const { props, calls } = fixture()
  render(<RobotSettings {...props} />)
  expect(await within(stopSection()).findByText(en['stop.state.off'])).toBeTruthy()
  const connect = within(stopSection()).getByRole('button', { name: en['stop.save'] })
  expect(connect.hasAttribute('disabled')).toBe(true)
  fireEvent.change(within(stopSection()).getByLabelText(en['stop.clientId']), { target: { value: 'ding-id' } })
  fireEvent.change(within(stopSection()).getByLabelText(en['stop.clientSecret']), { target: { value: 'ding-secret' } })
  calls.setRemoteStop.mockResolvedValueOnce(undefined)
  fireEvent.click(connect)
  expect((await within(stopSection()).findByRole('alert')).textContent).toBe(en['stop.error'])
  fireEvent.click(connect)
  expect(await within(stopSection()).findByText(en['stop.state.connecting'])).toBeTruthy()
  expect(calls.setRemoteStop).toHaveBeenLastCalledWith({ clientId: 'ding-id', clientSecret: 'ding-secret' })
  expect(within(stopSection()).getByText('ding-id')).toBeTruthy()
  expect(within(stopSection()).queryByRole('alert')).toBeNull()

  calls.remoteStop.mockResolvedValueOnce({ state: 'failed', message: 'HTTP 401', clientId: 'ding-id' })
  fireEvent.click(within(stopSection()).getByRole('button', { name: en['stop.refresh'] }))
  expect(await within(stopSection()).findByText('Connection failed: HTTP 401')).toBeTruthy()
  calls.remoteStop.mockResolvedValueOnce({ state: 'connected', clientId: 'ding-id' })
  fireEvent.click(within(stopSection()).getByRole('button', { name: en['stop.refresh'] }))
  expect(await within(stopSection()).findByText(en['stop.state.connected'])).toBeTruthy()
  fireEvent.click(within(stopSection()).getByRole('button', { name: en['stop.remove'] }))
  expect(await within(stopSection()).findByText(en['stop.state.off'])).toBeTruthy()
  expect(calls.setRemoteStop).toHaveBeenLastCalledWith(null)
})

it('shows a failed state without a message, and reports a state it could not read', async () => {
  const { props, calls } = fixture({ remoteStop: async () => undefined })
  render(<RobotSettings {...props} />)
  expect((await within(stopSection()).findByRole('alert')).textContent).toBe(en['stop.error'])
  calls.remoteStop.mockResolvedValueOnce({ state: 'failed' })
  fireEvent.click(within(stopSection()).getByRole('button', { name: en['stop.refresh'] }))
  expect(await within(stopSection()).findByText('Connection failed:')).toBeTruthy()
})

it('ignores answers that arrive after it closes', async () => {
  const targets = Promise.withResolvers<BobNotifyImTarget[] | undefined>()
  const added = Promise.withResolvers<Awaited<ReturnType<RobotSettingsInjected['add']>>>()
  const tested = Promise.withResolvers<Awaited<ReturnType<RobotSettingsInjected['test']>>>()
  const removed = Promise.withResolvers<boolean>()
  const stop = Promise.withResolvers<BobNotifyRemoteStop | undefined>()
  const changed = Promise.withResolvers<BobNotifyRemoteStop | undefined>()
  const { props } = fixture({
    targets: vi.fn<RobotSettingsInjected['targets']>().mockResolvedValueOnce([WECOM]).mockReturnValue(targets.promise),
    add: () => added.promise, test: () => tested.promise, remove: () => removed.promise,
    remoteStop: vi.fn<RobotSettingsInjected['remoteStop']>().mockResolvedValueOnce({ state: 'connected', clientId: 'id' }).mockReturnValue(stop.promise),
    setRemoteStop: () => changed.promise,
  })
  const view = render(<RobotSettings {...props} />)
  await screen.findByText(WECOM.address)
  await within(stopSection()).findByText('id')
  fireEvent.change(screen.getByLabelText(en['robots.url']), { target: { value: 'https://x.example' } })
  fireEvent.click(screen.getByRole('button', { name: en['robots.add'] }))
  fireEvent.click(screen.getByRole('button', { name: en['robots.test'] }))
  fireEvent.click(screen.getByRole('button', { name: en['robots.remove'] }))
  fireEvent.click(within(stopSection()).getByRole('button', { name: en['stop.refresh'] }))
  fireEvent.click(within(stopSection()).getByRole('button', { name: en['stop.remove'] }))
  view.unmount()
  added.resolve({ status: 'invalid' })
  tested.resolve({ status: 'sent' })
  removed.resolve(true)
  stop.resolve({ state: 'off' })
  changed.resolve({ state: 'off' })
  targets.resolve([])
  await new Promise(resolve => setTimeout(resolve, 10))
})

it('drops a list that arrives after it closes, and a removal that lands while the list reloads', async () => {
  const late = Promise.withResolvers<BobNotifyImTarget[] | undefined>()
  const closing = render(<RobotSettings {...fixture({ targets: () => late.promise }).props} />)
  closing.unmount()
  late.resolve([WECOM])
  await new Promise(resolve => setTimeout(resolve, 10))

  const removed = Promise.withResolvers<boolean>()
  const { props } = fixture({ remove: () => removed.promise })
  const view = render(<RobotSettings {...props} />)
  fireEvent.click(within((await screen.findByText(WECOM.address)).closest('li')!).getByRole('button', { name: en['robots.remove'] }))
  const reload = Promise.withResolvers<BobNotifyImTarget[] | undefined>()
  view.rerender(<RobotSettings {...props} targets={() => reload.promise} />)
  expect(within(robots()).getByRole('status', { name: en['robots.title'] })).toBeTruthy()
  removed.resolve(true)
  reload.resolve([FEISHU])
  expect(await screen.findByText(FEISHU.address)).toBeTruthy()
})
