/**
 * Client mirror of the task costs the Session panel shows. One reconnecting Remote stream per Session, opened while
 * at least one rendered section watches that Session and closed when the last one stops.
 */
import type { Context } from '@deepseek-ai/cordis'
import { RemoteStreamCarrierError } from '@deepseek-ai/dsh-api-gateway/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-bob-usage/remote'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { BobTaskCost, BobUsageFailure } from '../types.ts'

/** What the Client knows about one Session's task cost. */
export type TaskCostView =
  | { readonly state: 'loading' }
  | { readonly state: 'ready'; readonly cost: BobTaskCost | BobUsageFailure }
  | { readonly state: 'down'; readonly cost?: BobTaskCost | BobUsageFailure }

/** Task cost views keyed by Session id. */
export type TaskCostViews = Record<string, TaskCostView>

/** The mirrored costs and their watch operation. */
export interface TaskCostSource {
  /** Views of every watched Session. */
  readonly state: SnapshotStore<TaskCostViews>
  /**
   * Watch one Session until the returned release runs.
   * @param sessionId - the Session.
   * @returns the release.
   */
  watch(sessionId: SessionId): () => void
  /**
   * Close every stream.
   * @returns when every stream ended.
   */
  dispose(): Promise<void>
}

interface Watched {
  refs: number
  readonly close: () => Promise<void>
}

/**
 * Create the task cost mirror.
 * @param ctx - Context injecting the mounted `bobUsage` Remote namespace.
 * @returns the mirror.
 */
export function createTaskCostSource(ctx: Context): TaskCostSource {
  const state = createSnapshotStore<TaskCostViews>({})
  const watched = new Map<SessionId, Watched>()
  const down = (sessionId: SessionId): void => {
    state.update((draft) => {
      const view = draft[sessionId]
      if (view === undefined) return
      const cost = view.state === 'loading' ? undefined : view.cost
      draft[sessionId] = cost === undefined ? { state: 'down' } : { state: 'down', cost }
    })
  }
  const open = (sessionId: SessionId): Watched => {
    state.update((draft) => { draft[sessionId] = { state: 'loading' } })
    const stream = ctx.remote.$stream<BobTaskCost | BobUsageFailure>({
      name: 'Task cost',
      open: signal => ctx.remote.bobUsage.watchTask(sessionId, signal),
      ended: () => new RemoteStreamCarrierError('Task cost stream ended'),
      carrierFailed: () => { down(sessionId) },
    })
    const following = (async () => {
      for await (const item of stream) {
        state.update((draft) => { draft[sessionId] = { state: 'ready', cost: item.value } })
        item.accept()
      }
    })().catch(() => { down(sessionId) })
    return {
      refs: 0,
      close: async () => {
        await stream.dispose()
        await following
      },
    }
  }
  return {
    state,
    watch: (sessionId) => {
      const entry = watched.get(sessionId) ?? open(sessionId)
      watched.set(sessionId, entry)
      entry.refs++
      let released = false
      return () => {
        if (released) return
        released = true
        entry.refs--
        if (entry.refs > 0) return
        watched.delete(sessionId)
        state.set(Object.fromEntries(Object.entries(state.getSnapshot()).filter(([key]) => key !== sessionId)))
        void entry.close()
      }
    },
    dispose: async () => {
      const closing = [...watched.values()].map(entry => entry.close())
      watched.clear()
      await Promise.all(closing)
    },
  }
}
