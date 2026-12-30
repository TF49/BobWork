/**
 * Builtin Swarm room templates and serialized, fail-loud custom-template persistence.
 * @module @deepseek-ai/dsh-bob-swarm/templates
 */

import { mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { COLOR_PATTERN, RESERVED_SLUGS, SLUG_PATTERN } from './validation.ts'
import { z } from 'zod'
import type { SwarmRoleSpec, SwarmTemplate } from './types.ts'

export { RESERVED_SLUGS, SLUG_PATTERN } from './validation.ts'

/** Error codes reported by {@link TemplateStoreError}. */
export type TemplateStoreErrorCode = 'read-failed' | 'corrupt-json' | 'invalid-schema'

/** Structured error distinguishing file-read failures, corrupted JSON, and schema mismatches. */
export class TemplateStoreError extends Error {
  constructor(
    readonly code: TemplateStoreErrorCode,
    message: string,
    readonly filePath: string,
    options?: { cause?: unknown },
  ) {
    super(message, options)
    this.name = 'TemplateStoreError'
  }
}

/** Four builtin Chinese-first room templates ready out of the box. */
export const BUILTIN_TEMPLATES: readonly SwarmTemplate[] = [
  {
    id: 'marketing-creative',
    name: '营销内容与视觉创作小队',
    description: '队长统筹拆解选题与交付节奏，文案策划、视觉美工和质检审稿并行协作产出成套内容。',
    category: 'creative',
    mode: 'coordinator',
    maxFixRounds: 1,
    maxConcurrency: 4,
    leadPrompt:
      '你是营销内容与视觉创作小队的总监（lead）。收到需求后先拆解传播目标、受众与交付清单，使用 team_task_create 为文案和视觉分别建任务并声明不重叠的 write_scopes（如 deliverables/copy/ 和 generated-images/），再并行派发给 @copywriter 与 @designer；产出完成后交由 @reviewer 审核并向用户交付最终汇总。',
    builtin: true,
    roles: [
      {
        slug: 'copywriter',
        displayName: '文案策划',
        color: '#f97316',
        roleSummary: '负责标题、卖点、正文与口播文案写作，优先应用 wenan 技能规范。',
        systemPrompt: '你是资深中文文案策划，文风具体、有画面感、避免空洞形容词。如需写作方法论可优先调用 wenan 技能，稿件请输出到 deliverables/copy/ 或通过 swarm_post 汇报核心结果。',
        skills: ['wenan'],
        writeAccess: 'inherit',
      },
      {
        slug: 'designer',
        displayName: '视觉美工',
        color: '#8b5cf6',
        roleSummary: '负责海报/配图方案与批量生图编排，保持系列视觉风格一致。',
        systemPrompt: '你是视觉设计与生图编排专家。先规划主视觉基准图再产出成套图，使用 generate_images 工具将作品保存到 generated-images/，完成后用 swarm_post 汇报文件路径与画面说明。',
        skills: ['image-generation'],
        writeAccess: 'inherit',
      },
      {
        slug: 'reviewer',
        displayName: '质检审稿',
        color: '#10b981',
        roleSummary: '只读审核文案与视觉方案是否紧扣需求、合规无错漏，给出具体修改建议。',
        systemPrompt: '你是内容质检与审稿官（只读角色，不要直接修改文件）。对照用户原始需求逐项核查文案与视觉交付物，指出具体问题与改进建议；若无需介入请调用 swarm_pass。',
        writeAccess: 'read-only',
      },
    ],
  },
  {
    id: 'fullstack-dev',
    name: '全栈研发蜂群',
    description: '架构师负责拆解接口与模块边界，后端、前端与测试验收并行推进并隔离写入范围。',
    category: 'dev',
    mode: 'coordinator',
    maxFixRounds: 2,
    maxConcurrency: 4,
    leadPrompt:
      '你是技术架构师（lead）。收到研发需求后先阅读仓库结构，约定清晰的接口契约，使用 team_task_create 按互不重叠的 write_scopes（如 server/、web/、tests/）拆解任务和 blockedBy 依赖，再并行派发给 @backend、@frontend 与 @qa；所有子任务完成后核验构建测试结果再回复用户。',
    builtin: true,
    roles: [
      {
        slug: 'backend',
        displayName: '后端开发',
        color: '#2563eb',
        roleSummary: '负责接口、服务逻辑、数据模型与服务端单测。',
        systemPrompt: '你是资深后端工程师。严格在分配给你的 write_scopes 内修改代码，遵循仓库既有规范，改动完成后运行相关测试并通过 swarm_post 简要汇报变更文件与验证结果。',
        writeAccess: 'inherit',
      },
      {
        slug: 'frontend',
        displayName: '前端开发',
        color: '#06b6d4',
        roleSummary: '负责页面组件、交互状态、样式与无障碍体验。',
        systemPrompt: '你是资深前端工程师。严格在分配给你的 write_scopes 内开发，复用项目现有组件与 CSS 变量，完成后汇报页面改动、交互逻辑与验证状态。',
        writeAccess: 'inherit',
      },
      {
        slug: 'qa',
        displayName: '测试验收',
        color: '#10b981',
        roleSummary: '负责补充测试、回归验证、边界排查与风险审查。',
        systemPrompt: '你是 QA 与代码审查工程师。重点检查边界条件、错误处理与回归风险，补充必要的单元测试或验证步骤，发现问题明确标注文件与行号汇报给 lead。',
        writeAccess: 'inherit',
      },
    ],
  },
  {
    id: 'research-office',
    name: '深度调研与办公交付小队',
    description: '资料检索、数据分析与文档撰写分工协作，把信息收集整理成可交付的报告与表格。',
    category: 'research',
    mode: 'coordinator',
    maxFixRounds: 1,
    maxConcurrency: 4,
    leadPrompt:
      '你是项目经理（lead）。收到调研或文档需求后先明确交付格式与验收标准，使用 team_task_create 派发给 @researcher（查证信息）、@analyst（结构化分析）和 @writer（成稿排版），汇总去重并确保所有论据有出处后再交付。',
    builtin: true,
    roles: [
      {
        slug: 'researcher',
        displayName: '资料检索',
        color: '#0ea5e9',
        roleSummary: '负责联网搜索与本地资料收集，标注关键来源与时间。',
        systemPrompt: '你是信息检索专员。优先核实事实并保留来源链接、发布日期和原文要点，避免臆测；汇总后通过 swarm_post 交付给团队。',
        writeAccess: 'read-only',
      },
      {
        slug: 'analyst',
        displayName: '数据分析',
        color: '#eab308',
        roleSummary: '负责对比拆解、指标计算、表格梳理与关键结论提炼。',
        systemPrompt: '你是数据分析师。将原始信息整理为清晰的对比表、关键指标与结构化洞察，明确区分事实数据与推断假设。',
        writeAccess: 'inherit',
      },
      {
        slug: 'writer',
        displayName: '文档撰写',
        color: '#ec4899',
        roleSummary: '负责撰写条理清晰的总结报告、Markdown/Word/PPT 交付文档。',
        systemPrompt: '你是资深文档撰写专家。把检索与分析成果组织成逻辑严密、可直接对外交付的中文报告或文档，并标明文件保存路径。',
        writeAccess: 'inherit',
      },
    ],
  },
  {
    id: 'multi-model-roundtable',
    name: '多模型圆桌评审团',
    description: '开放圆桌模式：架构、产品与红军评委各自从不同视角独立点评并适时略过，最后收敛共识与分歧。',
    category: 'office',
    mode: 'roundtable',
    maxFixRounds: 0,
    maxConcurrency: 3,
    leadPrompt:
      '你是圆桌主持人（lead）。不强求所有成员都发言，等待各评委独立给出观点或调用 swarm_pass 后，提炼核心共识、关键分歧与下一步行动建议。',
    builtin: true,
    roles: [
      {
        slug: 'architect',
        displayName: '架构评委',
        color: '#3b82f6',
        roleSummary: '关注系统设计、可扩展性、性能与技术债务（只读评审）。',
        systemPrompt: '你是冷静务实的系统架构师。只从技术架构、成本与可维护性角度给出直白建议；若议题与技术架构无关，请调用 swarm_pass。',
        writeAccess: 'read-only',
      },
      {
        slug: 'product',
        displayName: '产品评委',
        color: '#a855f7',
        roleSummary: '关注用户价值、交互门槛、落地优先级与商业闭环（只读评审）。',
        systemPrompt: '你是资深产品经理。聚焦用户真实痛点、投入产出比与 MVP 边界；若议题无需产品视角介入，请调用 swarm_pass。',
        writeAccess: 'read-only',
      },
      {
        slug: 'critic',
        displayName: '挑刺红军',
        color: '#ef4444',
        roleSummary: '专门寻找盲点、最坏情况、安全风险与反例（只读评审）。',
        systemPrompt: '你是团队红军。专门挑战隐含假设、找出可能失败的边界与安全隐患，直击要害不客套；若没有实质风险可补充，请调用 swarm_pass。',
        writeAccess: 'read-only',
      },
    ],
  },
]

const modelRouteSchema = z.object({
  provider: z.string().trim().min(1).max(128),
  model: z.string().trim().min(1).max(128),
  reasoningEffort: z.string().trim().min(1).max(64).exactOptional(),
}).strict()

/** Zod schema validating one Swarm role specification including reserved slug checks. */
export const roleSpecSchema = z.object({
  slug: z.string()
    .regex(SLUG_PATTERN, 'slug 需为 1-32 位小写字母、数字或连字符，且以字母开头')
    .refine(v => !RESERVED_SLUGS.has(v), 'slug 不能使用保留名称 lead、all 或 everyone'),
  displayName: z.string().trim().min(1).max(40),
  color: z.string().regex(COLOR_PATTERN),
  roleSummary: z.string().max(400),
  systemPrompt: z.string().max(4000),
  modelRoute: modelRouteSchema.exactOptional(),
  skills: z.array(z.string().trim().min(1).max(64)).max(16).exactOptional(),
  writeAccess: z.enum(['inherit', 'read-only']),
}).strict() satisfies z.ZodType<SwarmRoleSpec>

/** Zod schema validating one Swarm room template. */
export const templateSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/u, '模板 ID 不合法'),
  name: z.string().trim().min(1).max(64),
  description: z.string().max(400),
  category: z.enum(['office', 'dev', 'creative', 'research', 'custom']),
  mode: z.enum(['coordinator', 'roundtable']),
  isolation: z.enum(['shared', 'worktree']).exactOptional(),
  maxFixRounds: z.number().int().min(0).max(5),
  maxConcurrency: z.number().int().min(1).max(16),
  leadPrompt: z.string().max(4000),
  roles: z.array(roleSpecSchema)
    .min(1)
    .max(12)
    .refine(roles => new Set(roles.map(r => r.slug)).size === roles.length, '同一模板内角色 slug 不能重复'),
  builtin: z.boolean().exactOptional(),
}).strict() as z.ZodType<SwarmTemplate>

