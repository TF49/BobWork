/**
 * Whether the user unfolded the request list of the Cost section. The registration declares it as an exclusive store,
 * so each Session keeps its own while its scope is retained.
 */

import { defineStore, type EngineStoreHandle } from '@deepseek-ai/dsh-client-store'

/** The fold of one Session's request list. */
export interface FoldState {
  /** Whether the list shows every row instead of holding back the rows past its limit. */
  unfolded: boolean
}

/** The Cost section store's write set. */
type FoldActions = {
  unfoldedSet: (draft: FoldState, unfolded: boolean) => void
}

/**
 * Declare the Cost section's store.
 * @returns the store handle to declare on the registration.
 */
export function createFoldStore(): EngineStoreHandle<FoldState, FoldActions> {
  return defineStore({
    init: (): FoldState => ({ unfolded: false }),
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
