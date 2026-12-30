import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ensureMemberWorktree,
  findGitRoot,
  inspectMemberWorktree,
  mergeMemberWorktreeIntoMain,
  removeMemberWorktree,
} from '../src/worktree.ts'
import type { SwarmMemberRecord } from '../src/types.ts'

const tempDirs: string[] = []

function initTempGitRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'bob-swarm-wt-'))
  tempDirs.push(dir)
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Test User',
    GIT_AUTHOR_EMAIL: 'test@local',
    GIT_COMMITTER_NAME: 'Test User',
    GIT_COMMITTER_EMAIL: 'test@local',
  }
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, windowsHide: true, env })
  writeFileSync(join(dir, 'hello.txt'), 'line 1\nline 2\n', 'utf8')
  execFileSync('git', ['add', 'hello.txt'], { cwd: dir, windowsHide: true, env })
  const tree = execFileSync('git', ['write-tree'], { cwd: dir, windowsHide: true, env, encoding: 'utf8' }).trim()
  const commit = execFileSync('git', ['commit-tree', tree, '-m', 'init'], { cwd: dir, windowsHide: true, env, encoding: 'utf8' }).trim()
  execFileSync('git', ['update-ref', 'refs/heads/main', commit], { cwd: dir, windowsHide: true, env })
  execFileSync('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], { cwd: dir, windowsHide: true, env })
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  }
})

describe('bob-swarm worktree isolation', () => {
  it('returns undefined outside a git repository', async () => {
    const plain = mkdtempSync(join(tmpdir(), 'bob-swarm-plain-'))
    tempDirs.push(plain)
    expect(await findGitRoot(plain)).toBeUndefined()
    expect(await ensureMemberWorktree(plain, 'room-1', 'dev')).toBeUndefined()
  })

  it('creates an isolated worktree, inspects diff, merges cleanly, and removes it', async () => {
    const repo = initTempGitRepo()
    const wt = await ensureMemberWorktree(repo, 'room-alpha', 'backend')
    expect(wt).toBeDefined()
    if (wt === undefined) return

    writeFileSync(join(wt.path, 'hello.txt'), 'line 1\nline 2\nline 3 from backend\n', 'utf8')
    writeFileSync(join(wt.path, 'feature.ts'), 'export const ok = true\n', 'utf8')

    const member: SwarmMemberRecord = {
      slug: 'backend',
      displayName: '后端开发',
      color: '#2563eb',
      roleSummary: '后端',
      systemPrompt: '后端准则',
      writeAccess: 'inherit',
      worktree: wt,
    }
    const diff = await inspectMemberWorktree(member)
    expect(diff?.clean).toBe(false)
    expect(diff?.changedFiles).toContain('hello.txt')
    expect(diff?.untrackedFiles).toContain('feature.ts')
    expect(diff?.additions).toBeGreaterThanOrEqual(1)

    const merged = await mergeMemberWorktreeIntoMain(repo, wt)
    expect(merged.ok).toBe(true)
    expect(merged.appliedFiles).toBe(2)
    expect(readFileSync(join(repo, 'hello.txt'), 'utf8')).toContain('line 3 from backend')
    expect(readFileSync(join(repo, 'feature.ts'), 'utf8')).toContain('export const ok = true')

    await removeMemberWorktree(repo, wt)
  }, 20_000)

  it('aborts cleanly without modifying main working tree when patch conflicts', async () => {
    const repo = initTempGitRepo()
    const wt = await ensureMemberWorktree(repo, 'room-conflict', 'frontend')
    expect(wt).toBeDefined()
    if (wt === undefined) return

    writeFileSync(join(repo, 'hello.txt'), 'main changed line\n', 'utf8')
    writeFileSync(join(wt.path, 'hello.txt'), 'worktree conflicting line\n', 'utf8')

    const merged = await mergeMemberWorktreeIntoMain(repo, wt)
    expect(merged.ok).toBe(false)
    expect(merged.appliedFiles).toBe(0)
    expect(readFileSync(join(repo, 'hello.txt'), 'utf8')).toBe('main changed line\n')

    await removeMemberWorktree(repo, wt, { confirmDiscard: true })
  }, 20_000)
})
