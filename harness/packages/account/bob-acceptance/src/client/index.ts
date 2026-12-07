/**
 * Browser half of delivery acceptance: the turn Definition that reads the check records, the card under each
 * checked turn, and, while the Host serves the plugin's configuration, the on/off switch in the general settings.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { AcceptanceCard } from './AcceptanceCard.tsx'
import { acceptanceDefinition } from './definition.ts'
import { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'
import { SettingsRow, type AcceptanceSettings, type SettingsRowInjected } from './SettingsRow.tsx'

export type { AcceptanceCardProps } from './AcceptanceCard.tsx'
export { sourcePath } from './AcceptanceCard.tsx'
export type { AcceptanceTurnData } from './definition.ts'
export type { BobAcceptanceKey } from './locales.ts'
export type { AcceptanceSettings, SettingsRowInjected, SettingsRowProps } from './SettingsRow.tsx'

/** Services the browser half uses. */
export const inject = ['slots', 'locale', 'uiConversation', 'configForms']

/** Loader entry id of the Host plugin, which names its configuration. */
const CONFIG_NAMESPACE = 'bob-acceptance'

/** Turn-tail order: after the changed-files card and the created-task card at 20. */
const TAIL_ORDER = 30

/** Settings order among the general preferences. */
const SETTINGS_ORDER = 80

/**
 * Register the dictionaries, the turn Definition, the card, and the settings switch.
 * @param ctx - browser plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'bob-acceptance: dictionaries')
  ctx.uiConversation.events.register(acceptanceDefinition)
  ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
    name: 'conversation.chat.turnTail', id: 'bob-acceptance', order: TAIL_ORDER, locale: NS,
  }, AcceptanceCard))
  const form = ctx.configForms.get<AcceptanceSettings>(CONFIG_NAMESPACE)
  const face = (): SettingsRowInjected => ({ hooks: { settings: form }, setEnabled: enabled => form.set('enabled', enabled) })
  ctx.effect(() => ctx.configForms.whileServed([CONFIG_NAMESPACE], () => ctx.slots.inject('settings.general.item', () =>
    ctx.slots.register({ name: 'settings.general.item', id: CONFIG_NAMESPACE, order: SETTINGS_ORDER, locale: NS, inject: face }, SettingsRow))),
  'bob-acceptance: settings switch')
}
