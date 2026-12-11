/**
 * Client mirror of the Douyin overview: the sign-in, the creators, the queue and the library revision. One reconnecting
 * Remote stream, open while at least one rendered page watches it and closed when the last one stops.
 */
import type { Context } from '@deepseek-ai/cordis'
import { RemoteStreamCarrierError } from '@deepseek-ai/dsh-api-gateway/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-bob-douyin/remote'
import type { DouyinOverview } from '../types.ts'

/**
 * What the Client knows about the overview:
 * - `loading`: no page watches it, or the first answer has not arrived;
 * - `ready`: the Host's latest overview;
 * - `down`: the stream is lost and reconnects, or failed for good; `overview` is the last one received.
 */
export type OverviewView =
  | { readonly state: 'loading' }
  | { readonly state: 'ready'; readonly overview: DouyinOverview }
  | { readonly state: 'down'; readonly overview?: DouyinOverview }

/** The mirrored overview and its watch operation. */
export interface OverviewSource {
  /** The latest view. */
  readonly state: SnapshotStore<OverviewView>
  /**
   * Follow the overview until the returned release runs; releasing twice does nothing.
   * @returns the release.
   */
  watch(): () => void
  /**
   * Close the stream.
   * @returns when the stream ended.
   */
  dispose(): Promise<void>
}

/**
 * Create the overview mirror.
 * @param ctx - Context injecting the mounted `bobDouyin` Remote namespace.
 * @returns the mirror.
 */
export function createOverviewSource(ctx: Context): OverviewSource {
  const state = createSnapshotStore<OverviewView>({ state: 'loading' })
  let watchers = 0
  let close: (() => Promise<void>) | undefined
  const down = (): void => {
    const view = state.getSnapshot()
    state.set(view.state === 'loading' || view.overview === undefined ? { state: 'down' } : { state: 'down', overview: view.overview })
  }
  const open = (): (() => Promise<void>) => {
    state.set({ state: 'loading' })
    const stream = ctx.remote.$stream<DouyinOverview>({
      name: 'Douyin overview',
      open: signal => ctx.remote.bobDouyin.follow(signal),
      ended: () => new RemoteStreamCarrierError('Douyin overview stream ended'),
      carrierFailed: down,
    })
    const following = (async () => {
      for await (const item of stream) {
        state.set({ state: 'ready', overview: item.value })
        item.accept()
      }
    })().catch(down)
    return async () => {
      await stream.dispose()
      await following
    }
  }
  return {
    state,
    watch: () => {
      watchers++
      close ??= open()
      let released = false
      return () => {
        if (released) return
        released = true
        watchers--
        if (watchers > 0 || close === undefined) return
        const closing = close
        close = undefined
        state.set({ state: 'loading' })
        void closing()
      }
    },
    dispose: async () => {
      const closing = close
      close = undefined
      await closing?.()
    },
  }
}
