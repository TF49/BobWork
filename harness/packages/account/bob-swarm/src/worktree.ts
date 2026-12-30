/**
 * Git worktree isolation for concurrent writable Swarm members.
 * Uses full-room-id hashed identities, persisted ownership metadata, per-repo/worktree mutexes,
 * temporary `GIT_INDEX_FILE` snapshots (zero test commits or index corruption), binary-safe streaming diffs,
 * idempotent merges, and strict ownership-checked removals.
 * @module @deepseek-ai/dsh-bob-swarm/worktree
 */

import { execFile, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import type {
  HarvestWorktreeResult,
  SwarmMemberRecord,
  SwarmMemberWorktree,
  SwarmWorktreeDiffSummary,
  SwarmWorktreeStatus,
} from './types.ts'

const execFileAsync = promisify(execFile)

const MAX_DIFF_PREVIEW_BYTES = 24 * 1024
const GIT_MAX_BUFFER = 16 * 1024 * 1024

interface GitResult {
  readonly stdout: string
  readonly stderr: string
}

interface WorktreeMetadata {
  readonly version: 1
  readonly repoRoot: string
  readonly roomId: string
  readonly slug: string
  readonly branch: string
  readonly path: string
  readonly baseRef: string
  readonly status: SwarmWorktreeStatus
  readonly lastMergedTree?: string
  readonly createdAt: number
  readonly updatedAt: number
}

interface RegisteredWorktreeEntry {
  readonly worktree: string
  readonly head?: string
  readonly branch?: string
}

const operationLocks = new Map<string, Promise<void>>()

async function withLock<T>(key: string, work: () => Promise<T>): Promise<T> {
  const previous = operationLocks.get(key) ?? Promise.resolve()
  const current = previous.then(work, work)
  const tail = current.then(() => undefined, () => undefined)
  operationLocks.set(key, tail)
  try {
    return await current
  } finally {
    if (operationLocks.get(key) === tail) {
      operationLocks.delete(key)
    }
  }
}

async function runGit(cwd: string, args: readonly string[], envOverrides?: NodeJS.ProcessEnv): Promise<GitResult> {
  const { stdout, stderr } = await execFileAsync('git', [...args], {
    cwd,
    maxBuffer: GIT_MAX_BUFFER,
    windowsHide: true,
    encoding: 'utf8',
    ...envOverrides === undefined ? {} : { env: { ...process.env, ...envOverrides } },
  })
  return { stdout, stderr }
}

/** Stream `git diff` output bounded to `maxBytes` so giant files never fail inspection. */
function runGitPreview(cwd: string, args: readonly string[], maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn('git', [...args], { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const chunks: Buffer[] = []
    let bytes = 0
    let truncated = false
    let stderrText = ''

    child.stdout.on('data', (chunk: Buffer) => {
      if (truncated) return
      const remaining = maxBytes - bytes
      if (remaining <= 0) {
        truncated = true
        child.kill()
        return
      }
      if (chunk.length > remaining) {
        chunks.push(chunk.subarray(0, remaining))
        bytes += remaining
        truncated = true
        child.kill()
      } else {
        chunks.push(chunk)
        bytes += chunk.length
      }
    })
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrText.length < 2048) stderrText += chunk.toString('utf8')
    })
    child.on('error', rejectPromise)
    child.on('close', (code) => {
      if (truncated || code === 0) {
        resolvePromise({ text: Buffer.concat(chunks).toString('utf8'), truncated })
      } else {
        rejectPromise(new Error(`git ${args[0] ?? 'diff'} failed (${String(code)}): ${stderrText.trim()}`))
      }
    })
  })
}

/** Stream raw binary bytes of `git` stdout directly to a file with zero UTF-8 round-tripping. */
function runGitToFile(cwd: string, args: readonly string[], outputFile: string): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    const out = createWriteStream(outputFile)
    const child = spawn('git', [...args], { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let stderrText = ''
    let settled = false
    const fail = (err: Error): void => {
      if (settled) return
      settled = true
      out.destroy()
      rejectPromise(err)
    }
    child.stdout.pipe(out)
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrText.length < 4096) stderrText += chunk.toString('utf8')
    })
    child.on('error', fail)
    out.on('error', fail)
    child.on('close', (code) => {
      if (settled) return
      if (code !== 0) {
        fail(new Error(`git ${args[0] ?? 'diff'} failed (${String(code)}): ${stderrText.trim()}`))
        return
      }
      out.end(() => {
        if (!settled) {
          settled = true
          resolvePromise()
        }
      })
    })
  })
}

