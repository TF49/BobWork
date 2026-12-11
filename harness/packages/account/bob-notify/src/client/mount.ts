/** Remote contribution mounting and the Notifications group items. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-bob-notify/remote'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { RemoteResult, TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'
import { NotifySwitches, type NotifySettings, type NotifySwitchesInjected } from './NotifySwitches.tsx'
import { RobotSettings, type RobotSettingsInjected } from './RobotSettings.tsx'

/** Services the browser half reads. */
export const inject = ['remote', 'slots', 'locale', 'configForms']

/** Loader entry id of the Host service, which names its configuration. */
const CONFIG_NAMESPACE = 'bob-notify'

/** Notifications group order of the switches, then of the robot settings. */
const SWITCHES_ORDER = 10
const ROBOTS_ORDER = 20

function valueOf<T>(result: RemoteResult<T>): T | undefined {
  return result.ok ? result.value : undefined
}

/**
 * Register the dictionaries, the switches while the Host serves the configuration, and the robot settings.
 * @param ctx - Context injecting the mounted `bobNotify` Remote namespace.
 */
function registerUi(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'bob-notify: dictionaries')
  const form = ctx.configForms.get<NotifySettings>(CONFIG_NAMESPACE)
  const switches = (): NotifySwitchesInjected => ({ hooks: { settings: form }, setEnabled: (field, enabled) => form.set(field, enabled) })
  ctx.effect(() => ctx.configForms.whileServed([CONFIG_NAMESPACE], () => ctx.slots.inject('settings.general.group.notifications.item', () =>
    ctx.slots.register({
      name: 'settings.general.group.notifications.item', id: 'bob-notify', order: SWITCHES_ORDER, locale: NS, inject: switches,
    }, NotifySwitches))), 'bob-notify: switches')
  const robots: RobotSettingsInjected = {
    targets: async () => valueOf(await ctx.remote.bobNotify.imTargets()),
    add: async input => valueOf(await ctx.remote.bobNotify.addImTarget(input)),
    remove: async id => (await ctx.remote.bobNotify.removeImTarget(id)).ok,
    test: async id => valueOf(await ctx.remote.bobNotify.testImTarget(id)),
    remoteStop: async () => valueOf(await ctx.remote.bobNotify.remoteStop()),
    setRemoteStop: async input => valueOf(await ctx.remote.bobNotify.setRemoteStop(input)),
  }
  ctx.slots.inject('settings.general.group.notifications.item', () => ctx.slots.register({
    name: 'settings.general.group.notifications.item', id: 'bob-notify-robots', order: ROBOTS_ORDER, locale: NS, inject: () => robots,
  }, RobotSettings))
}

/**
 * Mount the generated Remote contribution, then the UI that calls it.
 * @param ctx - browser plugin context.
 * @param contribution - generated `bobNotify` Remote definitions.
 * @returns disposer withdrawing the UI before the Remote namespace.
 */
export async function mountNotify(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  const unmountRemote = await ctx.remote.$mount(contribution)
  const ui = ctx.inject(['remote.bobNotify', ...inject.slice(1)], registerUi)
  return async () => {
    await ui.dispose()
    await unmountRemote()
  }
}
