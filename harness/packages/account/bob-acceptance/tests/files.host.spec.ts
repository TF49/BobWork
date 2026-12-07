/** Reading delivered files within the per-file and total byte limits. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readDelivered } from '../src/files.ts'

const refused = vi.hoisted(() => new Set<string>())
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>()
  return {
    ...actual,
    open: (path: string, flags: string) => refused.has(path)
      ? Promise.reject(Object.assign(new Error('EACCES'), { code: 'EACCES' }))
      : actual.open(path, flags),
  }
})

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'bob-acceptance-files-'))
  refused.clear()
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const limits = { maxFileBytes: 64, maxTotalBytes: 1_000 }
const live = new AbortController().signal

it('numbers the lines of a text file', async () => {
  const path = join(dir, 'a.md')
  await writeFile(path, '# 标题\r\nline two\n')
  expect(await readDelivered([path], limits, live)).toEqual([{ path, text: '1| # 标题\n2| line two', lines: 2, truncated: false }])
})

it('drops the partial last line of a cut file, but keeps a single long line', async () => {
  const lines = join(dir, 'lines.txt')
  const long = join(dir, 'long.txt')
  await writeFile(lines, 'first line\nsecond line that runs past the limit of the read')
  await writeFile(long, 'x'.repeat(100))
  expect(await readDelivered([lines, long], { maxFileBytes: 20, maxTotalBytes: 1_000 }, live)).toEqual([
    { path: lines, text: '1| first line', lines: 1, truncated: true },
    { path: long, text: `1| ${'x'.repeat(20)}`, lines: 1, truncated: true },
  ])
})

it('lists binary, missing, directory and unreadable paths without content', async () => {
  const binary = join(dir, 'b.bin')
  const folder = join(dir, 'folder')
  const locked = join(dir, 'locked.md')
  await writeFile(binary, Buffer.from([1, 0, 2]))
  await mkdir(folder)
  await writeFile(locked, 'secret')
  refused.add(locked)
  expect(await readDelivered([binary, join(dir, 'gone.md'), folder, locked], limits, live)).toEqual([
    { path: binary, omitted: 'binary' },
    { path: join(dir, 'gone.md'), omitted: 'missing' },
    { path: folder, omitted: 'directory' },
    { path: locked, omitted: 'unreadable' },
  ])
})

it('reads later files only up to the bytes left, then lists the rest without content', async () => {
  const first = join(dir, 'first.txt')
  const second = join(dir, 'second.txt')
  const third = join(dir, 'third.txt')
  await writeFile(first, 'a'.repeat(30))
  await writeFile(second, 'b'.repeat(30))
  await writeFile(third, 'c')
  expect(await readDelivered([first, second, third], { maxFileBytes: 64, maxTotalBytes: 40 }, live)).toEqual([
    { path: first, text: `1| ${'a'.repeat(30)}`, lines: 1, truncated: false },
    { path: second, text: `1| ${'b'.repeat(10)}`, lines: 1, truncated: true },
    { path: third, omitted: 'budget' },
  ])
})

it('stops when its signal aborts', async () => {
  const abort = new AbortController()
  abort.abort(new Error('stop'))
  await expect(readDelivered([join(dir, 'a.md')], limits, abort.signal)).rejects.toThrow('stop')
})