function sanitizeSegment(raw: string, maxLen = 24): string {
  return raw.toLowerCase().replace(/[^a-z0-9-]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, maxLen) || 'item'
}

function shortHash(input: string, length = 12): string {
  return createHash('sha256').update(input, 'utf8').digest('hex').slice(0, length)
}

function normalizePathCompare(p: string): string {
  const resolved = resolve(p)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

async function canonicalCompare(p: string): Promise<string> {
  try {
    return normalizePathCompare(await realpath(p))
  } catch (_missing) {
    return normalizePathCompare(p)
  }
}

/**
 * Build deterministic, collision-free branch and directory names from the FULL roomId and slug.
 * @param roomId - owning room identity used to verify worktree metadata.
 * @param slug - member identifier within the room.
 * @returns stable branch and path identifiers for this room and member.
 */
export function deriveWorktreeIdentity(roomId: string, slug: string): {
  readonly key: string
  readonly roomKey: string
  readonly memberKey: string
  readonly branch: string
} {
  const roomHash = shortHash(roomId, 12)
  const pairHash = shortHash(`${roomId}\0${slug}`, 12)
  const roomKey = `${sanitizeSegment(roomId, 16)}-${roomHash}`
  const memberKey = `${sanitizeSegment(slug, 20)}-${pairHash}`
  const key = `${roomKey}--${memberKey}`
  const branch = `bob-swarm/${roomKey}/${memberKey}`
  return { key, roomKey, memberKey, branch }
}

function metaFilePath(repoRoot: string, branch: string): string {
  const id = shortHash(branch, 20)
  return join(repoRoot, '.bob-swarm', 'meta', `${id}.json`)
}

async function readMetadata(repoRoot: string, branch: string): Promise<WorktreeMetadata | undefined> {
  try {
    const raw = await readFile(metaFilePath(repoRoot, branch), 'utf8')
    const parsed = JSON.parse(raw) as Partial<WorktreeMetadata>
    if (
      parsed.version !== 1
      || typeof parsed.repoRoot !== 'string'
      || typeof parsed.roomId !== 'string'
      || typeof parsed.slug !== 'string'
      || typeof parsed.branch !== 'string'
      || typeof parsed.path !== 'string'
      || typeof parsed.baseRef !== 'string'
    ) {
      return undefined
    }
    return {
      version: 1,
      repoRoot: parsed.repoRoot,
      roomId: parsed.roomId,
      slug: parsed.slug,
      branch: parsed.branch,
      path: parsed.path,
      baseRef: parsed.baseRef,
      status: parsed.status === 'merged' || parsed.status === 'discarded' ? parsed.status : 'active',
      ...typeof parsed.lastMergedTree === 'string' ? { lastMergedTree: parsed.lastMergedTree } : {},
      createdAt: typeof parsed.createdAt === 'number' ? parsed.createdAt : Date.now(),
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
    }
  } catch (_missing) {
    return undefined
  }
}

async function writeMetadata(repoRoot: string, meta: WorktreeMetadata): Promise<void> {
  const file = metaFilePath(repoRoot, meta.branch)
  await mkdir(dirname(file), { recursive: true })
  await writeFileAtomic(file, `${JSON.stringify(meta, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 })
}

/**
 * Detect the enclosing Git repository root, or return `undefined` if `cwd` is not inside a Git repo.
 * @param cwd - base directory for relative paths.
 * @returns repository root or undefined outside a supported Git workspace.
 */
export async function findGitRoot(cwd: string): Promise<string | undefined> {
  try {
    const { stdout } = await runGit(cwd, ['rev-parse', '--show-toplevel'])
    const root = stdout.trim()
    return root === '' ? undefined : resolve(root)
  } catch (_notRepo) {
    return undefined
  }
}

/** List all worktrees actually registered in Git via `git worktree list --porcelain`. */
async function listRegisteredWorktrees(repoRoot: string): Promise<RegisteredWorktreeEntry[]> {
  const { stdout } = await runGit(repoRoot, ['worktree', 'list', '--porcelain'])
  const entries: RegisteredWorktreeEntry[] = []
  let current: { worktree?: string; head?: string; branch?: string } = {}
  const flush = (): void => {
    if (current.worktree !== undefined) {
      entries.push({
        worktree: resolve(current.worktree),
        ...current.head === undefined ? {} : { head: current.head },
        ...current.branch === undefined ? {} : { branch: current.branch },
      })
    }
    current = {}
  }
  for (const line of stdout.split(/\r?\n/u)) {
    if (line === '') {
      flush()
    } else if (line.startsWith('worktree ')) {
      current.worktree = line.slice('worktree '.length).trim()
    } else if (line.startsWith('HEAD ')) {
      current.head = line.slice('HEAD '.length).trim()
    } else if (line.startsWith('branch ')) {
      const ref = line.slice('branch '.length).trim()
      current.branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref
    }
  }
  flush()
  return entries
}

/** Ensure `<repoRoot>/.bob-swarm/` is ignored via `.git/info/exclude` without mutating tracked `.gitignore`. */
async function ensureLocalExclude(repoRoot: string): Promise<void> {
  try {
    const { stdout } = await runGit(repoRoot, ['rev-parse', '--git-common-dir'])
    const gitCommon = resolve(repoRoot, stdout.trim())
    const excludeFile = join(gitCommon, 'info', 'exclude')
    await mkdir(dirname(excludeFile), { recursive: true })
    let existing = ''
    try {
      existing = await readFile(excludeFile, 'utf8')
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
      existing = ''
    }
    if (!existing.includes('.bob-swarm/')) {
      const next = existing === '' || existing.endsWith('\n')
        ? `${existing}.bob-swarm/\n`
        : `${existing}\n.bob-swarm/\n`
      await writeFile(excludeFile, next, 'utf8')
    }
  } catch (error) {
    throw new Error(`无法为工作树配置 Git 排除规则：${String(error)}`, { cause: error })
  }
}

/** Resolve any commit SHA, ref, or tree SHA to its canonical Git tree SHA so comparisons never mix object types. */
async function resolveTreeSha(cwd: string, refOrSha: string): Promise<string> {
  const trimmed = refOrSha.trim()
  if (trimmed === '') {
    throw new Error('Worktree 基线标识为空，请重新创建或手工核查该 Worktree。')
  }
  try {
    const { stdout } = await runGit(cwd, ['rev-parse', '--verify', `${trimmed}^{tree}`])
    const tree = stdout.trim()
    if (tree === '') throw new Error(`无法将基线 "${trimmed}" 解析为树对象。`)
    return tree
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err)
    throw new Error(`Worktree 基线 "${trimmed}" 无效或缺失（可能为历史损坏元数据）：${detail}`)
  }
}

/** Build a tree SHA representing HEAD + staged + unstaged + untracked files inside `wtPath` using a temporary index. */
async function snapshotWorktreeTree(wtPath: string): Promise<string> {
  const indexFile = join(tmpdir(), `bob-swarm-idx-${randomUUID()}`)
  const env = { GIT_INDEX_FILE: indexFile }
  try {
    await runGit(wtPath, ['read-tree', 'HEAD'], env)
    await runGit(wtPath, ['add', '-A'], env)
    const { stdout } = await runGit(wtPath, ['write-tree'], env)
    const tree = stdout.trim()
    if (tree === '') throw new Error('git write-tree 返回空树标识。')
    return tree
  } finally {
    await unlink(indexFile).catch(() => {})
  }
}

/** Parse `git status --porcelain -z -uall` to extract untracked files safely (supports spaces, CJK, renames). */
function parseStatusUntrackedZ(output: string): string[] {
  const tokens = output.split('\0')
  const untracked: string[] = []
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] ?? ''
    if (token.length < 4) continue
    const code = token.slice(0, 2)
    const file = token.slice(3)
    if (code === '??' && file !== '') untracked.push(file)
    if (code[0] === 'R' || code[0] === 'C') i += 1
  }
  return untracked
}

/** Parse `git diff --raw -z --find-renames` into changed, renamed, and deleted file paths. */
function parseRawDiffZ(output: string): { changedFiles: string[]; renamedFiles: string[] } {
  const tokens = output.split('\0')
  const changedFiles: string[] = []
  const renamedFiles: string[] = []
  let i = 0
  while (i < tokens.length) {
    const header = tokens[i] ?? ''
    i += 1
    if (!header.startsWith(':')) continue
    const parts = header.trim().split(/\s+/u)
    const status = parts[4] ?? ''
    if (status.startsWith('R') || status.startsWith('C')) {
      const oldPath = tokens[i] ?? ''
      const newPath = tokens[i + 1] ?? ''
      i += 2
      if (newPath !== '') {
        changedFiles.push(newPath)
        renamedFiles.push(`${oldPath} -> ${newPath}`)
      }
    } else {
      const path = tokens[i] ?? ''
      i += 1
      if (path !== '') changedFiles.push(path)
    }
  }
  return { changedFiles, renamedFiles }
}

/** Parse `git diff --numstat -z --find-renames` into additions, deletions, and binary file paths. */
function parseNumStatZ(output: string): { additions: number; deletions: number; binaryFiles: string[] } {
  const tokens = output.split('\0')
  let additions = 0
  let deletions = 0
  const binaryFiles: string[] = []
  let i = 0
  while (i < tokens.length) {
    const entry = tokens[i] ?? ''
    i += 1
    if (entry === '') continue
    const tab1 = entry.indexOf('\t')
    const tab2 = tab1 < 0 ? -1 : entry.indexOf('\t', tab1 + 1)
    if (tab1 < 0 || tab2 < 0) continue
    const addRaw = entry.slice(0, tab1)
    const delRaw = entry.slice(tab1 + 1, tab2)
    let filePath = entry.slice(tab2 + 1)
    if (filePath === '') {
      // Rename/copy entry in -z format carries old\0new\0 right after the tabs.
      const newPath = tokens[i + 1] ?? ''
      i += 2
      filePath = newPath
    }
    if (addRaw === '-' || delRaw === '-') {
      if (filePath !== '') binaryFiles.push(filePath)
      continue
    }
    const add = Number(addRaw)
    const del = Number(delRaw)
    if (Number.isFinite(add)) additions += add
    if (Number.isFinite(del)) deletions += del
  }
  return { additions, deletions, binaryFiles }
}

async function assertWorktreeOwnership(
  repoRoot: string,
  worktree: SwarmMemberWorktree,
  expected?: { roomId?: string; slug?: string },
): Promise<{ registered: RegisteredWorktreeEntry | undefined; meta: WorktreeMetadata | undefined }> {
  const worktreesRoot = join(repoRoot, '.bob-swarm', 'worktrees')
  const [realRoot, realWtRoot, realTarget] = await Promise.all([
    canonicalCompare(repoRoot),
    canonicalCompare(worktreesRoot),
    canonicalCompare(worktree.path),
  ])
  if (!realTarget.startsWith(`${realWtRoot}${sep}`)) {
    throw new Error(`Worktree 路径超出受管目录（${worktreesRoot}），已拒绝操作：${worktree.path}`)
  }

  const meta = await readMetadata(repoRoot, worktree.branch)
  if (meta !== undefined) {
    const metaRepo = await canonicalCompare(meta.repoRoot)
    const metaPath = await canonicalCompare(meta.path)
    if (metaRepo !== realRoot || metaPath !== realTarget || meta.branch !== worktree.branch) {
      throw new Error(`Worktree 归属元数据与当前仓库不一致，已拒绝操作：${worktree.branch}`)
    }
    if (expected?.roomId !== undefined && meta.roomId !== expected.roomId) {
      throw new Error(`Worktree 所属房间不匹配（期望 ${expected.roomId}，实际 ${meta.roomId}），已拒绝操作。`)
    }
    if (expected?.slug !== undefined && meta.slug !== expected.slug) {
      throw new Error(`Worktree 所属成员不匹配（期望 @${expected.slug}，实际 @${meta.slug}），已拒绝操作。`)
    }
  } else {
    if (worktree.repoRoot !== undefined && await canonicalCompare(worktree.repoRoot) !== realRoot) {
      throw new Error(`Worktree 记录的仓库与当前主仓不一致，已拒绝操作：${worktree.branch}`)
    }
    if (expected?.roomId !== undefined && worktree.roomId !== undefined && worktree.roomId !== expected.roomId) {
      throw new Error(`Worktree 所属房间不匹配，已拒绝操作：${worktree.branch}`)
    }
    if (expected?.slug !== undefined && worktree.slug !== undefined && worktree.slug !== expected.slug) {
      throw new Error(`Worktree 所属成员不匹配，已拒绝操作：${worktree.branch}`)
    }
  }

  const registeredList = await listRegisteredWorktrees(repoRoot)
  const matches: RegisteredWorktreeEntry[] = []
  for (const entry of registeredList) {
    if (await canonicalCompare(entry.worktree) === realTarget) {
      matches.push(entry)
    }
  }
  const registered = matches[0]
  if (registered !== undefined && registered.branch !== undefined && registered.branch !== worktree.branch) {
    throw new Error(`Git 登记的 Worktree 分支为 "${registered.branch}"，与记录 "${worktree.branch}" 不符，已拒绝操作。`)
  }
  return { registered, meta }
}

/** Result of creating or reusing a member's isolated Git worktree. */
export interface EnsureWorktreeResult {
  readonly worktree: SwarmMemberWorktree
  readonly created: boolean
}

/**
 * Create (or reuse) an isolated Git worktree for one Swarm member, returning whether it was freshly created.
 * Reusing an existing worktree strictly preserves its original `baseRef`.
 * Returns `undefined` when `workspaceDir` is not a Git repo or has no initial commit yet.
 * @param workspaceDir - local workspace inside the main Git repository.
 * @param roomId - owning room identity used to verify worktree metadata.
 * @param slug - member identifier within the room.
 * @param existingWorktree - prior binding whose baseline must survive reuse.
 * @returns checkout and creation flag for rollback, or undefined without a usable repository.
 */
export async function ensureMemberWorktreeWithMeta(
  workspaceDir: string,
  roomId: string,
  slug: string,
  existingWorktree?: SwarmMemberWorktree,
): Promise<EnsureWorktreeResult | undefined> {
  const repoRoot = await findGitRoot(workspaceDir)
  if (repoRoot === undefined) return undefined

  return await withLock(`repo:${normalizePathCompare(repoRoot)}`, async () => {
    const id = deriveWorktreeIdentity(roomId, slug)
    const wtPath = existingWorktree?.path ?? join(repoRoot, '.bob-swarm', 'worktrees', id.key)
    const branch = existingWorktree?.branch ?? id.branch
    await ensureLocalExclude(repoRoot)

    const existingMeta = await readMetadata(repoRoot, branch)
    if (existingMeta !== undefined && (existingMeta.roomId !== roomId || existingMeta.slug !== slug)) {
      throw new Error(`Worktree 标识冲突：${branch} 已归属房间 ${existingMeta.roomId} 成员 @${existingMeta.slug}`)
    }

    const registeredList = await listRegisteredWorktrees(repoRoot)
    const realTarget = await canonicalCompare(wtPath)
    let matchedRegistered: RegisteredWorktreeEntry | undefined
    for (const entry of registeredList) {
      if (await canonicalCompare(entry.worktree) === realTarget) {
        matchedRegistered = entry
        break
      }
    }

    if (matchedRegistered !== undefined) {
      if (matchedRegistered.branch !== undefined && matchedRegistered.branch !== branch) {
        throw new Error(`Worktree 路径 ${wtPath} 已被其他分支 "${matchedRegistered.branch}" 占用。`)
      }
      const preservedBaseRef = existingMeta?.baseRef ?? existingWorktree?.baseRef
      if (preservedBaseRef === undefined || preservedBaseRef === '') {
        throw new Error(`已存在的 Worktree ${branch} 缺少原始基线 baseRef，拒绝用当前 HEAD 覆盖。`)
      }
      const now = Date.now()
      const meta: WorktreeMetadata = {
        version: 1,
        repoRoot,
        roomId,
        slug,
        branch,
        path: wtPath,
        baseRef: preservedBaseRef,
        status: existingMeta?.status === 'merged' ? 'merged' : 'active',
        ...existingMeta?.lastMergedTree !== undefined
          ? { lastMergedTree: existingMeta.lastMergedTree }
          : existingWorktree?.lastMergedTree !== undefined
            ? { lastMergedTree: existingWorktree.lastMergedTree }
            : {},
        createdAt: existingMeta?.createdAt ?? existingWorktree?.createdAt ?? now,
        updatedAt: now,
      }
      await writeMetadata(repoRoot, meta)
      return {
        created: false,
        worktree: {
          branch: meta.branch,
          path: meta.path,
          baseRef: meta.baseRef,
          repoRoot: meta.repoRoot,
          roomId: meta.roomId,
          slug: meta.slug,
          status: meta.status,
          ...meta.lastMergedTree === undefined ? {} : { lastMergedTree: meta.lastMergedTree },
          createdAt: meta.createdAt,
          updatedAt: meta.updatedAt,
        },
      }
    }

    let baseRef: string
    if (existingMeta?.baseRef !== undefined && existingMeta.baseRef !== '') {
      baseRef = existingMeta.baseRef
    } else if (existingWorktree?.baseRef !== undefined && existingWorktree.baseRef !== '') {
      baseRef = existingWorktree.baseRef
    } else {
      try {
        const { stdout } = await runGit(repoRoot, ['rev-parse', 'HEAD'])
        baseRef = stdout.trim()
        if (baseRef === '') return undefined
      } catch (_noHead) {
        return undefined
      }
    }

    await mkdir(dirname(wtPath), { recursive: true })
    let branchExists = false
    try {
      await runGit(repoRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`])
      branchExists = true
    } catch (_notExist) {
      branchExists = false
    }

    if (branchExists) {
      await runGit(repoRoot, ['worktree', 'add', wtPath, branch])
    } else {
      await runGit(repoRoot, ['worktree', 'add', '-b', branch, wtPath, baseRef])
    }

    const now = Date.now()
    const meta: WorktreeMetadata = {
      version: 1,
      repoRoot,
      roomId,
      slug,
      branch,
      path: wtPath,
      baseRef,
      status: 'active',
      createdAt: now,
      updatedAt: now,
    }
    await writeMetadata(repoRoot, meta)
    return {
      created: true,
      worktree: {
        branch: meta.branch,
        path: meta.path,
        baseRef: meta.baseRef,
        repoRoot: meta.repoRoot,
        roomId: meta.roomId,
        slug: meta.slug,
        status: meta.status,
        createdAt: meta.createdAt,
        updatedAt: meta.updatedAt,
      },
    }
  })
}

