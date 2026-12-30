import { Service } from '@deepseek-ai/cordis'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import BobSwarmService from '../src/index.ts'
import { swarmProjectionDefinition } from '../src/projection.ts'
import { WaveRuntimeManager } from '../src/wave-runtime.ts'
import type { BobSwarmProjection } from '../src/types.ts'

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function makeTempGitRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'bob-swarm-wave-git-'))
  tempDirs.push(dir)
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@local',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@local',
  }
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, windowsHide: true, env })
  writeFileSync(join(dir, 'README.md'), 'init\n', 'utf8')
  execFileSync('git', ['add', 'README.md'], { cwd: dir, windowsHide: true, env })
  const tree = execFileSync('git', ['write-tree'], { cwd: dir, windowsHide: true, env, encoding: 'utf8' }).trim()
  const commit = execFileSync('git', ['commit-tree', tree, '-m', 'init'], { cwd: dir, windowsHide: true, env, encoding: 'utf8' }).trim()
  execFileSync('git', ['update-ref', 'refs/heads/main', commit], { cwd: dir, windowsHide: true, env })
  execFileSync('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], { cwd: dir, windowsHide: true, env })
  return dir
}

type Handler = (...args: unknown[]) => unknown

function createHarness(rootDir: string, options?: {
  workspaceDir?: string
  execHost?: unknown
  capacityMax?: number
  startActivationImpl?: (spec: { name?: string; cwd?: string }) => Promise<{
    childId: SessionId
    result: Promise<unknown>
    dispose: () => Promise<void>
  }>
  sendMessageImpl?: (...args: unknown[]) => Promise<unknown>
}) {
  const events: SessionEvent[] = []
  const rootId = brandString<SessionId>('wave-room')
  let state: BobSwarmProjection = swarmProjectionDefinition.init({ id: rootId } as never, 0 as never)
  const listeners = new Map<string, Handler[]>()

  const rootSession = {
    id: rootId,
    header: { id: rootId, origin: 'user' as const },
    append(type: SessionEvent['type'], data: unknown) {
      const event = { seq: events.length + 1, time: Date.now(), type, data } as SessionEvent
      events.push(event)
      state = swarmProjectionDefinition.apply(state, event)
      for (const fn of listeners.get('session/event') ?? []) fn(rootSession, event)
      return event
    },
  }
  const rootAgent = {
    id: rootId,
    session: rootSession,
    status: 'idle' as const,
    ctx: {
      get: (name: string) => {
        if (name === 'execHostPolicy') {
          if (options?.execHost !== undefined) {
            const host = options.execHost as { id?: string; cwd?: string }
            return { currentHost: () => ({ kind: 'exec-host', id: host.id ?? 'remote', cwd: host.cwd ?? '/remote' }) }
          }
          return { currentHost: () => ({ kind: 'local' }) }
        }
        return undefined
      },
    },
    followup: vi.fn(),
    cancel: vi.fn(),
  }
  const agents = new Map<string, unknown>([[rootId, rootAgent]])
  let nextChild = 1
  const registeredTools: Array<{
    name: string
    execute: (args: Record<string, unknown>, exec: Record<string, unknown>) => Promise<unknown>
  }> = []

  const ctx = {
    invocation: undefined,
    reflect: { provide: vi.fn() },
    logger: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() },
    on(event: string, fn: Handler) {
      const list = listeners.get(event) ?? []
      list.push(fn)
      listeners.set(event, list)
      return () => { listeners.set(event, (listeners.get(event) ?? []).filter(item => item !== fn)) }
    },
    inject: vi.fn(() => ({ dispose: async () => {} })),
    effect: (fn: () => unknown) => fn(),
    provide: vi.fn(),
    get: (name: string) => {
      if (name === 'workingDirectory' && options?.workspaceDir !== undefined) {
        return { get: () => options.workspaceDir }
      }
      return undefined
    },
    agents: { get: (id: string) => agents.get(id), list: () => Array.from(agents.values()) },
    sessions: { flush: vi.fn(async () => {}) },
    sessionProjections: { register: vi.fn(async () => ({ stateOf: () => state })) },
    subagents: {
      rootOf: () => rootAgent,
      capacityOf: vi.fn(() => ({ running: 0, limit: options?.capacityMax ?? 8 })),
      startActivation: vi.fn(options?.startActivationImpl ?? (async (spec: { childId?: SessionId }) => {
        const childId = spec.childId ?? brandString<SessionId>(`c-${String(nextChild++)}`)
        return { childId, result: Promise.resolve({ output: [], stopReason: 'completed' }), dispose: async () => {} }
      })),
      sendMessage: vi.fn(options?.sendMessageImpl ?? (async () => brandString('m-1'))),
      interrupt: vi.fn(),
    },
    agentTeams: { setEnabled: vi.fn(async () => {}), listTasks: vi.fn(() => []) },
    tools: {
      include: vi.fn((reg: { entries?: () => unknown[] }) => {
        void reg
        return () => {}
      }),
      guard: vi.fn(() => () => {}),
    },
    systemPrompt: { section: vi.fn() },
  }
  void registeredTools

  const service = new BobSwarmService(ctx as never, {
    root: rootDir,
    maxHopsPerWave: 6,
    maxTurnsPerMember: 3,
    imNotifications: false,
    exportAllowedRoots: [],
  })

  const emit = (event: string, ...args: unknown[]) => {
    for (const fn of listeners.get(event) ?? []) fn(...args)
  }

  return {
    service,
    ctx,
    rootAgent,
    rootSession,
    emit,
    getState: () => state,
    async init() {
      await service[Service.init]()
    },
  }
}

