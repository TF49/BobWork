/** The watcher reports each ended turn of a top-level Session with its request, report, duration, and scheduled message. */
import { expect, it, vi } from 'vitest'
import type { Session } from '@deepseek-ai/dsh-session'
import { TurnWatcher, type EndedTurn } from '../src/watcher.ts'
import { eventsOf, sessionOf, stopped } from './session-events.ts'

function watched(watcher: TurnWatcher, session: Session) {
  return eventsOf((event) => { watcher.observe(session, event) })
}

it('reports a turn with its last request, last report, and duration', () => {
  let now = 1_000
  const ended = vi.fn((_turn: EndedTurn) => {})
  const watcher = new TurnWatcher(ended, () => now)
  const main = sessionOf()
  const events = watched(watcher, main)
  events.user('写周报')
  events.start()
  events.user('', [{ type: 'text', text: ' ' }])
  events.report('第一版')
  events.report('')
  events.other()
  now = 61_000
  events.end({ kind: 'completed' })
  expect(ended).toHaveBeenLastCalledWith({ session: main, turn: 1, reason: { kind: 'completed' }, durationMs: 60_000, request: '写周报', report: '第一版' })
  expect(watcher.describe(main)).toEqual({ request: '写周报' })
})

it('marks a turn a scheduled message started until the next turn starts', () => {
  const ended = vi.fn((_turn: EndedTurn) => {})
  const watcher = new TurnWatcher(ended, () => 5)
  const main = sessionOf()
  const events = watched(watcher, main)
  events.start(2)
  events.scheduled('scheduled')
  expect(watcher.describe(main)).toEqual({ request: '', scheduled: 'scheduled' })
  events.end(stopped, 2)
  expect(ended).toHaveBeenLastCalledWith(expect.objectContaining({ scheduled: 'scheduled', request: '', report: '' }))
  events.start(3)
  expect(watcher.describe(main)).toEqual({ request: '' })
})

it('ignores subagent Sessions and forgets a closed Session', () => {
  const ended = vi.fn((_turn: EndedTurn) => {})
  const watcher = new TurnWatcher(ended)
  const child = sessionOf('subagent')
  const childEvents = watched(watcher, child)
  childEvents.user('子任务')
  childEvents.end({ kind: 'completed' })
  expect(ended).not.toHaveBeenCalled()
  expect(watcher.describe(child)).toEqual({ request: '' })
  const main = sessionOf()
  watched(watcher, main).user('任务')
  watcher.forget(main)
  expect(watcher.describe(main)).toEqual({ request: '' })
})
