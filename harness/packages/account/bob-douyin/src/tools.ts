/**
 * The model's Douyin tools: `douyin_analyze` adds a work from a share link and waits for its analysis, `douyin_fetch`
 * fetches one work or a creator's newest works without analyzing them, `douyin_search` and `douyin_get` read the library,
 * and `douyin_monitor_list` and `douyin_monitor_add` read and extend the monitored creators. Adding a creator, and
 * fetching from a creator's page, run only after the user approves them.
 */
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { analysisMarkdown } from './analysis.ts'
import type { DouyinCreator, DouyinFailure, DouyinStats, DouyinWorkDetail, DouyinWorkPage, DouyinWorkRow } from './types.ts'

/** Name of the tool that analyzes one work. */
export const ANALYZE_TOOL = 'douyin_analyze'
/** Name of the tool that fetches works without analyzing them. */
export const FETCH_TOOL = 'douyin_fetch'
/** Name of the library search tool. */
export const SEARCH_TOOL = 'douyin_search'
/** Name of the tool that reads one work. */
export const GET_TOOL = 'douyin_get'
/** Name of the tool that lists monitored creators. */
export const MONITOR_LIST_TOOL = 'douyin_monitor_list'
/** Name of the tool that adds a monitored creator; it needs the user's approval. */
export const MONITOR_ADD_TOOL = 'douyin_monitor_add'

/** What the tools need from the service. */
export interface DouyinToolDependencies {
  /**
   * Add a work from a share text and wait until it is processed, failed, or `signal` ends the wait.
   * @returns the work, or why it was not added.
   */
  readonly analyze: (share: string, signal: AbortSignal) => Promise<DouyinWorkDetail | DouyinFailure>
  /**
   * Add a work from a share text without analyzing it, and wait as `analyze` does.
   * @returns the work, or why it was not added.
   */
  readonly fetch: (share: string, signal: AbortSignal) => Promise<DouyinWorkDetail | DouyinFailure>
  /**
   * Read a creator's page once, queue its `limit` newest works without analyzing them, and wait for them.
   * @returns the works as they stand then, or why none were queued.
   */
  readonly fetchCreator: (url: string, limit: number, signal: AbortSignal) => Promise<readonly DouyinWorkDetail[] | DouyinFailure>
  readonly search: (text: string, limit: number) => DouyinWorkPage
  readonly get: (awemeId: string) => DouyinWorkDetail | undefined
  readonly creators: () => readonly DouyinCreator[]
  readonly addCreator: (url: string, intervalHours: number) => Promise<DouyinCreator | DouyinFailure>
  /** Most works one search returns. */
  readonly maxResults: number
  /** Most works one fetch from a creator's page takes. */
  readonly maxFetch: number
  /** Works a fetch from a creator's page takes without a limit; at most `maxFetch`. */
  readonly defaultFetch: number
  /** Most transcript characters one tool result carries. */
  readonly maxTranscriptChars: number
  /** Check intervals a creator may use, in hours. */
  readonly intervals: readonly number[]
  /** Interval of a creator added without one; one of `intervals`. */
  readonly defaultIntervalHours: number
}

/** Why a `douyin_fetch` call was refused for naming no source or two. */
const ONE_SOURCE = 'give either share or creator'

const TEXT_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: { text: { type: 'string', required: true } },
} as const

/** Output of a tool whose result is one text. */
function textOutput(): { readonly schema: typeof TEXT_SCHEMA; render(args: unknown, value: { readonly text: string }): ContentBlock[] } {
  return { schema: TEXT_SCHEMA, render: (_args, value) => [{ type: 'text', text: value.text }] }
}

function failureText(failure: DouyinFailure): string {
  switch (failure.status) {
    case 'invalid': return failure.message
    case 'not-found': return 'No work or creator has that id.'
    case 'unavailable': return 'This needs the built-in browser of Bob Work desktop, which this app does not have.'
    case 'exists': return 'That creator is already monitored.'
  }
}

function creatorLine(creator: DouyinCreator): string {
  const state = creator.enabled ? creator.state : 'paused'
  const next = creator.nextCheckAt === undefined ? '' : ` · next check ${new Date(creator.nextCheckAt).toISOString()}`
  return `- [${creator.id}] ${creator.nickname ?? creator.url} · every ${String(creator.intervalHours)} h · ${state} · ${String(creator.works)} works${next}`
}

