import type { ChildProcess } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { DesktopParentAuthentication } from '../src/parent-authentication.ts'

type Sent = Record<string, unknown>

/** A child-process channel that records each message and reports it delivered. */
function channel(): { sent: Sent[] } & Pick<ChildProcess, 'send'> {
  const sent: Sent[] = []
  const send = (message: Sent, callback: (error: Error | null) => void): boolean => { sent.push(message); callback(null); return true }
  return { sent, send: send as ChildProcess['send'] }
}

describe('DesktopParentAuthentication', () => {
  it('sends the sealing key as base64url beside the credential', async () => {
    const target = channel()
    const key = new Uint8Array(32).fill(255)
    const authentication = new DesktopParentAuthentication(key)
    await authentication.deliver(target)
    expect(target.sent).toHaveLength(1)
    const { secret, ...rest } = target.sent[0]!
    expect(secret).toMatch(/^[\w-]{43}$/u)
    expect(rest).toEqual({ type: 'desktop-auth', sealingKey: Buffer.from(key).toString('base64url') })
    expect(await authentication.readyCookie()).toBe(`dsh-desktop-session=${String(target.sent[0]!.secret)}`)
  })

  it('sends only the credential without a key', async () => {
    const target = channel()
    await new DesktopParentAuthentication().deliver(target)
    expect(Object.keys(target.sent[0]!)).toEqual(['type', 'secret'])
  })
})
