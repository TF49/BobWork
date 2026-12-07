/** Persisted record sets read back only what every reader relies on, and comparisons need git for snapshot sides. */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { diffRecord, RecordSet, RECORDS_FILE, requireGit, type TurnRecord } from '../src/records.ts'
import { scratchDir } from './support.ts'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup()
  cleanups.length = 0
})

const record = (turn: number, files = 0): TurnRecord => ({
  summary: { turn, cwd: '/w', files: Array.from({ length: files }, (_, index) => ({ path: `f${index}`, display: `f${index}`, added: 1, deleted: 0 })), total: files, added: files, deleted: 0 },
  sources: Array.from({ length: files }, () => ({ before: { kind: 'absent' as const }, after: { kind: 'absent' as const } })),
})

it('keeps the entries every reader can use and reads another format version as empty', async () => {
  const directory = await scratchDir('dsh-workspace-records-', cleanups)
  const file = join(directory, RECORDS_FILE)
  await writeFile(file, JSON.stringify({ format: 1, records: [
    { seq: 4, ...record(2, 1) }, null, { seq: 'x', ...record(1) }, { seq: 5, summary: null, sources: [] },
    { seq: 6, summary: { turn: 1, files: [] }, sources: [{}] }, { seq: 7, summary: { turn: 'x', files: [] }, sources: [] },
  ] }))
  const set = await RecordSet.load(file)
  expect(set.get(4)?.summary.turn).toBe(2)
  for (const seq of [5, 6, 7]) expect(set.get(seq)).toBeUndefined()
  await writeFile(file, JSON.stringify({ format: 2, records: [{ seq: 4, ...record(2) }] }))
  expect((await RecordSet.load(file)).get(4)).toBeUndefined()
  await writeFile(file, JSON.stringify([]))
  expect((await RecordSet.load(file)).get(4)).toBeUndefined()
})

it('writes through a rename, serves the latest record of each turn from a turn onwards, and stays in memory without a file', async () => {
  const directory = await scratchDir('dsh-workspace-records-', cleanups)
  const file = join(directory, 'nested', RECORDS_FILE)
  const set = await RecordSet.load(file)
  await set.put(3, record(1))
  await set.put(8, record(2))
  await set.put(5, record(1, 1))
  expect(set.from(1).map(entry => [entry.summary.turn, entry.summary.total])).toEqual([[1, 1], [2, 0]])
  expect(set.from(2).map(entry => entry.summary.turn)).toEqual([2])
  expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ format: 1, records: [{ seq: 3 }, { seq: 8 }, { seq: 5 }] })
  set.clear()
  expect(set.get(3)).toBeUndefined()
  const memory = new RecordSet(undefined)
  await memory.put(1, record(1))
  expect(memory.get(1)?.summary.turn).toBe(1)
  await mkdir(join(directory, 'unreadable', RECORDS_FILE), { recursive: true })
  await expect(RecordSet.load(join(directory, 'unreadable', RECORDS_FILE))).rejects.toThrow()
})

it('refuses to read a snapshot side without git', async () => {
  await expect(requireGit({ git: Promise.resolve(null) })).rejects.toThrow('git is unavailable to read a snapshot')
  const workspace = { root: '/w', gitDir: '/w/.git', scratch: '/s', env: {}, excludes: [] }
  const snapshot = { kind: 'snapshot' as const, workspace, tree: 't', path: 'f0' }
  const entry: TurnRecord = { ...record(1, 1), sources: [{ before: snapshot, after: snapshot }] }
  const env = { git: Promise.resolve(null), maxFileBytes: 10, diffTimeoutMs: 10 }
  await expect(diffRecord(entry, 0, env, new AbortController().signal)).rejects.toThrow('git is unavailable')
  expect(await diffRecord(entry, 1, env, new AbortController().signal)).toBeUndefined()
})