function rowLine(work: DouyinWorkRow): string {
  const summary = work.summary === undefined ? '' : ` — ${work.summary}`
  return `- [${work.awemeId}] ${work.title === '' ? '(no caption)' : work.title} · @${work.author} · ${work.status}${summary}`
}

/** Douyin's counts of a work, named for the model; undefined when Douyin showed none. */
function countsText(stats: DouyinStats): string | undefined {
  const named = [['likes', stats.digg], ['comments', stats.comment], ['shares', stats.share], ['saves', stats.collect], ['plays', stats.play]] as const
  const shown = named.flatMap(([name, count]) => count === undefined ? [] : [`${String(count)} ${name}`])
  return shown.length === 0 ? undefined : shown.join(', ')
}

function detailText(work: DouyinWorkDetail, maxTranscriptChars: number): string {
  const counts = countsText(work.stats)
  const transcript = work.transcript ?? ''
  const cut = transcript.length > maxTranscriptChars ? `${transcript.slice(0, maxTranscriptChars)}\n(transcript truncated)` : transcript
  const head = [
    `id: ${work.awemeId}`, `link: ${work.canonicalUrl}`, `author: ${work.author}`,
    ...work.title === '' ? [] : [`caption: ${work.title}`],
    ...work.createTime === undefined ? [] : [`published: ${new Date(work.createTime * 1_000).toISOString()}`],
    ...counts === undefined ? [] : [`counts: ${counts}`],
    `status: ${work.status}`,
    ...work.error === undefined ? [] : [`error: ${work.error}`],
    ...work.videoPath === undefined ? [] : [`video file: ${work.videoPath}`],
  ].join('\n')
  const analysis = work.analysis === undefined ? 'No analysis yet.' : analysisMarkdown({ title: work.title, author: work.author, url: work.canonicalUrl }, work.analysis)
  return `${head}\n\n<transcript>\n${cut === '' ? '(none)' : cut}\n</transcript>\n\n${analysis}`
}

/**
 * Define the six Douyin tools.
 * @param deps - the library operations and the limits shown to the model.
 * @returns the tool definitions, in registration order.
 */
