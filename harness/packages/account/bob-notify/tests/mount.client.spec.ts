// @vitest-environment jsdom
/**
 * The browser half: the dictionaries, the switches while the Host serves the configuration, the robot settings and
 * their Remote calls, and withdrawal before the Remote namespace.
 */
import { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { apply as settingsApply, inject as settingsInject } from '@deepseek-ai/dsh-client-ui-settings/client'
import { RemoteError, type TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import type { NotifySwitchesInjected } from '../src/client/NotifySwitches.tsx'
import type { RobotSettingsInjected } from '../src/client/RobotSettings.tsx'
import { inject, mountNotify } from '../src/client/mount.ts'

const SLOT = 'settings.general.group.notifications.item'
const contribution: TypertRemoteContribution = { package: '@deepseek-ai/dsh-bob-notify', descriptors: [] }
const FAILED = { ok: false, error: new RemoteError('gateway/internal', 'connection lost', {}) }
const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  vi.doUnmock('@deepseek-ai/dsh-bob-notify/remote')
})

async function fixture() {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SlotRegistry).await()
  ctx.provide('locale', new LocaleRuntime(ctx))
  const describe = vi.fn(async () => ({ ok: true as const, value: {
    writable: true, hasDocument: true,
    namespaces: [] as { ns: string; schema: object; value: object; applies: 'live'; secrets: never[]; revision: number }[],
  } }))
  const unmount = vi.fn(() => Promise.resolve())
  const mounted: unknown[] = []
  class MountingRemote extends TestRemote {
    override $mount(...args: unknown[]): Promise<() => Promise<void>> {
      mounted.push(...args)
      return Promise.resolve(unmount)
    }
  }
  const calls = {
    imTargets: vi.fn(() => Promise.resolve<unknown>({ ok: true, value: [] })),
    addImTarget: vi.fn((_input: unknown) => Promise.resolve<unknown>({ ok: true, value: { status: 'invalid' } })),
    removeImTarget: vi.fn((_id: string) => Promise.resolve<unknown>({ ok: true, value: undefined })),
    testImTarget: vi.fn((_id: string) => Promise.resolve<unknown>(FAILED)),
    remoteStop: vi.fn(() => Promise.resolve<unknown>({ ok: true, value: { state: 'off' } })),
    setRemoteStop: vi.fn((_input: unknown) => Promise.resolve<unknown>(FAILED)),
  }
  const remote = new MountingRemote(ctx, { settings: { describe }, bobNotify: calls })
  await ctx.plugin({ inject: [...settingsInject], apply: settingsApply }).await()
  ctx.slots.register({ name: 'root', children: { [SLOT]: { kind: 'list', scope: 'root' } } } as never, () => null)
  return { ctx, describe, remote, calls, unmount, mounted }
}

function face(ctx: Context, id: string) {
  const entry = ctx.slots.entries(SLOT).find(candidate => candidate.options.id === id)
  if (entry?.inject === undefined) throw new Error(`no ${id} entry`)
  return entry.inject()
}

it('adds the switches only while served, passes the robot calls to the Host, and withdraws before the Remote', async () => {
  const { ctx, describe, remote, calls, unmount, mounted } = await fixture()
  const fiber = ctx.plugin({ inject, apply: async (scope: Context) => await mountNotify(scope, contribution) })
  await fiber.await()
  expect(mounted).toEqual([contribution])
  expect(ctx.locale.bind('bobNotify')('robots.title')).not.toBe('robots.title')
  await ctx.configForms.describe().ensure()
  expect(ctx.slots.entries(SLOT).map(entry => entry.options)).toMatchObject([{ id: 'bob-notify-robots', order: 20 }])

  describe.mockResolvedValue({ ok: true, value: { writable: true, hasDocument: true, namespaces: [{
    ns: 'bob-notify', schema: {}, value: { taskDone: true, scheduleFailures: true }, applies: 'live', secrets: [], revision: 1,
  }] } })
  remote.emit('settings/document-updated', ['bob-notify', 1])
  await vi.waitFor(() => { expect(ctx.slots.entries(SLOT)).toHaveLength(2) })
  const switches = face(ctx, 'bob-notify') as NotifySwitchesInjected & Record<string, unknown>
  const form = ctx.configForms.get('bob-notify')
  expect(switches.hooks.settings).toBe(form)
  const set = vi.spyOn(form, 'set').mockResolvedValue(true)
  await expect(switches.setEnabled('scheduleFailures', false)).resolves.toBe(true)
  expect(set).toHaveBeenCalledWith('scheduleFailures', false)

  const robots = face(ctx, 'bob-notify-robots') as RobotSettingsInjected & Record<string, unknown>
  await expect(robots.targets()).resolves.toEqual([])
  await expect(robots.add({ kind: 'wecom', url: 'x' })).resolves.toEqual({ status: 'invalid' })
  expect(calls.addImTarget).toHaveBeenCalledWith({ kind: 'wecom', url: 'x' })
  await expect(robots.remove('a')).resolves.toBe(true)
  expect(calls.removeImTarget).toHaveBeenCalledWith('a')
  await expect(robots.test('a')).resolves.toBeUndefined()
  await expect(robots.remoteStop()).resolves.toEqual({ state: 'off' })
  await expect(robots.setRemoteStop(null)).resolves.toBeUndefined()
  expect(calls.setRemoteStop).toHaveBeenCalledWith(null)
  calls.removeImTarget.mockResolvedValueOnce(FAILED)
  await expect(robots.remove('b')).resolves.toBe(false)

  await fiber.dispose()
  expect(ctx.slots.entries(SLOT)).toHaveLength(0)
  expect(ctx.locale.bind('bobNotify')('robots.title')).toBe('robots.title')
  expect(unmount).toHaveBeenCalledOnce()
})

it('loads the browser entry through its generated Remote contribution', async () => {
  const { ctx, unmount, mounted } = await fixture()
  vi.doMock('@deepseek-ai/dsh-bob-notify/remote', () => ({ default: contribution }))
  const browser = await import('../src/client/index.ts')
  expect(browser.inject).toEqual(inject)
  const fiber = ctx.plugin({ inject: [...browser.inject], apply: browser.apply })
  await fiber.await()
  expect(mounted).toEqual([contribution])
  expect(ctx.slots.entries(SLOT)).toHaveLength(1)
  await fiber.dispose()
  expect(ctx.slots.entries(SLOT)).toHaveLength(0)
  expect(unmount).toHaveBeenCalledOnce()
})
