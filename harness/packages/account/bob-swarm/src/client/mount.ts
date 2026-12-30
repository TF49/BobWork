/** Browser entry: registers the Swarm sidebar panel, main hub page, Session panel section, and @role trigger. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-bob-swarm/remote'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type {} from '@deepseek-ai/dsh-client-ui-session-status/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'
import { registerSwarmMentionTrigger } from './mention-trigger.ts'
import type { SwarmTaskCostSnapshot } from './role-costs.ts'
import { SwarmHubPage, type SwarmHubPageInjected } from './SwarmHubPage.tsx'
import { SwarmIcon } from './SwarmIcon.tsx'
import { SwarmRoomBadge, SwarmRoomPanel, type SwarmRoomPanelInjected } from './SwarmRoomPanel.tsx'
import type { SwarmModelOption } from './SwarmTemplateEditor.tsx'

/** Required browser services. */
export const inject = ['remote', 'slots', 'locale', 'sessions', 'uiWorkspace', 'uiSession', 'uiSession:sessionStatus']

/** Sidebar panel and main area id of the Swarm Hub page. */
export const PANEL_ID = 'bob-swarm' as MainPanelId

/** Sidebar order: between Tasks (10) and Usage (20). */
const PANEL_ORDER = 15

/** Session panel order: above subagents (200) and cost (410) so active swarm rooms surface first. */
const SECTION_ORDER = 150

/** Maximum reconnect backoff when the optional `bobUsage` stream drops. */
const COST_RECONNECT_BASE_MS = 1000
const COST_RECONNECT_MAX_MS = 15_000

interface OptionalModelDirectories {
  readCatalog(): Promise<{
    value: {
      groups: readonly {
        id: string
        label?: string
        models: readonly { id: string; name?: string }[]
      }[]
    } | null
  }>
}

interface OptionalBobUsageRemote {
  watchTask?: (sessionId: SessionId, signal: AbortSignal) => AsyncIterable<unknown>
}

interface OptionalLayoutService {
  openPanel?: (id: MainPanelId) => void
}

interface RemoteNamespaceMap {
  readonly bobUsage?: OptionalBobUsageRemote
}

interface OptionalContextMap {
  readonly modelDirectories?: OptionalModelDirectories
  readonly layout?: OptionalLayoutService
}

function isTaskCostSnapshot(value: unknown): value is SwarmTaskCostSnapshot {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return record.status === 'ready'
    && (record.currency === 'CNY' || record.currency === 'USD')
    && Array.isArray(record.requests)
    && typeof record.total === 'number'
}

/**
 * Follow task costs with linear backoff reset by each ready snapshot.
 * @param ctx - client with an optional usage stream.
 * @param sessionId - root ledger to watch.
 * @param onCost - receiver of validated snapshots while subscribed.
 * @returns disposer aborting the current stream and reconnect timer.
 */
export function subscribeTaskCost(
  ctx: Context | { readonly remote: RemoteNamespaceMap },
  sessionId: SessionId,
  onCost: (cost: SwarmTaskCostSnapshot) => void,
): () => void {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined

  const waitDelay = (ms: number): Promise<void> =>
    new Promise((resolvePromise) => {
      if (controller.signal.aborted) {
        resolvePromise()
        return
      }
      const onAbort = (): void => {
        if (timer !== undefined) clearTimeout(timer)
        timer = undefined
        resolvePromise()
      }
      timer = setTimeout(() => {
        controller.signal.removeEventListener('abort', onAbort)
        timer = undefined
        resolvePromise()
      }, ms)
      controller.signal.addEventListener('abort', onAbort, { once: true })
    })

  const isAborted = (): boolean => controller.signal.aborted
  void (async () => {
    let attempt = 0
    while (!isAborted()) {
      const watchTask = (ctx.remote as RemoteNamespaceMap).bobUsage?.watchTask
      if (watchTask === undefined) {
        attempt = Math.min(attempt + 1, 5)
        await waitDelay(Math.min(COST_RECONNECT_MAX_MS, COST_RECONNECT_BASE_MS * attempt))
        continue
      }
      try {
        for await (const frame of watchTask(sessionId, controller.signal)) {
          if (isAborted()) break
          if (isTaskCostSnapshot(frame)) {
            // Reset backoff only after receiving valid data so flapping streams stay rate-limited.
            attempt = 0
            onCost(frame)
          }
        }
      } catch (_streamDropped) {
        // Retry with bounded backoff when the optional usage stream reconnects or reloads.
      }
      if (isAborted()) break
      attempt = Math.min(attempt + 1, 5)
      await waitDelay(Math.min(COST_RECONNECT_MAX_MS, COST_RECONNECT_BASE_MS * attempt))
    }
  })()

  return () => {
    controller.abort()
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }
}

