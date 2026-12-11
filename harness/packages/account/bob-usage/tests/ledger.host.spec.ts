/** Task request files: recording, matching, reading back, damaged files, and removal of old files. */
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { TaskLedger } from '../src/ledger.ts'
import type { LedgerRecord } from '../src/ledger.ts'

let base: string
let directory: string
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'bob-usage-ledger-')))
  directory = join(base, 'tasks')
})
afterEach(async () => { await rm(base, { recursive: true, force: true }) })

const record = (requestId: string, quota?: number): LedgerRecord => ({
  requestId, at: 1_000, sessionId: brandString<SessionId>('task-1'), provider: 'bob', model: 'deepseek-v4',
  input: 10, output: 5, cacheRead: 2, cacheWrite: 1, ...quota === undefined ? {} : { quota },
})

describe('task ledger', () => {
  it('records requests once each, keeps them across instances, and reports changes', async () => {
    const warn = vi.fn()
    const ledger = new TaskLedger(directory, warn)
    expect(await ledger.records('task-1')).toEqual([])
    const changed = vi.fn()
    const unsubscribe = ledger.onChange(changed)
    await Promise.all([ledger.append('task-1', record('a')), ledger.append('task-1', record('b')), ledger.append('task-1', record('a'))])
    expect((await ledger.records('task-1')).map(item => item.requestId)).toEqual(['a', 'b'])
    expect(changed).toHaveBeenCalledTimes(2)
    unsubscribe()
    await ledger.append('task-1', record('c'))
    expect(changed).toHaveBeenCalledTimes(2)
    expect(await new TaskLedger(directory, warn).records('task-1')).toEqual([record('a'), record('b'), record('c')])
    expect(warn).not.toHaveBeenCalled()
  })

  it('sets billed quotas and writes only when one changed', async () => {
    const ledger = new TaskLedger(directory, vi.fn())
    await ledger.append('task-1', record('a'))
    await ledger.append('task-1', record('b'))
    await ledger.match('task-1', new Map([['a', 40]]))
    const changed = vi.fn()
    ledger.onChange(changed)
    await ledger.match('task-1', new Map([['a', 40], ['z', 1]]))
    expect(changed).not.toHaveBeenCalled()
    expect(await new TaskLedger(directory, vi.fn()).records('task-1')).toEqual([record('a', 40), record('b')])
  })

  it('stores a task id that is not a plain name under a digest', async () => {
    const ledger = new TaskLedger(directory, vi.fn())
    await ledger.append('../escape', record('a'))
    await ledger.append('.hidden', record('b'))
    const names = await readdir(directory)
    expect(names).toHaveLength(2)
    for (const name of names) expect(name).toMatch(/^[0-9a-f]{32}\.json$/u)
    expect(await new TaskLedger(directory, vi.fn()).records('../escape')).toEqual([record('a')])
  })

  it('ignores damaged and unreadable files and says so', async () => {
    await mkdir(directory)
    await writeFile(join(directory, 'broken.json'), '{')
    await writeFile(join(directory, 'wrong.json'), JSON.stringify({ version: 2, records: [] }))
    await mkdir(join(directory, 'folder.json'))
    const warn = vi.fn()
    const ledger = new TaskLedger(directory, warn)
    expect(await ledger.records('broken')).toEqual([])
    expect(await ledger.records('wrong')).toEqual([])
    expect(await ledger.records('folder')).toEqual([])
    expect(warn.mock.calls.map(call => String(call[0]))).toEqual([
      'bob-usage: the requests file of task broken is not valid and was ignored',
      'bob-usage: the requests file of task wrong is not valid and was ignored',
      'bob-usage: the requests of task folder could not be read',
    ])
  })

  it('keeps a request in memory and says so when its file cannot be written', async () => {
    await writeFile(join(base, 'blocked'), '')
    const warn = vi.fn()
    const ledger = new TaskLedger(join(base, 'blocked', 'tasks'), warn)
    await ledger.append('task-1', record('a'))
    expect(await ledger.records('task-1')).toEqual([record('a')])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('bob-usage: the requests of task task-1 were not saved: Error:'))
  })

  it('reports a failing change listener to the writer and keeps recording', async () => {
    const ledger = new TaskLedger(directory, vi.fn())
    const stop = ledger.onChange(() => { throw new Error('listener failure') })
    await expect(ledger.append('task-1', record('a'))).rejects.toThrow('listener failure')
    stop()
    await ledger.append('task-1', record('b'))
    expect(JSON.parse(await readFile(join(directory, 'task-1.json'), 'utf8'))).toMatchObject({ version: 1, records: [{ requestId: 'a' }, { requestId: 'b' }] })
  })

  it('removes task files not written for longer than the retention', async () => {
    const ledger = new TaskLedger(directory, vi.fn())
    expect(await ledger.prune(1_000)).toBe(0)
    await ledger.append('old', record('a'))
    await ledger.append('new', record('b'))
    await writeFile(join(directory, 'notes.txt'), '')
    await symlink(join(base, 'missing'), join(directory, 'dangling.json'))
    const now = Date.now()
    await utimes(join(directory, 'old.json'), new Date(now - 10_000), new Date(now - 10_000))
    expect(await ledger.prune(5_000, now)).toBe(1)
    expect((await readdir(directory)).sort()).toEqual(['dangling.json', 'new.json', 'notes.txt'])
    expect(await ledger.prune(5_000)).toBe(0)
  })
})
