/** Remote contribution mounting and the Memory section of the Session panel. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-bob-memory/remote'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { RemoteFailure } from '@deepseek-ai/dsh-typert-protocol'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import type { MemoryChangeFailure, MemoryChangeResult } from './MemoryDialog.tsx'
import { MemoryCount, MemorySection, type MemorySectionInjected } from './MemorySection.tsx'
import { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'
import { createMemorySectionStore } from './section-store.ts'
import { createMemorySource } from './source.ts'

/** Services the browser half reads. */
export const inject = ['remote', 'slots', 'locale']

/** Panel order of the section: after the shipped sections, the last of which is background jobs at 300. */
const SECTION_ORDER = 400

function failureOf(error: RemoteFailure): MemoryChangeFailure {
  return error.code === 'bobMemory/rejected' ? error.details.reason : 'other'
}

/**
 * Register the dictionaries, the list mirror, and the section with its title count.
 * @param ctx - Context injecting the mounted `bobMemory` Remote namespace.
 */
function registerUi(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'bob-memory: dictionaries')
  const t = ctx.locale.bind(NS)
  const source = createMemorySource(ctx)
  ctx.effect(() => () => source.dispose(), 'bob-memory: memory lists')
  const changed = (result: { readonly ok: true } | { readonly ok: false; readonly error: RemoteFailure }): MemoryChangeResult =>
    result.ok ? { ok: true } : { ok: false, failure: failureOf(result.error) }
  const injected: MemorySectionInjected = {
    hooks: { bobMemory: source.state },
    watch: directory => source.watch(directory),
    save: async (directory, draft) => changed(await ctx.remote.bobMemory.save(directory, draft)),
    edit: async (directory, id, edit) => changed(await ctx.remote.bobMemory.edit(directory, id, edit)),
    forget: async (directory, id) => (await ctx.remote.bobMemory.forget(directory, id)).ok,
  }
  ctx.slots.inject('conversation.session.panel.section', function* () {
    yield ctx.slots.register({
      name: 'conversation.session.panel.section', id: 'bob-memory', order: SECTION_ORDER,
      label: () => t('section.title'), locale: NS,
      store: createMemorySectionStore(), inject: () => injected,
    }, MemorySection)
    yield ctx.slots.register({
      name: 'conversation.session.panel.section.actions', key: 'bob-memory', locale: NS, inject: () => ({ hooks: injected.hooks }),
    }, MemoryCount)
  })
}

/**
 * Mount the generated Remote contribution, then the UI that calls it.
 * @param ctx - browser plugin context.
 * @param contribution - generated `bobMemory` Remote definitions.
 * @returns disposer withdrawing the UI before the Remote namespace.
 */
export async function mountMemory(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  const unmountRemote = await ctx.remote.$mount(contribution)
  const ui = ctx.inject(['remote.bobMemory', ...inject.slice(1)], registerUi)
  return async () => {
    await ui.dispose()
    await unmountRemote()
  }
}