/**
 * Create (or reuse) an isolated Git worktree for one Swarm member.
 * Returns `undefined` when `workspaceDir` is not a Git repo or has no initial commit yet.
 * @param workspaceDir - local workspace inside the main Git repository.
 * @param roomId - owning room identity used to verify worktree metadata.
 * @param slug - member identifier within the room.
 * @returns isolated checkout or undefined without a usable repository.
 */
export async function ensureMemberWorktree(
  workspaceDir: string,
  roomId: string,
  slug: string,
): Promise<SwarmMemberWorktree | undefined> {
  const result = await ensureMemberWorktreeWithMeta(workspaceDir, roomId, slug)
  return result?.worktree
}

/**
 * Collect net changed files, binary/rename metadata, line counts, and a bounded diff preview for one member worktree.
 * @param member - role and any existing child or worktree binding.
 * @returns change summary relative to the last merge or original base.
 */
export async function inspectMemberWorktree(member: SwarmMemberRecord): Promise<SwarmWorktreeDiffSummary | undefined> {
  const wt = member.worktree
  if (wt === undefined) return undefined

  const meta = wt.repoRoot === undefined ? undefined : await readMetadata(wt.repoRoot, wt.branch)
  const effectiveBaseRef = meta?.lastMergedTree ?? wt.lastMergedTree ?? meta?.baseRef ?? wt.baseRef
  const effectiveBaseTree = await resolveTreeSha(wt.path, effectiveBaseRef)
  const effectiveStatus = meta?.status ?? wt.status ?? 'active'

  const treeSha = await snapshotWorktreeTree(wt.path)
  if (treeSha === effectiveBaseTree) {
    return {
      slug: member.slug,
      displayName: member.displayName,
      branch: wt.branch,
      path: wt.path,
      baseRef: effectiveBaseRef,
      status: effectiveStatus,
      changedFiles: [],
      untrackedFiles: [],
      binaryFiles: [],
      renamedFiles: [],
      additions: 0,
      deletions: 0,
      diffPreview: '',
      previewTruncated: false,
      clean: true,
    }
  }

  const statusRes = await runGit(wt.path, ['status', '--porcelain', '-z', '-uall'])
  const untrackedFiles = parseStatusUntrackedZ(statusRes.stdout)
  const untrackedSet = new Set(untrackedFiles)

  const rawRes = await runGit(wt.path, ['diff', '--raw', '-z', '--find-renames', '--no-color', effectiveBaseTree, treeSha])
  const { changedFiles: allNetFiles, renamedFiles } = parseRawDiffZ(rawRes.stdout)
  const changedFiles = allNetFiles.filter(file => !untrackedSet.has(file))

  const numStatRes = await runGit(wt.path, ['diff', '--numstat', '-z', '--find-renames', '--no-color', effectiveBaseTree, treeSha])
  const { additions, deletions, binaryFiles } = parseNumStatZ(numStatRes.stdout)

  const preview = await runGitPreview(
    wt.path,
    ['diff', '--no-color', '--find-renames', '--no-ext-diff', effectiveBaseTree, treeSha],
    MAX_DIFF_PREVIEW_BYTES,
  )

  const untrackedNote = untrackedFiles.length > 0
    ? `\n\n# 未跟踪新文件 (${String(untrackedFiles.length)})\n${untrackedFiles.map(f => `+ ${f}`).join('\n')}`
    : ''
  const binaryNote = binaryFiles.length > 0
    ? `\n\n# 二进制文件 (${String(binaryFiles.length)})\n${binaryFiles.map(f => `* ${f}`).join('\n')}`
    : ''
  const renameNote = renamedFiles.length > 0
    ? `\n\n# 重命名 (${String(renamedFiles.length)})\n${renamedFiles.map(f => `~ ${f}`).join('\n')}`
    : ''

  const truncatedSuffix = preview.truncated ? '\n\n…（Diff 预览过长，已截断；完整变更仍会参与合并）' : ''
  const diffPreview = `${preview.text.trim()}${truncatedSuffix}${renameNote}${binaryNote}${untrackedNote}`.trim()
  const clean = changedFiles.length === 0 && untrackedFiles.length === 0

  return {
    slug: member.slug,
    displayName: member.displayName,
    branch: wt.branch,
    path: wt.path,
    baseRef: effectiveBaseRef,
    status: effectiveStatus,
    changedFiles,
    untrackedFiles,
    binaryFiles,
    renamedFiles,
    additions,
    deletions,
    diffPreview,
    previewTruncated: preview.truncated,
    clean,
  }
}

