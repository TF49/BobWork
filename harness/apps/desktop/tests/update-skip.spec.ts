import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DesktopUpdateSkip } from '../src/update-skip.ts'

const directories: string[] = []
afterEach(async () => { for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true }) })

async function path(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-update-skip-'))
  directories.push(directory)
  return join(directory, 'desktop', 'update-skip.json')
}

describe('skipped update version', () => {
  it('persists a skip across launches and clears it', async () => {
    const file = await path()
    expect(await new DesktopUpdateSkip(file).load()).toBeUndefined()
    const skip = new DesktopUpdateSkip(file)
    await skip.skip('0.2.4')
    expect(skip.version).toBe('0.2.4')
    expect(await new DesktopUpdateSkip(file).load()).toBe('0.2.4')
    await skip.skip(undefined)
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ version: 1 })
    expect(await new DesktopUpdateSkip(file).load()).toBeUndefined()
  })

  it.each(['{', JSON.stringify({ version: 2, skippedVersion: '0.2.4' }), JSON.stringify({ version: 1, skippedVersion: 'latest' })])(
    'treats %s as nothing skipped', async (content) => {
      const file = await path()
      await new DesktopUpdateSkip(file).skip('0.0.1')
      await writeFile(file, content)
      expect(await new DesktopUpdateSkip(file).load()).toBeUndefined()
    })
})
