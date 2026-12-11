/** Remote contribution mounting and the Douyin panel. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-bob-douyin/remote'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-file-actions/client'
import type { RemoteResult, TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { DouyinIcon } from './DouyinIcon.tsx'
import { DouyinPage, type DouyinPageInjected } from './DouyinPage.tsx'
import { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'
import { createOverviewSource } from './overview-source.ts'
import type { CallFailed } from './parts.tsx'

/** Services the browser half reads. */
export const inject = ['remote', 'slots', 'locale']

/** Sidebar panel and main-area key of the Douyin panel. */
export const PANEL_ID = 'bob-douyin' as MainPanelId

/** Sidebar order: after the Usage panel at 20 and before the Skills panel at 30. */
const PANEL_ORDER = 25

async function settle<T>(call: Promise<RemoteResult<T>>): Promise<T | CallFailed> {
  const result = await call
  return result.ok ? result.value : { status: 'error' }
}

/**
 * The page's operations over the Remote methods, each failed call reduced to `error`.
 * @param ctx - Context injecting the mounted `bobDouyin` Remote namespace.
 * @returns the operations.
 */
function operationsOf(ctx: Context): Omit<DouyinPageInjected, 'hooks' | 'watch'> {
  const remote = ctx.remote.bobDouyin
  return {
    works: query => settle(remote.works(query)),
    work: awemeId => settle(remote.work(awemeId)),
    analyze: share => settle(remote.analyze(share)),
    retry: (awemeId, reanalyze) => settle(remote.retry(awemeId, reanalyze)),
    cancel: awemeId => settle(remote.cancel(awemeId)),
    removeWork: awemeId => settle(remote.removeWork(awemeId)),
    markdown: awemeId => settle(remote.markdown(awemeId)),
    reveal: awemeId => settle(remote.reveal(awemeId)),
    addCreator: (input, intervalHours, maxPerCheck) => settle(remote.addCreator(input, intervalHours, maxPerCheck)),
    updateCreator: (id, patch) => settle(remote.updateCreator(id, patch)),
    removeCreator: id => settle(remote.removeCreator(id)),
    checkNow: id => settle(remote.checkNow(id)),
    openDouyin: () => settle(remote.openDouyin()),
    signOut: () => settle(remote.signOut()),
    saveMarkdown: async (text, name) => {
      const files = ctx.get('fileActions')
      if (files === undefined) return 'failed'
      try {
        const result = await files.save({
          url: '', name, mediaType: 'text/markdown',
          read: () => Promise.resolve(new Blob([text], { type: 'text/markdown;charset=utf-8' })),
        }, files.canSaveAs ? 'saveAs' : 'download')
        return result.status === 'cancelled' ? 'cancelled' : 'saved'
      } catch (_failed) {
        // The platform's save reports nothing more useful than that it failed.
        return 'failed'
      }
    },
  }
}

/**
 * Register the dictionaries, the overview mirror, and the Douyin panel.
 * @param ctx - Context injecting the mounted `bobDouyin` Remote namespace.
 */
function registerUi(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'bob-douyin: dictionaries')
  const t = ctx.locale.bind(NS)
  const overview = createOverviewSource(ctx)
  ctx.effect(() => () => { void overview.dispose() }, 'bob-douyin: overview')
  const page: DouyinPageInjected = { hooks: { bobDouyinOverview: overview.state }, watch: () => overview.watch(), ...operationsOf(ctx) }
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: PANEL_ORDER, locale: NS, label: () => t('panel'),
  }, DouyinIcon))
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS, inject: () => page }, DouyinPage))
}

/**
 * Mount the generated Remote contribution, then the UI that calls it.
 * @param ctx - browser plugin context.
 * @param contribution - generated `bobDouyin` Remote definitions.
 * @returns disposer withdrawing the UI before the Remote namespace.
 */
export async function mountDouyin(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  const unmountRemote = await ctx.remote.$mount(contribution)
  const ui = ctx.inject(['remote.bobDouyin', ...inject.slice(1)], registerUi)
  return async () => {
    await ui.dispose()
    await unmountRemote()
  }
}