/**
 * Safely harvest net changes from a member's isolated worktree into the main working tree.
 * Never runs `git commit`, never corrupts user staging or working tree on conflicts,
 * preserves raw bytes for binary/CRLF patches, and stays idempotent across repeated merges.
 * @param workspaceDir - local workspace inside the main Git repository.
 * @param worktree - isolated checkout with its recorded merge baseline.
 * @param expected - room and slug that must own the checkout.
 * @returns application result with conflicts preserved for manual resolution.
 */
export async function mergeMemberWorktreeIntoMain(
  workspaceDir: string,
  worktree: SwarmMemberWorktree,
  expected?: { roomId?: string; slug?: string },
): Promise<HarvestWorktreeResult> {
  const repoRoot = await findGitRoot(workspaceDir)
  if (repoRoot === undefined) {
    return { ok: false, message: '主工作区不是 Git 仓库，无法合并 worktree 改动。', appliedFiles: 0 }
  }

  return await withLock(`repo:${normalizePathCompare(repoRoot)}`, async () => {
    const { registered, meta } = await assertWorktreeOwnership(repoRoot, worktree, expected)
    if (registered === undefined) {
      return { ok: false, message: `Git 未登记该 Worktree（${worktree.path}），已取消合并。`, appliedFiles: 0 }
    }

    const effectiveBaseRef = meta?.lastMergedTree ?? worktree.lastMergedTree ?? meta?.baseRef ?? worktree.baseRef
    const effectiveBaseTree = await resolveTreeSha(worktree.path, effectiveBaseRef)
    const treeSha = await snapshotWorktreeTree(worktree.path)
    if (treeSha === effectiveBaseTree) {
      return {
        ok: true,
        alreadyMerged: true,
        appliedFiles: 0,
        mergedTree: treeSha,
        message: '该成员 Worktree 改动已合入或暂无净变更，无需重复合并。',
      }
    }

    const rawRes = await runGit(worktree.path, ['diff', '--raw', '-z', '--find-renames', '--no-color', effectiveBaseTree, treeSha])
    const { changedFiles } = parseRawDiffZ(rawRes.stdout)
    if (changedFiles.length === 0) {
      return {
        ok: true,
        alreadyMerged: true,
        appliedFiles: 0,
        mergedTree: treeSha,
        message: '该成员 Worktree 暂无可合并改动。',
      }
    }

    const patchFile = join(tmpdir(), `bob-swarm-harvest-${randomUUID()}.patch`)
    try {
      await runGitToFile(
        worktree.path,
        ['diff', '--binary', '--find-renames', '--no-color', '--no-ext-diff', effectiveBaseTree, treeSha],
        patchFile,
      )
      try {
        await runGit(repoRoot, ['apply', '--check', '--binary', patchFile])
      } catch (err: unknown) {
        const detail = err instanceof Error ? err.message : String(err)
        return {
          ok: false,
          conflict: true,
          appliedFiles: 0,
          message: `合并存在冲突，已安全取消（主工作区与暂存区保持原状，成员成果已保留）：${detail}`,
        }
      }
      try {
        await runGit(repoRoot, ['apply', '--binary', patchFile])
      } catch (err: unknown) {
        const detail = err instanceof Error ? err.message : String(err)
        return {
          ok: false,
          conflict: true,
          appliedFiles: 0,
          message: `应用补丁失败，请检查主工作区 git status 核实实际变更状态（成员 Worktree 成果已完整保留）：${detail}`,
        }
      }
    } finally {
      await rm(patchFile, { force: true }).catch(() => {})
    }

    const now = Date.now()
    const nextMeta: WorktreeMetadata = {
      version: 1,
      repoRoot,
      roomId: meta?.roomId ?? worktree.roomId ?? '',
      slug: meta?.slug ?? worktree.slug ?? '',
      branch: worktree.branch,
      path: worktree.path,
      baseRef: meta?.baseRef ?? worktree.baseRef,
      status: 'merged',
      lastMergedTree: treeSha,
      createdAt: meta?.createdAt ?? worktree.createdAt ?? now,
      updatedAt: now,
    }
    if (nextMeta.roomId !== '' && nextMeta.slug !== '') {
      await writeMetadata(repoRoot, nextMeta)
    }

    return {
      ok: true,
      appliedFiles: changedFiles.length,
      mergedTree: treeSha,
      message: `已将 ${String(changedFiles.length)} 个改动文件合入主工作区。`,
    }
  })
}

