/** The skills directory when the file system fails: errors other than a missing path reach the caller, and a failed
 * replacement puts the installed copy back. */
import type * as FsPromises from 'node:fs/promises'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SkillStore } from '../src/index.ts'
import { filesOf, skillText, temporaryDir, writeTree } from './fixtures/skill-fixtures.ts'

const injected = vi.hoisted(() => ({
  fail: undefined as ((operation: string, path: string) => boolean | 'value') | undefined,
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof FsPromises>()
  const denied = (operation: string, path: string) => Object.assign(new Error(`EACCES: ${operation} ${path}`), { code: 'EACCES' })
  return {
    ...real,
    lstat: async (path: string) => {
      const failure = injected.fail?.('lstat', path)
      // A thrown value that is no Error, carrying a code, stands in for a failing file system binding.
      if (failure === 'value') throw Object.assign(Object.create(null) as object, { code: 'ENOENT' })
      if (failure === true) throw denied('lstat', path)
      return await real.lstat(path)
    },
    readFile: async (path: string, options?: BufferEncoding) => {
      if (injected.fail?.('readFile', path) === true) throw denied('readFile', path)
      return await real.readFile(path, options)
    },
    readdir: async (path: string, options?: { withFileTypes: true }) => {
      if (injected.fail?.('readdir', path) === true) throw denied('readdir', path)
      return options === undefined ? await real.readdir(path) : await real.readdir(path, options)
    },
    rename: async (from: string, to: string) => {
      if (injected.fail?.('rename', from) === true) throw denied('rename', from)
      await real.rename(from, to)
    },
  }
})

afterEach(() => { injected.fail = undefined })

const LIMITS = { maxEntries: 10, maxUnpackedBytes: 10_000 }

async function setup() {
  const base = await temporaryDir('bob-skills-errors-')
  const skills = join(base, 'skills')
  const data = join(base, 'data')
  return { skills, data, store: new SkillStore(skills, data, LIMITS) }
}

describe('file system failures', () => {
  it('passes on a failed look at an entry or its marker', async () => {
    const { skills, store } = await setup()
    await writeTree(skills, { 'a/SKILL.md': 'x' })
    injected.fail = (operation, path) => operation === 'lstat' && path === join(skills, 'a')
    await expect(store.inspect('a')).rejects.toMatchObject({ code: 'EACCES' })
    injected.fail = (operation, path) => operation === 'readFile' && path.endsWith('.bobwork-skill.json')
    await expect(store.inspect('a')).rejects.toMatchObject({ code: 'EACCES' })
    injected.fail = (operation, path) => operation === 'lstat' && path === join(skills, 'a') ? 'value' : false
    await expect(store.inspect('a')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('puts the installed copy back when the new one cannot take its place', async () => {
    const { skills, store } = await setup()
    await store.install('a', '1.0.0', filesOf({ 'SKILL.md': skillText('a', 'one') }), false)
    injected.fail = (operation, path) => operation === 'rename' && !path.endsWith('-old') && !path.startsWith(skills)
    await expect(store.install('a', '1.1.0', filesOf({ 'SKILL.md': skillText('a', 'two') }), true)).rejects.toMatchObject({ code: 'EACCES' })
    injected.fail = undefined
    expect(await readFile(join(skills, 'a', 'SKILL.md'), 'utf8')).toContain('one')
    expect(await store.inspect('a')).toMatchObject({ kind: 'owned', untouched: true, marker: { version: '1.0.0' } })
  })

  it('passes on a backup path it cannot check', async () => {
    const { skills, data, store } = await setup()
    await writeTree(skills, { 'a/SKILL.md': 'x' })
    injected.fail = (operation, path) => operation === 'lstat' && path.startsWith(join(data, 'backups', 'a-'))
    await expect(store.remove('a', new Date())).rejects.toMatchObject({ code: 'EACCES' })
  })

  it('passes on a skills directory or SKILL.md it cannot read', async () => {
    const { skills, store } = await setup()
    await writeTree(skills, { 'mine/SKILL.md': skillText('mine') })
    injected.fail = (operation, path) => operation === 'readdir' && path === skills
    await expect(store.userSkills()).rejects.toMatchObject({ code: 'EACCES' })
    injected.fail = (operation, path) => operation === 'readFile' && path === join(skills, 'mine', 'SKILL.md')
    await expect(store.userSkill('mine')).rejects.toMatchObject({ code: 'EACCES' })
  })
})
