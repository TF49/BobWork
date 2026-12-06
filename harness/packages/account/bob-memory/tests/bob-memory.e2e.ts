/** bob-memory booted through the Loader on the production headless profile: tool, index, and background review. */
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { LOADER_SMOKE_TEST_TIMEOUT_MS, runLoaderSmoke } from '@deepseek-ai/dsh-loader-smoke'
import { EXTRACTED, SAVED } from './fixtures/mock-llm.ts'

const driver = fileURLToPath(new URL('./fixtures/driver.ts', import.meta.url))
const configPath = fileURLToPath(new URL('./fixtures/bob-memory.patch.yml', import.meta.url))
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

function textOf(event: SessionEvent<'user/message'>): string {
  return event.data.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
}

describe('bob-memory through the production headless profile', () => {
  it('saves a memory with the tool, reviews each turn, and lists both memories in the next index', async () => {
    let events: SessionEvent[] = []
    let memoryFiles: string[] = []
    const { stderr } = await runLoaderSmoke({
      label: 'bob-memory headless smoke',
      tempDirPrefix: 'bob-memory-e2e-',
      binScript: driver,
      libBinScript: driver,
      configPath,
      tsconfigPath: repoTsconfig,
      inspect: async (cwd) => {
        const logs = await filesUnder(join(cwd, '.sessions'), '.jsonl')
        expect(logs).toHaveLength(1)
        const lines = (await readFile(logs[0] as string, 'utf8')).trimEnd().split('\n')
        events = lines.slice(1).map(line => JSON.parse(line) as SessionEvent)
        const paths = await filesUnder(join(cwd, '.memory'), '.md')
        memoryFiles = await Promise.all(paths.filter(path => path.includes('/memories/') || path.includes('\\memories\\')).map(path => readFile(path, 'utf8')))
      },
    })
    expect(stderr).not.toContain('UNHANDLED')
    expect(events.filter(event => event.type === 'turn/end')).toHaveLength(2)

    const results = events.filter(event => event.type === 'tool/result')
    expect(JSON.stringify(results)).toContain('Saved as mem_')

    const reviews = events.filter(event => event.type === 'bob-memory/review-request')
    expect(reviews).toHaveLength(2)
    const [first, second] = reviews as [SessionEvent<'bob-memory/review-request'>, SessionEvent<'bob-memory/review-request'>]
    expect(first.data.route).toEqual({ provider: 'bob-memory-mock', model: 'bob-memory-mock' })
    // Each review covers only the messages committed since the previous one.
    expect(Math.min(...second.data.messageSeqs)).toBeGreaterThan(Math.max(...first.data.messageSeqs))

    expect(memoryFiles).toHaveLength(2)
    expect(memoryFiles.find(file => file.includes(SAVED.content))).toContain('origin: agent')
    expect(memoryFiles.find(file => file.includes(EXTRACTED.content))).toContain('origin: extracted')

    const indexes = events.filter((event): event is SessionEvent<'user/message'> =>
      event.type === 'user/message' && event.data.source.kind === 'bob-memory')
    expect(indexes).toHaveLength(2)
    expect(textOf(indexes[0] as SessionEvent<'user/message'>)).toContain(SAVED.title)
    expect(textOf(indexes[0] as SessionEvent<'user/message'>)).not.toContain(EXTRACTED.title)
    expect(textOf(indexes[1] as SessionEvent<'user/message'>)).toContain(EXTRACTED.title)
    expect(indexes[1]?.data.source).toMatchObject({ kind: 'bob-memory', form: 'snapshot', sections: [{ name: 'bob-memory' }] })
  }, LOADER_SMOKE_TEST_TIMEOUT_MS)
})
