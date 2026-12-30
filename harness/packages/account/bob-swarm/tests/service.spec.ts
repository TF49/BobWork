import { Service } from '@deepseek-ai/cordis'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { TeamTaskId, TeamTaskView } from '@deepseek-ai/dsh-agent-team/types'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import BobSwarmService from '../src/index.ts'
import { swarmProjectionDefinition } from '../src/projection.ts'
import type { BobSwarmProjection } from '../src/types.ts'

type EventHandler = (...args: unknown[]) => void

function createFakeEnv(rootDir: string) {
  const events: SessionEvent[] = []
  let projState: BobSwarmProjection = swarmProjectionDefinition.init({ id: brandString<SessionId>('room-root') } as never, 0 as never)
  const listeners = new Map<string, EventHandler[]>()

  const rootSession = {
    id: brandString<SessionId>('room-root'),
    header: { id: brandString<SessionId>('room-root'), origin: 'user' as const },
    append(type: SessionEvent['type'], data: unknown) {
      const event = { seq: events.length + 1, time: Date.now(), type, data } as SessionEvent
      events.push(event)
      projState = swarmProjectionDefinition.apply(projState, event)
      for (const fn of listeners.get('session/event') ?? []) fn(rootSession, event)
      return event
    },
  }

  const rootAgent = {
    id: rootSession.id,
    model: { current: () => ({ provider: 'lead', model: 'main' }) },
    session: rootSession,
    followup: vi.fn(),
    cancel: vi.fn(),
  }

  const agentsMap = new Map<string, unknown>([[rootSession.id, rootAgent]])
  let nextChild = 1
  const activations: Array<{ name?: string; childId: SessionId }> = []

  const emit = (event: string, ...args: unknown[]): void => {
    for (const fn of listeners.get(event) ?? []) fn(...args)
  }

  const ctx = {
    invocation: undefined,
    reflect: { provide: vi.fn() },
    logger: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() },
    on(event: string, handler: EventHandler) {
      const list = listeners.get(event) ?? []
      list.push(handler)
      listeners.set(event, list)
      return () => {
        const current = listeners.get(event) ?? []
        listeners.set(event, current.filter(item => item !== handler))
      }
    },
    inject: vi.fn(() => ({ dispose: async () => {} })),
    effect(fn: () => unknown) {
      return fn()
    },
    provide: vi.fn(),
    get: vi.fn(() => undefined),
    agents: {
      get: (id: string) => agentsMap.get(id),
      list: () => Array.from(agentsMap.values()),
    },
    sessions: {
      flush: vi.fn(async () => {}),
    },
    sessionProjections: {
      register: vi.fn(async () => ({
        stateOf: () => projState,
      })),
    },
    subagents: {
      rootOf: () => rootAgent,
      capacityOf: vi.fn(() => ({ running: 0, limit: 8 })),
      startActivation: vi.fn(async (spec: { name?: string; childId?: SessionId; prompt?: readonly { text?: string }[] }) => {
        const childId = spec.childId ?? brandString<SessionId>(`child-${String(nextChild++)}`)
        activations.push(spec.name === undefined ? { childId } : { name: spec.name, childId })
        return { childId, name: spec.name ?? childId, result: Promise.resolve({ output: [], stopReason: 'completed' }), dispose: async () => {} }
      }),
      sendMessage: vi.fn(async (_sender: object, _target: SessionId, _blocks: readonly { text?: string }[]) => brandString('msg-1')),
      interrupt: vi.fn(),
    },
    agentTeams: {
      setEnabled: vi.fn(async () => {}),
      listTasks: vi.fn<() => TeamTaskView[]>(() => []),
    },
    tools: {
      include: vi.fn(() => () => {}),
      guard: vi.fn(() => () => {}),
    },
    systemPrompt: {
      section: vi.fn(),
    },
  }

  const service = new BobSwarmService(ctx as never, {
    root: rootDir,
    maxHopsPerWave: 6,
    maxTurnsPerMember: 3,
    imNotifications: true,
    exportAllowedRoots: [],
  })
  return {
    service,
    ctx,
    rootSession,
    rootAgent,
    events,
    activations,
    emit,
    getState: () => projState,
    async init() {
      await service[Service.init]()
    },
  }
}

