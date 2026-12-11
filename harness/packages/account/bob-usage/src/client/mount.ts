/** Remote contribution mounting, the Usage panel, and the Cost section of the Session panel. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-bob-usage/remote'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-file-actions/client'
import type { RemoteResult, TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { createFoldStore } from './fold-store.ts'
import { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'
import { TaskCost, TaskCostTotal, type TaskCostInjected } from './TaskCost.tsx'
import { createTaskCostSource } from './task-source.ts'
import { UsageIcon } from './UsageIcon.tsx'
import { UsagePage, type UsagePageInjected } from './UsagePage.tsx'

/** Services the browser half reads. */
export const inject = ['remote', 'slots', 'locale']

/** Sidebar panel and main-area key of the Usage panel. */
export const PANEL_ID = 'bob-usage' as MainPanelId

/** Sidebar order: after the Tasks panel at 10. */
const PANEL_ORDER = 20

/** Session panel order: after the Memory section at 400. */
const SECTION_ORDER = 410

function answer<T>(result: RemoteResult<T>): T | { readonly status: 'error' } {
  return result.ok ? result.value : { status: 'error' }
}

/**
 * Register the dictionaries, the Usage panel, and the Cost section with its title total.
 * @param ctx - Context injecting the mounted `bobUsage` Remote namespace.
 */
function registerUi(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'bob-usage: dictionaries')
  const t = ctx.locale.bind(NS)
  const tasks = createTaskCostSource(ctx)
  ctx.effect(() => () => { void tasks.dispose() }, 'bob-usage: task costs')
  const page: UsagePageInjected = {
    logs: async query => answer(await ctx.remote.bobUsage.logs(query)),
    daily: async query => answer(await ctx.remote.bobUsage.daily(query)),
    exportLogs: async (query, columns) => answer(await ctx.remote.bobUsage.exportLogs(query, columns)),
    exportDaily: async (query, columns) => answer(await ctx.remote.bobUsage.exportDaily(query, columns)),
    limits: async () => {
      const result = await ctx.remote.bobUsage.limits()
      return result.ok ? result.value : undefined
    },
    setLimits: async limits => (await ctx.remote.bobUsage.setLimits(limits)).ok,
    saveCsv: async (csv, name) => {
      const files = ctx.get('fileActions')
      if (files === undefined) return 'failed'
      try {
        const result = await files.save({
          url: '', name, mediaType: 'text/csv',
          read: () => Promise.resolve(new Blob([csv], { type: 'text/csv;charset=utf-8' })),
        }, files.canSaveAs ? 'saveAs' : 'download')
        return result.status === 'cancelled' ? 'cancelled' : 'saved'
      } catch (_failed) {
        // The platform's save reports nothing more useful than that it failed.
        return 'failed'
      }
    },
  }
  const costs: TaskCostInjected = { hooks: { bobUsageTasks: tasks.state }, watch: sessionId => tasks.watch(sessionId) }
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: PANEL_ORDER, locale: NS, label: () => t('panel'),
  }, UsageIcon))
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS, inject: () => page }, UsagePage))
  ctx.slots.inject('conversation.session.panel.section', function* () {
    yield ctx.slots.register({
      name: 'conversation.session.panel.section', id: 'bob-usage', order: SECTION_ORDER,
      label: () => t('task.title'), locale: NS, store: createFoldStore(), inject: () => costs,
    }, TaskCost)
    yield ctx.slots.register({
      name: 'conversation.session.panel.section.actions', key: 'bob-usage', locale: NS, inject: () => ({ hooks: costs.hooks }),
    }, TaskCostTotal)
  })
}

/**
 * Mount the generated Remote contribution, then the UI that calls it.
 * @param ctx - browser plugin context.
 * @param contribution - generated `bobUsage` Remote definitions.
 * @returns disposer withdrawing the UI before the Remote namespace.
 */
export async function mountUsage(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  const unmountRemote = await ctx.remote.$mount(contribution)
  const ui = ctx.inject(['remote.bobUsage', ...inject.slice(1)], registerUi)
  return async () => {
    await ui.dispose()
    await unmountRemote()
  }
}
