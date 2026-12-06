/**
 * Whether the user unfolded the Memory list of the Session panel. The registration declares it as an exclusive store,
 * so each Session keeps its own while its scope is retained.
 */

import { defineStore, type EngineStoreHandle } from '@deepseek-ai/dsh-client-store'

/** The fold of one Session's Memory list. */
export interface MemorySectionState {
  /** Whether the list shows every row instead of holding back the rows past its limit. */
  unfolded: boolean
}

/** The Memory section store's write set. */
type MemorySectionActions = {
  unfoldedSet: (draft: MemorySectionState, unfolded: boolean) => void
}

/**
 * Declare the Memory section's store.
 * @returns the store handle to declare on the registration.
 */
export function createMemorySectionStore(): EngineStoreHandle<MemorySectionState, MemorySectionActions> {
  return defineStore({
    init: (): MemorySectionState => ({ unfolded: false }),
    actions: {
      /**
       * Record the user's choice to show every row or fold the list again.
       * @param d - draft state.
       * @param unfolded - whether the list now shows every row.
       */
      unfoldedSet: (d, unfolded: boolean) => {
        d.unfolded = unfolded
      },
    },
  })
}
