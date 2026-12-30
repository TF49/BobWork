import { Service } from '@deepseek-ai/cordis'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { TeamTaskId, TeamTaskView } from '@deepseek-ai/dsh-agent-team/types'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { buildSessionHeader, type SessionId, type SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { SubagentCapacity } from '@deepseek-ai/dsh-subagent'
import SessionStore from '@deepseek-ai/dsh-session-store'
import BobSwarmService from '../src/index.ts'
import { swarmProjectionDefinition } from '../src/projection.ts'
import type { BobSwarmProjection } from '../src/types.ts'

type AcceptanceAppendFn = (type: string, data: unknown) => { readonly seq: number }

describe('BobSwarmService with real SessionStore (reentrancy, real Agent.model.current(), & acceptance loop)', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'bob-swarm-real-store-'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  async function setupRealStore() {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionStore)

    const rootId = brandString<SessionId>('real-room-1')
    const header = buildSessionHeader(rootId, { cwd: dir })
    const data = await ctx.sessionData.create(header)
    const session = ctx.sessions.prepare(data, { mode: 'create' })
    const detach = ctx.sessions.enter(session)
    ctx.sessions.announce(session)

    let state: BobSwarmProjection = swarmProjectionDefinition.init(session.header, 0 as SessionLogOffset)
    ctx.on('session/event', (s, ev) => {
      if (s.id === session.id) state = swarmProjectionDefinition.apply(state, ev)
    }, { global: true })

    let currentModel: { provider: string; model: string } | undefined = { provider: 'bob-lead', model: 'lead-model' }
    const rootAgent = {
      id: rootId,
      session,
      ctx,
      status: 'idle' as const,
      followup: vi.fn(),
      cancel: vi.fn(),
      // Real Agent contract: `agent.model.current()`
      model: {
        current: () => currentModel,
        select: (next: { provider: string; model: string }) => { currentModel = next },
      },
    }

    const agentsMap = new Map<string, unknown>([[rootId, rootAgent]])
    const allowsSpending = vi.fn(async (_id: SessionId, _provider: string) => true)
    const pushNotice = vi.fn(async (_text: string) => {})
    const tasks: TeamTaskView[] = []
    let nextChild = 1

    ctx.provide('agents', {
      get: (id: string) => agentsMap.get(id),
      list: () => Array.from(agentsMap.values()),
    } as never)
    ctx.provide('sessionProjections', {
      register: vi.fn(async () => ({
        stateOf: () => state,
      })),
    } as never)
    ctx.provide('subagents', {
      rootOf: () => rootAgent,
      // Real SubagentCapacity shape: { running, limit }
      capacityOf: vi.fn((): SubagentCapacity => ({ running: 0, limit: 8 })),
      startActivation: vi.fn(async (spec?: { childId?: SessionId }) => {
        const childId = spec?.childId ?? brandString<SessionId>(`real-child-${String(nextChild++)}`)
        return { childId, result: Promise.resolve({ output: [], stopReason: 'completed' }), dispose: async () => {} }
      }),
      sendMessage: vi.fn(async () => brandString('msg-1')),
      interrupt: vi.fn(),
    } as never)
    ctx.provide('agentTeams', {
      setEnabled: vi.fn(async () => {}),
      listTasks: vi.fn(() => tasks),
    } as never)
    ctx.provide('tools', {
      include: vi.fn(() => () => {}),
      guard: vi.fn(() => () => {}),
    } as never)
    ctx.provide('systemPrompt', {
      section: vi.fn(),
    } as never)
    ctx.provide('sessionQuery', {
      observeSession: async () => ({
        projections: { values: { modelSelection: { next: { provider: 'bob-saved', model: 'm' } } } },
        [Symbol.dispose]() {},
      }),
    } as never)
    ctx.provide('bobUsage', { allowsSpending } as never)
    ctx.provide('bobNotify', {
      pushNotice,
      registerRemoteHandler: vi.fn(() => () => {}),
    } as never)

    const warnSpy = vi.spyOn(ctx.logger, 'warn')
    const service = new BobSwarmService(ctx, {
      root: dir,
      maxHopsPerWave: 6,
      maxTurnsPerMember: 3,
      imNotifications: true,
      exportAllowedRoots: [],
    })
    await service[Service.init]()

    const appendForeignEvent: AcceptanceAppendFn = (type, payload) => {
      const fn = session.append.bind(session) as AcceptanceAppendFn
      return fn(type, payload)
    }

    return {
      ctx,
      session,
      appendForeignEvent,
      detach,
      rootAgent,
      service,
      allowsSpending,
      pushNotice,
      warnSpy,
      tasks,
      setModel: (next: { provider: string; model: string } | undefined) => { currentModel = next },
      getState: () => state,
    }
  }

  it('defers bob-acceptance/result outside SessionStore publish frame without reentrancy error and executes full rework', async () => {
    const env = await setupRealStore()
    await env.service.initRoom({
      sessionId: env.session.id,
      title: '真实存储群',
      mode: 'coordinator',
      maxFixRounds: 1,
      leadPrompt: '统筹',
      roles: [
        {
          slug: 'backend',
          displayName: '后端',
          color: '#2563eb',
          roleSummary: 'API',
          systemPrompt: '',
          writeAccess: 'inherit',
          modelRoute: { provider: 'bob-backend', model: 'backend-m' },
        },
        {
          slug: 'frontend',
          displayName: '前端',
          color: '#06b6d4',
          roleSummary: 'UI',
          systemPrompt: '',
          writeAccess: 'inherit',
          modelRoute: { provider: 'bob-frontend', model: 'frontend-m' },
        },
      ],
    })
    env.tasks.push({
      id: brandString<TeamTaskId>('task-fe'),
      revision: 1,
      subject: '前端页面',
      description: '',
      status: 'completed',
      ownerName: 'frontend',
      blockedBy: [],
      writeScopes: ['web/'],
      ready: false,
      writeScopeWarnings: [],
    })

    await env.service.sendRoomMessage({ sessionId: env.session.id, text: '完成前端首页' })
    // Real lifecycle: lead finishes its turn (`idle`) before delivery acceptance runs.
    env.appendForeignEvent('turn/start', { turn: 2 })
    env.appendForeignEvent('turn/end', { turn: 2, reason: { kind: 'completed' } })
    env.ctx.emit('agent/status', { agent: env.rootAgent as never, status: 'idle' })

    // Append directly into the REAL SessionStore (synchronously publishes session/event with entry.appending = true).
    const appended = env.appendForeignEvent('bob-acceptance/result', {
      turn: 2,
      outcome: {
        kind: 'checked',
        verdict: 'fail',
        summary: '按钮样式未达标',
        checks: [{ requirement: '主按钮', result: 'unmet', evidence: '颜色不对', sources: ['web/App.tsx:10'] }],
      },
    })
    expect(typeof appended.seq).toBe('number')

    await env.service.drainAcceptanceQueue(env.session.id)
    expect(env.warnSpy).not.toHaveBeenCalled()
    expect(env.getState().lastAcceptance?.fixRound).toBe(1)
    expect(env.getState().lastAcceptance?.reworkTargets).toEqual(['frontend'])
    expect(env.getState().wave.status).toBe('fixing')
    const notices = env.pushNotice.mock.calls.map(call => call[0])
    expect(notices.filter(text => text.includes('交付验收'))).toHaveLength(1)
    expect(notices.filter(text => text.includes('已完成本轮协作'))).toHaveLength(1)

    // Budget MUST have been checked for the actual rework target (`frontend` -> `bob-frontend`), NOT `members[0]` (`bob-backend`).
    expect(env.allowsSpending).toHaveBeenCalledWith(env.session.id, 'bob-frontend')
    expect(env.allowsSpending).not.toHaveBeenCalledWith(env.session.id, 'bob-backend')

    // New user task wave resets taskFixRounds to 0 so auto rework can run again.
    await env.service.sendRoomMessage({ sessionId: env.session.id, text: '开始全新的第二项需求' })
    expect(env.getState().taskFixRounds).toBe(0)
    env.appendForeignEvent('turn/start', { turn: 5 })
    env.appendForeignEvent('turn/end', { turn: 5, reason: { kind: 'completed' } })
    env.ctx.emit('agent/status', { agent: env.rootAgent as never, status: 'idle' })

    env.appendForeignEvent('bob-acceptance/result', {
      turn: 5,
      outcome: {
        kind: 'checked',
        verdict: 'fail',
        summary: '第二需求返工',
        checks: [{ requirement: '新项', result: 'unmet', evidence: '缺', sources: ['web/New.tsx:1'] }],
      },
    })
    await env.service.drainAcceptanceQueue(env.session.id)
    expect(env.getState().taskFixRounds).toBe(1)

    expect(env.allowsSpending).toHaveBeenCalledWith(env.getState().members[1]?.sessionId, 'bob-saved')
    env.appendForeignEvent('bob-acceptance/result', {
      turn: 3, // stale!
      outcome: {
        kind: 'checked',
        verdict: 'fail',
        summary: '过期结果',
        checks: [{ requirement: '旧项', result: 'unmet', evidence: '旧', sources: ['web/Old.tsx:1'] }],
      },
    })
    await env.service.drainAcceptanceQueue(env.session.id)
    expect(env.getState().lastAcceptance?.summary).not.toBe('过期结果')

    env.detach()
    await env.ctx.fiber.dispose()
  })

  it('skips auto rework using real agent.model.current() provider (including model switch) when budget is exhausted', async () => {
    const env = await setupRealStore()
    env.allowsSpending.mockResolvedValue(false)
    env.setModel({ provider: 'bob-switched', model: 'switched-m' })

    await env.service.initRoom({
      sessionId: env.session.id,
      title: '预算不足测试',
      mode: 'coordinator',
      maxFixRounds: 2,
      leadPrompt: '统筹',
      roles: [
        { slug: 'backend', displayName: '后端', color: '#2563eb', roleSummary: '', systemPrompt: '', writeAccess: 'inherit' },
      ],
    })
    await env.service.sendRoomMessage({ sessionId: env.session.id, text: '开发接口' })
    env.appendForeignEvent('turn/start', { turn: 1 })
    env.appendForeignEvent('turn/end', { turn: 1, reason: { kind: 'completed' } })
    env.ctx.emit('agent/status', { agent: env.rootAgent as never, status: 'idle' })

    env.appendForeignEvent('bob-acceptance/result', {
      turn: 1,
      outcome: {
        kind: 'checked',
        verdict: 'fail',
        summary: '缺少单测',
        checks: [{ requirement: '单测', result: 'unmet', evidence: '无', sources: ['server/index.ts:1'] }],
      },
    })
    await env.service.drainAcceptanceQueue(env.session.id)
    expect(env.allowsSpending).toHaveBeenCalledWith(env.session.id, 'bob-switched')
    expect(env.getState().lastAcceptance?.skippedReason).toContain('bob-switched')
    expect(env.getState().taskFixRounds).toBe(0)
    expect(env.getState().messages.some(m => m.content.includes('已达到预算上限'))).toBe(true)

    env.detach()
    await env.ctx.fiber.dispose()
  })
})
