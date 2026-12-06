/**
 * The model's memory tools: `memory_search`, `memory_save`, and `memory_forget`. Each call works on the memory of
 * the calling Session's current working directory.
 */

import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { BobMemoryStore } from './store.ts'
import type { BobMemoryKind, BobMemoryProject, BobMemoryRecord } from './types.ts'

/** Name of the search tool. */
export const SEARCH_TOOL = 'memory_search'
/** Name of the save tool. */
export const SAVE_TOOL = 'memory_save'
/** Name of the forget tool. */
export const FORGET_TOOL = 'memory_forget'

const KINDS: readonly BobMemoryKind[] = ['preference', 'convention', 'decision', 'fact']

/** What the tools need from the service. */
export interface MemoryToolDependencies {
  /** The memory store. */
  readonly store: BobMemoryStore
  /** The project of a Session's current working directory. */
  readonly projectOf: (agent: Agent) => Promise<BobMemoryProject>
  /** Most memories one search returns. */
  readonly maxResults: number
  /** Most characters of a title. */
  readonly maxTitleChars: number
  /** Most characters of a memory's text. */
  readonly maxContentChars: number
  /** Most keywords of a memory. */
  readonly maxKeywords: number
}

/** A memory as the tools report it. */
interface ToolMemory {
  readonly id: string
  readonly kind: BobMemoryKind
  readonly title: string
  readonly content: string
  readonly keywords: string[]
  readonly updated: string
}

function toolMemory(record: BobMemoryRecord): ToolMemory {
  return {
    id: record.id, kind: record.kind, title: record.title, content: record.content,
    keywords: [...record.keywords], updated: record.updatedAt.slice(0, 10),
  }
}

function memoryLine(memory: ToolMemory): string {
  const keywords = memory.keywords.length === 0 ? '' : ` [${memory.keywords.join(', ')}]`
  return `- [${memory.id}] (${memory.kind}, ${memory.updated}) ${memory.title}: ${memory.content}${keywords}`
}

function agentOf(exec: { readonly agent?: Agent }, tool: string): Agent {
  if (exec.agent === undefined) throw new ToolContextUnavailableError(`${tool} requires an agent Session`)
  return exec.agent
}

const memorySchema = {
  type: 'object', additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    kind: { type: 'string', required: true, enum: KINDS },
    title: { type: 'string', required: true },
    content: { type: 'string', required: true },
    keywords: { type: 'array', required: true, items: { type: 'string' } },
    updated: { type: 'string', required: true, description: 'Date of the last change.' },
  },
} as const

/**
 * Define the three memory tools.
 * @param deps - the store, the project lookup, and the limits shown to the model.
 * @returns the tool definitions, in registration order.
 */
export function memoryTools(deps: MemoryToolDependencies): readonly ToolDefinition[] {
  const { store, projectOf, maxResults } = deps
  const search = defineTool({
    name: SEARCH_TOOL,
    description: 'Search the long-term memory of the current project: preferences, conventions, decisions, and facts saved in earlier conversations. '
      + 'The newest memories are already listed in the conversation; search for older ones, or before saving to check whether something is recorded.',
    parameters: {
      query: {
        type: 'string', required: true,
        description: 'Words to look for, in any language. An empty query lists the newest memories.',
      },
      limit: {
        type: 'integer',
        description: `Most memories to return, 1 to ${String(maxResults)}; default ${String(Math.min(5, maxResults))}.`,
      },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: { memories: { type: 'array', required: true, items: memorySchema } },
      },
      render: (_args, value) => {
        const memories = value.memories as readonly ToolMemory[]
        return [{ type: 'text', text: memories.length === 0 ? 'No memory of this project matches.' : memories.map(memoryLine).join('\n') }]
      },
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const limit = args.limit ?? Math.min(5, maxResults)
      if (limit < 1 || limit > maxResults) throw new ToolArgsError([`limit must be from 1 to ${String(maxResults)}`])
      const project = await projectOf(agentOf(exec, SEARCH_TOOL))
      const found = await store.search(project, args.query, limit)
      return { memories: found.map(toolMemory) }
    },
  })
  const save = defineTool({
    name: SAVE_TOOL,
    description: 'Save a lasting preference, convention, decision, or fact about the current project, so that later conversations about it know it. '
      + 'Save what the user states or confirms and what took effort to find out. When the user asks you to remember something, call this '
      + 'tool before saying it is remembered. Do not save what only matters to the current task, '
      + 'what the project files already record, or secrets such as keys and passwords.',
    parameters: {
      title: { type: 'string', required: true, description: `One line of at most ${String(deps.maxTitleChars)} characters.` },
      content: {
        type: 'string', required: true,
        description: `One to three sentences that make sense on their own, at most ${String(deps.maxContentChars)} characters, in the language the user writes in.`,
      },
      kind: { type: 'string', required: true, enum: KINDS, description: 'preference: how the user wants work done. convention: a rule of the project. decision: a choice made, with its reason. fact: anything else that lasts.' },
      keywords: {
        type: 'array', items: { type: 'string' },
        description: `Other words a later search might use, such as synonyms or the name in another language; at most ${String(deps.maxKeywords)}.`,
      },
      replaces: {
        type: 'array', items: { type: 'string' },
        description: 'Ids of memories this one corrects or covers; they are removed when it is saved.',
      },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          id: { type: 'string', required: true },
          existed: { type: 'boolean', required: true, description: 'An equal memory was already saved, so nothing was written.' },
          replaced: { type: 'array', required: true, items: { type: 'string' } },
        },
      },
      render: (_args, value) => {
        const replaced = value.replaced as readonly string[]
        const text = value.existed
          ? `Already saved as ${value.id}.`
          : `Saved as ${value.id}.${replaced.length === 0 ? '' : ` Removed ${replaced.join(', ')}.`}`
        return [{ type: 'text', text }]
      },
    },
    async execute(args, exec) {
      const agent = agentOf(exec, SAVE_TOOL)
      const project = await projectOf(agent)
      const result = await store.save(project, {
        title: args.title, content: args.content, kind: args.kind, keywords: args.keywords ?? [],
      }, { origin: 'agent', sessionId: agent.session.id }, args.replaces ?? [])
      return { id: result.record.id, existed: result.existed, replaced: result.replaced.map(record => record.id) }
    },
  })
  const forget = defineTool({
    name: FORGET_TOOL,
    description: 'Remove a memory of the current project that is wrong or no longer applies.',
    parameters: {
      id: { type: 'string', required: true, description: 'The memory id, such as mem_m3k2x1_9f8e7d6c.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: { id: { type: 'string', required: true }, title: { type: 'string', required: true } },
      },
      render: (_args, value) => [{ type: 'text', text: `Removed ${value.id}: ${value.title}.` }],
    },
    async execute(args, exec) {
      const project = await projectOf(agentOf(exec, FORGET_TOOL))
      const record = await store.forget(project, args.id)
      return { id: record.id, title: record.title }
    },
  })
  return [search, save, forget]
}
