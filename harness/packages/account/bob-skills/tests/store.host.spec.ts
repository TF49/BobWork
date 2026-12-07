/** The skills directory: ownership and changes, installs through staging, removal into backups, and the user's skills. */
import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SkillStore } from '../src/index.ts'
import { digest, filesOf, skillText, temporaryDir, writeTree } from './fixtures/skill-fixtures.ts'

/** File links on Windows need privileges that some test hosts lack. */
const withLinks = it.skipIf(process.platform === 'win32')

const LIMITS = { maxEntries: 10, maxUnpackedBytes: 10_000 }

async function setup() {
  const base = await temporaryDir('bob-skills-store-')
  const skills = join(base, 'skills')
  const data = join(base, 'data')
  return { skills, data, store: new SkillStore(skills, data, LIMITS) }
}

describe('inspection', () => {
  withLinks('tells absent, foreign and owned entries apart', async () => {
    const { skills, store } = await setup()
    expect(await store.inspect('a')).toEqual({ kind: 'absent' })
    await writeTree(skills, {
      'file': 'x',
      'plain/SKILL.md': 'x',
      'other/SKILL.md': 'x',
      'other/.bobwork-skill.json': JSON.stringify({ id: 'elsewhere', version: '1.0.0', files: {} }),
      'broken/SKILL.md': 'x',
      'broken/.bobwork-skill.json': '{',
      'wrong/SKILL.md': 'x',
      'wrong/.bobwork-skill.json': JSON.stringify({ id: 'wrong', version: 'one', files: {} }),
    })
    for (const id of ['file', 'plain', 'other', 'broken', 'wrong']) expect(await store.inspect(id)).toEqual({ kind: 'foreign' })
    await mkdir(join(skills, 'target'))
    await symlink(join(skills, 'target'), join(skills, 'linked'))
    expect(await store.inspect('linked')).toEqual({ kind: 'foreign' })
  })

  it('reads its own marker and AI Helper\'s, and notices changes', async () => {
    const { skills, store } = await setup()
    const text = skillText('a')
    await writeTree(skills, {
      'a/SKILL.md': text,
      'a/.bobwork-skill.json': JSON.stringify({ id: 'a', version: '1.2.0', files: { 'SKILL.md': digest(new TextEncoder().encode(text)) } }),
      'b/SKILL.md': text,
      'b/.aihelper-skill.json': JSON.stringify({ id: 'b', version: 2, sha256: digest(new TextEncoder().encode(text)) }),
      'c/SKILL.md': text,
      'c/.aihelper-skill.json': JSON.stringify({ id: 'c', version: 'x', sha256: '' }),
    })
    expect(await store.inspect('a')).toEqual({ kind: 'owned', untouched: true, marker: { id: 'a', version: '1.2.0', files: { 'SKILL.md': expect.any(String) as string } } })
    expect(await store.inspect('b')).toMatchObject({ kind: 'owned', untouched: true, marker: { id: 'b', version: '2.0.0' } })
    expect(await store.inspect('c')).toEqual({ kind: 'foreign' })
    await writeFile(join(skills, 'a', 'SKILL.md'), `${text}changed`)
    expect(await store.inspect('a')).toMatchObject({ kind: 'owned', untouched: false })
    await writeFile(join(skills, 'b', 'extra.md'), 'x')
    expect(await store.inspect('b')).toMatchObject({ kind: 'owned', untouched: false })
  })

  withLinks('counts a link inside an installed skill as a change, and a path under a file as absent', async () => {
    const { skills, store } = await setup()
    await store.install('a', '1.0.0', filesOf({ 'SKILL.md': skillText('a') }), false)
    await symlink(join(skills, 'a', 'SKILL.md'), join(skills, 'a', 'linked.md'))
    expect(await store.inspect('a')).toMatchObject({ kind: 'owned', untouched: false })
    const underFile = new SkillStore(join(skills, 'a', 'SKILL.md'), skills, LIMITS)
    expect(await underFile.inspect('a')).toEqual({ kind: 'absent' })
  })
})