describe('BobSwarmService', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'bob-swarm-svc-'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('initializes room with agentTeams enabled and routes @mentions, coordinator, roundtable, and interruptWave', async () => {
    const env = createFakeEnv(dir)
    await env.init()

    const proj = await env.service.initRoom({
      sessionId: env.rootSession.id,
      templateId: 'marketing-creative',
      title: '发布群',
      mode: 'coordinator',
      leadPrompt: '统筹安排',
      roles: [
        { slug: 'copywriter', displayName: '文案', color: '#f97316', roleSummary: '写文案', systemPrompt: '', writeAccess: 'inherit' },
        { slug: 'designer', displayName: '美工', color: '#8b5cf6', roleSummary: '画海报', systemPrompt: '', writeAccess: 'inherit' },
      ],
    })

    expect(proj.isRoom).toBe(true)
    expect(env.ctx.agentTeams.setEnabled).toHaveBeenCalledWith(env.rootAgent, true)
    expect(env.ctx.sessions.flush).toHaveBeenCalled()

    const r1 = await env.service.sendRoomMessage({ sessionId: env.rootSession.id, text: '@copywriter 写一个主标题' })
    expect(r1.routedTo).toEqual(['copywriter'])
    expect(env.ctx.subagents.startActivation).toHaveBeenCalledTimes(1)
    const spawnedChildId = env.getState().members[0]?.sessionId
    expect(spawnedChildId).toBeDefined()

    const r2 = await env.service.sendRoomMessage({ sessionId: env.rootSession.id, text: '@copywriter 再简短一点' })
    expect(r2.routedTo).toEqual(['copywriter'])
    expect(env.ctx.subagents.sendMessage).toHaveBeenCalledTimes(1)

    const r3 = await env.service.sendRoomMessage({ sessionId: env.rootSession.id, text: '帮我统筹整套发布物料' })
    expect(r3.routedTo).toEqual(['lead'])
    expect(env.rootAgent.followup).toHaveBeenCalledTimes(1)

    await env.service.interruptWave(env.rootSession.id)
    expect(env.ctx.subagents.interrupt).toHaveBeenCalledWith(spawnedChildId, { kind: 'user' })
    expect(env.rootAgent.cancel).toHaveBeenCalled()
    expect(env.getState().wave.status).toBe('aborted')
  })

  it('fans out to all members in roundtable mode without explicit @mentions', async () => {
    const env = createFakeEnv(dir)
    await env.init()

    await env.service.initRoom({
      sessionId: env.rootSession.id,
      templateId: 'multi-model-roundtable',
      title: '圆桌评审',
      mode: 'roundtable',
      leadPrompt: '主持圆桌',
      roles: [
        { slug: 'architect', displayName: '架构评委', color: '#3b82f6', roleSummary: '架构', systemPrompt: '', writeAccess: 'read-only' },
        { slug: 'critic', displayName: '挑刺红军', color: '#ef4444', roleSummary: '红军', systemPrompt: '', writeAccess: 'read-only' },
      ],
    })

    const receipt = await env.service.sendRoomMessage({ sessionId: env.rootSession.id, text: '请评审这个方案' })
    expect(receipt.routedTo).toEqual(['architect', 'critic'])
    expect(env.ctx.subagents.startActivation).toHaveBeenCalledTimes(2)
  })

  it('auto-reworks on failed bob-acceptance/result and allows manual rework after previous wave settles', async () => {
    const env = createFakeEnv(dir)
    await env.init()

    await env.service.initRoom({
      sessionId: env.rootSession.id,
      title: '返工测试群',
      mode: 'coordinator',
      maxFixRounds: 1,
      leadPrompt: '统筹',
      roles: [
        { slug: 'copywriter', displayName: '文案', color: '#f97316', roleSummary: '写文案', systemPrompt: '', writeAccess: 'inherit' },
      ],
    })

    env.ctx.agentTeams.listTasks.mockReturnValue([
      {
        id: brandString<TeamTaskId>('task-1'),
        revision: 1,
        subject: '写稿',
        description: '',
        status: 'completed',
        ownerName: 'copywriter',
        blockedBy: [],
        writeScopes: ['deliverables/copy'],
        ready: false,
        writeScopeWarnings: [],
      },
    ])

    await env.service.sendRoomMessage({ sessionId: env.rootSession.id, text: '写稿' })
    env.rootSession.append('turn/start', { turn: 1 })
    env.rootSession.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    env.emit('agent/status', { agent: env.rootAgent, status: 'idle' })
    env.rootSession.append('bob-acceptance/result', {
      turn: 1,
      outcome: {
        kind: 'checked',
        verdict: 'fail',
        summary: '缺少价格说明',
        checks: [
          { requirement: '写明价格', result: 'unmet', evidence: '未出现', sources: ['deliverables/copy/main.md:12'] },
        ],
      },
    })

    await env.service.drainAcceptanceQueue(env.rootSession.id)
    expect(env.ctx.logger.warn).not.toHaveBeenCalled()
    expect(env.getState().lastAcceptance?.fixRound).toBe(1)
    expect(env.getState().lastAcceptance?.source).toBe('auto')
    expect(env.getState().wave.status).toBe('fixing')
    expect(env.ctx.subagents.startActivation).toHaveBeenCalledTimes(1)

    // Duplicate manual trigger while wave is actively fixing is rejected.
    await expect(env.service.triggerAcceptanceRework(env.rootSession.id)).rejects.toThrow('正在执行或返工中')

    // Once the auto-rework member settles, wave converges to completed and manual rework succeeds.
    const autoChildId = env.getState().members[0]!.sessionId!
    env.emit('subagent/end', {
      id: autoChildId,
      parentSessionId: env.rootSession.id,
      stopReason: 'completed',
      lastAssistantMessage: [{ type: 'text', text: '已补齐价格说明' }],
    })
    expect(env.getState().wave.status).toBe('completed')

    const manual = await env.service.triggerAcceptanceRework(env.rootSession.id)
    expect(manual.routedTo).toEqual(['copywriter'])
    expect(env.getState().lastAcceptance?.fixRound).toBe(2)
    expect(env.getState().lastAcceptance?.source).toBe('manual')
  })

  async function room() {
    const env = createFakeEnv(dir)
    await env.init()
    const sessionId = env.rootSession.id
    await env.service.initRoom({
      sessionId, title: 'QA', mode: 'coordinator', leadPrompt: '',
      roles: ['dev', 'art'].map(slug => ({
        slug, displayName: slug, color: '#abcdef', roleSummary: '', systemPrompt: '', writeAccess: 'inherit',
      })),
    })
    const root = env.service['rootAgentOf'](sessionId)
    const send = (text: string) => env.service.sendRoomMessage({ sessionId, text })
    const post = (text: string, signal?: AbortSignal) =>
      env.service['appendPostAndRelay'](root, root, { kind: 'lead' }, 'lead', text, ['dev', 'art'], undefined, signal)
    const idle = () => { env.emit('agent/status', { agent: root, status: 'idle' }) }
    const startTurn = async () => {
      await send('task A')
      env.rootSession.append('turn/start', { turn: 8 })
      env.rootSession.append('turn/end', { turn: 8, reason: { kind: 'completed' } })
    }
    const check = () => env.rootSession.append('bob-acceptance/result', {
      turn: 8, outcome: { kind: 'checked', summary: 'missing', verdict: 'fail',
        checks: [{ requirement: 'docs', result: 'unmet', evidence: 'none', sources: [] }] },
    })
    return { ...env, sessionId, send, post, idle, startTurn, check }
  }

  it.each(['replace', 'reject', 'cancel', 'remove'])('prevents late relay writes after %s', async (action) => {
    const env = await room()
    await env.send('one')
    const gate = Promise.withResolvers<undefined>()
    const entered = Promise.withResolvers<undefined>()
    const start = env.ctx.subagents.startActivation.getMockImplementation()!
    env.ctx.subagents.startActivation.mockImplementationOnce(async (spec) => {
      entered.resolve(undefined)
      await gate.promise
      if (action === 'reject') throw new Error('failed late')
      return start(spec)
    })
    const relay = env.post('handoff')
    await entered.promise
    if (action === 'cancel') await env.service.interruptWave(env.sessionId)
    else if (action === 'remove') await env.service.removeMember(env.sessionId, 'dev')
    else await env.send('two')
    const before = env.getState()
    gate.resolve(undefined)
    expect((await relay).ok).toBe(false)
    const state = env.getState()
    expect(state.members.find(m => m.slug === 'dev')?.sessionId).toBeUndefined()
    expect(state.wave.waveId).toBe(env.service['waves'].currentOf(env.sessionId)?.waveId)
    if (action !== 'remove') {
      expect(state).toEqual(before)
      expect(env.ctx.subagents.startActivation).toHaveBeenCalledTimes(1)
    }
  })

  it('delivers each concurrent NOT_RESUMABLE message once to one replacement', async () => {
    const env = await room()
    await env.send('@dev first')
    const root = env.service['rootAgentOf'](env.sessionId)
    const old = env.getState().members[0]!
    const received: string[] = []
    const gate = Promise.withResolvers<undefined>()
    let arrivals = 0
    env.ctx.subagents.sendMessage.mockImplementation(async (_sender, id, blocks) => {
      if (id === old.sessionId) {
        if (++arrivals === 3) gate.resolve(undefined)
        await gate.promise
        throw Object.assign(new Error('gone'), { code: 'NOT_RESUMABLE' })
      }
      received.push(blocks[0]!.text!)
      return brandString('msg-1')
    })
    const messages = ['ping', 'pong', 'third']
    const receipts = await Promise.all(messages.map(text =>
      env.service['deliverToMember'](root, root, env.getState(), old, text, new AbortController().signal)))
    const starts = env.ctx.subagents.startActivation.mock.calls
    expect(starts).toHaveLength(2)
    expect(receipts.map(r => r.sessionId)).toEqual(messages.map(() => starts[1]![0].childId))
    expect([...received, starts[1]![0].prompt![0]!.text].sort()).toEqual(messages)
  })

  it.each(['before enqueue', 'after enqueue'])('rejects a different task selected %s', async (timing) => {
    const env = await room()
    await env.startTurn()
    env.idle()
    if (timing === 'after enqueue') env.check()
    const next = env.send('task B')
    if (timing === 'before enqueue') env.check()
    await next
    env.idle()
    await env.service.drainAcceptanceQueue()
    expect(env.getState().lastAcceptance).toBeUndefined()
    expect(env.rootAgent.followup).toHaveBeenCalledTimes(2)
  })

  it('resumes an early delivery check on lead idle exactly once', async () => {
    const env = await room()
    await env.startTurn()
    env.check()
    await env.service.drainAcceptanceQueue()
    expect(env.rootAgent.followup).toHaveBeenCalledTimes(1)
    env.idle()
    env.idle()
    await env.service.drainAcceptanceQueue()
    expect(env.rootAgent.followup).toHaveBeenCalledTimes(2)
    expect(env.getState().lastAcceptance?.fixRound).toBe(1)
  })

  it('keeps lead wave open through relay and member completion', async () => {
    const env = await room()
    await env.send('one')
    await env.post('work')
    env.idle()
    expect(env.getState().wave.status).toBe('running')
    for (const m of env.getState().members) {
      env.emit('subagent/end', { parentSessionId: env.sessionId, id: m.sessionId, stopReason: 'completed' })
    }
    expect(env.getState().wave.status).toBe('completed')
  })

  it('retries failed admission with the same source key and no duplicate announcement', async () => {
    const env = await room()
    await env.startTurn()
    env.idle()
    env.rootAgent.followup.mockImplementationOnce(() => { throw new Error('refused') })
    const event = env.check()
    await env.service.drainAcceptanceQueue()
    expect(env.getState().lastAcceptance?.phase).toBe('failed')
    expect(env.getState().taskFixRounds).toBe(0)
    for (let i = 0; i < 2; i++) {
      env.emit('session/event', env.rootSession, event)
      await env.service.drainAcceptanceQueue()
    }
    expect(env.getState().taskFixRounds).toBe(1)
    expect(env.getState().messages.filter(m => m.disposition === 'acceptance')).toHaveLength(1)
    expect(env.rootAgent.followup).toHaveBeenCalledTimes(3)
  })
})
