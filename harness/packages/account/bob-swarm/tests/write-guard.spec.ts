import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { TeamTaskId, TeamTaskView } from '@deepseek-ai/dsh-agent-team/types'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { evaluateWriteGuard, normalizeScopePath, scopesOverlap } from '../src/write-guard.ts'
import type { SwarmMemberRecord } from '../src/types.ts'

const writer: SwarmMemberRecord = {
  slug: 'frontend',
  displayName: '前端开发',
  color: '#06b6d4',
  roleSummary: '前端',
  systemPrompt: '',
  writeAccess: 'inherit',
  sessionId: brandString<SessionId>('child-fe'),
}

const reviewer: SwarmMemberRecord = {
  slug: 'reviewer',
  displayName: '质检审稿',
  color: '#10b981',
  roleSummary: '审稿',
  systemPrompt: '',
  writeAccess: 'read-only',
  sessionId: brandString<SessionId>('child-rev'),
}

const backendTask: TeamTaskView = {
  id: brandString<TeamTaskId>('task-1'),
  revision: 1,
  subject: '接口实现',
  description: '后端接口',
  status: 'in_progress',
  ownerId: brandString<SessionId>('child-be'),
  ownerName: 'backend',
  blockedBy: [],
  writeScopes: ['src/server/'],
  ready: false,
  writeScopeWarnings: [],
}

describe('bob-swarm write-guard', () => {
  it('blocks read-only members from invoking file mutation tools', () => {
    const denied = evaluateWriteGuard({
      toolName: 'write',
      args: { file_path: 'deliverables/note.md' },
      member: reviewer,
      activeTasks: [],
    })
    expect(denied).toContain('只读角色')

    const allowed = evaluateWriteGuard({
      toolName: 'read',
      args: { file_path: 'deliverables/note.md' },
      member: reviewer,
      activeTasks: [],
    })
    expect(allowed).toBeUndefined()
  })

  it('normalizes Windows/POSIX scopes and detects overlap', () => {
    expect(normalizeScopePath('.\\src\\Server\\api.ts', undefined, true)).toBe('src/server/api.ts')
    expect(normalizeScopePath('E:\\repo\\src\\server\\api.ts', 'E:\\repo', true)).toBe('src/server/api.ts')
    expect(scopesOverlap('src/server/api.ts', 'src/server')).toBe(true)
    expect(scopesOverlap('src/web/app.tsx', 'src/server')).toBe(false)
  })

  it('blocks writes overlapping another active member writeScopes and allows own or disjoint paths', () => {
    const conflict = evaluateWriteGuard({
      toolName: 'edit',
      args: { file_path: 'src\\Server\\routes.ts' },
      member: writer,
      activeTasks: [backendTask],
      caseInsensitive: true,
    })
    expect(conflict).toContain('task-1')
    expect(conflict).toContain('backend')

    const disjoint = evaluateWriteGuard({
      toolName: 'edit',
      args: { file_path: 'src/web/index.tsx' },
      member: writer,
      activeTasks: [backendTask],
      caseInsensitive: true,
    })
    expect(disjoint).toBeUndefined()

    const ownTask: TeamTaskView = {
      ...backendTask,
      ...writer.sessionId === undefined ? {} : { ownerId: writer.sessionId },
      ownerName: writer.slug,
    }
    const ownAllowed = evaluateWriteGuard({
      toolName: 'write',
      args: { file_path: 'src/server/index.ts' },
      member: writer,
      activeTasks: [ownTask],
      caseInsensitive: true,
    })
    expect(ownAllowed).toBeUndefined()
  })
})
