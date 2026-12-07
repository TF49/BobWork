import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { claimBobWorkHome, importLegacyHome, LEGACY_IMPORT_MARKER } from '../src/bob-work-home.ts'

describe('claimBobWorkHome', () => {
  it('points DSH_HOME at ~/.bob-work/harness when the launcher left it unset or empty', () => {
    for (const env of [{}, { DSH_HOME: '' }] as NodeJS.ProcessEnv[]) {
      expect(claimBobWorkHome(env, '/home/u')).toBe(join('/home/u', '.bob-work', 'harness'))
      expect(env.DSH_HOME).toBe(join('/home/u', '.bob-work', 'harness'))
    }
  })

  it('keeps a DSH_HOME the launcher chose', () => {
    const env: NodeJS.ProcessEnv = { DSH_HOME: '/custom' }
    expect(claimBobWorkHome(env, '/home/u')).toBeUndefined()
    expect(env.DSH_HOME).toBe('/custom')
  })
})

describe('importLegacyHome', () => {
  let osHome: string
  let home: string
  const write = (path: string, text: string): void => {
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, text)
  }
  beforeEach(() => {
    osHome = mkdtempSync(join(tmpdir(), 'bob-work-home-'))
    home = join(osHome, '.bob-work', 'harness')
  })
  afterEach(() => { rmSync(osHome, { recursive: true, force: true }) })

  it('copies conversations, settings, skills and memory once, leaving credentials and the legacy home behind', async () => {
    const legacy = join(osHome, '.dsh')
    write(join(legacy, 'sessions', 'ws', 's1.jsonl'), 'session')
    write(join(legacy, 'storages', 'workspace.json'), '{}')
    write(join(legacy, 'profiles', 'desktop', 'settings.yaml'), 'theme: dark\n')
    write(join(legacy, 'skills', 'demo', 'SKILL.md'), 'skill')
    write(join(legacy, 'data', 'bob-memory', 'ws', 'MEMORY.md'), 'memory')
    write(join(legacy, '.credentials.yaml'), 'secret')
    write(join(legacy, 'state', 'local-log', 'host.log'), 'log')

    const result = await importLegacyHome(osHome, home)

    expect(result).toEqual({ status: 'imported', copied: ['sessions', 'storages/workspace.json', 'profiles/desktop/settings.yaml', 'skills', 'data/bob-memory'] })
    expect(readFileSync(join(home, 'sessions', 'ws', 's1.jsonl'), 'utf8')).toBe('session')
    expect(readFileSync(join(home, 'skills', 'demo', 'SKILL.md'), 'utf8')).toBe('skill')
    expect(readFileSync(join(home, 'data', 'bob-memory', 'ws', 'MEMORY.md'), 'utf8')).toBe('memory')
    expect(existsSync(join(home, '.credentials.yaml'))).toBe(false)
    expect(existsSync(join(home, 'state'))).toBe(false)
    expect(readFileSync(join(legacy, '.credentials.yaml'), 'utf8')).toBe('secret')
    expect(JSON.parse(readFileSync(join(home, LEGACY_IMPORT_MARKER), 'utf8'))).toMatchObject({ status: 'imported' })

    write(join(legacy, 'skills', 'later', 'SKILL.md'), 'later')
    expect(await importLegacyHome(osHome, home)).toEqual({ status: 'done', copied: [] })
    expect(existsSync(join(home, 'skills', 'later'))).toBe(false)
  })

  it('keeps files that already exist in the Bob Work home', async () => {
    write(join(osHome, '.dsh', 'profiles', 'desktop', 'settings.yaml'), 'legacy\n')
    write(join(home, 'profiles', 'desktop', 'settings.yaml'), 'current\n')

    await importLegacyHome(osHome, home)

    expect(readFileSync(join(home, 'profiles', 'desktop', 'settings.yaml'), 'utf8')).toBe('current\n')
  })

  it('marks the import done when there is no legacy home', async () => {
    expect(await importLegacyHome(osHome, home)).toEqual({ status: 'absent', copied: [] })
    expect(existsSync(join(home, LEGACY_IMPORT_MARKER))).toBe(true)
  })

  it('writes no marker when a legacy entry cannot be read, so the next launch retries', async () => {
    write(join(osHome, '.dsh', 'sessions'), 'not a directory but readable')
    mkdirSync(join(home, 'sessions'), { recursive: true })

    await expect(importLegacyHome(osHome, home)).rejects.toThrow()
    expect(existsSync(join(home, LEGACY_IMPORT_MARKER))).toBe(false)
  })
})
