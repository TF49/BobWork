/**
 * Claims the Bob Work Harness home for this process before any module resolves a Harness path. `main.ts` imports this
 * module first; the Host inherits the resulting `DSH_HOME`.
 */

import { homedir } from 'node:os'
import { claimBobWorkHome } from './bob-work-home.ts'

/** The Bob Work home when this process set `DSH_HOME`; `undefined` when the launcher supplied one. */
export const claimedBobWorkHome: string | undefined = claimBobWorkHome(process.env, homedir())