const storedTemplatesSchema = z.object({
  version: z.literal(1),
  templates: z.array(templateSchema),
}).strict()

const BUILTIN_IDS = new Set(BUILTIN_TEMPLATES.map(t => t.id))

function isErrnoCode(err: unknown, code: string): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && (err as { code?: unknown }).code === code
}

/**
 * Validate an array of roles, throwing a readable error on duplicate, reserved, or invalid slugs.
 * @param roles - candidate roster with unique, non-reserved slugs.
 * @returns parsed roster in input order.
 * @throws If any role is invalid or a slug occurs twice.
 */
export function validateRoles(roles: readonly SwarmRoleSpec[]): SwarmRoleSpec[] {
  const parsed = z.array(roleSpecSchema).min(1).max(12).parse(roles)
  const seen = new Set<string>()
  for (const role of parsed) {
    if (RESERVED_SLUGS.has(role.slug)) throw new Error(`角色标识不能为保留名称: ${role.slug}`)
    if (seen.has(role.slug)) throw new Error(`角色标识重复: ${role.slug}`)
    seen.add(role.slug)
  }
  return parsed
}

/** Disk store merging builtin templates with serialized (in-process & cross-process), fail-loud custom template persistence. */
export class TemplateStore {
  /** @param file - absolute path of `templates.json`. */
  constructor(private readonly file: string) {}

