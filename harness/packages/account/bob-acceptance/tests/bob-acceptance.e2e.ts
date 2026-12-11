/** bob-acceptance booted through the Loader on the production headless profile: a turn writes a file and is checked. */
import { readFile, readdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { LOADER_SMOKE_TEST_TIMEOUT_MS, runLoaderSmoke } from '@deepseek-ai/dsh-loader-smoke'
import type {} from '../src/index.ts'
import { REPORT, VERDICT } from './fixtures/mock-llm.ts'

const driver = fileURLToPath(new URL('./fixtures/driver.ts', import.meta.url))
const configPath = fileURLToPath(new URL('./fixtures/bob-acceptance.patch.yml', import.meta.url))
const repoTsconfig = fileURLToPath(new URL('../../../../tsconfig.json', import.meta.url))

async function filesUnder(dir: string, suffix: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  const paths = await Promise.all(entries.map(async (entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return filesUnder(path, suffix)
    return entry.isFile() && entry.name.endsWith(suffix) ? [path] : []
  }))
  return paths.flat()
}

describe('bob-acceptance through the production headless profile', () => {
  it('checks the file a turn wrote against the request and logs the request and the verdict', async () => {
    let events: SessionEvent[] = []
    let cwd = ''
    const { stderr } = await runLoaderSmoke({
      label: 'bob-acceptance headless smoke',
      tempDirPrefix: 'bob-acceptance-e2e-',
      binScript: driver,
      libBinScript: driver,
      configPath,
      tsconfigPath: repoTsconfig,
      inspect: async (dir) => {
        cwd = await realpath(dir)
        const logs = await filesUnder(join(dir, '.sessions'), '.jsonl')
        expect(logs).toHaveLength(1)
        const lines = (await readFile(logs[0] as string, 'utf8')).trimEnd().split('\n')
        events = lines.slice(1).map(line => JSON.parse(line) as SessionEvent)
      },
    })
    expect(stderr).not.toContain('UNHANDLED')
    expect(events.filter(event => event.type === 'turn/end')).toHaveLength(1)

    const requests = events.filter((event): event is SessionEvent<'bob-acceptance/request'> => event.type === 'bob-acceptance/request')
    expect(requests).toHaveLength(1)
    const request = requests[0]!.data
    expect(request).toMatchObject({ turn: 1, route: { provider: 'bob-acceptance-mock', model: 'bob-acceptance-mock' } })
    expect(request.files.map(path => path.replaceAll('\\', '/'))).toEqual([join(cwd, REPORT.file_path).replaceAll('\\', '/')])
    // The check sees the request, the closing report and the numbered lines of the written file.
    const shown = JSON.stringify(request.messages)
    expect(shown).toContain('a table of the tasks and a closing summary')
    expect(shown).toContain('Wrote report.md with the task table.')
    expect(shown).toContain('3| | Task | Status |')
    expect(request.system).toContain('Answer with one JSON object and nothing else')

    const results = events.filter((event): event is SessionEvent<'bob-acceptance/result'> => event.type === 'bob-acceptance/result')
    expect(results.map(event => event.data)).toEqual([{ turn: 1, outcome: { kind: 'checked', ...VERDICT } }])
    // The check is not part of the conversation.
    expect(events.some(event => event.type === 'user/message' && event.data.source.kind === 'bob-acceptance')).toBe(false)
  }, LOADER_SMOKE_TEST_TIMEOUT_MS)
})
