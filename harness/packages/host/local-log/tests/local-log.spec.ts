/** Host log records reach the detailed and the key-event daily files, which are deleted after the retention. */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as localLog from '../src/index.ts'
import { LocalLog, localTimestamp } from '../src/file.ts'
import { keyEventLogger } from '../src/key-event.ts'

let directory: string
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'dsh-local-log-')) })
afterEach(() => { rmSync(directory, { recursive: true, force: true }) })

const lines = (path: string): string[] => readFileSync(path, 'utf8').trimEnd().split('\n')
const open = (overrides: Partial<ConstructorParameters<typeof LocalLog>[0]> = {}): LocalLog =>
  new LocalLog({ directory, retentionDays: 14, maxBytes: 1024 * 1024, ...overrides })

describe('local log files', () => {
  it('appends timestamped lines readable by the owner only and indents further lines of one record', () => {
    const log = open({ directory: join(directory, 'nested') })
    const time = new Date(2026, 11, 5, 9, 8, 7, 6)
    log.write(time, 'info', 'account', 'signed in', ['detail'])
    log.write(time, 'warn', 'account', 'first line\nsecond line', ['detail'])
    const path = join(directory, 'nested', 'detail-2026-12-05.log')
    expect(log.path('detail', time)).toBe(path)
    expect(lines(path)).toEqual([
      `${localTimestamp(time)} INFO  [account] signed in`,
      `${localTimestamp(time)} WARN  [account] first line`,
      '    second line',
    ])
    expect(localTimestamp(time)).toMatch(/^2026-12-05T09:08:07\.006[+-]\d{2}:\d{2}$/u)
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600)
  })

  it('writes a record to each category it names, and starts new files the next day', () => {
    const log = open()
    log.write(new Date(2026, 11, 5, 23, 59), 'info', 'a', 'step', ['detail'])
    log.write(new Date(2026, 11, 5, 23, 59), 'info', 'a', 'signed out', ['detail', 'key'])
    log.write(new Date(2026, 11, 6, 0, 0), 'info', 'a', 'signed in', ['detail', 'key'])
    expect(readdirSync(directory).sort()).toEqual([
      'detail-2026-12-05.log', 'detail-2026-12-06.log', 'key-2026-12-05.log', 'key-2026-12-06.log',
    ])
    expect(lines(join(directory, 'detail-2026-12-05.log'))).toHaveLength(2)
    expect(lines(join(directory, 'key-2026-12-05.log')).map(line => line.split('] ')[1])).toEqual(['signed out'])
  })

  it('keeps fourteen days of both categories, today included, across a month boundary', () => {
    for (const name of ['detail-2026-12-19.log', 'key-2026-12-19.log', 'detail-2026-12-20.log', 'key-2026-12-20.log', 'notes.txt', 'detail-2026-12-01.log.bak']) {
      writeFileSync(join(directory, name), 'earlier\n')
    }
    open().write(new Date(2027, 0, 2, 8), 'info', 'a', 'start', ['detail'])
    expect(readdirSync(directory).sort()).toEqual([
      'detail-2026-12-01.log.bak', 'detail-2026-12-20.log', 'detail-2027-01-02.log', 'key-2026-12-20.log', 'notes.txt',
    ])
  })

  it('deletes expired files when the day changes in a running process', () => {
    const log = open({ retentionDays: 2 })
    for (const day of [5, 6, 7]) log.write(new Date(2026, 11, day, 12), 'info', 'a', 'line', ['key'])
    expect(readdirSync(directory).sort()).toEqual(['key-2026-12-06.log', 'key-2026-12-07.log'])
  })

  it('deletes the undated files of earlier versions once their last line leaves the retention', () => {
    for (const name of ['host.log', 'host.log.1', 'desktop.log']) writeFileSync(join(directory, name), 'earlier\n')
    utimesSync(join(directory, 'host.log.1'), new Date(2026, 11, 1), new Date(2026, 11, 1))
    utimesSync(join(directory, 'host.log'), new Date(2026, 11, 10), new Date(2026, 11, 10))
    utimesSync(join(directory, 'desktop.log'), new Date(2026, 11, 12), new Date(2026, 11, 12))
    open().write(new Date(2026, 11, 25, 12), 'info', 'a', 'start', ['detail'])
    expect(readdirSync(directory).sort()).toEqual(['desktop.log', 'detail-2026-12-25.log'])
  })

  it('stops a full file with a last line, counting what another process wrote, and leaves the other category open', () => {
    const time = new Date(2026, 11, 5, 9)
    const log = open({ maxBytes: 300 })
    writeFileSync(log.path('detail', time), `${'x'.repeat(280)}\n`)
    log.write(time, 'info', 'a', 'does not fit', ['detail', 'key'])
    log.write(time, 'info', 'a', 'later', ['detail', 'key'])
    expect(lines(log.path('detail', time)).slice(1)).toEqual([expect.stringContaining('this file reached its size limit')])
    expect(lines(log.path('key', time))).toHaveLength(2)
  })

  it('stops recording after a failed write instead of throwing', () => {
    const blocker = join(directory, 'file')
    writeFileSync(blocker, '')
    const report = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const log = open({ directory: join(blocker, 'logs') })
    expect(() => { log.write(new Date(), 'info', 'a', 'one', ['detail']) }).not.toThrow()
    log.write(new Date(), 'info', 'a', 'two', ['detail'])
    expect(report).toHaveBeenCalledOnce()
    report.mockRestore()
  })
})

