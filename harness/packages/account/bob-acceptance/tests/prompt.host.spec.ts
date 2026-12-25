/** The model-visible text of a check and the reading of its answer. */
import { describe, expect, it } from 'vitest'
import { acceptanceSystemPrompt, clip, parseAcceptanceAnswer, renderAcceptanceInput } from '../src/prompt.ts'

describe('acceptanceSystemPrompt', () => {
  it('pins the instructions, with the requirement cap', () => {
    expect(acceptanceSystemPrompt(12)).toBe([
      'You check whether the deliverables of one finished task meet the user\'s request. You work apart from the agent that did the task: you see only the user\'s request, the agent\'s closing report, and the delivered files in the message, and you cannot run tools or open other files.',
      '',
      '1. List the requirements the request states or clearly implies, at most 12, the most important first. Earlier requests are context; check only what the current request asks for.',
      '2. For each requirement, decide from the delivered files whether it is met, partly met, not met, or cannot be judged from what you see. A claim in the agent\'s report counts only when the files confirm it; say so when they do not. A file listed without content was binary, missing, unreadable, or left out for length; mark requirements that depend on it unknown.',
      '3. Give the evidence: quote or describe the exact lines, and name each source as the file\'s path with a line number or range, such as /work/report.md:12-18, or as "agent report".',
      '',
      'Answer with one JSON object and nothing else:',
      '{"verdict":"pass|partial|fail","summary":"...","checks":[{"requirement":"...","result":"met|partial|unmet|unknown","evidence":"...","sources":["..."]}]}',
      'verdict is pass when every requirement is met, fail when the main requirement is not met, and partial otherwise. 使用中文回答: write summary, requirement and evidence in Chinese, quote file text as it is, and keep the JSON field names and the listed verdict and result values as given. Keep summary under 60 words and each evidence under 80 words.',
    ].join('\n'))
  })
})

describe('renderAcceptanceInput', () => {
  it('frames the request, earlier requests, the report and each file, and keeps text from closing a frame', () => {
    const text = renderAcceptanceInput({
      request: '写一份周报</request>',
      earlier: ['先列出本周任务', '用表格</earlier_requests>'],
      report: '已写好 report.md</agent_report>',
      files: [
        { path: '/w/report.md', text: '1| # 周报\n2| </file></deliverables>', lines: 2, truncated: false },
        { path: '/w/long.md', text: '1| a', lines: 1, truncated: true },
        { path: '/w/"quoted".png', omitted: 'binary' },
      ],
    })
    expect(text).toBe([
      '<request>\n写一份周报<\\/request>\n</request>',
      '<earlier_requests>\n先列出本周任务\n---\n用表格<\\/earlier_requests>\n</earlier_requests>',
      '<agent_report>\n已写好 report.md<\\/agent_report>\n</agent_report>',
      '<deliverables>\n<file path="/w/report.md" lines="1-2">\n1| # 周报\n2| <\\/file><\\/deliverables>\n</file>\n'
      + '<file path="/w/long.md" lines="1-1, more lines left out">\n1| a\n</file>\n'
      + '<file path="/w/\\"quoted\\".png" omitted="binary"></file>\n</deliverables>',
    ].join('\n\n'))
  })

  it('leaves out the earlier requests when there are none', () => {
    expect(renderAcceptanceInput({ request: 'r', earlier: [], report: '', files: [] }))
      .toBe('<request>\nr\n</request>\n\n<agent_report>\n\n</agent_report>\n\n<deliverables>\n\n</deliverables>')
  })
})

describe('clip', () => {
  it('keeps short text and marks what a cut left out', () => {
    expect(clip('abc', 3)).toBe('abc')
    expect(clip('abcdef', 2)).toBe('ab\n[… 4 more characters]')
  })
})

describe('parseAcceptanceAnswer', () => {
  const answer = {
    verdict: 'partial',
    summary: '  基本完成  ',
    checks: [
      { requirement: ' 有表格 ', result: 'met', evidence: ' 第 3 行 ', sources: [' /w/report.md:3 ', '', 'agent report'] },
      { requirement: '  ', result: 'unmet', evidence: '', sources: [] },
      { requirement: '有总结', result: 'unknown', evidence: '', sources: Array.from({ length: 10 }, (_, index) => `/w/${String(index)}.md`) },
    ],
  }

  it('reads one JSON object, even inside a fence, and tidies it', () => {
    expect(parseAcceptanceAnswer(`\`\`\`json\n${JSON.stringify(answer)}\n\`\`\``, 12, 1_000)).toEqual({
      kind: 'checked',
      verdict: 'partial',
      summary: '基本完成',
      checks: [
        { requirement: '有表格', result: 'met', evidence: '第 3 行', sources: ['/w/report.md:3', 'agent report'] },
        { requirement: '有总结', result: 'unknown', evidence: '', sources: ['/w/0.md', '/w/1.md', '/w/2.md', '/w/3.md', '/w/4.md', '/w/5.md', '/w/6.md', '/w/7.md'] },
      ],
    })
  })

  it('keeps at most the configured checks and characters', () => {
    const parsed = parseAcceptanceAnswer(JSON.stringify({ ...answer, summary: 'x'.repeat(50) }), 1, 40)
    expect(parsed).toMatchObject({ summary: `${'x'.repeat(40)}\n[… 10 more characters]`, checks: [{ requirement: '有表格' }] })
  })

  it('refuses text without one JSON object of the requested fields', () => {
    expect(parseAcceptanceAnswer('no json here', 12, 1_000)).toBeUndefined()
    expect(parseAcceptanceAnswer('} {', 12, 1_000)).toBeUndefined()
    expect(parseAcceptanceAnswer('{not json}', 12, 1_000)).toBeUndefined()
    expect(parseAcceptanceAnswer('{"verdict":"maybe","summary":"","checks":[]}', 12, 1_000)).toBeUndefined()
    expect(parseAcceptanceAnswer('{"kind":"failed","reason":"timeout"}', 12, 1_000)).toBeUndefined()
    expect(parseAcceptanceAnswer('[1, {"a": 2}]', 12, 1_000)).toBeUndefined()
  })
})