async function readModelOptions(ctx: Context): Promise<readonly SwarmModelOption[]> {
  const dirs = (ctx as { get(name: 'modelDirectories'): OptionalModelDirectories | undefined }).get('modelDirectories')
    ?? (ctx as OptionalContextMap).modelDirectories
  if (dirs === undefined) return []
  try {
    const state = await dirs.readCatalog()
    const groups = state.value?.groups ?? []
    const options: SwarmModelOption[] = []
    for (const group of groups) {
      const groupName = group.label ?? group.id
      for (const model of group.models) {
        options.push({
          provider: group.id,
          model: model.id,
          label: `${groupName} · ${model.name ?? model.id}`,
        })
      }
    }
    return options
  } catch (_unavailable) {
    return []
  }
}

function registerUi(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'bob-swarm: dictionaries')
  const t = ctx.locale.bind(NS)

  ctx.inject(['inputTriggers'], (scope) => {
    scope.effect(() => registerSwarmMentionTrigger(
      scope,
      ctx.sessions,
      () => t('mention.section'),
      {
        label: () => t('mention.allLabel'),
        description: () => t('mention.allDesc'),
      },
    ), 'bob-swarm: @role trigger')
  })

  const hubInjected: SwarmHubPageInjected = {
    listTemplates: async () => {
      const res = await ctx.remote.bobSwarm.listTemplates()
      if (!res.ok) throw new Error(res.error.message)
      return res.value
    },
    saveTemplate: async (template) => {
      const res = await ctx.remote.bobSwarm.saveTemplate(template)
      return res.ok ? { ok: true, value: res.value } : { ok: false, message: res.error.message }
    },
    deleteTemplate: async (id) => {
      const res = await ctx.remote.bobSwarm.deleteTemplate(id)
      return res.ok ? { ok: true } : { ok: false, message: res.error.message }
    },
    exportTemplateSkill: async (id) => {
      const res = await ctx.remote.bobSwarm.exportTemplateSkill(id)
      return res.ok ? { ok: true, value: res.value } : { ok: false, message: res.error.message }
    },
    importTemplateJson: async (rawJson) => {
      const res = await ctx.remote.bobSwarm.importTemplateJson(rawJson)
      return res.ok ? { ok: true, value: res.value } : { ok: false, message: res.error.message }
    },
    listModels: () => readModelOptions(ctx),
    createRoom: async (input) => {
      const sessionId = await ctx.sessions.create(
        input.workspaceId === undefined ? {} : { workspaceId: input.workspaceId },
      )
      try {
        const res = await ctx.remote.bobSwarm.initRoom({
          sessionId,
          ...input.templateId === undefined ? {} : { templateId: input.templateId },
          title: input.title,
          mode: input.mode,
          ...input.isolation === undefined ? {} : { isolation: input.isolation },
          maxFixRounds: input.maxFixRounds,
          maxConcurrency: input.maxConcurrency,
          leadPrompt: input.leadPrompt,
          roles: input.roles,
        })
        if (!res.ok) {
          return { ok: false, message: t('create.initFailedWithSession', { message: res.error.message, sessionId }) }
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return { ok: false, message: t('create.initFailedWithSession', { message, sessionId }) }
      }
      ctx.uiWorkspace.openSession(sessionId)
      return { ok: true, sessionId }
    },
    openRoom: (sessionId: SessionId) => {
      ctx.uiWorkspace.openSession(sessionId)
    },
    sessionsList: ctx.sessions.list,
    sessionStatus: ctx.uiSession.sessionStatus,
    workspacesList: () => ctx.get('workspaces')?.list,
  }

  const roomInjected: SwarmRoomPanelInjected = {
    sendRoomMessage: async (request) => {
      const res = await ctx.remote.bobSwarm.sendRoomMessage(request)
      return res.ok ? { ok: true, value: res.value } : { ok: false, message: res.error.message }
    },
    triggerAcceptanceRework: async (sessionId) => {
      const res = await ctx.remote.bobSwarm.triggerAcceptanceRework(sessionId)
      return res.ok ? { ok: true, value: res.value } : { ok: false, message: res.error.message }
    },
    listWorktreeDiffs: async (sessionId) => {
      const res = await ctx.remote.bobSwarm.listWorktreeDiffs(sessionId)
      if (!res.ok) throw new Error(res.error.message)
      return res.value
    },
    mergeMemberWorktree: async (sessionId, slug) => {
      const res = await ctx.remote.bobSwarm.mergeMemberWorktree(sessionId, slug)
      return res.ok ? res.value : { ok: false, message: res.error.message }
    },
    discardMemberWorktree: async (sessionId, slug, confirmDiscard) => {
      const res = await ctx.remote.bobSwarm.discardMemberWorktree(sessionId, slug, confirmDiscard)
      return res.ok ? { ok: true } : { ok: false, code: res.error.code, message: res.error.message }
    },
    watchTaskCost: (sessionId, onCost) => subscribeTaskCost(ctx, sessionId, onCost),
    interruptMember: async (sessionId, slug) => {
      const res = await ctx.remote.bobSwarm.interruptMember(sessionId, slug)
      return res.ok ? { ok: true } : { ok: false, message: res.error.message }
    },
    interruptWave: async (sessionId) => {
      const res = await ctx.remote.bobSwarm.interruptWave(sessionId)
      return res.ok ? { ok: true } : { ok: false, message: res.error.message }
    },
    openMember: (parentSessionId, childSessionId) => {
      ctx.uiWorkspace.openSession({ parentSessionId, childSessionId, mode: 'continuable' })
    },
    openHub: () => {
      const layout = (ctx as { get(name: 'layout'): OptionalLayoutService | undefined }).get('layout')
      layout?.openPanel?.(PANEL_ID)
    },
    sessionsList: ctx.sessions.list,
    sessionStatus: ctx.uiSession.sessionStatus,
  }

  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: PANEL_ORDER, locale: NS, label: () => t('panel'),
  }, SwarmIcon))

  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: PANEL_ID, locale: NS, inject: () => hubInjected,
  }, SwarmHubPage))

  ctx.slots.inject('conversation.session.panel.section', function* () {
    yield ctx.slots.register({
      name: 'conversation.session.panel.section',
      id: 'bob-swarm',
      order: SECTION_ORDER,
      label: () => t('section.title'),
      locale: NS,
      inject: () => roomInjected,
    }, SwarmRoomPanel)
    yield ctx.slots.register({
      name: 'conversation.session.panel.section.actions',
      key: 'bob-swarm',
      locale: NS,
      inject: () => ({ sessionsList: ctx.sessions.list, sessionStatus: ctx.uiSession.sessionStatus }),
    }, SwarmRoomBadge)
  })
}

/**
 * Mount the generated `bobSwarm` Remote contribution, then register UI slots.
 * @param ctx - browser plugin context.
 * @param contribution - generated `bobSwarm` Remote definitions.
 * @returns asynchronous disposer for remote and UI registrations.
 */
export async function mountSwarm(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  const unmountRemote = await ctx.remote.$mount(contribution)
  const ui = ctx.inject(['remote:bobSwarm', ...inject.slice(1)], registerUi)
  return async () => {
    await ui.dispose()
    await unmountRemote()
  }
}
