/**
 * bob-douyin booted through the Loader on the production headless profile, as the skill library installs it, with
 * Douyin's detail endpoint and media host answered by the test driver: the model analyzes a shared link with
 * `douyin_analyze`, and the work ends in the library on disk with its video and analysis.
 */
import { existsSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { LOADER_SMOKE_TEST_TIMEOUT_MS, runLoaderSmoke } from '@deepseek-ai/dsh-loader-smoke'
import { SHARE_TEXT, SHARED, SHARED_VIDEO_BYTES } from './fixtures/mock-llm.ts'
import { ANSWER, videoUrl } from './fixtures/works.ts'

const driver = fileURLToPath(new URL('./fixtures/driver.ts', import.meta.url))
const configPath = fileURLToPath(new URL('./fixtures/bob-douyin.patch.yml', import.meta.url))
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

interface Library {
  readonly work: Record<string, unknown> | undefined
  readonly analyses: number
  readonly videoBytes: number | undefined
}

function readLibrary(root: string): Library {
  const db = new DatabaseSync(join(root, 'douyin.sqlite'), { readOnly: true })
  try {
    const work = db.prepare('SELECT aweme_id, source, status, share_text, video_path, video_bytes, transcript FROM works WHERE aweme_id = ?').get(SHARED)
    const count = db.prepare('SELECT COUNT(*) AS n FROM analyses WHERE aweme_id = ?').get(SHARED)
    return { work, analyses: Number(count?.n), videoBytes: typeof work?.video_bytes === 'number' ? work.video_bytes : undefined }
  } finally {
    db.close()
  }
}

describe('bob-douyin through the production headless profile', () => {
  it('analyzes a shared link for the model and keeps the work in the library', async () => {
    let events: SessionEvent[] = []
    let library: Library | undefined
    let requests: string[] = []
    let videoSize: number | undefined
    const { stderr } = await runLoaderSmoke({
      label: 'bob-douyin headless smoke',
      tempDirPrefix: 'bob-douyin-e2e-',
      binScript: driver,
      libBinScript: driver,
      configPath,
      tsconfigPath: repoTsconfig,
      inspect: async (cwd) => {
        const logs = await filesUnder(join(cwd, '.sessions'), '.jsonl')
        expect(logs).toHaveLength(1)
        const lines = (await readFile(logs[0] as string, 'utf8')).trimEnd().split('\n')
        events = lines.slice(1).map(line => JSON.parse(line) as SessionEvent)
        library = readLibrary(join(cwd, '.douyin'))
        requests = JSON.parse(await readFile(join(cwd, 'douyin-requests.json'), 'utf8')) as string[]
        const video = join(cwd, '.douyin', 'media', SHARED, 'video.mp4')
        videoSize = existsSync(video) ? (await stat(video)).size : undefined
      },
    })
    expect(stderr).not.toContain('UNHANDLED')
    expect(events.filter(event => event.type === 'turn/end')).toHaveLength(1)

    const results = JSON.stringify(events.filter(event => event.type === 'tool/result'))
    expect(results).toContain(`id: ${SHARED}`)
    expect(results).toContain('status: done')
    expect(results).toContain(ANSWER.summary)
    expect(results).toContain(ANSWER.hook.text)

    expect(library?.work).toMatchObject({ aweme_id: SHARED, source: 'link', status: 'done', share_text: SHARE_TEXT, transcript: '' })
    expect(library?.analyses).toBe(1)
    expect(library?.videoBytes).toBe(SHARED_VIDEO_BYTES)
    expect(videoSize).toBe(SHARED_VIDEO_BYTES)
    expect(requests).toEqual(['api.amemv.com/aweme/v1/aweme/detail/', videoUrl(SHARED)])
  }, LOADER_SMOKE_TEST_TIMEOUT_MS)
})