export function douyinTools(deps: DouyinToolDependencies): readonly ToolDefinition[] {
  const analyze = defineTool({
    name: ANALYZE_TOOL,
    description: 'Download a Douyin (抖音) video from a share link, transcribe its speech, and analyze it: summary, opening hook, structure, '
      + 'quotes, audience, and topics worth reusing. The work is saved in the Douyin library. Takes from seconds to a few minutes.',
    parameters: {
      share: { type: 'string', required: true, description: 'The share text or link as the user pasted it, such as a v.douyin.com link.' },
    },
    output: textOutput(),
    async execute(args, exec) {
      const result = await deps.analyze(args.share, exec.signal)
      if ('canonicalUrl' in result) return { text: detailText(result, deps.maxTranscriptChars) }
      throw new ToolArgsError([failureText(result)])
    },
  })
  const fetchWorks = defineTool({
    name: FETCH_TOOL,
    description: 'Get the content of Douyin (抖音) works without analyzing them: download each video, transcribe its speech, and save the '
      + 'caption, author, counts, transcript, and video file in the Douyin library. Give `share` for one work, or `creator` for the newest '
      + 'works on a creator\'s page; reading a creator\'s page uses the user\'s own Douyin sign-in in Bob Work desktop, and the user '
      + 'approves it. Takes from seconds to several minutes.',
    parameters: {
      share: { type: 'string', description: 'One work\'s share text or link as the user pasted it, such as a v.douyin.com link.' },
      creator: { type: 'string', description: 'A creator\'s page, such as https://www.douyin.com/user/<id>, or its share link.' },
      limit: {
        type: 'integer',
        description: `With creator: how many of the newest works to fetch, 1 to ${String(deps.maxFetch)}; default ${String(deps.defaultFetch)}.`,
      },
    },
    output: textOutput(),
    async execute(args, exec) {
      if (args.share !== undefined) {
        if (args.creator !== undefined) throw new ToolArgsError([ONE_SOURCE])
        if (args.limit !== undefined) throw new ToolArgsError(['limit applies to creator only'])
        const result = await deps.fetch(args.share, exec.signal)
        if ('canonicalUrl' in result) return { text: detailText(result, deps.maxTranscriptChars) }
        throw new ToolArgsError([failureText(result)])
      }
      if (args.creator === undefined) throw new ToolArgsError([ONE_SOURCE])
      const limit = args.limit ?? deps.defaultFetch
      if (limit < 1 || limit > deps.maxFetch) throw new ToolArgsError([`limit must be from 1 to ${String(deps.maxFetch)}`])
      const result = await deps.fetchCreator(args.creator, limit, exec.signal)
      if ('status' in result) throw new ToolArgsError([failureText(result)])
      if (result.length === 0) return { text: 'No work of that creator could be read.' }
      const each = Math.floor(deps.maxTranscriptChars / result.length)
      return { text: `${String(result.length)} works:\n\n${result.map(work => detailText(work, each)).join('\n\n---\n\n')}` }
    },
  })
  const search = defineTool({
    name: SEARCH_TOOL,
    description: 'Search the Douyin library: captions, authors, transcripts, and analyses of the works analyzed or found by monitoring. '
      + 'An empty query lists the newest works.',
    parameters: {
      query: { type: 'string', required: true, description: 'Words to look for, in any language.' },
      limit: { type: 'integer', description: `Most works to return, 1 to ${String(deps.maxResults)}; default ${String(Math.min(10, deps.maxResults))}.` },
    },
    output: textOutput(),
    isConcurrencySafe: () => true,
    execute(args) {
      const limit = args.limit ?? Math.min(10, deps.maxResults)
      if (limit < 1 || limit > deps.maxResults) throw new ToolArgsError([`limit must be from 1 to ${String(deps.maxResults)}`])
      const page = deps.search(args.query, limit)
      if (page.works.length === 0) return Promise.resolve({ text: 'No work in the Douyin library matches.' })
      return Promise.resolve({ text: `${String(page.total)} matching works:\n${page.works.map(rowLine).join('\n')}` })
    },
  })
  const get = defineTool({
    name: GET_TOOL,
    description: 'Read one work of the Douyin library: its link, transcript, and analysis.',
    parameters: { id: { type: 'string', required: true, description: 'The work id that douyin_search lists.' } },
    output: textOutput(),
    isConcurrencySafe: () => true,
    execute(args) {
      const work = deps.get(args.id)
      if (work === undefined) throw new ToolArgsError([`no work of id ${args.id} is in the Douyin library`])
      return Promise.resolve({ text: detailText(work, deps.maxTranscriptChars) })
    },
  })
  const list = defineTool({
    name: MONITOR_LIST_TOOL,
    description: 'List the Douyin creators whose new works Bob Work checks for on a schedule, with their state and next check.',
    parameters: {},
    output: textOutput(),
    isConcurrencySafe: () => true,
    execute() {
      const creators = deps.creators()
      if (creators.length === 0) return Promise.resolve({ text: 'No Douyin creator is monitored.' })
      return Promise.resolve({ text: creators.map(creatorLine).join('\n') })
    },
  })
  const add = defineTool({
    name: MONITOR_ADD_TOOL,
    description: 'Monitor a Douyin creator: Bob Work opens their page on a schedule with the user\'s own Douyin sign-in, and downloads, '
      + 'transcribes, and analyzes their new works. The user approves each addition.',
    parameters: {
      url: { type: 'string', required: true, description: 'The creator\'s page, such as https://www.douyin.com/user/<id>.' },
      interval_hours: { type: 'integer', description: `Hours between checks: ${deps.intervals.join(', ')}; default ${String(deps.defaultIntervalHours)}.` },
    },
    output: textOutput(),
    async execute(args) {
      const interval = args.interval_hours ?? deps.defaultIntervalHours
      if (!deps.intervals.includes(interval)) throw new ToolArgsError([`interval_hours must be one of ${deps.intervals.join(', ')}`])
      const result = await deps.addCreator(args.url, interval)
      if ('secUid' in result) return { text: `Monitoring ${result.url} every ${String(result.intervalHours)} hours; the first check runs now.` }
      throw new ToolArgsError([failureText(result)])
    },
  })
  return [analyze, fetchWorks, search, get, list, add]
}
