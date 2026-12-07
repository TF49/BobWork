/** The Desktop Host provides the platform trash by asking Main over the child-process channel and settling with its reply. */
import { EventEmitter } from 'node:events'
import { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-fs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DesktopShellHostMessage } from '../src/types.ts'
import * as plugin from '../src/desktop-shell.ts'

const originalProcess = process
const sent: DesktopShellHostMessage[] = []
let events: EventEmitter
let ctx: Context

beforeEach(() => {
  sent.length = 0
  events = new EventEmitter()
  vi.stubGlobal('process', new Proxy(originalProcess, {
    get(target, property, receiver) {
      if (property === 'on') return events.on.bind(events)
      if (property === 'off') return events.off.bind(events)
      if (property === 'send') return (message: DesktopShellHostMessage, callback: (error: Error | null) => void) => { sent.push(message); callback(null); return true }
      if (property === 'connected') return true
      const value: unknown = Reflect.get(target, property, receiver)
      return value
    },
  }))
  ctx = new Context()
})

afterEach(async () => {
  await ctx.fiber.dispose()
  vi.unstubAllGlobals()
})

it('moves a file into the trash through Main and fails with Main’s error', async () => {
  await ctx.plugin(plugin)
  const moved = ctx.fsTrash.trash('/work/a.txt')
  await vi.waitFor(() => { expect(sent).toHaveLength(1) })
  expect(sent[0]).toEqual({ type: 'desktop-shell', requestId: 1, request: { op: 'trash', path: '/work/a.txt' } })
  events.emit('message', { type: 'desktop-shell', requestId: 1 })
  await expect(moved).resolves.toBeUndefined()
  const refused = ctx.fsTrash.trash('/work/locked')
  events.emit('message', { type: 'desktop-shell', requestId: 2, error: 'refused' })
  await expect(refused).rejects.toThrow('refused')
})
