
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { BUILTIN_TEMPLATES, TemplateStore } from '../src/templates.ts'

// Stop the writer after its snapshot read. A contender reports either its lock observation or its commit.
const childScript = `
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { once } from 'node:events'
const [file, id, moduleUrl] = process.argv.slice(1)
const read = fs.readFile
let first = true
fs.readFile = async (...args) => {
  const value = await read(...args)
  if (first && id === 'slow' && args[0] === file) {
    first = false
    process.send('held')
    await once(process, 'message')
  } else if (first && args[0] === file + '.lock') {
    first = false
    process.send('blocked')
  }
  return value
}
syncBuiltinESMExports()
const { TemplateStore, BUILTIN_TEMPLATES } = await import(moduleUrl)
const store = new TemplateStore(file)
await store.save({ ...BUILTIN_TEMPLATES[0], id })
if (id === 'fast') await store.delete('initial')
process.send('done')
process.disconnect()
`

it('serializes paused live writers, mixed deletes and recovery after process death', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'swarm-transactions-'))
  const file = join(dir, 'templates.json')
  const store = new TemplateStore(file)
  const children = new Set<ReturnType<typeof spawn>>()
  const start = (id: string) => {
    const child = spawn(process.execPath, ['--import', 'tsx/esm', '--input-type=module', '-e', childScript,
      file, id, new URL('../src/templates.ts', import.meta.url).href],
    { stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true })
    children.add(child)
    const closed = once(child, 'close').then(([code]) => {
      children.delete(child)
      return typeof code === 'number' ? code : null
    })
    const message = Promise.race([once(child, 'message').then(([m]) => String(m)), closed])
    return { child, closed, message }
  }
  try {
    await store.save({ ...BUILTIN_TEMPLATES[0]!, id: 'initial' })
    const slow = start('slow')
    expect(await slow.message).toBe('held')
    await utimes(file + '.lock', 1, 1)
    const fast = start('fast')
    const observed = await fast.message
    slow.child.send('resume')
    expect(await Promise.all([slow.closed, fast.closed])).toEqual([0, 0])
    expect((await store.list()).filter(t => !t.builtin).map(t => t.id).sort()).toEqual(['fast', 'slow'])
    expect(observed).toBe('blocked')
    const dead = start('slow')
    expect(await dead.message).toBe('held')
    dead.child.kill()
    await dead.closed
    expect(await Promise.all(['a','b','c'].map(id => start(id).closed))).toEqual([0, 0, 0])
    expect((await store.list()).filter(t => !t.builtin).map(t => t.id).sort()).toEqual(['a','b','c','fast','slow'])
  } finally {
    await Promise.all([...children].map(async (child) => {
      const closed = once(child, 'close')
      child.kill()
      await closed
    }))
    await rm(dir, { recursive: true, force: true })
  }
}, 30000)
