/** Host log records reach a local file, and stop reaching it when the plugin is disposed. */
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as localLog from '../src/index.ts'
import { LocalLogFile, localTimestamp } from '../src/file.ts'

let directory: string
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'dsh-local-log-')) })
afterEach(() => { rmSync(directory, { recursive: true, force: true }) })

const lines = (path: string): string[] => readFileSync(path, 'utf8').trimEnd().split('\n')

describe('local log file', () => {
  it('appends timestamped lines readable by the owner only and indents further lines of one record', () => {
    const path = join(directory, 'nested', 'app.log')
    const file = new LocalLogFile(path, 1024 * 1024)
    const time = new Date(2026, 11, 5, 9, 8, 7, 6)
    file.write(time, 'info', 'account', 'signed in')
    file.write(time, 'warn', 'account', 'first line\nsecond line')
    expect(lines(path)).toEqual([
      `${localTimestamp(time)} INFO  [account] signed in`,
      `${localTimestamp(time)} WARN  [account] first line`,
      '    second line',
    ])
    expect(localTimestamp(time)).toMatch(/^2026-12-05T09:08:07\.006[+-]\d{2}:\d{2}$/u)
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600)
  })

  it('keeps one predecessor when the size limit is reached, counting what an earlier run wrote', () => {
    const path = join(directory, 'app.log')
    writeFileSync(path, `${'x'.repeat(90)}\n`)
    const file = new LocalLogFile(path, 200)
    const time = new Date()
    file.write(time, 'info', 'a', 'fits beside the earlier content')
    file.write(time, 'info', 'a', `does not fit ${'y'.repeat(80)}`)
    expect(readFileSync(`${path}.1`, 'utf8')).toContain('fits beside the earlier content')
    expect(lines(path)).toHaveLength(1)
    expect(lines(path)[0]).toContain('does not fit')
  })

  it('stops recording after a failed write instead of throwing', () => {
    const blocker = join(directory, 'file')
    writeFileSync(blocker, '')
    const report = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const file = new LocalLogFile(join(blocker, 'app.log'), 1024)
    expect(() => { file.write(new Date(), 'info', 'a', 'one') }).not.toThrow()
    file.write(new Date(), 'info', 'a', 'two')
    expect(report).toHaveBeenCalledOnce()
    report.mockRestore()
  })
})

describe('local-log plugin', () => {
  it('records messages at or above the configured level and stops when disposed', async () => {
    const ctx = new Context()
    const fiber = ctx.plugin(localLog, { directory, maxBytes: 1024 * 1024, level: 'info' })
    await fiber
    const log = ctx.logger('bob-account')
    log.info('sign-in: puzzle issued (%dx%d)', 300, 220)
    log.warn('sign-in: refused %o', { code: 'rejected' })
    log.debug('GET /api/status -> HTTP 200')
    const path = join(directory, localLog.HOST_LOG_FILE)
    const recorded = lines(path)
    expect(recorded.some(line => line.endsWith('INFO  [bob-account] sign-in: puzzle issued (300x220)'))).toBe(true)
    expect(recorded.some(line => line.includes("WARN  [bob-account] sign-in: refused { code: 'rejected' }"))).toBe(true)
    expect(recorded.some(line => line.includes('GET /api/status'))).toBe(false)
    await fiber.dispose()
    log.info('after disposal')
    expect(readFileSync(path, 'utf8')).not.toContain('after disposal')
  })
})
