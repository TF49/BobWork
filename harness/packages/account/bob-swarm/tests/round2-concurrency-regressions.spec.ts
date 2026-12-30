import { createDetachedSession, MemorySessionDataService, unsupportedInbox } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type { SubagentCapacity } from '@deepseek-ai/dsh-subagent'
import { AcceptanceCoordinator } from '../src/acceptance-coordinator.ts'
import { isNotResumableError, MemberLifecycleManager } from '../src/member-lifecycle.ts'
import { buildSkillBundle, exportTemplateToSkillDirectory, toSkillId } from '../src/template-export.ts'
import { TemplateStore } from '../src/templates.ts'
import { emptySwarmState, type BobSwarmProjection, type SwarmMemberRecord, type SwarmTemplate } from '../src/types.ts'
import { WaveRuntimeManager } from '../src/wave-runtime.ts'
import {
  ensureMemberWorktreeWithMeta,
  inspectMemberWorktree,
  mergeMemberWorktreeIntoMain,
  removeMemberWorktree,
} from '../src/worktree.ts'

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  }
  vi.useRealTimers()
})

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** Build a real temp Git repository using plumbing commands (`commit-tree` / `update-ref`) without invoking `git commit`. */
function makeTempPlumbingGitRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'bob-swarm-r2-git-'))
  tempDirs.push(dir)
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@local',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@local',
  }
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, windowsHide: true, env })
  writeFileSync(join(dir, 'README.md'), 'hello world\n', 'utf8')
  execFileSync('git', ['add', 'README.md'], { cwd: dir, windowsHide: true, env })
  const tree = execFileSync('git', ['write-tree'], { cwd: dir, windowsHide: true, env, encoding: 'utf8' }).trim()
  const commit = execFileSync('git', ['commit-tree', tree, '-m', 'initial'], { cwd: dir, windowsHide: true, env, encoding: 'utf8' }).trim()
  execFileSync('git', ['update-ref', 'refs/heads/main', commit], { cwd: dir, windowsHide: true, env })
  execFileSync('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], { cwd: dir, windowsHide: true, env })
  return dir
}

function makeRoom(overrides?: Partial<BobSwarmProjection>): BobSwarmProjection {
  return {
    ...emptySwarmState(0),
    isRoom: true,
    title: '测试群',
    mode: 'coordinator',
    maxFixRounds: 2,
    maxConcurrency: 2,
    leadPrompt: 'lead',
    members: [
      {
        slug: 'dev',
        displayName: '开发',
        color: '#2563eb',
        roleSummary: '',
        systemPrompt: '',
        writeAccess: 'inherit',
      },
    ],
    wave: { waveId: 'wave-A', taskWaveId: 'wave-A', kind: 'user', status: 'completed', hops: 0, startedAt: 1, updatedAt: 2 },
    lastUserWaveId: 'wave-A',
    lastUserTurn: 1,
    ...overrides,
  }
}

const fixtures = new Set<Context>()
afterEach(async () => {
  for (const ctx of fixtures) await ctx.fiber.dispose()
  fixtures.clear()
})

async function makeFakeSession(id: string): Promise<Session> {
  const ctx = new Context()
  fixtures.add(ctx)
  await ctx.plugin(MemorySessionDataService)
  return createDetachedSession(ctx, { id: brandString<SessionId>(id) })
}

function makeFakeAgent(session: Session, provider = 'bob-lead'): Agent {
  const ctx = new Context()
  fixtures.add(ctx)
  return {
    id: session.id, session, ctx, options: {}, status: 'idle',
    model: { current: () => ({ provider, model: 'm-1' }), select: vi.fn() },
    inbox: unsupportedInbox(), followup: vi.fn(), steer: vi.fn(), inject: vi.fn(), send: vi.fn(),
    wake: vi.fn(), cancel: vi.fn(), whenIdle: () => Promise.resolve(),
    runMaintenance: task => task(new AbortController().signal),
  }
}

