import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import LlmRuntime, { createUserMessage, LlmError, type ContextFormed, type RequestMessage } from '@deepseek-ai/dsh-llm'
import { buildForkSeed, interruptedTurnClosers, SessionLogOffset, SessionSeq, type SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { createTestAgent, createDetachedSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import { MockAdapter, textResponse } from './mock-adapter.ts'

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'settlement-test': { kind: 'settlement-test' } & ContextFormed
  }
}

function message(text: string) {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

/** Types of the logged turn and message events, in order. */
function transcript(agent: Agent): string[] {
  return agent.session.snapshotEvents().map(event => event.type)
    .filter(type => ['turn/start', 'turn/end', 'step/start', 'step/end', 'system/message', 'user/message', 'request/header'].includes(type))
}

/** Ids of the logged messages that the user or a listener wrote, without the loop's own context messages. */
function admitted(agent: Agent): string[] {
  return agent.session.snapshotEvents().flatMap(event => event.type === 'user/message' && event.data.source.kind === 'user' ? [event.data.id] : [])
}

function ending(agent: Agent) {
  return agent.session.snapshotEvents().filter(event => event.type === 'turn/end').at(-1)?.data.reason
}

function texts(messages: readonly RequestMessage[]): string[] {
  return messages.flatMap(item => item.content.flatMap(block => block.type === 'text' ? [block.text] : []))
}

async function harness(adapter = new MockAdapter([textResponse('done')])) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, {})
  ctx.llm.registerAdapter(['mock'], adapter)
  const agent = await createTestAgent(ctx, brandString<SessionId>('settlement'), { provider: 'mock', model: 'mock' })
  return { ctx, agent }
}

