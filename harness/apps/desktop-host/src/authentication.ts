/** Receive the Desktop startup credential over the private parent IPC channel. */

interface AuthenticationChannel {
  readonly connected: boolean
  on(event: 'message', listener: (message: unknown) => void): unknown
  on(event: 'disconnect', listener: () => void): unknown
  off(event: 'message', listener: (message: unknown) => void): unknown
  off(event: 'disconnect', listener: () => void): unknown
}

/** Normal parent termination before or after private credential delivery. */
export class DesktopAuthenticationEnd extends Error {
  constructor(readonly kind: 'shutdown' | 'disconnected') {
    super(kind === 'shutdown' ? 'Desktop authentication cancelled by shutdown' : 'Desktop authentication channel disconnected')
    this.name = 'DesktopAuthenticationEnd'
  }
}

/** What the parent delivers in its one authentication message. */
export interface DesktopStartupCredential {
  /** Cookie value that admits the parent's requests. */
  readonly secret: string
  /** Key the credentials store seals its document with; absent when the parent supplies none. */
  readonly sealingKey?: Uint8Array
}

/** One private credential receipt and the lifetime of its parent channel. */
export interface DesktopSecretReceipt {
  readonly credential: Promise<DesktopStartupCredential>
  readonly signal: AbortSignal
  /** Remove private IPC listeners and end any pending receipt. */
  dispose(): void
}

/**
 * Install credential receipt before publishing the Host's starting message.
 * @param channel - owned parent IPC connection.
 * @returns one credential, with the sealing key when the parent sent one, and a signal ended by disconnect, shutdown,
 * invalid input, or duplicate delivery.
 * Pending receipt rejects with DesktopAuthenticationEnd for normal parent termination; malformed or repeated credentials remain failures.
 */
export function receiveDesktopSecret(channel: AuthenticationChannel): DesktopSecretReceipt {
  const delivered = Promise.withResolvers<DesktopStartupCredential>()
  const lifetime = new AbortController()
  let received = false
  const detach = (): void => {
    channel.off('message', onMessage)
    channel.off('disconnect', onDisconnect)
  }
  const end = (error: Error): void => {
    if (lifetime.signal.aborted) return
    detach()
    lifetime.abort(error)
    delivered.reject(error)
  }
  const onDisconnect = (): void => { end(new DesktopAuthenticationEnd('disconnected')) }
  const onMessage = (message: unknown): void => {
    if (typeof message !== 'object' || message === null || !('type' in message)) return
    if (message.type === 'shutdown') { end(new DesktopAuthenticationEnd('shutdown')); return }
    if (message.type !== 'desktop-auth') return
    if (received) { end(new Error('Desktop authentication credential already received')); return }
    const sealed = 'sealingKey' in message
    if (Array.isArray(message) || Object.keys(message).length !== (sealed ? 3 : 2) || !('secret' in message)
      || !isKey(message.secret) || (sealed && !isKey(message.sealingKey))) {
      end(new Error('Desktop authentication message is invalid'))
      return
    }
    received = true
    delivered.resolve(sealed
      ? { secret: message.secret, sealingKey: Buffer.from(message.sealingKey as string, 'base64url') }
      : { secret: message.secret })
  }
  channel.on('message', onMessage)
  channel.on('disconnect', onDisconnect)
  if (!channel.connected) onDisconnect()
  return {
    credential: delivered.promise,
    signal: lifetime.signal,
    dispose() { end(new Error('Desktop authentication receiver disposed')) },
  }
}

/** A canonical base64url encoding of 32 bytes. */
function isKey(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/u.test(value)
    && Buffer.from(value, 'base64url').toString('base64url') === value
}