describe('Round 2 P0/P1/P2 deterministic regression tests', () => {
  it('[P0-01] emits zero stale side effects when task switches, session closes, or coordinator disposes during budget await (false, true, or throw)', async () => {
    for (const outcome of ['false', 'true', 'throw'] as const) {
      const budgetGate = deferred<boolean>()
      const log: string[] = []
      const sessionA = await makeFakeSession('room-p0-01')
      const agentA = makeFakeAgent(sessionA)
      let room = makeRoom()
      let currentAgent: typeof agentA | undefined = agentA
      let reworkRev = 0

      const ctx = {
        logger: { warn: vi.fn() },
        agentTeams: { listTasks: () => [] },
        get: (name: string) => (name === 'bobUsage'
          ? {
            allowsSpending: async () => {
              log.push('budget')
              return await budgetGate.promise
            },
          }
          : undefined),
      }

      const coord = new AcceptanceCoordinator(ctx, {
        resolveRootAgent: () => currentAgent,
        roomOf: () => room,
        getWorkspaceDir: () => undefined,
        getReworkRevision: () => reworkRev,
        recordAcceptance: (_r, rec) => { log.push(`record:${rec.taskWaveId ?? ''}`) },
        recordSystemMessage: () => { log.push('sysmsg') },
        notifyAcceptance: () => { log.push('notice') },
        dispatchReworkWave: async () => { log.push('dispatch') },
        flushSession: async () => { log.push('flush') },
      })

      coord.enqueue(sessionA, 1, {
        turn: 1,
        outcome: {
          kind: 'checked',
          verdict: 'fail',
          summary: 'A 未通过',
          checks: [{ requirement: 'R1', result: 'unmet', evidence: 'miss', sources: ['a.ts:1'] }],
        },
      })

      // Wait until budget query is actively awaiting.
      await vi.waitFor(() => { expect(log).toEqual(['budget']) })

      // Simulate user switching to task B, bumping revision, and disposing coordinator before budget settles.
      room = makeRoom({ lastUserWaveId: 'wave-B', wave: { waveId: 'wave-B', taskWaveId: 'wave-B', kind: 'user', status: 'running', hops: 0, startedAt: 3, updatedAt: 4 } })
      reworkRev += 1
      coord.dispose()
      currentAgent = undefined

      if (outcome === 'false') budgetGate.resolve(false)
      else if (outcome === 'true') budgetGate.resolve(true)
      else budgetGate.reject(new Error('budget network down'))

      await coord.drain()
      expect(log).toEqual(['budget'])
    }
  })

  it('[P0-01/P1-06] skips auto rework when manual rework starts while budget check is pending', async () => {
    const budgetGate = deferred<boolean>()
    const log: string[] = []
    const session = await makeFakeSession('room-manual-race')
    const agent = makeFakeAgent(session)
    const room = makeRoom()
    let reworkRev = 1

    const ctx = {
      logger: { warn: vi.fn() },
      agentTeams: { listTasks: () => [] },
      get: (name: string) => (name === 'bobUsage'
        ? {
          allowsSpending: async () => {
            log.push('budget')
            return await budgetGate.promise
          },
        }
        : undefined),
    }

    const coord = new AcceptanceCoordinator(ctx, {
      resolveRootAgent: () => agent,
      roomOf: () => room,
      getWorkspaceDir: () => undefined,
      getReworkRevision: () => reworkRev,
      recordAcceptance: () => { log.push('record') },
      recordSystemMessage: () => { log.push('sysmsg') },
      notifyAcceptance: () => { log.push('notice') },
      dispatchReworkWave: async () => { log.push('dispatch') },
      flushSession: async () => {},
    })

    coord.enqueue(session, 1, {
      turn: 1,
      outcome: {
        kind: 'checked',
        verdict: 'fail',
        summary: 'fail',
        checks: [{ requirement: 'R1', result: 'unmet', evidence: 'e', sources: ['a.ts:1'] }],
      },
    })
    await vi.waitFor(() => { expect(log).toEqual(['budget']) })

    // User triggers manual rework while budget check is still in flight.
    reworkRev += 1
    budgetGate.resolve(true)
    await coord.drain()
    expect(log).toEqual(['budget'])
  })

  it('[P0-02] preserves real runId against missing-runId launch receipts and drops stale end events', async () => {
    const mgr = new WaveRuntimeManager(6, 3)
    const rootId = brandString<SessionId>('room-p0-02')
    const childId = brandString<SessionId>('child-shared')
    const execGate = deferred<{ readonly childSessionId: SessionId }>()

    const runtime = mgr.startWave({
      rootSessionId: rootId,
      waveId: 'wave-new',
      kind: 'user',
      initialStatus: 'running',
      targetSlugs: ['dev'],
      isLeadOnly: false,
    })

    const queuePromise = mgr.runBoundedQueue(runtime, [{
      slug: 'dev',
      execute: () => execGate.promise,
    }], () => 1)

    // Real subagent/start arrives BEFORE execute() resolves.
    mgr.registerSubagentStart(rootId, childId, 'dev', 'run-new', 'event')
    // Execute resolves with only childSessionId (no runId).
    execGate.resolve({ childSessionId: childId })
    await queuePromise

    // Also simulate a swarm_post relay registering without runId.
    mgr.registerSubagentStart(rootId, childId, 'dev', undefined, 'launch')
    expect(runtime.activeByChild.get(childId)?.runId).toBe('run-new')

    // Stale end from old run must be dropped!
    expect(mgr.consumeSubagentEnd(rootId, childId, 'run-old', 'completed', 'dev')).toBeUndefined()
    // Unkeyed end must also be dropped while real runId is active!
    expect(mgr.consumeSubagentEnd(rootId, childId, undefined, 'completed', 'dev')).toBeUndefined()
    expect(runtime.settled).toBe(false)

    // Matching real runId settles the wave exactly once.
    const settled = mgr.consumeSubagentEnd(rootId, childId, 'run-new', 'completed', 'dev')
    expect(settled?.terminalStatus).toBe('completed')
    // Duplicate end is ignored.
    expect(mgr.consumeSubagentEnd(rootId, childId, 'run-new', 'completed', 'dev')).toBeUndefined()
  })

  it('[P0-03] never reactivates an early-ended member when its launch Promise resolves later', async () => {
    const mgr = new WaveRuntimeManager(6, 3)
    const rootId = brandString<SessionId>('room-p0-03')
    const childId = brandString<SessionId>('child-fast')
    const execGate = deferred<{ readonly childSessionId: SessionId }>()

    const runtime = mgr.startWave({
      rootSessionId: rootId,
      waveId: 'wave-fast',
      kind: 'user',
      initialStatus: 'running',
      targetSlugs: ['fast'],
      isLeadOnly: false,
    })

    const queuePromise = mgr.runBoundedQueue(runtime, [{
      slug: 'fast',
      execute: () => execGate.promise,
    }], () => 1)

    // Event order: execute started -> subagent/start -> subagent/end -> execute resolves.
    mgr.registerSubagentStart(rootId, childId, 'fast', 'run-fast', 'event')
    mgr.consumeSubagentEnd(rootId, childId, 'run-fast', 'completed', 'fast')
    execGate.resolve({ childSessionId: childId })

    const results = await queuePromise
    expect(results).toHaveLength(1)
    expect(runtime.activeByChild.size).toBe(0)
    expect(runtime.completedSlugs.has('fast')).toBe(true)
    expect(mgr.evaluateTerminalStatus(runtime)).toBe('completed')
  })

  it('[P1-01] returns dense, ordered results on abortWave, forgetMember, and duplicate slugs', async () => {
    const mgr = new WaveRuntimeManager(6, 3)
    const rootId = brandString<SessionId>('room-p1-01')
    const runtime = mgr.startWave({
      rootSessionId: rootId,
      waveId: 'wave-abort',
      kind: 'user',
      initialStatus: 'running',
      targetSlugs: ['a', 'b', 'a'],
      isLeadOnly: false,
    })

    const firstGate = deferred<{ readonly childSessionId: SessionId }>()
    const queuePromise = mgr.runBoundedQueue(runtime, [
      { slug: 'a', execute: () => firstGate.promise },
      { slug: 'b', execute: async () => ({ childSessionId: brandString<SessionId>('b-id') }) },
      { slug: 'a', execute: async () => ({ childSessionId: brandString<SessionId>('a2-id') }) },
    ], () => 1)

    firstGate.resolve({ childSessionId: brandString<SessionId>('a-id') })
    await vi.waitFor(() => { expect(runtime.activeByChild.size).toBeGreaterThanOrEqual(1) })
    mgr.abortWave(rootId)

    const results = await queuePromise
    expect(results).toHaveLength(3)
    for (let i = 0; i < results.length; i++) {
      expect(results[i]).toBeDefined()
      expect(['started', 'failed', 'cancelled']).toContain(results[i]!.status)
    }
    expect(results.filter(r => r.status === 'cancelled').length).toBeGreaterThanOrEqual(1)
    expect(results[0]?.slug).toBe('a')
    expect(results[1]?.slug).toBe('b')
    expect(results[2]?.slug).toBe('a')
  })

  it('[P1-02] honors real SubagentCapacity { running, limit } when external tasks occupy slots', async () => {
    const mgr = new WaveRuntimeManager(6, 3)
    const rootId = brandString<SessionId>('room-p1-02')
    const runtime = mgr.startWave({
      rootSessionId: rootId,
      waveId: 'wave-cap',
      kind: 'user',
      initialStatus: 'running',
      targetSlugs: ['x'],
      isLeadOnly: false,
    })

    let cap: SubagentCapacity = { running: 2, limit: 2 } // full due to external plugin
    let started = false
    const queuePromise = mgr.runBoundedQueue(runtime, [{
      slug: 'x',
      execute: async () => {
        started = true
        return { childSessionId: brandString<SessionId>('x-id'), runId: 'run-x' }
      },
    }], {
      getRoomLimit: () => 4,
      getBaseCapacity: () => cap,
    })

    await new Promise<void>((resolve) => { queueMicrotask(resolve) })
    expect(started).toBe(false)

    // External child finishes -> capacity opens up and queue resumes immediately.
    cap = { running: 1, limit: 2 }
    mgr.notifyCapacityChanged(rootId)
    const results = await queuePromise
    expect(started).toBe(true)
    expect(results[0]?.status).toBe('started')
  })

  it('[P1-04] binds deterministic childId during concurrent cold starts even when B finishes before A', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bob-swarm-p1-04-'))
    tempDirs.push(dir)
    const gateA = deferred()
    const gateB = deferred()
    const observedDuringStart = new Map<string, string | undefined>()

    const ctx = {
      subagents: {
        startActivation: vi.fn(async (spec: { name?: string; childId?: SessionId }) => {
          const cid = spec.childId!
          observedDuringStart.set(spec.name!, manager.pendingByChildId('room-conc', cid)?.slug)
          if (spec.name === 'a') await gateA.promise
          if (spec.name === 'b') await gateB.promise
          return { childId: cid, name: spec.name, result: Promise.resolve({ output: [], stopReason: 'completed' }), dispose: async () => {} }
        }),
      },
    }

    const upserted: SwarmMemberRecord[] = []
    const manager = new MemberLifecycleManager(ctx, () => dir, (_root, member) => { upserted.push(member) })

    const session = await makeFakeSession('room-conc')
    const root = makeFakeAgent(session)
    const room = makeRoom({
      members: [
        { slug: 'a', displayName: 'A', color: '#111', roleSummary: '', systemPrompt: '', writeAccess: 'inherit' },
        { slug: 'b', displayName: 'B', color: '#222', roleSummary: '', systemPrompt: '', writeAccess: 'inherit' },
      ],
    })

    const pA = manager.ensureMemberReady(root, room, room.members[0]!, 'hi A', new AbortController().signal)
    const pB = manager.ensureMemberReady(root, room, room.members[1]!, 'hi B', new AbortController().signal)

    // B finishes before A!
    gateB.resolve()
    const resB = await pB
    gateA.resolve()
    const resA = await pA

    expect(observedDuringStart.get('a')).toBe('a')
    expect(observedDuringStart.get('b')).toBe('b')
    expect(resA.member.slug).toBe('a')
    expect(resB.member.slug).toBe('b')
    expect(resA.sessionId).not.toBe(resB.sessionId)
    expect(manager.pendingByChildId('room-conc', brandString<SessionId>('unrelated-child'))).toBeUndefined()
    expect(upserted.map(m => m.slug)).toEqual(['b', 'a'])
  })

  it('[P1-05] supports reopening a Session with the same ID, retries failed events, and drains newly queued work', async () => {
    const firstSession = await makeFakeSession('room-reopen')
    const secondSession = await makeFakeSession('room-reopen')
    let activeSession: Session = firstSession
    let activeAgent = makeFakeAgent(firstSession)
    let failOnce = true
    const processed: string[] = []
    const secondGate = deferred()

    const ctx = {
      logger: { warn: vi.fn() },
      agentTeams: { listTasks: () => [] },
      get: () => undefined,
    }

    const coord = new AcceptanceCoordinator(ctx, {
      resolveRootAgent: () => activeAgent,
      roomOf: () => makeRoom(),
      getWorkspaceDir: () => undefined,
      recordAcceptance: (_r, rec) => { processed.push(`${activeSession === firstSession ? 'S1' : 'S2'}:${rec.summary}`) },
      recordSystemMessage: () => {},
      notifyAcceptance: () => {},
      dispatchReworkWave: async () => {},
      flushSession: async () => {
        if (failOnce) {
          failOnce = false
          throw new Error('transient flush error')
        }
        await secondGate.promise
      },
    })

    // Close first session instance, then reopen a NEW instance with the same ID.
    coord.forgetSession(firstSession)
    activeSession = secondSession
    activeAgent = makeFakeAgent(secondSession)

    const payload = {
      turn: 1,
      outcome: { kind: 'checked', verdict: 'pass', summary: 'ok', checks: [] },
    }
    coord.enqueue(secondSession, 1, payload)
    // Wait for first attempt to throw in flushSession, then allow retry with same seq!
    await vi.waitFor(() => { expect(processed).toHaveLength(1) })
    await coord.drain(secondSession.id)

    coord.enqueue(secondSession, 1, payload)
    const drainPromise = coord.drain(secondSession.id)
    secondGate.resolve()
    await drainPromise
    expect(processed).toHaveLength(2)
  })

  it('[P1-08] compares Git tree SHAs consistently so freshly created clean worktrees report clean=true', async () => {
    const repo = makeTempPlumbingGitRepo()
    const created = await ensureMemberWorktreeWithMeta(repo, 'room-clean-wt', 'dev')
    expect(created?.created).toBe(true)
    const wt = created!.worktree

    const member: SwarmMemberRecord = {
      slug: 'dev',
      displayName: '开发',
      color: '#2563eb',
      roleSummary: '',
      systemPrompt: '',
      writeAccess: 'inherit',
      worktree: wt,
    }
    const diff = await inspectMemberWorktree(member)
    expect(diff?.clean).toBe(true)
    expect(diff?.changedFiles).toEqual([])

    const mergeRes = await mergeMemberWorktreeIntoMain(repo, wt, { roomId: 'room-clean-wt', slug: 'dev' })
    expect(mergeRes.alreadyMerged).toBe(true)

    // Clean worktree MUST be removable without confirmDiscard!
    await removeMemberWorktree(repo, wt, { roomId: 'room-clean-wt', slug: 'dev', confirmDiscard: false })
    expect(existsSync(wt.path)).toBe(false)
  }, 20_000)

  it('[P1-10] coordinates concurrent TemplateStore saves/deletes across multiple instances on the same file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bob-swarm-tpl-multi-'))
    tempDirs.push(dir)
    const file = join(dir, 'templates.json')
    const storeA = new TemplateStore(file)
    const storeB = new TemplateStore(file)

    const mk = (id: string): SwarmTemplate => ({
      id,
      name: id,
      description: 'd',
      category: 'custom',
      mode: 'coordinator',
      maxFixRounds: 1,
      maxConcurrency: 2,
      leadPrompt: '',
      roles: [{ slug: 'dev', displayName: 'Dev', color: '#111', roleSummary: '', systemPrompt: '', writeAccess: 'inherit' }],
    })

    await Promise.all([
      storeA.save(mk('inst-a-1')),
      storeB.save(mk('inst-b-1')),
      storeA.save(mk('inst-a-2')),
      storeB.save(mk('inst-b-2')),
    ])
    const listed = await storeA.list()
    for (const id of ['inst-a-1', 'inst-b-1', 'inst-a-2', 'inst-b-2']) {
      expect(listed.some(t => t.id === id)).toBe(true)
    }

    await Promise.all([
      storeA.delete('inst-a-1'),
      storeB.delete('inst-b-2'),
    ])
    const afterDelete = await storeB.list()
    expect(afterDelete.some(t => t.id === 'inst-a-1')).toBe(false)
    expect(afterDelete.some(t => t.id === 'inst-b-2')).toBe(false)
    expect(afterDelete.some(t => t.id === 'inst-a-2')).toBe(true)
    expect(afterDelete.some(t => t.id === 'inst-b-1')).toBe(true)
  })

  it('[P2-1/2/3] avoids dev vs swarm-dev skillId collision, enforces catalog tag/YAML limits, and bumps semver on content change', async () => {
    expect(toSkillId('dev')).not.toBe(toSkillId('swarm-dev'))

    const longSkill = 'very-long-skill-identifier-exceeding-thirty-two-characters-limit'
    const baseTpl: SwarmTemplate = {
      id: 'export-v-test',
      name: '导出校验模板',
      description: '含 "引号" 和\n换行的描述',
      category: 'dev',
      mode: 'coordinator',
      maxFixRounds: 1,
      maxConcurrency: 2,
      leadPrompt: 'lead',
      roles: [{
        slug: 'dev',
        displayName: '开发',
        color: '#2563eb',
        roleSummary: 'summary',
        systemPrompt: 'prompt',
        skills: [longSkill],
        writeAccess: 'inherit',
      }],
    }

    const bundle = buildSkillBundle(baseTpl)
    const meta = JSON.parse(bundle.skillJson) as { tags: string[]; version: string }
    expect(meta.tags.every(tag => tag.length <= 32)).toBe(true)
    const front = /^---\n([\s\S]*?)\n---/u.exec(bundle.skillMd)?.[1] ?? ''
    const nameLine = /^name:\s*(.+)$/mu.exec(front)?.[1]?.trim()
    const descLine = /^description:\s*(.+)$/mu.exec(front)?.[1]?.trim() ?? ''
    expect(nameLine).toBe(bundle.skillId)
    expect(JSON.parse(descLine)).toContain('"引号"')
    expect(JSON.parse(descLine)).not.toContain('\n')

    const dir = mkdtempSync(join(tmpdir(), 'bob-swarm-export-ver-'))
    tempDirs.push(dir)
    const first = await exportTemplateToSkillDirectory(baseTpl, dir)
    expect((JSON.parse(readFileSync(join(first.directory, 'skill.json'), 'utf8')) as { version: string }).version).toBe('1.0.0')

    // Same content preserves version.
    await exportTemplateToSkillDirectory(baseTpl, dir)
    expect((JSON.parse(readFileSync(join(first.directory, 'skill.json'), 'utf8')) as { version: string }).version).toBe('1.0.0')

    // Modified content bumps patch version.
    await exportTemplateToSkillDirectory({ ...baseTpl, description: '更新后的描述' }, dir)
    expect((JSON.parse(readFileSync(join(first.directory, 'skill.json'), 'utf8')) as { version: string }).version).toBe('1.0.1')
  })

  it('[P2-5] detects NOT_RESUMABLE errors for safe session rebinding', () => {
    expect(isNotResumableError({ code: 'NOT_RESUMABLE' })).toBe(true)
    expect(isNotResumableError(new Error('child NOT_RESUMABLE'))).toBe(true)
    expect(isNotResumableError(new Error('other'))).toBe(false)
  })
})