describe('bob-swarm wave lifecycle, bounded queue, member dispatch & worktree compatibility', () => {
  it('converges lead-only waves on idle and marks failed on agent/error', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bob-swarm-lead-'))
    tempDirs.push(dir)
    const h = createHarness(dir)
    await h.init()
    await h.service.initRoom({
      sessionId: h.rootSession.id,
      title: '队长群',
      mode: 'coordinator',
      leadPrompt: '主持',
      roles: [{ slug: 'dev', displayName: '开发', color: '#2563eb', roleSummary: '', systemPrompt: '', writeAccess: 'inherit' }],
    })

    await h.service.sendRoomMessage({ sessionId: h.rootSession.id, text: '你好队长' })
    expect(h.getState().wave.status).toBe('running')
    h.emit('agent/status', { agent: h.rootAgent, status: 'idle' })
    expect(h.getState().wave.status).toBe('completed')

    await h.service.sendRoomMessage({ sessionId: h.rootSession.id, text: '再执行一次' })
    expect(h.getState().wave.status).toBe('running')
    h.emit('agent/error', { agent: h.rootAgent, error: new Error('model timeout') })
    expect(h.getState().wave.status).toBe('failed')
    expect(h.getState().wave.error).toContain('model timeout')
  })

  it('marks wave failed when all members fail and ignores stale end events from prior waves', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bob-swarm-fail-'))
    tempDirs.push(dir)
    const h = createHarness(dir)
    await h.init()
    await h.service.initRoom({
      sessionId: h.rootSession.id,
      title: '故障隔离群',
      mode: 'roundtable',
      leadPrompt: '主持',
      roles: [
        { slug: 'a', displayName: '甲', color: '#111', roleSummary: '', systemPrompt: '', writeAccess: 'inherit' },
        { slug: 'b', displayName: '乙', color: '#222', roleSummary: '', systemPrompt: '', writeAccess: 'inherit' },
      ],
    })

    await h.service.sendRoomMessage({ sessionId: h.rootSession.id, text: '第一波' })
    const childA = h.getState().members.find(m => m.slug === 'a')!.sessionId!
    // Wave 1 member `a` starts, wave 2 immediately supersedes wave 1.
    const second = await h.service.sendRoomMessage({ sessionId: h.rootSession.id, text: '@b 第二波' })
    expect(second.routedTo).toEqual(['b'])
    const childB = h.getState().members.find(m => m.slug === 'b')!.sessionId!

    // Stale end from `a` (wave 1) must NOT affect wave 2!
    h.emit('subagent/end', { id: childA, parentSessionId: h.rootSession.id, stopReason: 'completed' })
    expect(h.getState().wave.status).toBe('running')

    h.emit('subagent/start', { id: childB, parentSessionId: h.rootSession.id, runId: 'second' })
    // Wave 2 member `b` fails -> whole wave must be `failed`, NOT `completed`!
    h.emit('subagent/end', { id: childB, parentSessionId: h.rootSession.id, runId: 'second', stopReason: 'error' })
    expect(h.getState().wave.status).toBe('failed')
  })

  it('dispatches ALL 3 members through a bounded queue when maxConcurrency is 2 (no silent drops)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bob-swarm-queue-'))
    tempDirs.push(dir)
    const started: string[] = []
    const mgr = new WaveRuntimeManager(6, 3)
    const rootId = brandString<SessionId>('q-room')
    const runtime = mgr.startWave({
      rootSessionId: rootId,
      waveId: 'w-q',
      kind: 'user',
      initialStatus: 'running',
      targetSlugs: ['m1', 'm2', 'm3'],
      isLeadOnly: false,
    })

    const queuePromise = mgr.runBoundedQueue(
      runtime,
      ['m1', 'm2', 'm3'].map(slug => ({
        slug,
        execute: async () => {
          started.push(slug)
          return { childSessionId: brandString<SessionId>(`child-${slug}`), runId: `run-${slug}` }
        },
      })),
      () => 2,
    )

    // First two start immediately; third waits for a slot.
    await vi.waitFor(() => { expect(runtime.activeByChild.size).toBe(2) })
    expect(started).toEqual(['m1', 'm2'])

    // Completing m1 frees a slot so m3 launches deterministically.
    mgr.consumeSubagentEnd(rootId, brandString<SessionId>('child-m1'), 'run-m1', 'completed', 'm1')
    await queuePromise
    expect(started).toEqual(['m1', 'm2', 'm3'])

    const results = await queuePromise
    expect(results.map(r => `${r.slug}:${r.status}`)).toEqual(['m1:started', 'm2:started', 'm3:started'])
    mgr.consumeSubagentEnd(rootId, brandString<SessionId>('child-m2'), 'run-m2', 'error', 'm2')
    const finalEnd = mgr.consumeSubagentEnd(rootId, brandString<SessionId>('child-m3'), 'run-m3', 'completed', 'm3')
    expect(finalEnd?.terminalStatus).toBe('completed') // partial success
  })

  it('handles start failure without leaving wave stuck in running, and retries duplicate agentName after re-add', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bob-swarm-readd-'))
    tempDirs.push(dir)
    const triedNames: string[] = []
    let failFirst = true
    const h = createHarness(dir, {
      startActivationImpl: async (spec) => {
        triedNames.push(spec.name ?? '')
        if (failFirst && spec.name === 'dev') {
          failFirst = false
          throw Object.assign(new Error('DUPLICATE_AGENT_NAME'), { code: 'DUPLICATE_AGENT_NAME' })
        }
        return { childId: brandString<SessionId>('dev-reborn'), result: Promise.resolve({ output: [], stopReason: 'completed' }), dispose: async () => {} }
      },
    })
    await h.init()
    await h.service.initRoom({
      sessionId: h.rootSession.id,
      title: '重加测试群',
      mode: 'coordinator',
      leadPrompt: '',
      roles: [{ slug: 'dev', displayName: '开发', color: '#2563eb', roleSummary: '', systemPrompt: '', writeAccess: 'inherit' }],
    })
    const res = await h.service.sendRoomMessage({ sessionId: h.rootSession.id, text: '@dev 启动' })
    expect(res.routedTo).toEqual(['dev'])
    expect(triedNames).toEqual(['dev', 'dev-2'])
    expect(h.getState().members[0]?.agentName).toBe('dev-2')
  })

  it('rejects worktree mode loudly on exec-host without creating directories and rolls back worktree on start failure', async () => {
    const repo = makeTempGitRepo()
    const hUnsupported = createHarness(repo, { workspaceDir: repo, execHost: { id: 'remote-ssh' } })
    await hUnsupported.init()
    await hUnsupported.service.initRoom({
      sessionId: hUnsupported.rootSession.id,
      title: '远程环境群',
      mode: 'coordinator',
      isolation: 'worktree',
      leadPrompt: '',
      roles: [{ slug: 'coder', displayName: '编码', color: '#2563eb', roleSummary: '', systemPrompt: '', writeAccess: 'inherit' }],
    })
    const r1 = await hUnsupported.service.sendRoomMessage({ sessionId: hUnsupported.rootSession.id, text: '@coder 改代码' })
    expect(r1.failedSlugs).toEqual(['coder'])
    expect(hUnsupported.getState().wave.status).toBe('failed')
    expect(existsSync(join(repo, '.bob-swarm', 'worktrees'))).toBe(false)

    // Local repo succeeds in creating worktree, then startActivation fails -> worktree is rolled back cleanly!
    const hRollback = createHarness(repo, {
      workspaceDir: repo,
      startActivationImpl: async () => {
        throw new Error('provider crashed during launch')
      },
    })
    await hRollback.init()
    await hRollback.service.initRoom({
      sessionId: hRollback.rootSession.id,
      title: '回滚群',
      mode: 'coordinator',
      isolation: 'worktree',
      leadPrompt: '',
      roles: [{ slug: 'coder', displayName: '编码', color: '#2563eb', roleSummary: '', systemPrompt: '', writeAccess: 'inherit' }],
    })
    const r2 = await hRollback.service.sendRoomMessage({ sessionId: hRollback.rootSession.id, text: '@coder 改代码' })
    expect(r2.failedSlugs).toEqual(['coder'])
    expect(hRollback.getState().wave.status).toBe('failed')
    const wtRoot = join(repo, '.bob-swarm', 'worktrees')
    const remaining = existsSync(wtRoot) ? readdirSync(wtRoot) : []
    expect(remaining).toHaveLength(0)
  }, 20_000)

  it('converges stale running waves left behind by restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bob-swarm-restart-'))
    tempDirs.push(dir)
    const h = createHarness(dir)
    h.rootSession.append('bob-swarm/room-init', {
      version: 1,
      title: '重启房间',
      mode: 'coordinator',
      maxFixRounds: 1,
      maxConcurrency: 2,
      leadPrompt: '',
      members: [{ slug: 'dev', displayName: '开发', color: '#111', roleSummary: '', systemPrompt: '', writeAccess: 'inherit' }],
    })
    h.rootSession.append('bob-swarm/wave-state', {
      version: 1,
      wave: { waveId: 'stale-w1', status: 'running', hops: 1, startedAt: 1, updatedAt: 2 },
    })
    await h.init()
    expect(h.getState().wave.status).toBe('aborted')
    expect(h.getState().wave.error).toContain('重启')
  })
})


