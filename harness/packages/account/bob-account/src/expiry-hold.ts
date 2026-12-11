/**
 * Steps of Bob-routed Agents held while the account's session is expired. The hold opens when the site stops
 * accepting the session and closes at the next sign-in: held steps continue when the same account signs in again,
 * and are refused when another account signs in, the person signs out, or the service stops.
 * @module
 */

/** Holds the model steps that would run without a valid session. */
export class ExpiryHold {
  private open: { readonly userId: number; readonly settled: PromiseWithResolvers<boolean> } | undefined

  /** Whether steps are being held. */
  get active(): boolean {
    return this.open !== undefined
  }

  /**
   * Start holding steps for the account whose session expired. A hold already open keeps its account.
   * @param userId - the expired session's user; the sign-in of this user releases the held steps.
   */
  start(userId: number): void {
    this.open ??= { userId, settled: Promise.withResolvers<boolean>() }
  }

  /**
   * Wait until the hold ends or the step is cancelled.
   * @param signal - the step's cancellation.
   * @returns `true` when the step may continue, `false` when it must be refused.
   */
  async wait(signal: AbortSignal): Promise<boolean> {
    const open = this.open
    if (open === undefined) return true
    if (signal.aborted) return false
    const aborted = Promise.withResolvers<boolean>()
    const abort = (): void => { aborted.resolve(false) }
    signal.addEventListener('abort', abort, { once: true })
    try {
      return await Promise.race([open.settled.promise, aborted.promise])
    } finally {
      signal.removeEventListener('abort', abort)
    }
  }

  /**
   * End the hold after a sign-in.
   * @param userId - the account that signed in.
   * @returns `resumed` when it is the expired account, `refused` for another account, `none` when nothing was held.
   */
  signedIn(userId: number): 'resumed' | 'refused' | 'none' {
    const open = this.open
    if (open === undefined) return 'none'
    this.open = undefined
    const resumed = open.userId === userId
    open.settled.resolve(resumed)
    return resumed ? 'resumed' : 'refused'
  }

  /**
   * Refuse every held step, after a sign-out or when the service stops.
   * @returns whether steps were being held.
   */
  refuse(): boolean {
    const open = this.open
    if (open === undefined) return false
    this.open = undefined
    open.settled.resolve(false)
    return true
  }
}
