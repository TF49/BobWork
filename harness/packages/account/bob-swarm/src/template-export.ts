/**
 * Export Swarm room templates as `skills-library/`-compatible skill bundles (`skill.json`, `SKILL.md`, `template.json`)
 * with separate plain and normalized skill IDs, realpath ownership checks, catalog tag/version validation,
 * content-aware semantic version bumps, and explicit rollback error reporting.
 * @module @deepseek-ai/dsh-bob-swarm/template-export
 */

import { createHash, randomUUID } from 'node:crypto'
import { access, mkdir, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { BUILTIN_TEMPLATES, templateSchema } from './templates.ts'
import type { ExportTemplateSkillResult, SwarmTemplate } from './types.ts'

const BUILTIN_IDS = new Set(BUILTIN_TEMPLATES.map(t => t.id))
const SIMPLE_SKILL_ID = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u
const SEMVER_PATTERN = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/u
const MAX_CATALOG_TAG_LENGTH = 32
const MAX_CATALOG_TAGS = 16
const MAX_SKILL_ID_LENGTH = 48

/**
 * Convert a template id into a `skills-library` compliant skill id (lowercase, digits, hyphens).
 * Adds a deterministic SHA-256 suffix whenever normalization, truncation, OR a leading `swarm-`
 * prefix would cause distinct template IDs (including `dev` vs `swarm-dev`, `foo_bar` vs `foo-bar`,
 * `FooBar` vs `foobar`) to collide.
 * @param templateId - validated template identifier.
 * @returns directory identifier checked against the stored template before replacement (at most 48 characters).
 */
export function toSkillId(templateId: string): string {
  const plain = `swarm-${templateId}`
  if (SIMPLE_SKILL_ID.test(templateId) && !templateId.includes('--') && !templateId.startsWith('swarm-')
    && !templateId.startsWith('x-') && plain.length <= MAX_SKILL_ID_LENGTH) return plain
  const body = templateId.toLowerCase().replace(/[^a-z0-9]+/gu, '-').slice(0, 23).replace(/-+$/u, '')
  const digest = createHash('sha256').update(templateId).digest('hex').slice(0, 15)
  return `swarm-x-${body}-${digest}`
}

function escapeYamlScalar(value: string): string {
  return JSON.stringify(value.replace(/\r?\n/gu, ' ').trim())
}

function normalizeTag(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (trimmed === '') return undefined
  if (trimmed.length <= MAX_CATALOG_TAG_LENGTH) return trimmed
  const digest = createHash('sha256').update(trimmed, 'utf8').digest('hex').slice(0, 6)
  return `${trimmed.slice(0, MAX_CATALOG_TAG_LENGTH - 7)}-${digest}`
}

function isWithinDir(target: string, root: string, caseInsensitive = process.platform === 'win32'): boolean {
  const normTarget = caseInsensitive ? resolve(target).toLowerCase() : resolve(target)
  const normRoot = caseInsensitive ? resolve(root).toLowerCase() : resolve(root)
  return normTarget === normRoot || normTarget.startsWith(`${normRoot}${sep}`)
}

function isStrictlyInsideDir(target: string, root: string, caseInsensitive = process.platform === 'win32'): boolean {
  const normTarget = caseInsensitive ? resolve(target).toLowerCase() : resolve(target)
  const normRoot = caseInsensitive ? resolve(root).toLowerCase() : resolve(root)
  return normTarget.startsWith(`${normRoot}${sep}`)
}

async function resolveCanonicalPath(targetPath: string): Promise<string> {
  const abs = resolve(targetPath)
  const missing: string[] = []
  let probe = abs
  while (true) {
    try {
      const real = await realpath(probe)
      return missing.length === 0 ? real : join(real, ...missing.reverse())
    } catch (err: unknown) {
      const parent = dirname(probe)
      if (parent === probe) throw err
      const code = typeof err === 'object' && err !== null && 'code' in err ? (err as { code?: unknown }).code : undefined
      if (code !== 'ENOENT') throw err
      missing.push(probe.slice(parent.length + (parent.endsWith(sep) ? 0 : 1)))
      probe = parent
    }
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch (_missing) {
    return false
  }
}

function canonicalVersion(raw: string): string {
  const normalized = raw.replace(/^v(?=\d)/u, '').replace(/^(\d+)\.(\d+)$/u, '$1.$2.0')
  if (normalized.length > 64 || !SEMVER_PATTERN.test(normalized)) throw new Error(`无法安全升级技能版本：${raw}`)
  return normalized
}

function bumpPatchVersion(version: string): string {
  const match = SEMVER_PATTERN.exec(canonicalVersion(version))
  if (!match) throw new Error(`非法技能版本：${version}`)
  const parts = [Number(match[1]), Number(match[2]), Number(match[3])]
  if (match[4]) return parts.join('.')
  for (let index = 2; index >= 0; index--) {
    const part = parts[index] ?? 0
    if (part < 999999999) {
      parts[index] = part + 1
      return parts.join('.')
    }
    parts[index] = 0
  }
  throw new Error('技能版本已到上限，请使用新的模板标识。')
}

function contentDigest(template: SwarmTemplate): string {
  return createHash('sha256').update(JSON.stringify({ ...template, builtin: false }), 'utf8').digest('hex')
}

/** Options for building a skill bundle with explicit version selection. */
export interface BuildSkillBundleOptions {
  /** Override semantic version written to `skill.json` (defaults to `1.0.0`). */
  readonly version?: string
}

/**
 * Build the pure file contents of a `skills-library/` bundle for one Swarm template.
 * @param template - validated source template to serialize without writing files.
 * @param options - bundle version override, defaulting to 1.0.0.
 * @returns serialized package files, stable content digest and selected version.
 */
export function buildSkillBundle(template: SwarmTemplate, options?: BuildSkillBundleOptions): {
  readonly skillId: string
  readonly skillJson: string
  readonly skillMd: string
  readonly templateJson: string
  readonly version: string
  readonly digest: string
} {
  const skillId = toSkillId(template.id)
  const version = canonicalVersion(options?.version ?? '1.0.0')
  if (!SEMVER_PATTERN.test(version)) {
    throw new Error(`技能版本号不符合 SemVer 规范: ${version}`)
  }
  const sanitizedTemplate: SwarmTemplate = {
    ...template,
    builtin: false,
  }
  const digest = contentDigest(sanitizedTemplate)

  const rawTags = [
    'swarm',
    template.category,
    template.mode,
    ...template.isolation === 'worktree' ? ['worktree'] : [],
    ...template.roles.flatMap(r => r.skills ?? []),
  ]
  const tags: string[] = []
  const seenTags = new Set<string>()
  for (const candidate of rawTags) {
    const normalized = normalizeTag(candidate)
    if (normalized === undefined || seenTags.has(normalized)) continue
    seenTags.add(normalized)
    tags.push(normalized)
    if (tags.length >= MAX_CATALOG_TAGS) break
  }

  const summary = (template.description.trim() || template.name.trim()).replace(/[\r\n]+/gu, ' ')
  if (!summary) throw new Error('技能名称与描述不能同时为空。')
  const skillMeta = {
    id: skillId,
    title: template.name.slice(0, 128),
    summary,
    category: 'swarm-template',
    tags,
    version,
    components: [
      {
        kind: 'enable-bundle',
        name: '@deepseek-ai/dsh-bob-swarm',
      },
    ],
  }

  const roleLines = template.roles.map((role) => {
    const accessLabel = role.writeAccess === 'read-only' ? '只读' : '可写'
    const routeLabel = role.modelRoute === undefined ? '继承默认模型' : `${role.modelRoute.provider} / ${role.modelRoute.model}`
    const skillsLabel = role.skills === undefined || role.skills.length === 0 ? '无' : role.skills.join('、')
    return [
      `### ${role.displayName}（\`@${role.slug}\`）`,
      `- **权限**：${accessLabel} | **模型**：${routeLabel} | **推荐技能**：${skillsLabel}`,
      `- **职责**：${role.roleSummary || '未填写'}`,
      `- **准则**：${role.systemPrompt || '未填写'}`,
    ].join('\n')
  }).join('\n\n')

  const modeLabel = template.mode === 'roundtable' ? '圆桌讨论（roundtable）' : '队长统筹（coordinator）'
  const isolationLabel = template.isolation === 'worktree' ? 'Git Worktree 隔离' : '共享工作区'

  const skillMd = [
    '---',
    `name: ${skillId}`,
    `description: ${escapeYamlScalar(summary)}`,
    '---',
    '',
    `# ${template.name}`,
    '',
    template.description || '多角色 AI 协作群聊模板。',
    '',
    '## 协作参数',
    `- **模式**：${modeLabel}`,
    `- **代码隔离**：${isolationLabel}`,
    `- **最大并发**：${String(template.maxConcurrency)}`,
    `- **自动验收返工轮次**：${String(template.maxFixRounds)}`,
    '',
    '## 队长指引',
    '',
    template.leadPrompt || '（无）',
    '',
    '## 成员角色',
    '',
    roleLines,
    '',
    '## 使用方式',
    '在 Bob Work「群聊」主页导入同目录下的 `template.json`，或直接按以上角色配置创建群聊房间。',
    '',
  ].join('\n')

  return {
    skillId,
    skillJson: `${JSON.stringify(skillMeta, null, 2)}\n`,
    skillMd,
    templateJson: `${JSON.stringify(sanitizedTemplate, null, 2)}\n`,
    version,
    digest,
  }
}

/** Options controlling authorization scope for template exports. */
export interface ExportTemplateOptions {
  /** Allowed canonical root directories. When provided, `targetRoot` must resolve inside one of them. */
  readonly allowedRoots?: readonly string[]
}

async function readExistingExportInfo(
  directory: string,
  expectedTemplateId: string,
  expectedSkillId: string,
): Promise<{ readonly version: string; readonly digest: string } | undefined> {
  if (!await exists(directory)) return undefined
  const entries = await readdir(directory)
  if (entries.length === 0) return undefined

  const templateJsonPath = join(directory, 'template.json')
  const skillJsonPath = join(directory, 'skill.json')
  if (!await exists(templateJsonPath) || !await exists(skillJsonPath)) {
    throw new Error(`目标目录已存在非 Bob Swarm 模板内容，已拒绝覆盖：${directory}`)
  }

  let existingTemplate: unknown
  try {
    existingTemplate = JSON.parse(await readFile(templateJsonPath, 'utf8'))
  } catch (err: unknown) {
    throw new Error(`目标目录内 template.json 无法解析，已拒绝覆盖：${err instanceof Error ? err.message : String(err)}`)
  }
  const parsed = templateSchema.safeParse(existingTemplate)
  if (!parsed.success) {
    throw new Error(`目标目录内 template.json 结构不合法，已拒绝覆盖：${directory}`)
  }
  if (parsed.data.id !== expectedTemplateId) {
    throw new Error(`导出目录归属冲突：${expectedSkillId} 属于模板 "${parsed.data.id}"，拒绝被 "${expectedTemplateId}" 覆盖。`)
  }

  let existingSkill: unknown
  try {
    existingSkill = JSON.parse(await readFile(skillJsonPath, 'utf8'))
  } catch (err: unknown) {
    throw new Error(`目标目录内 skill.json 无法解析，已拒绝覆盖：${err instanceof Error ? err.message : String(err)}`)
  }
  if (typeof existingSkill !== 'object' || existingSkill === null || (existingSkill as { category?: unknown }).category !== 'swarm-template') {
    throw new Error(`目标目录 skill.json 不属于 swarm-template，已拒绝覆盖：${directory}`)
  }
  const rawVersion = (existingSkill as { version?: unknown }).version
  if (typeof rawVersion !== 'string') throw new Error('原技能缺少版本号，已停止覆盖。')
  const version = canonicalVersion(rawVersion)
  return { version, digest: contentDigest({ ...parsed.data, builtin: false }) }
}

/**
 * Write a `skills-library`-ready directory at `<targetRoot>/skills/<skillId>/` transactionally.
 * Validates allowed roots, canonical real paths (preventing symlink escapes), target ownership,
 * auto-increments patch version when exported content changes, and reports rollback errors loudly.
 * @param template - validated Swarm template to export.
 * @param targetRoot - absolute export root directory.
 * @param options - optional allowed root constraints.
 * @returns exported skill identifier, directory path, and published files.
 */
export async function exportTemplateToSkillDirectory(
  template: SwarmTemplate,
  targetRoot: string,
  options?: ExportTemplateOptions,
): Promise<ExportTemplateSkillResult> {
  if (!isAbsolute(targetRoot)) {
    throw new Error(`导出目录必须为绝对路径: ${targetRoot}`)
  }
  const canonicalTargetRoot = await resolveCanonicalPath(targetRoot)
  if (options?.allowedRoots !== undefined && options.allowedRoots.length > 0) {
    const allowedCanonical = await Promise.all(options.allowedRoots.map(root => resolveCanonicalPath(root)))
    if (!allowedCanonical.some(allowed => isWithinDir(canonicalTargetRoot, allowed))) {
      throw new Error(`导出目录超出允许范围：${targetRoot}`)
    }
  }

  const skillId = toSkillId(template.id)
  const base = join(canonicalTargetRoot, 'skills')
  await mkdir(base, { recursive: true })
  const realBase = await realpath(base)
  const directory = resolve(realBase, skillId)
  if (!isStrictlyInsideDir(directory, realBase)) {
    throw new Error(`非法导出目录: ${skillId}`)
  }
  const canonicalDirectory = await resolveCanonicalPath(directory)
  if (!isStrictlyInsideDir(canonicalDirectory, realBase)) {
    throw new Error(`导出目录真实路径越界，已拒绝操作: ${directory}`)
  }

  const existing = await readExistingExportInfo(canonicalDirectory, template.id, skillId)
  const nextDigest = contentDigest({ ...template, builtin: false })
  const nextVersion = existing === undefined
    ? '1.0.0'
    : (existing.digest === nextDigest ? existing.version : bumpPatchVersion(existing.version))

  const bundle = buildSkillBundle(template, { version: nextVersion })

  const token = randomUUID().slice(0, 8)
  const stagingDir = join(realBase, `.tmp-${bundle.skillId}-${token}`)
  const backupDir = join(realBase, `.bak-${bundle.skillId}-${token}`)

  await mkdir(stagingDir, { recursive: false, mode: 0o755 })
  let hadExisting = false
  let swappedIn = false

  try {
    await writeFile(join(stagingDir, 'skill.json'), bundle.skillJson, { encoding: 'utf8', mode: 0o644 })
    await writeFile(join(stagingDir, 'SKILL.md'), bundle.skillMd, { encoding: 'utf8', mode: 0o644 })
    await writeFile(join(stagingDir, 'template.json'), bundle.templateJson, { encoding: 'utf8', mode: 0o644 })

    hadExisting = await exists(canonicalDirectory)
    if (hadExisting) {
      await rename(canonicalDirectory, backupDir)
    }
    await rename(stagingDir, canonicalDirectory)
    swappedIn = true
    if (hadExisting) {
      try {
        await rm(backupDir, { recursive: true, force: true })
      } catch (cleanupErr: unknown) {
        throw new Error(`导出已写入新版本，但清理备份目录 "${backupDir}" 失败：${cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)}`)
      }
    }
  } catch (err: unknown) {
    const recoveryErrors: string[] = []
    if (!swappedIn && hadExisting && await exists(backupDir) && !await exists(canonicalDirectory)) {
      try {
        await rename(backupDir, canonicalDirectory)
      } catch (rollbackErr: unknown) {
        recoveryErrors.push(`回滚备份目录 "${backupDir}" -> "${canonicalDirectory}" 失败：${rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)}`)
      }
    }
    if (await exists(stagingDir)) {
      try {
        await rm(stagingDir, { recursive: true, force: true })
      } catch (stageErr: unknown) {
        recoveryErrors.push(`清理临时目录 "${stagingDir}" 失败：${stageErr instanceof Error ? stageErr.message : String(stageErr)}`)
      }
    }
    if (recoveryErrors.length > 0) {
      const baseMsg = err instanceof Error ? err.message : String(err)
      throw new Error(`${baseMsg}；恢复过程同时发生异常：${recoveryErrors.join('；')}`)
    }
    throw err
  }

  return {
    skillId: bundle.skillId,
    directory: canonicalDirectory,
    files: [
      join(canonicalDirectory, 'skill.json'),
      join(canonicalDirectory, 'SKILL.md'),
      join(canonicalDirectory, 'template.json'),
    ],
  }
}

/**
 * Parse and validate an imported template JSON string.
 * Assigns a fresh custom id if the payload collides with a builtin template id.
 * @param rawJson - raw JSON text of a template.
 * @returns validated custom template ready to persist.
 */
export function parseImportedTemplateJson(rawJson: string): SwarmTemplate {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch (err: unknown) {
    throw new Error(`模板 JSON 解析失败: ${err instanceof Error ? err.message : String(err)}`)
  }
  const valid = templateSchema.parse(parsed)
  const id = BUILTIN_IDS.has(valid.id) ? `custom-${valid.id}-${String(Date.now())}` : valid.id
  return { ...valid, id, builtin: false }
}