describe('local-log plugin', () => {
  const today = (category: 'detail' | 'key'): string => open().path(category, new Date())
  const mount = async (level: localLog.LocalLogLevel) => {
    const ctx = new Context()
    const fiber = ctx.plugin(localLog, { directory, retentionDays: 14, maxBytes: 1024 * 1024, level })
    await fiber
    return { ctx, fiber }
  }

  it('records messages at or above the configured level in the detailed log and stops when disposed', async () => {
    const { ctx, fiber } = await mount('info')
    const log = ctx.logger('bob-account')
    log.info('sign-in: puzzle issued (%dx%d)', 300, 220)
    log.warn('sign-in: refused %o', { code: 'rejected' })
    log.debug('GET /api/status -> HTTP 200')
    const recorded = lines(today('detail'))
    expect(recorded.some(line => line.endsWith('INFO  [bob-account] sign-in: puzzle issued (300x220)'))).toBe(true)
    expect(recorded.some(line => line.includes("WARN  [bob-account] sign-in: refused { code: 'rejected' }"))).toBe(true)
    expect(recorded.some(line => line.includes('GET /api/status'))).toBe(false)
    expect(existsSync(today('key'))).toBe(false)
    await fiber.dispose()
    log.info('after disposal')
    expect(readFileSync(today('detail'), 'utf8')).not.toContain('after disposal')
  })

  it('repeats key events and errors in the key-event log', async () => {
    const { ctx } = await mount('info')
    keyEventLogger(ctx, 'bob-account').info('signed in: user #%d', 7)
    ctx.logger('bob-account').info('model access: ready')
    ctx.logger('other').error('failed')
    expect(lines(today('key')).map(line => line.slice(line.indexOf(' ') + 1))).toEqual([
      'INFO  [bob-account] signed in: user #7', 'ERROR [other] failed',
    ])
    expect(readFileSync(today('detail'), 'utf8')).toContain('INFO  [bob-account] signed in: user #7')
  })

  it('records key events when the detailed log keeps errors only', async () => {
    const { ctx } = await mount('error')
    keyEventLogger(ctx, 'bob-account').info('signed out')
    ctx.logger('bob-account').warn('model access: needs attention')
    expect(lines(today('key'))).toHaveLength(1)
    expect(existsSync(today('detail'))).toBe(false)
  })
})
