/** Remote contribution mounting, the Skills panel, and the Save as skill button of the Session header. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-bob-skills/remote'
import type { BobSkillInstallProgress } from '../types.ts'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { RemoteResult, TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { SAVE_SKILL_COMMAND } from './command.ts'
import { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'
import { SaveSkillButton, type SaveSkillInjected } from './SaveSkillButton.tsx'
import { SkillsIcon } from './SkillsIcon.tsx'
import { SkillsPage, type SkillsPageInjected } from './SkillsPage.tsx'

/** Services the browser half reads. */
export const inject = ['remote', 'slots', 'locale', 'sessions']

/** Sidebar panel and main-area key of the Skills panel. */
export const PANEL_ID = 'bob-skills' as MainPanelId

/** Sidebar order: after the Usage panel at 20. */
const PANEL_ORDER = 30

/** Header utilities order: left of the Schedule catalog at -5. */
const SAVE_ORDER = -6

/**
 * The page's operations over the Remote methods, each failed call reduced to `error`.
 * @param remote - the mounted `bobSkills` Remote namespace.
 * @returns the operations.
 */
function pageOf(remote: Context['remote']['bobSkills']): SkillsPageInjected {
  const settle = async <T>(call: Promise<RemoteResult<T>>): Promise<T | { readonly status: 'error' }> => {
    const result = await call
    return result.ok ? result.value : { status: 'error' }
  }
  return {
    catalog: refresh => settle(remote.catalog({ refresh })),
    preview: (id, version) => settle(remote.preview(id, version)),
    install: async (id, version, progress) => {
      let last: BobSkillInstallProgress | undefined
      try {
        for await (const update of remote.installSkill(id, version)) {
          last = update
          progress(update.steps)
        }
      } catch (_failed) {
        // The connection ended or the Host refused the call; the page reports it like any failed call.
        return { status: 'error' }
      }
      return last?.result ?? { status: 'error' }
    },
    remove: id => settle(remote.removeSkill(id)),
    check: id => settle(remote.checkSkill(id)),
    repair: (id, checkId) => settle(remote.repairCheck(id, checkId)),
    userSkills: () => settle(remote.userSkills()),
    exportSkill: id => settle(remote.exportSkill(id)),
  }
}

/**
 * Register the dictionaries, the Skills panel, and the Save as skill button.
 * @param ctx - Context injecting the mounted `bobSkills` Remote namespace.
 */
function registerUi(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'bob-skills: dictionaries')
  const t = ctx.locale.bind(NS)
  const page = pageOf(ctx.remote.bobSkills)
  const saveOf = (sessionId: SessionId): SaveSkillInjected => ({
    save: async () => {
      const conversation = ctx.sessions.scope(sessionId)?.get('conversation')
      if (conversation === undefined) throw new Error(`bob-skills: session ${sessionId} has no conversation`)
      await conversation.send(SAVE_SKILL_COMMAND)
    },
  })
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: PANEL_ORDER, locale: NS, label: () => t('panel'),
  }, SkillsIcon))
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS, inject: () => page }, SkillsPage))
  ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
    name: 'conversation.session.header.utilities', id: 'bob-save-skill', order: SAVE_ORDER, locale: NS, inject: saveOf,
  }, SaveSkillButton))
}

/**
 * Mount the generated Remote contribution, then the UI that calls it.
 * @param ctx - browser plugin context.
 * @param contribution - generated `bobSkills` Remote definitions.
 * @returns disposer withdrawing the UI before the Remote namespace.
 */
export async function mountSkills(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  const unmountRemote = await ctx.remote.$mount(contribution)
  const ui = ctx.inject(['remote.bobSkills', ...inject.slice(1)], registerUi)
  return async () => {
    await ui.dispose()
    await unmountRemote()
  }
}
