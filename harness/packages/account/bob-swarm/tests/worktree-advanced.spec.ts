import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  deriveWorktreeIdentity,
  ensureMemberWorktreeWithMeta,
  inspectMemberWorktree,
  mergeMemberWorktreeIntoMain,
  removeMemberWorktree,
} from '../src/worktree.ts'
import type { SwarmMemberRecord } from '../src/types.ts'

const tempDirs: string[] = []

function commitAllPlumbing(cwd: string, message: string, ref?: string): void {
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Test User',
    GIT_AUTHOR_EMAIL: 'test@local',
    GIT_COMMITTER_NAME: 'Test User',
    GIT_COMMITTER_EMAIL: 'test@local',
  }
  const tree = execFileSync('git', ['write-tree'], { cwd, windowsHide: true, env, encoding: 'utf8' }).trim()
  let parentArgs: string[] = []
  try {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, windowsHide: true, env, encoding: 'utf8' }).trim()
    if (head !== '') parentArgs = ['-p', head]
  } catch {
    parentArgs = []
  }
  const commit = execFileSync('git', ['commit-tree', tree, ...parentArgs, '-m', message], { cwd, windowsHide: true, env, encoding: 'utf8' }).trim()
  const targetRef = ref ?? execFileSync('git', ['symbolic-ref', 'HEAD'], { cwd, windowsHide: true, env, encoding: 'utf8' }).trim()
  execFileSync('git', ['update-ref', targetRef, commit], { cwd, windowsHide: true, env })
}

function initTempGitRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'bob-swarm-wt-adv-'))
  tempDirs.push(dir)
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, windowsHide: true })
  writeFileSync(join(dir, 'text.txt'), 'line1\r\nline2\r\n', 'utf8')
  writeFileSync(join(dir, 'old-name.txt'), 'rename me\n', 'utf8')
  writeFileSync(join(dir, 'delete-me.txt'), 'bye\n', 'utf8')
  execFileSync('git', ['add', '.'], { cwd: dir, windowsHide: true })
  commitAllPlumbing(dir, 'init', 'refs/heads/main')
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  }
})

describe('bob-swarm worktree advanced safety & git diff', () => {
  it('derives distinct worktree identities even when roomIds share the same 12-char prefix', () => {
    const idA = deriveWorktreeIdentity('shared-prefix-room-alpha-111', 'dev')
    const idB = deriveWorktreeIdentity('shared-prefix-room-beta-222', 'dev')
    expect(idA.branch).not.toBe(idB.branch)
    expect(idA.key).not.toBe(idB.key)
  })

  it('handles binary, rename, delete, untracked, CJK/spaces, CRLF, large preview truncation, and idempotent merge', async () => {
    const repo = initTempGitRepo()
    const created = await ensureMemberWorktreeWithMeta(repo, 'room-full-id-001', 'worker')
    expect(created?.created).toBe(true)
    const wt = created!.worktree

    // 1. Committed change inside worktree (not in main repo)
    execFileSync('git', ['mv', 'old-name.txt', '新 名称.txt'], { cwd: wt.path, windowsHide: true })
    rmSync(join(wt.path, 'delete-me.txt'))
    execFileSync('git', ['add', '-A'], { cwd: wt.path, windowsHide: true })
    commitAllPlumbing(wt.path, 'rename and delete')

    // 2. Binary file + CRLF edit + large file + untracked file
    const binaryPayload = Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe, 0x89, 0x50, 0x4e, 0x47])
    writeFileSync(join(wt.path, 'asset.bin'), binaryPayload)
    writeFileSync(join(wt.path, 'text.txt'), 'line1\r\nline2\r\nline3\r\n', 'utf8')
    writeFileSync(join(wt.path, 'big.log'), 'X'.repeat(60_000), 'utf8')

    const member: SwarmMemberRecord = {
      slug: 'worker',
      displayName: '工作者',
      color: '#2563eb',
      roleSummary: '',
      systemPrompt: '',
      writeAccess: 'inherit',
      worktree: wt,
    }

    const diff = await inspectMemberWorktree(member)
    expect(diff).toBeDefined()
    expect(diff!.clean).toBe(false)
    expect(diff!.previewTruncated).toBe(true)
    expect(diff!.binaryFiles).toContain('asset.bin')
    expect(diff!.renamedFiles?.some(r => r.includes('old-name.txt') && r.includes('新 名称.txt'))).toBe(true)
    expect(diff!.untrackedFiles).toContain('asset.bin')
    expect(diff!.untrackedFiles).toContain('big.log')

    // Merge into main repo
    const merge1 = await mergeMemberWorktreeIntoMain(repo, wt, { roomId: 'room-full-id-001', slug: 'worker' })
    expect(merge1.ok).toBe(true)
    expect(merge1.appliedFiles).toBeGreaterThanOrEqual(4)
    expect(Buffer.compare(readFileSync(join(repo, 'asset.bin')), binaryPayload)).toBe(0)
    expect(existsSync(join(repo, '新 名称.txt'))).toBe(true)
    expect(existsSync(join(repo, 'delete-me.txt'))).toBe(false)
    expect(readFileSync(join(repo, 'big.log'), 'utf8').length).toBe(60_000)

    // Repeated merge MUST be idempotent!
    const updatedWt = { ...wt, status: 'merged' as const, lastMergedTree: merge1.mergedTree! }
    const merge2 = await mergeMemberWorktreeIntoMain(repo, updatedWt, { roomId: 'room-full-id-001', slug: 'worker' })
    expect(merge2.ok).toBe(true)
    expect(merge2.alreadyMerged).toBe(true)
    expect(merge2.appliedFiles).toBe(0)

    // Reusing existing worktree preserves original baseRef even after main HEAD moves forward.
    const originalBase = wt.baseRef
    writeFileSync(join(repo, 'main-extra.txt'), 'advance main\n', 'utf8')
    execFileSync('git', ['add', 'main-extra.txt'], { cwd: repo, windowsHide: true })
    commitAllPlumbing(repo, 'advance main')
    const reused = await ensureMemberWorktreeWithMeta(repo, 'room-full-id-001', 'worker', updatedWt)
    expect(reused?.created).toBe(false)
    expect(reused?.worktree.baseRef).toBe(originalBase)

    await removeMemberWorktree(repo, updatedWt, { roomId: 'room-full-id-001', slug: 'worker' })
  }, 30_000)

  it('refuses unconfirmed discard of unmerged changes and rejects mismatched ownership', async () => {
    const repo = initTempGitRepo()
    const created = await ensureMemberWorktreeWithMeta(repo, 'room-safe-1', 'dev')
    const wt = created!.worktree
    writeFileSync(join(wt.path, 'wip.txt'), 'precious work\n', 'utf8')

    // Wrong owner must fail without removing worktree.
    await expect(removeMemberWorktree(repo, wt, { roomId: 'other-room', slug: 'dev', confirmDiscard: true }))
      .rejects.toThrow('不匹配')
    expect(existsSync(wt.path)).toBe(true)

    // Unmerged changes without confirmDiscard must fail without removing worktree.
    await expect(removeMemberWorktree(repo, wt, { roomId: 'room-safe-1', slug: 'dev', confirmDiscard: false }))
      .rejects.toThrow('未合并改动')
    expect(existsSync(wt.path)).toBe(true)

    // Explicit confirmDiscard removes cleanly.
    await removeMemberWorktree(repo, wt, { roomId: 'room-safe-1', slug: 'dev', confirmDiscard: true })
    expect(existsSync(wt.path)).toBe(false)
  }, 20_000)
})