it.each(['switch', 'close', 'reopen', 'manual', 'dispose'])('cancels budget work independently on %s', async (action) => {
  for (const result of ['allow', 'block', 'error']) {
    const session = await makeFakeSession('budget')
    let root = makeFakeAgent(session)
    const entered = deferred()
    const blocked = deferred<boolean>()
    let revision = 0
    let room = makeRoom()
    const sideEffect = vi.fn()
    const coordinator = new AcceptanceCoordinator({
      logger: { warn: vi.fn() }, agentTeams: { listTasks: () => [] },
      get: () => ({ allowsSpending: () => { entered.resolve(); return blocked.promise } }),
    }, {
      resolveRootAgent: () => root, roomOf: () => room, getWorkspaceDir: () => undefined,
      getReworkRevision: () => revision, recordAcceptance: sideEffect, recordSystemMessage: sideEffect,
      notifyAcceptance: sideEffect, dispatchReworkWave: sideEffect, flushSession: sideEffect,
    })
    coordinator.enqueue(session, 1, { turn: 1, outcome: { kind: 'checked', verdict: 'fail', summary: 'fail',
      checks: [{ requirement: 'r', result: 'unmet', evidence: 'none', sources: [] }] } })
    await entered.promise
    const drain = coordinator.drain()
    if (action === 'switch') room = makeRoom({ lastUserWaveId: 'next' })
    if (action === 'manual') revision++
    if (action === 'reopen') root = makeFakeAgent(await makeFakeSession('budget'))
    if (action === 'close') coordinator.forgetSession(session)
    if (action === 'dispose') coordinator.dispose()
    if (action === 'dispose' || action === 'close') await drain
    if (result === 'error') blocked.reject(new Error('budget unavailable'))
    else blocked.resolve(result === 'allow')
    await drain
    expect(sideEffect).not.toHaveBeenCalled()
    coordinator.dispose()
  }
})

