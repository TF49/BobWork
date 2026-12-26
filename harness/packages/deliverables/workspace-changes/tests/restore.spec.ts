/** Persisted records outlive their Session and the plugin, and restore the files their turns changed. */
import { chmod, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { createLiveSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import * as WorkspaceChanges from '../src/index.ts'
import { RECORDS_FILE, sessionStoreDir } from '../src/records.ts'
import { changes, endTurn, git, mutate, scratchDir, settle, startTurn, toolCall } from './support.ts'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup()
  cleanups.length = 0
  vi.restoreAllMocks()
})

const signal = new AbortController().signal

async function boot(config: Partial<WorkspaceChanges.Config> = {}, trash?: (path: string) => Promise<void>) {
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(LocalSubprocessRuntime)
  await ctx.plugin(LocalFileSystem)
  if (trash !== undefined) ctx.provide('fsTrash', { trash })
  const fiber = await ctx.plugin(WorkspaceChanges, config as WorkspaceChanges.Config)
  return { ctx, fiber }
}

async function repository(): Promise<string> {
  const cwd = await scratchDir('dsh-workspace-restore-repo-', cleanups)
  git(cwd, 'init', '-q', '-b', 'main')
  await writeFile(join(cwd, 'a.txt'), 'a1\n')
  await writeFile(join(cwd, 'b.txt'), 'b1\n')
  await writeFile(join(cwd, 'same.txt'), 'same\n')
  await writeFile(join(cwd, 'bin.dat'), Uint8Array.of(0, 1, 2))
  git(cwd, 'add', '-A')
  git(cwd, 'commit', '-q', '-m', 'init')
  return cwd
}

/** Run one turn whose shell edits are applied by `edit`. */
async function shellTurn(ctx: Context, session: Session, turn: number, edit: () => Promise<void>): Promise<number> {
  startTurn(session, turn)
  await settle(ctx, session)
  await edit()
  toolCall(session, turn, 'bash', { command: 'x' })
  endTurn(session, turn)
  await settle(ctx, session)
  return latest(session)
}

function latest(session: Session): number {
  const event = session.snapshotEvents().filter(entry => entry.type === 'workspace/changes').at(-1)
  if (event === undefined) throw new Error('no workspace/changes announcement')
  return event.seq
}

const text = (path: string) => readFile(path, 'utf8')
const exists = (path: string) => stat(path).then(() => true, () => false)

describe('restoring a repository', () => {
  it('restores edits, deletions, renames, binary files, and later turns, and removes created files through the trash', async () => {
    const cwd = await repository()
    const trashed: string[] = []
    const { ctx } = await boot({}, async (path) => { trashed.push(path); await rm(path) })
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('restore'), meta: { cwd } })
    const first = await shellTurn(ctx, session, 1, async () => {
      await writeFile(join(cwd, 'a.txt'), 'a2\n')
      await rm(join(cwd, 'b.txt'))
      await rename(join(cwd, 'same.txt'), join(cwd, 'moved.txt'))
      await writeFile(join(cwd, 'bin.dat'), Uint8Array.of(9, 0, 9))
      await writeFile(join(cwd, 'new.txt'), 'new\n')
    })
    await shellTurn(ctx, session, 2, async () => {
      await writeFile(join(cwd, 'a.txt'), 'a3\n')
      await mkdir(join(cwd, 'sub'))
      await writeFile(join(cwd, 'sub', 'c.txt'), 'c\n')
    })
    const result = await ctx.workspaceChanges.restore(session.id, first, { force: false }, signal)
    expect(result).toEqual({
      status: 'restored', omitted: 0, unavailable: [],
      restored: ['a.txt', 'b.txt', 'bin.dat', 'same.txt'],
      removed: ['moved.txt', 'new.txt', 'sub/c.txt'],
    })
    expect(await text(join(cwd, 'a.txt'))).toBe('a1\n')
    expect(await text(join(cwd, 'b.txt'))).toBe('b1\n')
    expect(await text(join(cwd, 'same.txt'))).toBe('same\n')
    expect([...await readFile(join(cwd, 'bin.dat'))]).toEqual([0, 1, 2])
    for (const gone of ['moved.txt', 'new.txt', 'sub/c.txt']) expect(await exists(join(cwd, gone))).toBe(false)
    expect(trashed.map(path => path.slice(path.lastIndexOf('/') + 1)).sort()).toEqual(['c.txt', 'moved.txt', 'new.txt'])
    // The private indexes used to check files out are gone; the repository's own status is clean again.
    expect(git(cwd, 'status', '--porcelain')).toBe('')
  })

  it('refuses while a file changed after the turns, until forced, and refuses while a turn runs', async () => {
    const cwd = await repository()
    const { ctx } = await boot()
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('conflict'), meta: { cwd } })
    const seq = await shellTurn(ctx, session, 1, async () => {
      await writeFile(join(cwd, 'a.txt'), 'a2\n')
      await writeFile(join(cwd, 'b.txt'), 'b2\n')
      await writeFile(join(cwd, 'new.txt'), 'new\n')
      await rm(join(cwd, 'same.txt'))
    })
    await writeFile(join(cwd, 'a.txt'), 'user\n')
    await rm(join(cwd, 'b.txt'))
    await rm(join(cwd, 'new.txt'))
    await mkdir(join(cwd, 'same.txt'))
    expect(await ctx.workspaceChanges.restore(session.id, seq, { force: false }, signal)).toEqual({
      status: 'conflict',
      conflicts: [
        { display: 'a.txt', reason: 'changed' }, { display: 'b.txt', reason: 'changed' },
        { display: 'new.txt', reason: 'changed' }, { display: 'same.txt', reason: 'changed' },
      ],
    })
    expect(await text(join(cwd, 'a.txt'))).toBe('user\n')
    await expect(ctx.workspaceChanges.restore(session.id, seq, { force: false }, AbortSignal.abort())).rejects.toThrow()
    await rm(join(cwd, 'same.txt'), { recursive: true })
    // A forced restoration writes over the later change; a file already gone needs no removal.
    expect(await ctx.workspaceChanges.restore(session.id, seq, { force: true }, signal)).toMatchObject({
      status: 'restored', restored: ['a.txt', 'b.txt', 'same.txt'], removed: [],
    })
    expect(await text(join(cwd, 'a.txt'))).toBe('a1\n')
    startTurn(session, 2)
    expect(await ctx.workspaceChanges.restore(session.id, seq, { force: false }, signal)).toEqual({ status: 'busy' })
    // An end for another turn leaves the open one running.
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(await ctx.workspaceChanges.restore(session.id, seq, { force: false }, signal)).toEqual({ status: 'busy' })
    endTurn(session, 2)
    await settle(ctx, session)
    expect(await ctx.workspaceChanges.restore(session.id, seq + 1000, { force: false }, signal)).toBeUndefined()
    expect(await ctx.workspaceChanges.restore(brandString<SessionId>('elsewhere'), seq, { force: false }, signal)).toBeUndefined()
  })
})