describe('inbox settlement over the loop', () => {
  it('keeps a claim recoverable when Stop interrupts pre-step', async () => {
    const { ctx, agent } = await harness()
    const claimed = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    onTestFinished(() => { release.resolve(undefined) })
    ctx.on('agent/pre-step', async (_event, next) => {
      claimed.resolve(undefined)
      await release.promise
      return next()
    })

    const stopped = message('stopped')
    agent.followup(stopped)
    await claimed.promise
    expect(agent.inbox.nextTurn).toEqual([])
    agent.cancel({ kind: 'user' }, { keepInbox: true })
    release.resolve(undefined)
    await agent.whenIdle()
    expect(agent.inbox.nextTurn).toEqual([stopped])
  })

  it('discards the claim when Stop clears the queue during pre-step', async () => {
    const { ctx, agent } = await harness()
    const claimed = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    onTestFinished(() => { release.resolve(undefined) })
    ctx.on('agent/pre-step', async (_event, next) => {
      claimed.resolve(undefined)
      await release.promise
      return next()
    })

    agent.followup(message('stopped'))
    agent.followup(message('queued behind'))
    await claimed.promise
    agent.cancel({ kind: 'user' })
    release.resolve(undefined)
    await agent.whenIdle()
    expect(agent.inbox.nextTurn).toEqual([])
    const events = agent.session.snapshotEvents()
    expect(events.filter(event => event.type === 'agent/inbox/spliced' && event.data.inserted.length > 0)).toHaveLength(2)
  })

  it('returns only the user\'s part of a claim when disposal interrupts pre-step', async () => {
    const { ctx } = await harness()
    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('disposed-in-pre-step'), agentOptions: { provider: 'mock', model: 'mock' },
    })
    const { agent } = handle
    const claimed = Promise.withResolvers<undefined>()
    ctx.on('agent/pre-step', ({ signal }) => {
      claimed.resolve(undefined)
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => { reject(new Error('held step cancelled')) }, { once: true })
      })
    })
    const held = message('held')
    const steering = message('steering')
    const queued = message('queued')
    agent.inject(createUserMessage({ content: [{ type: 'text', text: 'context' }], source: { kind: 'settlement-test' } }))
    agent.followup(held)
    await claimed.promise
    agent.followup(queued)
    agent.steer(steering)
    await handle.dispose()
    expect(agent.inbox.nextTurn).toEqual([held, steering, queued])
    expect(agent.inbox.nextStep).toEqual([])
    expect(ending(agent)).toEqual({ kind: 'aborted', reason: { kind: 'disposed' } })

    // A later cancellation, such as a parent stopping its children, no longer discards them.
    agent.cancel({ kind: 'parent' })
    expect(agent.inbox.nextTurn).toEqual([held, steering, queued])
  })

  it('starts no further turn when a listener disposes the Agent as its turn ends', async () => {
    const adapter = new MockAdapter([textResponse('done'), textResponse('must not run')])
    const { ctx } = await harness(adapter)
    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('disposed-at-turn-end'), agentOptions: { provider: 'mock', model: 'mock' },
    })
    const queued = message('queued')
    let disposal: Promise<void> | undefined
    ctx.on('session/event', (session, event) => {
      if (session === handle.agent.session && event.type === 'turn/end') disposal ??= handle.dispose()
    })
    handle.agent.followup(message('first'))
    handle.agent.followup(queued)
    await vi.waitFor(() => { expect(disposal).toBeDefined() })
    await disposal
    expect(transcript(handle.agent).filter(type => type === 'turn/start')).toHaveLength(1)
    expect(adapter.requests).toHaveLength(1)
    expect(handle.agent.inbox.nextTurn).toEqual([queued])
  })

  it('forks a crashed parent without restoring the claim its interrupted turn left', async () => {
    const { ctx } = await harness()
    const claimed = message('claimed by the parent')
    const queued = message('still queued in the parent')
    const parent = await createDetachedSession(ctx, { id: brandString<SessionId>('fork-parent') })
    parent.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [claimed, queued] })
    parent.append('turn/start', { turn: 1 })
    parent.append('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] })
    // A cold read of the stored parent closes its open turn as interrupted inside the inherited prefix.
    const stored = parent.snapshotEvents()
    const repaired = [...stored, ...interruptedTurnClosers(stored)]
    const seed = buildForkSeed(repaired, SessionSeq(repaired.length - 1))
    const data = await ctx.sessionData.create(
      brandString<SessionId>('fork-child'), { isSeeded: true },
      { seed, inheritedEventCount: SessionLogOffset(repaired.length) },
    )
    const handle = await ctx.agents.createFromData(data, {
      agentOptions: { provider: 'mock', model: 'mock' },
    })
    onTestFinished(() => handle.dispose())
    expect(handle.agent.inbox.nextTurn).toEqual([queued])
    expect(handle.agent.session.snapshotEvents().filter(event => event.type === 'agent/inbox/spliced')).toHaveLength(2)
  })

  it('creates a fresh Agent without recording an inbox return', async () => {
    const { agent } = await harness()
    expect(agent.session.snapshotEvents().some(event => event.type === 'agent/inbox/spliced')).toBe(false)
  })

  it('returns the entire claim without another wake when pre-step throws after filtering', async () => {
    const { ctx, agent } = await harness()
    const omitted = message('omitted')
    const kept = message('kept')
    agent.inject(omitted)
    ctx.on('agent/pre-step', ({ messages }) => {
      messages.splice(0, 1)
      throw new Error('pre-step failed')
    })

    agent.followup(kept)
    await agent.whenIdle()
    const events = agent.session.snapshotEvents()
    expect(events.filter(event => event.type === 'turn/start')).toHaveLength(1)
    expect(events.some(event => event.type === 'step/start')).toBe(false)
    expect(events.some(event => event.type === 'user/message')).toBe(false)
    expect(agent.inbox.nextTurn).toEqual([omitted, kept])
  })

  it('keeps the input of a step whose request preparation fails', async () => {
    const adapter = new MockAdapter([textResponse('answered')])
    const { ctx, agent } = await harness(adapter)
    const stop = ctx.on('agent/request', () => { throw new LlmError('route refused', 'AUTH') })
    const claimed = message('claimed')
    agent.followup(claimed)
    await agent.whenIdle()

    expect(transcript(agent)).toEqual(['turn/start', 'step/start', 'system/message', 'user/message', 'step/end', 'turn/end'])
    expect(admitted(agent)).toEqual([claimed.id])
    expect(agent.inbox.nextTurn).toEqual([])
    expect(ending(agent)).toMatchObject({ kind: 'error', error: { code: 'AUTH', message: 'route refused' } })

    stop()
    agent.followup(message('next'))
    await agent.whenIdle()
    expect(texts(adapter.requests[0]!.messages)).toEqual(expect.arrayContaining(['claimed', 'next']))
  })

  it('ends a step with the failure its decision carries, after its messages and without a request', async () => {
    const adapter = new MockAdapter([textResponse('answered')])
    const { ctx, agent } = await harness(adapter)
    const failure = { code: 'ACCOUNT_SIGN_IN_REQUIRED', message: 'sign in first' }
    let prepared = 0
    ctx.on('agent/request', (_payload, next) => { prepared++; return next() })
    const added = message('added by an outer listener')
    ctx.on('agent/pre-step', async (_payload, next) => {
      const decision = await next()
      return decision.kind === 'reject' ? decision : { ...decision, messages: [...decision.messages, added] }
    })
    const stop = ctx.on('agent/pre-step', async (_payload, next) => {
      const decision = await next()
      return decision.kind === 'reject' ? decision : { ...decision, failure }
    })
    const claimed = message('claimed')
    agent.followup(claimed)
    await agent.whenIdle()

    expect(prepared).toBe(0)
    expect(adapter.requests).toEqual([])
    expect(admitted(agent)).toEqual([claimed.id, added.id])
    expect(agent.inbox.nextTurn).toEqual([])
    expect(ending(agent)).toEqual({ kind: 'error', error: failure })
    stop()
  })

  it.each([
    { name: 'keeps the input in history when the stop keeps the inbox', keepInbox: true },
    { name: 'drops the input when the stop clears the inbox', keepInbox: false },
  ])('stopped during request preparation, it $name', async ({ keepInbox }) => {
    const { ctx, agent } = await harness()
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    ctx.on('agent/request', async (_payload, next) => {
      entered.resolve(undefined)
      await release.promise
      return next()
    })
    const claimed = message('claimed')
    agent.followup(claimed)
    await entered.promise
    agent.cancel({ kind: 'user' }, { keepInbox })
    release.resolve(undefined)
    await agent.whenIdle()

    expect(admitted(agent)).toEqual(keepInbox ? [claimed.id] : [])
    expect(agent.inbox.nextTurn).toEqual([])
    expect(ending(agent)).toEqual({ kind: 'aborted', reason: { kind: 'user' } })
  })

  it('reports both failures when the input of a failed step cannot be recorded', async () => {
    const { ctx, agent } = await harness()
    const errors: unknown[] = []
    ctx.on('agent/error', ({ error }) => { errors.push(error) })
    const refused = new LlmError('route refused', 'AUTH')
    ctx.on('agent/request', () => { throw refused })
    const original = agent.session.append.bind(agent.session)
    const unwritable = new Error('history unwritable')
    vi.spyOn(agent.session, 'append').mockImplementation((type, ...rest) => {
      if (type === 'user/message') throw unwritable
      return (original as (...args: unknown[]) => never)(type, ...rest)
    })
    agent.followup(message('claimed'))
    await agent.whenIdle()

    expect(errors).toHaveLength(1)
    expect((errors[0] as AggregateError).errors).toEqual([refused, unwritable])
    expect(transcript(agent).slice(-2)).toEqual(['step/end', 'turn/end'])
  })

  it('returns a prompt on every failure so it runs once the cause is fixed', async () => {
    const adapter = new MockAdapter([textResponse('first'), textResponse('second'), textResponse('third')])
    const { ctx, agent } = await harness(adapter)
    let broken = true
    ctx.on('agent/pre-step', (_event, next) => {
      if (broken) throw new Error('environment broken')
      return next()
    })
    const stuck = message('stuck')
    const queued = message('while broken')
    const last = message('after fix')
    agent.followup(stuck)
    await agent.whenIdle()
    expect(agent.inbox.nextTurn).toEqual([stuck])

    agent.followup(queued)
    await agent.whenIdle()
    expect(agent.inbox.nextTurn).toEqual([stuck, queued])

    broken = false
    agent.followup(last)
    await agent.whenIdle()
    const admitted = agent.session.snapshotEvents().flatMap(event => event.type === 'user/message' ? [event.data.id] : [])
    expect(admitted).toEqual([stuck.id, queued.id, last.id])
    expect(agent.inbox.nextTurn).toEqual([])
  })

  it('reports a refused return and still closes the turn with the original failure', async () => {
    const { ctx, agent } = await harness()
    const errors: unknown[] = []
    ctx.on('agent/error', ({ error }) => { errors.push(error) })
    ctx.on('agent/pre-step', () => { throw new Error('pre-step failed') })
    const original = agent.session.append.bind(agent.session)
    let armed = false
    vi.spyOn(agent.session, 'append').mockImplementation((type, ...rest) => {
      if (armed && type === 'agent/inbox/spliced' && (rest[0] as { inserted: unknown[] }).inserted.length > 0) {
        throw new Error('append unavailable')
      }
      return (original as (...args: unknown[]) => never)(type, ...rest)
    })

    const unreturnable = message('unreturnable')
    agent.followup(unreturnable)
    armed = true
    await agent.whenIdle()
    expect(agent.inbox.nextTurn).toEqual([])
    expect(errors).toEqual([expect.objectContaining({ message: 'append unavailable' })])
    const ending = agent.session.snapshotEvents().find(event => event.type === 'turn/end')
    expect(ending?.data.reason.kind).toBe('error')
    expect(JSON.stringify(ending?.data.reason)).toContain('pre-step failed')
  })
})