it('keeps global drain attached to new Sessions and releases it when closed', async () => {
  const one = await makeFakeSession('first')
  const two = await makeFakeSession('second')
  const agents = new Map([one, two].map(s => [s.id, makeFakeAgent(s)] as const))
  const first = deferred()
  const second = deferred()
  const entered = deferred()
  const coordinator = new AcceptanceCoordinator({
    logger: { warn: vi.fn() }, agentTeams: { listTasks: () => [] }, get: () => undefined,
  }, {
    resolveRootAgent: id => agents.get(id), roomOf: () => makeRoom(), getWorkspaceDir: () => undefined,
    recordAcceptance: vi.fn(), recordSystemMessage: vi.fn(), notifyAcceptance: vi.fn(), dispatchReworkWave: vi.fn(),
    flushSession: (session) => {
      if (session === one) return first.promise
      entered.resolve()
      return second.promise
    },
  })
  const payload = { turn: 1, outcome: { kind: 'checked', verdict: 'pass', summary: 'ok', checks: [] } }
  coordinator.enqueue(one, 1, payload)
  const done = vi.fn()
  const drain = coordinator.drain().then(done)
  coordinator.enqueue(two, 1, payload)
  await entered.promise
  first.resolve()
  await coordinator.drain(one.id)
  expect(done).not.toHaveBeenCalled()
  coordinator.forgetSession(two)
  await drain
  expect(done).toHaveBeenCalledOnce()
  second.resolve()
  coordinator.dispose()
})