describe('restoring failures', () => {
  it('fails on a path that cannot be inspected and when a checkout cannot be prepared, writing what it reached', async () => {
    const cwd = await repository()
    const storeRoot = await scratchDir('dsh-workspace-store-', cleanups)
    const { ctx } = await boot({ storeRoot })
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('failures'), meta: { cwd } })
    const seq = await shellTurn(ctx, session, 1, async () => {
      await mkdir(join(cwd, 'sub'))
      await writeFile(join(cwd, 'sub', 'c.txt'), 'c\n')
      await writeFile(join(cwd, 'b.txt'), 'b2\n')
    })
    await rm(join(cwd, 'sub'), { recursive: true })
    await writeFile(join(cwd, 'sub'), '')
    await expect(ctx.workspaceChanges.restore(session.id, seq, { force: false }, signal)).rejects.toThrow()
    await rm(join(cwd, 'sub'))
    if (process.platform === 'win32' || process.getuid?.() === 0) return
    // A store directory that refuses new entries cannot hold the checkout of b.txt's earlier content.
    const directory = sessionStoreDir(storeRoot, session.id)
    await chmod(directory, 0o500)
    cleanups.push(() => chmod(directory, 0o700))
    await expect(ctx.workspaceChanges.restore(session.id, seq, { force: true }, signal)).rejects.toThrow()
    expect(await text(join(cwd, 'b.txt'))).toBe('b2\n')
  })
})

