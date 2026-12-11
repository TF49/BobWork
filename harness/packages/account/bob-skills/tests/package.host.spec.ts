/** Skill packages: path and script checks, front matter, zip reading within limits, directory reading and zipping. */
import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkSkill, frontMatterOf, isScript, listing, pack, safePath, SkillPackageError, unpack } from '../src/package.ts'
import { readSkillDir } from '../src/package.ts'
import { filesOf, skillText, storedZip, temporaryDir, writeTree } from './fixtures/skill-fixtures.ts'

/** File links on Windows need privileges that some test hosts lack. */
const withLinks = it.skipIf(process.platform === 'win32')

const LIMITS = { maxEntries: 5, maxUnpackedBytes: 1_000 }

describe('paths and scripts', () => {
  it('accepts relative paths that stay inside the skill', () => {
    expect(safePath('SKILL.md')).toBe(true)
    expect(safePath('scripts/run.py')).toBe(true)
    for (const path of ['', '/etc/passwd', 'a/../b', './a', 'a//b', 'a\\b', 'C:x', 'a\u0001b', 'a\u007fb', 'x'.repeat(256)]) {
      expect(safePath(path)).toBe(false)
    }
  })

  it('marks files that could run by extension or a #! line', () => {
    const text = (value: string) => new TextEncoder().encode(value)
    expect(isScript('scripts/clean.PY', text('print(1)'))).toBe(true)
    expect(isScript('bin/tool', text('#!/bin/sh\n'))).toBe(true)
    expect(isScript('notes.md', text('# notes'))).toBe(false)
    expect(isScript('.bashrc', text('x'))).toBe(false)
    expect(isScript('bin/run', text('#'))).toBe(false)
  })

  it('lists files by path with their size and whether they could run', () => {
    expect(listing(filesOf({ 'b.sh': 'echo', 'SKILL.md': 'x' }))).toEqual([
      { path: 'SKILL.md', size: 1, script: false },
      { path: 'b.sh', size: 4, script: true },
    ])
  })
})

describe('front matter', () => {
  it('reads the name and description', () => {
    expect(frontMatterOf(`﻿${skillText('weekly-report')}`)).toEqual({ name: 'weekly-report', description: 'weekly-report does one thing' })
    expect(frontMatterOf('---\r\nname: a\r\ndescription: "  b  "\r\n---\r\nbody')).toEqual({ name: 'a', description: 'b' })
  })

  it('names no skill without a valid front matter', () => {
    for (const text of ['# no front matter', '---\nname: a\n', '---\n: [\n---\n', '---\n- a\n---\n', '---\nname: A B\ndescription: x\n---\n',
      '---\nname: a\ndescription: " "\n---\n', '---\nname: a\n---\n', '---\njust text\n---\n']) {
      expect(frontMatterOf(text)).toBeUndefined()
    }
  })
})

describe('checks', () => {
  it('accepts a skill within the limits', () => {
    expect(checkSkill(filesOf({ 'SKILL.md': skillText('a'), 'references/x.md': 'x' }), LIMITS)).toEqual({ name: 'a', description: 'a does one thing' })
  })

  it('names the first problem', () => {
    const fail = (files: Readonly<Record<string, string>>, limits = LIMITS) => {
      try {
        checkSkill(filesOf(files), limits)
      } catch (error) {
        return error instanceof SkillPackageError ? { tooLarge: error.tooLarge, message: error.message } : error
      }
      return undefined
    }
    expect(fail({ a: '', b: '', c: '', d: '', e: '', f: '' })).toEqual({ tooLarge: true, message: 'more than 5 files' })
    expect(fail({ '../x': '' })).toEqual({ tooLarge: false, message: 'unsafe path "../x"' })
    expect(fail({ '.bobwork-skill.json': '{}' })).toEqual({ tooLarge: false, message: 'reserved file .bobwork-skill.json' })
    expect(fail({ '.aihelper-skill.json': '{}' })).toEqual({ tooLarge: false, message: 'reserved file .aihelper-skill.json' })
    expect(fail({ 'SKILL.md': 'x'.repeat(1_001) })).toEqual({ tooLarge: true, message: 'more than 1000 bytes' })
    expect(fail({ 'notes.md': '' })).toEqual({ tooLarge: false, message: 'no SKILL.md at the top level' })
    expect(fail({ 'SKILL.md': '# nothing' })).toEqual({ tooLarge: false, message: 'SKILL.md has no front matter with a valid name and a description' })
  })
})

