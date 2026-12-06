/**
 * Client mirror of the memory lists the Session panel shows. One reconnecting Remote stream per project directory,
 * opened while at least one rendered section watches that directory and closed when the last one stops.
 */
import type { Context } from '@deepseek-ai/cordis'
import { RemoteStreamCarrierError } from '@deepseek-ai/dsh-api-gateway/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-bob-memory/remote'
import type { BobMemoryListing } from '../types.ts'

/** What the Client knows about the memories of one project directory. */
export type MemoryView =
  | { readonly state: 'loading' }
  | { readonly state: 'ready'; readonly listing: BobMemoryListing }
  | { readonly state: 'down'; readonly listing?: BobMemoryListing }

/** Memory views keyed by project directory. */
export type MemoryViews = Record<string, MemoryView>

/** The mirrored lists and their watch operation. */
export interface MemorySource {
  /** Views of every watched directory. */
  readonly state: SnapshotStore<MemoryViews>
  /**
   * Watch one directory until the returned release runs.
   * @param directory - absolute project directory.
   * @returns the release.
   */
  watch(directory: string): () => void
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
 * Create the memory list mirror.
 * @param ctx - Context injecting the mounted `bobMemory` Remote namespace.
 * @returns the mirror.
 */
export function createMemorySource(ctx: Context): MemorySource {
  const state = createSnapshotStore<MemoryViews>({})
  const watched = new Map<string, Watched>()
  const down = (directory: string): void => {
    state.update((draft) => {
      const view = draft[directory]
      if (view === undefined) return
      const listing = view.state === 'loading' ? undefined : view.listing
      draft[directory] = listing === undefined ? { state: 'down' } : { state: 'down', listing }
    })
  }
  const open = (directory: string): Watched => {
    state.update((draft) => { draft[directory] = { state: 'loading' } })
    const stream = ctx.remote.$stream<BobMemoryListing>({
      name: 'Memory list',
      open: signal => ctx.remote.bobMemory.watch(directory, signal),
      ended: () => new RemoteStreamCarrierError('Memory list stream ended'),
      carrierFailed: () => { down(directory) },
    })
    const following = (async () => {
      for await (const item of stream) {
        state.update((draft) => { draft[directory] = { state: 'ready', listing: item.value } })
        item.accept()
      }
    })().catch(() => { down(directory) })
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
    watch: (directory) => {
      const entry = watched.get(directory) ?? open(directory)
      watched.set(directory, entry)
      entry.refs++
      let released = false
      return () => {
        if (released) return
        released = true
        entry.refs--
        if (entry.refs > 0) return
        watched.delete(directory)
        state.set(Object.fromEntries(Object.entries(state.getSnapshot()).filter(([key]) => key !== directory)))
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
