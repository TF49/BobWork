/** Main runs validated Host trash and notification requests, answers each by request id, and fails a Host with a malformed envelope. */
import { describe, expect, it, vi } from 'vitest'
import { createDesktopShellChannel, parseDesktopShellHostRequest } from '../src/desktop-shell/channel.ts'

function attach(actions: Parameters<typeof createDesktopShellChannel>[0], stopping = false) {
  const sent: unknown[] = []
  const send = vi.fn((message: unknown, callback?: (error: Error | null) => void) => {
    sent.push(message)
    callback?.(null)
    return true
  })
  const child = { connected: true, send, kill: vi.fn(() => true) }
  const host = { fail: vi.fn(), stopping: () => stopping }
  const receive = createDesktopShellChannel(actions).attach(child, host)
  return { receive, sent, child, host }
}

describe('desktop shell requests', () => {
  it('accepts an absolute trash path and a bounded notification, and rejects anything else', () => {
    expect(parseDesktopShellHostRequest({ op: 'trash', path: '/tmp/a.txt' })).toEqual({ op: 'trash', path: '/tmp/a.txt' })
    expect(parseDesktopShellHostRequest({ op: 'notify', title: 'Done', body: '' })).toEqual({ op: 'notify', title: 'Done', body: '' })
    for (const value of [{ op: 'trash', path: 'relative.txt' }, { op: 'notify', title: '', body: 'x' }, { op: 'open', path: '/a' }, null]) {
      expect(() => parseDesktopShellHostRequest(value)).toThrow()
    }
  })

  it('runs each request and replies with its value or error, and refuses requests while the Host stops', async () => {
    const trash = vi.fn(async (path: string) => { if (path === '/locked') throw new Error('refused') })
    const notify = vi.fn(async () => true)
    const { receive, sent } = attach({ trash, notify })
    expect(receive({ type: 'web-search', requestId: 1, request: {} })).toBe(false)
    expect(receive({ type: 'desktop-shell', requestId: 1, request: { op: 'trash', path: '/a.txt' } })).toBe(true)
    expect(receive({ type: 'desktop-shell', requestId: 2, request: { op: 'notify', title: 'Done', body: 'Task finished' } })).toBe(true)
    expect(receive({ type: 'desktop-shell', requestId: 3, request: { op: 'trash', path: '/locked' } })).toBe(true)
    expect(receive({ type: 'desktop-shell', requestId: 4, request: { op: 'trash', path: 'relative' } })).toBe(true)
    await vi.waitFor(() => { expect(sent).toHaveLength(4) })
    expect(trash).toHaveBeenCalledWith('/a.txt')
    expect(notify).toHaveBeenCalledWith({ title: 'Done', body: 'Task finished' })
    expect(sent).toEqual(expect.arrayContaining([
      { type: 'desktop-shell', requestId: 1, value: undefined },
      { type: 'desktop-shell', requestId: 2, value: true },
      { type: 'desktop-shell', requestId: 3, error: 'refused' },
      expect.objectContaining({ type: 'desktop-shell', requestId: 4, error: expect.any(String) as string }),
    ]))
    const stopped = attach({ trash, notify }, true)
    stopped.receive({ type: 'desktop-shell', requestId: 5, request: { op: 'trash', path: '/a.txt' } })
    await vi.waitFor(() => { expect(stopped.sent).toEqual([{ type: 'desktop-shell', requestId: 5, error: 'Desktop shell is unavailable while the Host stops' }]) })
  })

  it('fails and terminates a Host whose envelope is malformed', () => {
    const { receive, host, child } = attach({ trash: vi.fn(), notify: vi.fn() })
    expect(receive({ type: 'desktop-shell', requestId: 0, request: {} })).toBe(true)
    expect(host.fail).toHaveBeenCalledWith(new Error('dsh desktop host sent an invalid desktop-shell request'))
    expect(child.kill).toHaveBeenCalledWith('SIGTERM')
  })
})