/** Options controlling Worktree removal safety checks. */
export interface RemoveWorktreeOptions {
  readonly roomId?: string
  readonly slug?: string
  /** Must be true to discard unmerged changes in the worktree. */
  readonly confirmDiscard?: boolean
}

/**
 * Remove an owned Git worktree after verifying repository ownership and Git registration.
 * Never falls back to unconditional recursive deletion when `git worktree remove` fails.
 * @param workspaceDir - local workspace inside the main Git repository.
 * @param worktree - isolated checkout with its recorded merge baseline.
 * @param options - identity checks and explicit discard authorization.
 */
export async function removeMemberWorktree(
  workspaceDir: string,
  worktree: SwarmMemberWorktree,
  options?: RemoveWorktreeOptions,
): Promise<void> {
  const repoRoot = await findGitRoot(workspaceDir)
  if (repoRoot === undefined) {
    throw new Error('主工作区不是 Git 仓库，无法验证 Worktree 归属，已停止清理。')
  }

  await withLock(`repo:${normalizePathCompare(repoRoot)}`, async () => {
    const { registered, meta } = await assertWorktreeOwnership(repoRoot, worktree, {
      ...options?.roomId === undefined ? {} : { roomId: options.roomId },
      ...options?.slug === undefined ? {} : { slug: options.slug },
    })
    if (registered === undefined) {
      throw new Error(`Git 未登记该 Worktree（${worktree.path}），无法确认归属，已拒绝删除目录。`)
    }

    const effectiveBaseRef = meta?.lastMergedTree ?? worktree.lastMergedTree ?? meta?.baseRef ?? worktree.baseRef
    const effectiveBaseTree = await resolveTreeSha(worktree.path, effectiveBaseRef)
    const treeSha = await snapshotWorktreeTree(worktree.path)
    const hasUnmerged = treeSha !== effectiveBaseTree
    if (hasUnmerged && options?.confirmDiscard !== true) {
      throw new Error('该 Worktree 仍包含未合并改动，请先确认丢弃后再执行清理。')
    }

    // Verified ownership and either (a) explicit user discard confirmation or (b) snapshot already merged cleanly.
    // `--force` is needed because Git still sees the merged working-tree edits as uncommitted inside the worktree.
    const alreadyCleanlyMerged = !hasUnmerged && (meta?.status === 'merged' || worktree.status === 'merged')
    const removeArgs = options?.confirmDiscard === true || alreadyCleanlyMerged
      ? ['worktree', 'remove', '--force', worktree.path]
      : ['worktree', 'remove', worktree.path]
    try {
      await runGit(repoRoot, removeArgs)
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : String(err)
      throw new Error(`清理 Worktree 目录 "${worktree.path}" 失败（如文件被占用，请关闭占用进程后重试）：${detail}`)
    }

    let branchExists = false
    try {
      await runGit(repoRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${worktree.branch}`])
      branchExists = true
    } catch (_missingRef) {
      branchExists = false
    }
    if (branchExists) {
      try {
        await runGit(repoRoot, ['branch', '-D', worktree.branch])
      } catch (err: unknown) {
        throw new Error(`Worktree 已移除，但删除分支 "${worktree.branch}" 失败：${err instanceof Error ? err.message : String(err)}`)
      }
    }

    await rm(metaFilePath(repoRoot, worktree.branch), { force: true }).catch(() => {})
  })
}