describe('installs', () => {
  it('writes the files and a marker, and replaces an installed copy', async () => {
    const { skills, data, store } = await setup()
    await store.install('a', '1.0.0', filesOf({ 'SKILL.md': skillText('a'), 'refs/x.md': 'x' }), false)
    expect((await readdir(join(skills, 'a'))).sort()).toEqual(['.bobwork-skill.json', 'SKILL.md', 'refs'])
    expect(JSON.parse(await readFile(join(skills, 'a', '.bobwork-skill.json'), 'utf8'))).toMatchObject({ id: 'a', version: '1.0.0' })
    await store.install('a', '1.1.0', filesOf({ 'SKILL.md': skillText('a', 'v2') }), true)
    expect(await readFile(join(skills, 'a', 'SKILL.md'), 'utf8')).toContain('v2')
    expect(await readdir(join(skills, 'a'))).not.toContain('refs')
    expect(await store.inspect('a')).toMatchObject({ kind: 'owned', untouched: true, marker: { version: '1.1.0' } })
    expect(await readdir(join(data, 'staging'))).toEqual([])
  })

  it('leaves no staging behind when the rename into place fails', async () => {
    const { skills, data, store } = await setup()
    await writeTree(skills, { 'taken/SKILL.md': 'mine' })
    await expect(store.install('taken', '1.0.0', filesOf({ 'SKILL.md': skillText('taken') }), false))
      .rejects.toMatchObject({ code: expect.stringMatching(/^(ENOTEMPTY|EEXIST)$/) as string })
    expect(await readFile(join(skills, 'taken', 'SKILL.md'), 'utf8')).toBe('mine')
    expect(await readdir(join(data, 'staging'))).toEqual([])
  })
})

describe('removal', () => {
  it('moves the directory into a backup named after the time, numbering collisions', async () => {
    const { skills, data, store } = await setup()
    const now = new Date(2026, 11, 8, 9, 5, 7)
    await writeTree(skills, { 'a/SKILL.md': 'one' })
    expect(await store.remove('a', now)).toBe(join(data, 'backups', 'a-20261208-090507'))
    await writeTree(skills, { 'a/SKILL.md': 'two' })
    expect(await store.remove('a', now)).toBe(join(data, 'backups', 'a-20261208-090507-1'))
    expect(await readFile(join(data, 'backups', 'a-20261208-090507-1', 'SKILL.md'), 'utf8')).toBe('two')
    expect(await store.inspect('a')).toEqual({ kind: 'absent' })
  })
})

describe('the user\'s skills', () => {
  withLinks('lists directories with a valid SKILL.md and no marker', async () => {
    const { skills, store } = await setup()
    expect(await store.userSkills()).toEqual([])
    await writeTree(skills, {
      'mine/SKILL.md': skillText('mine'),
      'mine/refs/a.md': 'aaa',
      'Bad Name/SKILL.md': skillText('bad'),
      'empty/notes.md': 'x',
      'invalid/SKILL.md': '# no front matter',
      'file.md': skillText('file'),
      'linked/SKILL.md': skillText('linked'),
      'ours/SKILL.md': skillText('ours'),
      'ours/.bobwork-skill.json': JSON.stringify({ id: 'ours', version: '1.0.0', files: {} }),
    })
    await symlink(join(skills, 'mine', 'refs', 'a.md'), join(skills, 'linked', 'a.md'))
    const listed = await store.userSkills()
    expect(listed).toEqual([{
      id: 'mine', name: 'mine', description: 'mine does one thing', files: 2, bytes: skillText('mine').length + 3, path: join(skills, 'mine', 'SKILL.md'),
    }])
    expect(await store.userSkill('Bad Name')).toBeUndefined()
    expect(await store.userSkill('absent')).toBeUndefined()
    expect(await store.userFiles('linked')).toBe('link')
    const files = await store.userFiles('mine')
    expect(files === 'link' ? files : [...files.keys()].sort()).toEqual(['SKILL.md', 'refs/a.md'])
  })
})
