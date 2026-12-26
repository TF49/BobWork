/**
 * The acceptance request: its system prompt, the text that carries the user's request, the agent's closing report
 * and the delivered files, and the parsing of the checking model's answer.
 * @module dsh-bob-acceptance/prompt
 */
import { outcomeSchema } from './outcome.ts'
import type { BobAcceptanceCheck, BobAcceptanceOutcome } from './types.ts'

/** Most sources kept of one check. */
const MAX_SOURCES = 8

/** One delivered file as the request shows it. */
export type DeliveredFile =
  | {
    /** Absolute path. */
    readonly path: string
    /** Content with numbered lines. */
    readonly text: string
    /** Lines shown. */
    readonly lines: number
    /** Whether lines after the shown ones were left out. */
    readonly truncated: boolean
  }
  | {
    readonly path: string
    /** Why the content is not shown. */
    readonly omitted: 'binary' | 'missing' | 'directory' | 'unreadable' | 'budget'
  }

/** What one check request shows the checking model. */
export interface AcceptanceInput {
  /** The user's messages of the checked turn. */
  readonly request: string
  /** The user's messages of the turns before, oldest first. */
  readonly earlier: readonly string[]
  /** The agent's closing report of the checked turn. */
  readonly report: string
  /** The delivered files. */
  readonly files: readonly DeliveredFile[]
}

/**
 * The system prompt of a check.
 * @param maxChecks - most requirements the answer may list.
 * @returns the prompt.
 */
export function acceptanceSystemPrompt(maxChecks: number): string {
  return [
    'You check whether the deliverables of one finished task meet the user\'s request. You work apart from the agent that did the task: you see only the user\'s request, the agent\'s closing report, and the delivered files in the message, and you cannot run tools or open other files.',
    '',
    `1. List the requirements the request states or clearly implies, at most ${String(maxChecks)}, the most important first. Earlier requests are context; check only what the current request asks for.`,
    '2. For each requirement, decide from the delivered files whether it is met, partly met, not met, or cannot be judged from what you see. A claim in the agent\'s report counts only when the files confirm it; say so when they do not. A file listed without content was binary, missing, unreadable, or left out for length; mark requirements that depend on it unknown.',
    '3. Give the evidence: quote or describe the exact lines, and name each source as the file\'s path with a line number or range, such as /work/report.md:12-18, or as "agent report".',
    '',
    'Answer with one JSON object and nothing else:',
    '{"verdict":"pass|partial|fail","summary":"...","checks":[{"requirement":"...","result":"met|partial|unmet|unknown","evidence":"...","sources":["..."]}]}',
    'verdict is pass when every requirement is met, fail when the main requirement is not met, and partial otherwise. 使用中文回答: write summary, requirement and evidence in Chinese, quote file text as it is, and keep the JSON field names and the listed verdict and result values as given. Keep summary under 60 words and each evidence under 80 words.',
  ].join('\n')
}

/** Text from a message or file cannot close one of the request's own tags early. */
function escape(text: string): string {
  return text.replaceAll(/<\/(request|earlier_requests|agent_report|deliverables|file)>/g, '<\\/$1>')
}

/**
 * Cut a text to a number of characters, marking the cut.
 * @param text - the text.
 * @param maxChars - most characters kept.
 * @returns the text, or its start with a note of how many characters were left out.
 */
export function clip(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  return `${text.slice(0, maxChars)}\n[… ${String(text.length - maxChars)} more characters]`
}

function renderFile(file: DeliveredFile): string {
  const path = escape(JSON.stringify(file.path))
  if ('omitted' in file) return `<file path=${path} omitted="${file.omitted}"></file>`
  const lines = file.truncated ? `1-${String(file.lines)}, more lines left out` : `1-${String(file.lines)}`
  return `<file path=${path} lines="${lines}">\n${escape(file.text)}\n</file>`
}

/**
 * The text of the request message.
 * @param input - the request, the report, and the files.
 * @returns the message text.
 */
export function renderAcceptanceInput(input: AcceptanceInput): string {
  const parts = [`<request>\n${escape(input.request)}\n</request>`]
  if (input.earlier.length > 0) {
    parts.push(`<earlier_requests>\n${input.earlier.map(text => escape(text)).join('\n---\n')}\n</earlier_requests>`)
  }
  parts.push(`<agent_report>\n${escape(input.report)}\n</agent_report>`)
  parts.push(`<deliverables>\n${input.files.map(renderFile).join('\n')}\n</deliverables>`)
  return parts.join('\n\n')
}

/** The JSON object of an answer: the text between its first `{` and last `}`, which parses only to an object. */
function jsonOf(text: string): Record<string, unknown> | undefined {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start === -1 || end < start) return undefined
  let value: unknown
  try {
    value = JSON.parse(text.slice(start, end + 1))
  } catch (_notJson) {
    // An answer that is not JSON is reported as invalid by the caller.
    return undefined
  }
  // Text from `{` to `}` that parses is a JSON object.
  return value as Record<string, unknown>
}

function tidy(check: BobAcceptanceCheck, maxTextChars: number): BobAcceptanceCheck {
  return {
    requirement: clip(check.requirement.trim(), maxTextChars),
    result: check.result,
    evidence: clip(check.evidence.trim(), maxTextChars),
    sources: check.sources.map(source => source.trim()).filter(source => source !== '').slice(0, MAX_SOURCES)
      .map(source => clip(source, maxTextChars)),
  }
}

/**
 * Read the checking model's answer.
 * @param text - the answer text.
 * @param maxChecks - most checks kept.
 * @param maxTextChars - most characters kept of the summary and of each text of a check.
 * @returns the checked outcome, or undefined when the answer is not one JSON object of the requested fields.
 */
export function parseAcceptanceAnswer(text: string, maxChecks: number, maxTextChars: number): BobAcceptanceOutcome | undefined {
  const value = jsonOf(text)
  if (value === undefined) return undefined
  const parsed = outcomeSchema.safeParse({ kind: 'checked', ...value })
  if (!parsed.success || parsed.data.kind !== 'checked') return undefined
  return {
    kind: 'checked',
    verdict: parsed.data.verdict,
    summary: clip(parsed.data.summary.trim(), maxTextChars),
    checks: parsed.data.checks.filter(check => check.requirement.trim() !== '').slice(0, maxChecks).map(check => tidy(check, maxTextChars)),
  }
}