it('rebinds without replacing a Git merge baseline and requires confirmation after new edits', async () => {
  const repo = makeTempGitRepo()
  const h = createHarness(repo, {
    workspaceDir: repo,
    sendMessageImpl: async () => { throw Object.assign(new Error('retired'), { code: 'NOT_RESUMABLE' }) },
  })
  await h.init()
  const sessionId = h.rootSession.id
  await h.service.initRoom({
    sessionId, title: 'Git', mode: 'coordinator', leadPrompt: '', isolation: 'worktree',
    roles: [{ slug: 'dev', displayName: 'Dev', color: '#abc', roleSummary: '', systemPrompt: '', writeAccess: 'inherit' }],
  })
  await h.service.sendRoomMessage({ sessionId, text: '@dev first' })
  const first = h.getState().members[0]!
  const before = first.worktree!
  h.emit('subagent/end', { id: first.sessionId, parentSessionId: sessionId, stopReason: 'completed' })
  const file = join(before.path, 'feature.txt')
  writeFileSync(file, 'initial\n')
  await h.service.mergeMemberWorktree(sessionId, 'dev')
  const merged = h.getState().members[0]!.worktree!
  expect(merged.lastMergedTree).toBeTruthy()
  writeFileSync(file, 'pending\n')
  await h.service.sendRoomMessage({ sessionId, text: '@dev second' })
  const next = h.getState().members[0]!
  expect(next.sessionId).not.toBe(first.sessionId)
  expect(next.worktree).toMatchObject({ path: before.path, baseRef: before.baseRef, lastMergedTree: merged.lastMergedTree })
  h.emit('subagent/end', { id: next.sessionId, parentSessionId: sessionId, stopReason: 'completed' })
  await expect(h.service.discardMemberWorktree(sessionId, 'dev')).rejects.toMatchObject({ code: 'bobSwarm/confirm-required' })
  expect(readFileSync(file, 'utf8')).toBe('pending\n')
}, 30000)

it('recovers live lead tracking across service activation and settles on idle', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'swarm-live-'))
  tempDirs.push(dir)
  const h = createHarness(dir)
  Object.assign(h.rootAgent, { status: 'running' })
  h.rootSession.append('bob-swarm/room-init', {
    version: 1, title: 'live', mode: 'coordinator', maxFixRounds: 1, maxConcurrency: 3, leadPrompt: '', members: [],
  })
  h.rootSession.append('bob-swarm/wave-state', {
    version: 1, wave: { waveId: 'live', kind: 'user', status: 'running', hops: 2, startedAt: 1, updatedAt: 2 },
  })
  await h.init()
  expect(h.service['waves'].currentOf(h.rootSession.id)?.waveId).toBe('live')
  h.emit('agent/status', { agent: h.rootAgent, status: 'idle' })
  expect(h.getState().wave).toMatchObject({ status: 'completed', waveId: 'live', hops: 2 })
})
