/**
 * Pre-execution tool guard for Swarm room members:
 * 1. Blocks read-only roles from invoking file mutation tools.
 * 2. Prevents parallel members from modifying paths covered by another active member's `writeScopes`
 *    with unified cross-platform path normalization and containment checks.
 * @module @deepseek-ai/dsh-bob-swarm/write-guard
 */

import { isAbsolute, posix, relative, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { TeamTaskView } from '@deepseek-ai/dsh-agent-team/types'
import type { BobSwarmProjection, SwarmMemberRecord } from './types.ts'

/** File-mutating tool names guarded for Swarm members. */
export const MUTATION_TOOL_NAMES: ReadonlySet<string> = new Set([
  'write',
  'edit',
  'write_file',
  'edit_file',
  'delete_file',
  'remove_file',
  'move_file',
  'rename_file',
  'str_replace_editor',
  'apply_patch',
  'notebook_edit',
])

const PATH_KEYS = ['file_path', 'path', 'target_path', 'destination'] as const

/**
 * Normalize a workspace-relative path or scope for prefix comparison across POSIX and Windows.
 * Collapses `.` / `..` segments cleanly so traversal tricks cannot bypass scope comparisons.
 * @param raw - absolute or relative write scope.
 * @param cwd - base directory for relative paths.
 * @param caseInsensitive - whether path matching ignores case.
 * @returns comparison path with normalized separators and case.
 */
export function normalizeScopePath(raw: string, cwd?: string, caseInsensitive = process.platform === 'win32'): string {
  let target = raw.trim()
  if (target === '') return ''
  if (cwd !== undefined && cwd !== '' && isAbsolute(target)) {
    const rel = relative(resolve(cwd), resolve(target))
    if (!rel.startsWith('..') && !isAbsolute(rel)) {
      target = rel
    }
  }
  const slash = target.replaceAll('\\', '/')
  const normalized = posix.normalize(slash)
    .replace(/^\.\/+/u, '')
    .replace(/\/+$/u, '')
  if (normalized === '.') return ''
  return caseInsensitive ? normalized.toLowerCase() : normalized
}

/**
 * Check whether two normalized relative paths overlap (exact match or directory prefix containment).
 * @param filePath - normalized candidate write target.
 * @param scope - normalized file or directory owned by a task.
 * @returns whether the file and scope intersect at a path component.
 */
export function scopesOverlap(filePath: string, scope: string): boolean {
  if (filePath === '' || scope === '') return false
  return filePath === scope
    || filePath.startsWith(`${scope}/`)
    || scope.startsWith(`${filePath}/`)
}

/**
 * Extract the target file path string from tool arguments when present.
 * @param args - raw write tool arguments.
 * @returns requested path, or undefined for unsupported arguments.
 */
export function extractTargetPath(args: unknown): string | undefined {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return undefined
  const record = args as Record<string, unknown>
  for (const key of PATH_KEYS) {
    const value = record[key]
    if (typeof value === 'string' && value.trim() !== '') {
      return value.trim()
    }
  }
  return undefined
}

/** Input passed to the pure write-guard evaluator. */
export interface WriteGuardInput {
  readonly toolName: string
  readonly args: unknown
  readonly cwd?: string
  readonly member: SwarmMemberRecord
  readonly activeTasks: readonly TeamTaskView[]
  readonly caseInsensitive?: boolean
}

/**
 * Evaluate whether a Swarm member's tool invocation should be denied.
 * Returns a human-readable Chinese denial reason, or `undefined` to allow execution.
 * @param input - member permissions, write target and competing task scopes.
 * @returns write decision and any denial explanation.
 */
export function evaluateWriteGuard(input: WriteGuardInput): string | undefined {
  if (!MUTATION_TOOL_NAMES.has(input.toolName)) return undefined

  if (input.member.writeAccess === 'read-only') {
    return `群成员「${input.member.displayName}」（@${input.member.slug}）为只读角色，已拦截写入工具 "${input.toolName}"。`
      + '请改为通过 swarm_post 汇报建议，交由可写成员执行修改。'
  }

  const rawPath = extractTargetPath(input.args)
  if (rawPath === undefined) return undefined

  const caseInsensitive = input.caseInsensitive ?? process.platform === 'win32'
  const normalizedTarget = normalizeScopePath(rawPath, input.cwd, caseInsensitive)
  if (normalizedTarget === '') return undefined

  for (const task of input.activeTasks) {
    if (task.status !== 'in_progress') continue
    if (task.writeScopes.length === 0) continue
    const ownedBySelf = (input.member.sessionId !== undefined && task.ownerId === input.member.sessionId)
      || task.ownerName === input.member.slug
    if (ownedBySelf) continue

    for (const rawScope of task.writeScopes) {
      const normalizedScope = normalizeScopePath(rawScope, input.cwd, caseInsensitive)
      if (!scopesOverlap(normalizedTarget, normalizedScope)) continue
      const owner = task.ownerName ?? task.ownerId ?? '其他成员'
      return `路径 "${rawPath}" 与正在进行的任务 ${task.id}（负责人：${owner}，声明范围：${rawScope}）存在写入冲突。`
        + '请等待对方完成后再修改，或使用 swarm_post 协调拆分不重叠的 write_scopes。'
    }
  }

  return undefined
}

/** Host callbacks required to install the write guard. */
export interface WriteGuardHost {
  resolveParticipant(agent: Agent): {
    readonly root: Agent
    readonly room: BobSwarmProjection
    readonly member?: SwarmMemberRecord
  } | undefined
}

/**
 * Register the Swarm write guard on `ctx.tools.guard()`.
 * @param ctx - plugin context owning the registration.
 * @param host - resolver for the calling Agent and its room.
 * @returns disposer removing the pre-execution write check.
 */
export function registerSwarmWriteGuard(ctx: Context, host: WriteGuardHost): () => void {
  return ctx.tools.guard((execution) => {
    if (execution.agent === undefined) return undefined
    const participant = host.resolveParticipant(execution.agent)
    if (participant === undefined || participant.member === undefined) return undefined
    if (!MUTATION_TOOL_NAMES.has(execution.name)) return undefined

    let activeTasks: TeamTaskView[] = []
    try {
      activeTasks = ctx.agentTeams.listTasks(participant.root)
    } catch (_unavailable) {
      activeTasks = []
    }

    const wdService = ctx.get('workingDirectory') as { get(session: Agent['session']): string } | undefined
    const cwd = wdService?.get(participant.root.session)
    return evaluateWriteGuard({
      toolName: execution.name,
      args: execution.arguments,
      ...cwd === undefined ? {} : { cwd },
      member: participant.member,
      activeTasks,
    })
  })
}
