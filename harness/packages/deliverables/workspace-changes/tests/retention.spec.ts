/** Store directories leave by age first, then oldest first until the rest fit, and live ones always stay. */
import { mkdir, readdir, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { RECORDS_FILE } from '../src/records.ts'
import { pruneStore } from '../src/retention.ts'
import { scratchDir } from './support.ts'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup()
  cleanups.length = 0
})

const DAY = 24 * 60 * 60 * 1000

async function store(root: string, name: string, recordedDaysAgo: number, bytes: number, records = true): Promise<void> {
  const directory = join(root, name)
  await mkdir(join(directory, 'captures'), { recursive: true })
  await writeFile(join(directory, 'captures', 'copy'), 'x'.repeat(bytes))
  const when = new Date(Date.now() - recordedDaysAgo * DAY)
  if (records) {
    await writeFile(join(directory, RECORDS_FILE), '{}')
    await utimes(join(directory, RECORDS_FILE), when, when)
  }
  await utimes(directory, when, when)
}

it('removes directories past the age limit, then the oldest until the rest fit, keeping live ones', async () => {
  const root = await scratchDir('dsh-workspace-retention-', cleanups)
  await store(root, 'expired', 10, 10)
  await store(root, 'live-expired', 10, 10)
  await store(root, 'older', 3, 100)
  await store(root, 'live-oldest', 4, 100)
  await store(root, 'newer', 1, 100, false)
  await writeFile(join(root, 'stray-file'), '')
  const removed = await pruneStore(root, { maxAgeMs: 7 * DAY, maxBytes: 250, keep: new Set(['live-expired', 'live-oldest']), now: Date.now() })
  expect(removed).toEqual(['expired', 'older'])
  expect((await readdir(root)).sort()).toEqual(['live-expired', 'live-oldest', 'newer', 'stray-file'])
  // Everything that is left fits, or is live.
  expect(await pruneStore(root, { maxAgeMs: 7 * DAY, maxBytes: 1, keep: new Set(['live-expired', 'live-oldest']), now: Date.now() })).toEqual(['newer'])
})

it('has nothing to prune without a root and fails on an unreadable one', async () => {
  const root = await scratchDir('dsh-workspace-retention-', cleanups)
  const limits = { maxAgeMs: DAY, maxBytes: 1, keep: new Set<string>(), now: Date.now() }
  expect(await pruneStore(join(root, 'missing'), limits)).toEqual([])
  await writeFile(join(root, 'file'), '')
  await expect(pruneStore(join(root, 'file'), limits)).rejects.toThrow()
  await mkdir(join(root, 'store', 'session', RECORDS_FILE, 'inner'), { recursive: true })
  await writeFile(join(root, 'store', 'session', 'loop'), '')
  // A records path that is a directory is still dated by its own modification time.
  expect(await pruneStore(join(root, 'store'), { ...limits, maxAgeMs: 7 * DAY, maxBytes: 1_000_000 })).toEqual([])
})