describe('restoring file-tool captures', () => {
  it('restores captured copies, counts omitted files, and leaves oversized ones unavailable', async () => {
    const cwd = await scratchDir('dsh-workspace-restore-plain-', cleanups)
    await writeFile(join(cwd, 'kept.txt'), 'before\n')
    await writeFile(join(cwd, 'huge.txt'), 'a'.repeat(20))
    const { ctx } = await boot({ maxFileBytes: 16, maxFiles: 3 })
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('captures'), meta: { cwd } })
    startTurn(session, 1)
    await settle(ctx, session)
    await mutate(ctx, session, 1, 'write', { file_path: 'kept.txt', content: 'after\n' }, 'kept.txt', () => writeFile(join(cwd, 'kept.txt'), 'after\n'))
    await mutate(ctx, session, 1, 'write', { file_path: 'made.txt', content: 'made\n' }, 'made.txt', () => writeFile(join(cwd, 'made.txt'), 'made\n'))
    await mutate(ctx, session, 1, 'write', { file_path: 'huge.txt', content: 'b' }, 'huge.txt', () => writeFile(join(cwd, 'huge.txt'), 'b'.repeat(20)))
    await mutate(ctx, session, 1, 'write', { file_path: 'zz.txt', content: 'z\n' }, 'zz.txt', () => writeFile(join(cwd, 'zz.txt'), 'z\n'))
    endTurn(session, 1)
    await settle(ctx, session)
    const seq = latest(session)
    expect((await changes(ctx, session))[0]).toMatchObject({ total: 4, files: [{ path: 'huge.txt' }, { path: 'kept.txt' }, { path: 'made.txt' }] })
    // The oversized file's last content was not stored, so it cannot be checked.
    expect(await ctx.workspaceChanges.restore(session.id, seq, { force: false }, signal)).toEqual({
      status: 'conflict', conflicts: [{ display: 'huge.txt', reason: 'unverifiable' }],
    })
    await writeFile(join(cwd, 'kept.txt'), 'user\n')
    expect(await ctx.workspaceChanges.restore(session.id, seq, { force: false }, signal)).toMatchObject({
      conflicts: [{ display: 'huge.txt', reason: 'unverifiable' }, { display: 'kept.txt', reason: 'changed' }],
    })
    await writeFile(join(cwd, 'kept.txt'), 'after\n')
    expect(await ctx.workspaceChanges.restore(session.id, seq, { force: true }, signal)).toEqual({
      status: 'restored', restored: ['kept.txt'], removed: ['made.txt'], unavailable: ['huge.txt'], omitted: 1,
    })
    expect(await text(join(cwd, 'kept.txt'))).toBe('before\n')
    expect(await exists(join(cwd, 'made.txt'))).toBe(false)
    expect(await text(join(cwd, 'huge.txt'))).toBe('b'.repeat(20))
  })
})

describe('restoring captures outside the working directory', () => {
  it('restores a file outside the working directory and a file a tool deleted, and checks that each is still as left', async () => {
    const cwd = await scratchDir('dsh-workspace-restore-outside-', cleanups)
    const outside = await mkdtemp(join(homedir(), '.dsh-workspace-restore-'))
    cleanups.push(() => rm(outside, { recursive: true, force: true }))
    await writeFile(join(outside, 'far.txt'), 'far\n')
    await writeFile(join(cwd, 'gone.txt'), 'gone\n')
    const { ctx } = await boot()
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('outside'), meta: { cwd } })
    startTurn(session, 1)
    await settle(ctx, session)
    const far = join(outside, 'far.txt')
    await mutate(ctx, session, 1, 'write', { file_path: far, content: 'far2\n' }, far, () => writeFile(far, 'far2\n'))
    await mutate(ctx, session, 1, 'write', { file_path: 'gone.txt', content: '' }, 'gone.txt', () => rm(join(cwd, 'gone.txt')))
    endTurn(session, 1)
    await settle(ctx, session)
    const seq = latest(session)
    await writeFile(join(cwd, 'gone.txt'), 'back\n')
    expect(await ctx.workspaceChanges.restore(session.id, seq, { force: false }, signal)).toMatchObject({
      status: 'conflict', conflicts: [{ display: 'gone.txt', reason: 'changed' }],
    })
    await rm(join(cwd, 'gone.txt'))
    expect(await ctx.workspaceChanges.restore(session.id, seq, { force: false }, signal)).toMatchObject({ status: 'restored', removed: [] })
    expect(await text(join(cwd, 'gone.txt'))).toBe('gone\n')
    expect(await text(far)).toBe('far\n')
  })
})

