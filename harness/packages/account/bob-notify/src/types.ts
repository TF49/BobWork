/**
 * Types shared by the notification service, its browser half, and the Desktop provider of system notifications.
 * @module @deepseek-ai/dsh-bob-notify/types
 */

import type {} from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-typert-protocol'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** Only the owner may read or change the notification settings; every other principal is refused. */
    'bobNotify/owner-only': {}
    /** A robot or remote-stop input was malformed; the message names the field. */
    'bobNotify/invalid': {}
  }
}

/** IM platform of a group robot. */
export type BobNotifyImKind = 'wecom' | 'feishu' | 'dingtalk'

/** One saved group robot, without its webhook address or signing secret. */
export interface BobNotifyImTarget {
  /** Identity the browser half removes or tests the robot by. */
  readonly id: string
  readonly kind: BobNotifyImKind
  /** Host of the webhook followed by the last four characters of its token. */
  readonly address: string
  /** Whether messages carry a signature made with a saved secret. */
  readonly signed: boolean
}

/** A group robot to save: its full webhook address and, when the robot requires signed messages, its secret. */
export interface BobNotifyImTargetInput {
  readonly kind: BobNotifyImKind
  readonly url: string
  readonly secret?: string
}

/** Outcome of saving a group robot. */
export type BobNotifyImSaved =
  | { readonly status: 'saved'; readonly target: BobNotifyImTarget }
  /** The address is not an HTTPS webhook of the platform's robot API with a token. */
  | { readonly status: 'invalid' }

/** Outcome of a test message. */
export type BobNotifyImSent =
  | { readonly status: 'sent' }
  | { readonly status: 'failed'; readonly message: string }
  | { readonly status: 'missing' }

/** Connection state of the DingTalk robot that takes stop commands. */
export type BobNotifyRemoteStopState = 'off' | 'connecting' | 'connected' | 'failed'

/** The DingTalk robot that takes stop commands, without its secret. */
export interface BobNotifyRemoteStop {
  readonly state: BobNotifyRemoteStopState
  /** Client ID of the DingTalk application; absent while none is saved. */
  readonly clientId?: string
  /** Why the latest connection failed; present while `state` is `failed`. */
  readonly message?: string
}

/** DingTalk application credentials of the robot that takes stop commands. */
export interface BobNotifyRemoteStopInput {
  readonly clientId: string
  readonly clientSecret: string
}

/** One system notification. */
export interface SystemNotification {
  readonly title: string
  readonly body: string
}

/** Shows system notifications; the Desktop Host provides it as `ctx.systemNotifier`. */
export interface SystemNotifier {
  /**
   * Show one notification unless the application's window is in front.
   * @param notification - title and text.
   * @returns whether it was shown.
   */
  notify(notification: SystemNotification): Promise<boolean>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    systemNotifier: SystemNotifier
  }
}
