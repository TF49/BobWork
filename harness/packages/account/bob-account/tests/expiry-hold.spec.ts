import { describe, expect, it } from 'vitest'
import { ExpiryHold } from '../src/expiry-hold.ts'

describe('ExpiryHold', () => {
  it('lets steps through while nothing is held', async () => {
    const hold = new ExpiryHold()
    expect(hold.active).toBe(false)
    expect(await hold.wait(new AbortController().signal)).toBe(true)
    expect(hold.signedIn(1)).toBe('none')
    expect(hold.refuse()).toBe(false)
  })

  it('holds steps until the same account signs in again', async () => {
    const hold = new ExpiryHold()
    hold.start(7)
    hold.start(8)
    const waiting = hold.wait(new AbortController().signal)
    expect(hold.active).toBe(true)
    expect(hold.signedIn(7)).toBe('resumed')
    expect(await waiting).toBe(true)
    expect(hold.active).toBe(false)
  })

  it('refuses held steps when another account signs in', async () => {
    const hold = new ExpiryHold()
    hold.start(7)
    const waiting = hold.wait(new AbortController().signal)
    expect(hold.signedIn(9)).toBe('refused')
    expect(await waiting).toBe(false)
  })

  it('refuses held steps at sign-out', async () => {
    const hold = new ExpiryHold()
    hold.start(7)
    const waiting = hold.wait(new AbortController().signal)
    expect(hold.refuse()).toBe(true)
    expect(await waiting).toBe(false)
  })

  it('refuses a step whose turn is cancelled while held, and one cancelled before it waits', async () => {
    const hold = new ExpiryHold()
    hold.start(7)
    const controller = new AbortController()
    const waiting = hold.wait(controller.signal)
    controller.abort()
    expect(await waiting).toBe(false)
    expect(await hold.wait(controller.signal)).toBe(false)
    expect(hold.active).toBe(true)
  })
})