describe('persisted records', () => {
  it('serve summaries, comparisons, and restoration after Session disposal and a plugin restart, and keep later turns', async () => {
    const cwd = await repository()
    const storeRoot = await scratchDir('dsh-workspace-store-', cleanups)
    const first = await boot({ storeRoot })
    const session = await createLiveSession(first.ctx, { id: brandString<SessionId>('persisted'), meta: { cwd } })
    const seq = await shellTurn(first.ctx, session, 1, () => writeFile(join(cwd, 'a.txt'), 'a2\n'))
    const directory = sessionStoreDir(storeRoot, session.id)
    expect((await readdir(directory)).sort()).toEqual(['objects', RECORDS_FILE])
    first.ctx.emit('session/disposed', session)
    await vi.waitFor(async () => { expect(await first.ctx.workspaceChanges.summary(session.id, seq)).toMatchObject({ turn: 1, total: 1 }) })
    expect(await first.ctx.workspaceChanges.diff(session.id, seq, 0, signal)).toMatchObject({ kind: 'text', hunks: [{ lines: ['-a1', '+a2'] }] })
    await first.fiber.dispose()
    expect(await exists(join(directory, RECORDS_FILE))).toBe(true)

    const second = await boot({ storeRoot })
    expect(await second.ctx.workspaceChanges.summary(session.id, seq)).toMatchObject({ files: [{ path: 'a.txt' }] })
    expect(await second.ctx.workspaceChanges.diff(session.id, seq, 0, signal)).toMatchObject({ kind: 'text' })
    expect(await second.ctx.workspaceChanges.summary(session.id, seq + 1000)).toBeUndefined()
    expect(await second.ctx.workspaceChanges.diff(session.id, seq + 1000, 0, signal)).toBeUndefined()
    expect(await second.ctx.workspaceChanges.restore(session.id, seq + 1000, { force: false }, signal)).toBeUndefined()
    // The reopened Session's next turn is recorded beside the earlier one.
    const reopened = await createLiveSession(second.ctx, { id: brandString<SessionId>('persisted'), meta: { cwd } })
    for (let step = 0; step < seq; step++) reopened.append('step/start', { turn: 1, step: step + 1 })
    const later = await shellTurn(second.ctx, reopened, 2, () => writeFile(join(cwd, 'b.txt'), 'b2\n'))
    expect(await second.ctx.workspaceChanges.summary(session.id, seq)).toMatchObject({ turn: 1 })
    expect(await second.ctx.workspaceChanges.summary(session.id, later)).toMatchObject({ turn: 2 })
    second.ctx.emit('session/disposed', reopened)
    await vi.waitFor(async () => {
      expect(await second.ctx.workspaceChanges.restore(session.id, seq, { force: false }, signal)).toMatchObject({ restored: ['a.txt', 'b.txt'] })
    })
    expect(await text(join(cwd, 'a.txt'))).toBe('a1\n')
    expect(await text(join(cwd, 'b.txt'))).toBe('b1\n')
  })

  it('reads damaged records as empty, keeps an unreadable file’s Session in memory, and prunes old directories at load', async () => {
    const cwd = await repository()
    const storeRoot = await scratchDir('dsh-workspace-store-', cleanups)
    const damaged = sessionStoreDir(storeRoot, 'damaged')
    await mkdir(damaged, { recursive: true })
    await writeFile(join(damaged, RECORDS_FILE), '{"format":1,"records":[{"seq":1}')
    const unreadable = sessionStoreDir(storeRoot, 'unreadable')
    await mkdir(join(unreadable, RECORDS_FILE), { recursive: true })
    const old = join(storeRoot, 'old')
    await mkdir(old)
    await utimes(old, new Date(0), new Date(0))
    const { ctx } = await boot({ storeRoot })
    await vi.waitFor(async () => { expect(await exists(old)).toBe(false) })
    expect(await ctx.workspaceChanges.summary(brandString<SessionId>('damaged'), 1)).toBeUndefined()
    await expect(ctx.workspaceChanges.summary(brandString<SessionId>('unreadable'), 1)).rejects.toThrow()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('unreadable'), meta: { cwd } })
    const seq = await shellTurn(ctx, session, 1, () => writeFile(join(cwd, 'a.txt'), 'a2\n'))
    expect(warn.mock.calls.map(call => String(call[0])).filter(message => message.startsWith('workspace-changes:'))).toEqual([
      expect.stringContaining('earlier records of unreadable are unreadable'),
    ])
    expect(await ctx.workspaceChanges.summary(session.id, seq)).toMatchObject({ turn: 1 })
  })

  it('prunes on an interval while keeping the store directories of live Sessions', async () => {
    const cwd = await repository()
    const storeRoot = await scratchDir('dsh-workspace-store-', cleanups)
    const { ctx } = await boot({ storeRoot, maxStoreBytes: 1, pruneIntervalMs: 20 })
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('live'), meta: { cwd } })
    await shellTurn(ctx, session, 1, () => writeFile(join(cwd, 'a.txt'), 'a2\n'))
    const stale = join(storeRoot, 'stale')
    await mkdir(stale)
    await vi.waitFor(async () => { expect(await exists(stale)).toBe(false) })
    expect(await exists(sessionStoreDir(storeRoot, session.id))).toBe(true)
  })

  it('warns when a pruning pass fails and rejects invalid retention bounds', async () => {
    const storeRoot = await scratchDir('dsh-workspace-store-', cleanups)
    const file = join(storeRoot, 'not-a-directory')
    await writeFile(file, '')
    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(SessionStore)
    await ctx.plugin(LocalSubprocessRuntime)
    await ctx.plugin(LocalFileSystem)
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
    await ctx.plugin(WorkspaceChanges, { storeRoot: join(file, 'root') } as WorkspaceChanges.Config)
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith(expect.stringContaining('workspace-changes: pruning')) })
    for (const field of ['retentionDays', 'maxStoreBytes', 'pruneIntervalMs'] as const) {
      await expect(boot({ [field]: 0 })).rejects.toThrow(`workspace-changes requires a positive integer ${field}`)
    }
  })
})
