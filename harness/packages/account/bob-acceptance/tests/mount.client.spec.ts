// @vitest-environment jsdom
/** The browser half's contributions: dictionaries, the turn Definition, the card, and the switch while the Host serves it. */
import { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { UiConversation } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { apply as settingsApply, inject as settingsInject } from '@deepseek-ai/dsh-client-ui-settings/client'
import { apply, inject } from '../src/client/index.ts'
import type { SettingsRowInjected } from '../src/client/SettingsRow.tsx'

it('registers the card and Definition, adds the switch only while served, and removes everything on disposal', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(SlotRegistry).await()
    ctx.provide('locale', new LocaleRuntime(ctx))
    new UiConversation(ctx, { binding: () => undefined } as never)
    const describe = vi.fn(async () => ({ ok: true as const, value: {
      writable: true, hasDocument: true,
      namespaces: [] as { ns: string; schema: object; value: object; applies: 'live'; secrets: never[]; revision: number }[],
    } }))
    const remote = new TestRemote(ctx, { settings: { describe } })
    await ctx.plugin({ inject: [...settingsInject], apply: settingsApply }).await()
    ctx.slots.register({ name: 'root', children: {
      'conversation.chat.turnTail': { kind: 'list', scope: 'session' },
      'settings.general.item': { kind: 'list', scope: 'root' },
    } } as never, () => null)

    const fiber = ctx.plugin({ inject, apply })
    await fiber.await()
    expect(ctx.locale.bind('bobAcceptance')('settings.title')).not.toBe('settings.title')
    expect(ctx.uiConversation.events.entries().map(definition => definition.kind)).toContain('bobAcceptance')
    expect(ctx.slots.entries('conversation.chat.turnTail').map(entry => entry.options)).toMatchObject([{ id: 'bob-acceptance', order: 30 }])
    await ctx.configForms.describe().ensure()
    expect(ctx.slots.entries('settings.general.item')).toHaveLength(0)

    describe.mockResolvedValue({ ok: true, value: { writable: true, hasDocument: true, namespaces: [{
      ns: 'bob-acceptance', schema: {}, value: { enabled: true }, applies: 'live', secrets: [], revision: 1,
    }] } })
    remote.emit('settings/document-updated', ['bob-acceptance', 1])
    await vi.waitFor(() => { expect(ctx.slots.entries('settings.general.item')).toHaveLength(1) })
    const row = ctx.slots.entries('settings.general.item')[0]!
    expect(row.options).toMatchObject({ id: 'bob-acceptance', order: 80 })
    const face = row.inject!() as SettingsRowInjected & Record<string, unknown>
    const form = ctx.configForms.get('bob-acceptance')
    expect(face.hooks.settings).toBe(form)
    const set = vi.spyOn(form, 'set').mockResolvedValue(true)
    await expect(face.setEnabled(false)).resolves.toBe(true)
    expect(set).toHaveBeenCalledWith('enabled', false)

    await fiber.dispose()
    expect(ctx.locale.bind('bobAcceptance')('settings.title')).toBe('settings.title')
    expect(ctx.uiConversation.events.entries().map(definition => definition.kind)).not.toContain('bobAcceptance')
    expect(ctx.slots.entries('conversation.chat.turnTail')).toHaveLength(0)
    expect(ctx.slots.entries('settings.general.item')).toHaveLength(0)
  } finally {
    await ctx.fiber.dispose()
  }
})
