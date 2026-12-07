/** Ordinary feed polling; policy queries and user-authorized transfers keep their own lifetimes. */

import { resolveDurationMs } from './duration-env.ts'
import type { DesktopUpdateCoordinator } from './update-coordinator.ts'
import type { DesktopUpdateState } from './ipc.ts'

/** Validated polling delays; maxBackoffMs caps the final randomized delay. */
export interface DesktopUpdateScheduleConfig {
  readonly intervalMs: number
  /** Delay after the first failure in a row; omitted doubles the interval instead. Later failures keep doubling. */
  readonly retryMs?: number
  readonly maxBackoffMs: number
  readonly jitter: number
}

/** Defaults the environment variables override; the electron-updater feed uses the omitted-argument defaults. */
export interface DesktopUpdateScheduleDefaults {
  readonly intervalMs: number
  readonly retryMs?: number
  readonly maxBackoffMs: number
}

/**
 * GitHub Releases polling: every six hours after the startup check, retrying failures after five minutes and doubling
 * up to the interval. Unauthenticated GitHub requests share 60 per hour per IP address, conditional `304` replies
 * included, and releases are published by hand, so a short interval would spend the shared quota without finding
 * releases sooner; launches, wake from sleep, and Check for Updates add checks between intervals.
 */
export const GITHUB_UPDATE_SCHEDULE_DEFAULTS: DesktopUpdateScheduleDefaults = {
  intervalMs: 6 * 3_600_000,
  retryMs: 300_000,
  maxBackoffMs: 6 * 3_600_000,
}

/**
 * Resolve ordinary-update polling settings without changing mandatory-policy scheduling.
 * @param env - Desktop process environment.
 * @param defaults - Source-specific defaults; omitted uses the ten-minute electron-updater feed defaults.
 * @returns Validated durations and fractional jitter.
 */
export function resolveDesktopUpdateScheduleConfig(env: NodeJS.ProcessEnv, defaults?: DesktopUpdateScheduleDefaults): DesktopUpdateScheduleConfig {
  const intervalMs = resolveDurationMs(env, 'DSH_DESKTOP_UPDATE_CHECK_INTERVAL_MS', defaults?.intervalMs ?? 600_000)
  const maxBackoffMs = resolveDurationMs(env, 'DSH_DESKTOP_UPDATE_CHECK_MAX_BACKOFF_MS',
    Math.max(intervalMs, defaults?.maxBackoffMs ?? 3_600_000))
  const retryMs = env.DSH_DESKTOP_UPDATE_CHECK_RETRY_MS === undefined && defaults?.retryMs === undefined ? undefined
    : resolveDurationMs(env, 'DSH_DESKTOP_UPDATE_CHECK_RETRY_MS', defaults?.retryMs ?? intervalMs)
  const jitter = Number(env.DSH_DESKTOP_UPDATE_CHECK_JITTER ?? 0.2)
  if (!Number.isFinite(jitter) || jitter < 0 || jitter > 1 || maxBackoffMs < intervalMs || (retryMs !== undefined && retryMs > maxBackoffMs)) {
    throw new Error('desktop update: check jitter must be in [0, 1], max backoff must cover the check interval, and the retry delay must not exceed max backoff')
  }
  return { intervalMs, ...retryMs === undefined ? {} : { retryMs }, maxBackoffMs, jitter }
}

/** One completion-based deadline shared by periodic, foreground, resume, and explicit checks. */
export class DesktopUpdateSchedule {
  private timer: ReturnType<typeof setTimeout> | undefined
  private pending: Promise<DesktopUpdateState> | undefined
  private activeChecks = 0
  private disposed = false
  private nextCheck = -Infinity
  private delay: number
  private failing = false

  /**
   * @param updates - Coordinator that joins network checks and retains prepared packages.
   * @param config - Validated polling options.
   * @param random - Instance-local uniform sample in [0, 1).
   * @param now - Monotonic milliseconds, independent of wall-clock corrections.
   */
  constructor(
    private readonly updates: Pick<DesktopUpdateCoordinator, 'check' | 'state'>,
    private readonly config: DesktopUpdateScheduleConfig,
    private readonly random: () => number = Math.random,
    private readonly now: () => number = () => performance.now(),
  ) {
    this.delay = config.intervalMs
  }

  /**
   * Start immediately when due; explicit requests bypass the deadline and share in-flight work.
   * @param manual - Whether a check failure must be visible, including when joining an automatic request.
   * @param force - Whether policy arrival or explicit intent bypasses the automatic deadline.
   * @returns Current state when not due, otherwise the coordinator result. Disposal rejects new work.
   */
  async check(manual = false, force = manual): Promise<DesktopUpdateState> {
    if (this.disposed) throw new Error('desktop update: polling is disposed')
    if (this.pending !== undefined && !manual) return this.pending
    if (!force && this.now() < this.nextCheck) return this.updates.state
    clearTimeout(this.timer)
    this.timer = undefined
    this.activeChecks++
    this.pending = Promise.resolve().then(() => {
      if (this.disposed) throw new Error('desktop update: polling is disposed')
      return this.updates.check(manual)
    }).then(
      (state) => {
        this.complete(state.phase === 'error' && state.failedOperation === 'check')
        return state
      },
      (error: unknown) => { this.complete(true); throw error },
    )
    return this.pending
  }

  /** Stop timers and prevent late completion from rearming; the coordinator owns pending network teardown. */
  dispose(): void {
    this.disposed = true
    clearTimeout(this.timer)
    this.timer = undefined
  }

  private complete(failed: boolean): void {
    // Joined manual callers publish through the coordinator but advance the retry delay only once.
    if (--this.activeChecks !== 0) return
    this.pending = undefined
    this.schedule(failed)
  }

  private schedule(failed: boolean): void {
    if (this.disposed) return
    const { intervalMs, retryMs, maxBackoffMs, jitter } = this.config
    this.delay = !failed ? intervalMs
      : retryMs !== undefined && !this.failing ? retryMs : Math.min(maxBackoffMs, this.delay * 2)
    this.failing = failed
    const lower = Math.max(1_000, this.delay * (1 - jitter))
    const upper = Math.min(maxBackoffMs, this.delay * (1 + jitter))
    const delay = Math.round(lower + (upper - lower) * this.random())
    this.nextCheck = this.now() + delay
    this.timer = setTimeout(() => {
      void this.check(false, true).catch((error: unknown) => { console.error(error) })
    }, delay)
  }
}