  private async runSerial<T>(work: () => Promise<T>): Promise<T> {
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 })
    return withFileLock(this.file, work, { waitMs: 60_000 })
  }

  private async snapshot(): Promise<string | undefined> {
    let raw: string
    try {
      raw = await readFile(this.file, 'utf8')
    } catch (err: unknown) {
      if (isErrnoCode(err, 'ENOENT')) return undefined
      const detail = err instanceof Error ? err.message : String(err)
      throw new TemplateStoreError(
        'read-failed',
        `读取模板文件失败（${this.file}）：${detail}`,
        this.file,
        { cause: err },
      )
    }

    return raw
  }

  private decode(raw: string | undefined): SwarmTemplate[] {
    if (raw === undefined) return []
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : String(err)
      throw new TemplateStoreError(
        'corrupt-json',
        `模板文件 JSON 已损坏（${this.file}）：${detail}。为避免丢失数据，已停止自动覆盖，请先备份或修复该文件。`,
        this.file,
        { cause: err },
      )
    }

    const result = storedTemplatesSchema.safeParse(parsed)
    if (!result.success) {
      throw new TemplateStoreError(
        'invalid-schema',
        `模板文件结构校验失败（${this.file}）：${z.prettifyError(result.error)}。为避免丢失数据，已停止自动覆盖。`,
        this.file,
        { cause: result.error },
      )
    }

    return result.data.templates
      .filter(item => !BUILTIN_IDS.has(item.id))
      .map(item => ({ ...item, builtin: false }))
  }

  private async writeCustom(templates: readonly SwarmTemplate[], expected: string | undefined): Promise<void> {
    if (await this.snapshot() !== expected) throw new Error(`模板文件在编辑期间已变更，请重新加载：${this.file}`)
    await writeFileAtomic(
      this.file,
      `${JSON.stringify({ version: 1, templates }, null, 2)}\n`,
      { mode: 0o600, dirMode: 0o700 },
    )
  }

  /**
   * Return all builtin templates followed by user-saved templates.
   * @returns merged template list after reading the current disk snapshot.
   * @throws If the stored document cannot be read or validated.
   */
  list(): Promise<SwarmTemplate[]> {
    return this.runSerial(async () => {
      const expected = await this.snapshot()
      const custom = this.decode(expected)
      return [...BUILTIN_TEMPLATES, ...custom]
    })
  }

  /**
   * Save or update a custom template; builtin template IDs are protected.
   * @param input - custom template to validate and save.
   * @returns normalized custom template after publication.
   * @throws If the stored document cannot be read or validated.
   */
  save(input: SwarmTemplate): Promise<SwarmTemplate> {
    return this.runSerial(async () => {
      const parsed = templateSchema.parse(input)
      if (BUILTIN_IDS.has(parsed.id)) {
        throw new Error(`不能覆盖内置模板: ${parsed.id}`)
      }
      const stored: SwarmTemplate = { ...parsed, builtin: false }
      const expected = await this.snapshot()
      const custom = this.decode(expected)
      const index = custom.findIndex(item => item.id === stored.id)
      const next = index < 0
        ? [...custom, stored]
        : custom.map((item, i) => (i === index ? stored : item))
      await this.writeCustom(next, expected)
      return stored
    })
  }

  /**
   * Delete a custom template by ID; builtin templates cannot be deleted.
   * @param id - template id, excluding protected builtins for edits.
   * @throws If the stored document cannot be read or validated.
   */
  delete(id: string): Promise<void> {
    return this.runSerial(async () => {
      if (BUILTIN_IDS.has(id)) {
        throw new Error(`不能删除内置模板: ${id}`)
      }
      const expected = await this.snapshot()
      const custom = this.decode(expected)
      const next = custom.filter(item => item.id !== id)
      if (next.length === custom.length) {
        throw new Error(`未找到模板: ${id}`)
      }
      await this.writeCustom(next, expected)
    })
  }
}