describe('zips', () => {
  it('reads files and skips directory entries', () => {
    const files = unpack(storedZip([['scripts/', ''], ['SKILL.md', skillText('a')], ['scripts/run.sh', 'echo']]), LIMITS)
    expect([...files.keys()].sort()).toEqual(['SKILL.md', 'scripts/run.sh'])
    expect(new TextDecoder().decode(files.get('scripts/run.sh'))).toBe('echo')
  })

  it('refuses duplicates, too many files, too many bytes, unreadable zips, and files that are no skill', () => {
    const message = (data: Uint8Array) => {
      try {
        unpack(data, LIMITS)
      } catch (error) {
        return error instanceof Error ? error.message : String(error)
      }
      return 'unpacked'
    }
    expect(message(storedZip([['SKILL.md', skillText('a')], ['SKILL.md', skillText('b')]]))).toBe('duplicate path "SKILL.md"')
    expect(message(storedZip([['a', ''], ['b', ''], ['c', ''], ['d', ''], ['e', ''], ['f', '']]))).toBe('more than 5 files')
    expect(message(storedZip([['SKILL.md', 'x'.repeat(1_001)]]))).toBe('more than 1000 bytes')
    expect(message(new Uint8Array([1, 2, 3]))).toMatch(/^not a readable zip \(/)
    expect(message(storedZip([['notes.md', 'x']]))).toBe('no SKILL.md at the top level')
  })

  it('reports a non-Error thrown while reading as text', () => {
    const data = storedZip([['SKILL.md', skillText('a')]])
    // A filter that throws a string stands in for a zip library failing with a non-Error value.
    const limits = { maxEntries: 5, get maxUnpackedBytes(): number { throw 'broken' } }
    expect(() => unpack(data, limits)).toThrow('not a readable zip (broken)')
  })

  it('zips files that read back the same', () => {
    const files = filesOf({ 'SKILL.md': skillText('a'), 'references/x.md': 'x' })
    expect(unpack(pack(files), LIMITS)).toEqual(files)
  })
})

describe('skill directories', () => {
  it('reads files without markers and operating-system files', async () => {
    const dir = await temporaryDir('bob-skills-dir-')
    await writeTree(dir, { 'SKILL.md': 'x', 'refs/a.md': 'a', 'refs/.DS_Store': '', '.bobwork-skill.json': '{}', '.aihelper-skill.json': '{}' })
    const files = await readSkillDir(dir, LIMITS)
    expect(files === 'link' ? files : [...files.keys()].sort()).toEqual(['SKILL.md', 'refs/a.md'])
  })

  withLinks('reports a link inside the directory', async () => {
    const dir = await temporaryDir('bob-skills-dir-')
    await writeTree(dir, { 'SKILL.md': 'x' })
    await symlink(join(dir, 'SKILL.md'), join(dir, 'linked.md'))
    expect(await readSkillDir(dir, LIMITS)).toBe('link')
    const nested = await temporaryDir('bob-skills-dir-')
    await mkdir(join(nested, 'refs'))
    await symlink(join(dir, 'SKILL.md'), join(nested, 'refs', 'linked.md'))
    expect(await readSkillDir(nested, LIMITS)).toBe('link')
  })

  it('stops at the limits', async () => {
    const many = await temporaryDir('bob-skills-dir-')
    await writeTree(many, { a: '', b: '', c: '', d: '', e: '', f: '' })
    await expect(readSkillDir(many, LIMITS)).rejects.toThrow('more than 5 files')
    const large = await temporaryDir('bob-skills-dir-')
    await writeFile(join(large, 'SKILL.md'), 'x'.repeat(1_001))
    await expect(readSkillDir(large, LIMITS)).rejects.toThrow('more than 1000 bytes')
  })
})
