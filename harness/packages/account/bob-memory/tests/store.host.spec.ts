/** Memory files, the per-project folders, search over Chinese and English text, and write checks. */
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BobMemoryError, BobMemoryStore, type BobMemoryLimits } from '../src/store.ts'
import { parseMemoryFile, renderMemoryFile } from '../src/markdown.ts'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { BobMemoryDraft, BobMemoryId, BobMemoryProject, BobMemoryRecord } from '../src/types.ts'

const limits: BobMemoryLimits = { maxMemories: 5, maxTitleChars: 40, maxContentChars: 200, maxKeywords: 4, maxKeywordChars: 20 }

let base: string
let store: BobMemoryStore
let project: BobMemoryProject

function draft(title: string, content: string, keywords: string[] = []): BobMemoryDraft {
  return { title, content, kind: 'fact', keywords }
}

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'bob-memory-'))
  await mkdir(join(base, 'work', 'app'), { recursive: true })
  store = new BobMemoryStore(join(base, 'memory'), limits)
  project = await store.project(join(base, 'work', 'app'))
})

afterEach(async () => {
  store.close()
  await rm(base, { recursive: true, force: true })
})

describe('projects', () => {
  it('keys a project by the real path of its directory', async () => {
    await symlink(join(base, 'work', 'app'), join(base, 'link'))
    const viaLink = await store.project(join(base, 'link'))
    expect(viaLink).toEqual(project)
    expect(project.key).toMatch(/^app-[0-9a-f]{16}$/)
  })

  it('keeps the memories of two projects apart', async () => {
    await mkdir(join(base, 'work', 'other'))
    const other = await store.project(join(base, 'work', 'other'))
    await store.save(project, draft('端口', '开发端口固定为 3100'), { origin: 'agent' })
    expect((await store.list(other)).memories).toEqual([])
    expect(await store.search(other, '端口', 5)).toEqual([])
    expect((await store.list(project)).memories).toHaveLength(1)
  })

  it('keeps the given path of a directory that no longer exists', async () => {
    const gone = join(base, 'work', '项目')
    const missing = await store.project(gone)
    expect(missing.path).toBe(gone)
    expect(missing.key).toMatch(/^project-[0-9a-f]{16}$/)
  })

  it('fails for a directory path it cannot resolve for another reason', async () => {
    await writeFile(join(base, 'file'), '')
    await expect(store.project(join(base, 'file', 'child'))).rejects.toMatchObject({ code: 'ENOTDIR' })
  })

  it('names the project directory in project.json', async () => {
    await store.save(project, draft('a', 'b'), { origin: 'agent' })
    const marker = JSON.parse(await readFile(join(store.folderOf(project), 'project.json'), 'utf8')) as { path: string }
    expect(marker.path).toBe(project.path)
  })
})

describe('saving', () => {
  it('writes one Markdown file per memory that reads back unchanged', async () => {
    const { record } = await store.save(project, draft('Dev port', 'The dev server port is fixed at 3100.', ['vite']), { origin: 'agent', sessionId: 's1' })
    const text = await readFile(join(store.folderOf(project), 'memories', `${record.id}.md`), 'utf8')
    expect(text.startsWith('---\n')).toBe(true)
    expect(parseMemoryFile(text, record.id)).toEqual({ record })
    expect(record).toMatchObject({ origin: 'agent', sessionId: 's1', keywords: ['vite'] })
  })

  it('returns the existing memory instead of writing an equal one', async () => {
    const first = await store.save(project, draft('a', 'b'), { origin: 'agent' })
    const second = await store.save(project, draft(' a ', 'b\n'), { origin: 'extracted' })
    expect(second).toEqual({ record: first.record, existed: true, replaced: [] })
    expect((await store.list(project)).memories).toHaveLength(1)
  })

  it('archives the memories a new one replaces', async () => {
    const old = await store.save(project, draft('Port', 'The port is 3000.'), { origin: 'agent' })
    const next = await store.save(project, draft('Port', 'The port is 3100.'), { origin: 'agent' }, [old.record.id])
    expect(next.replaced.map(record => record.id)).toEqual([old.record.id])
    expect((await store.list(project)).memories.map(record => record.id)).toEqual([next.record.id])
    const archived = parseMemoryFile(await readFile(join(store.folderOf(project), 'archive', `${old.record.id}.md`), 'utf8'), old.record.id)
    expect(archived).toMatchObject({ archive: { reason: 'superseded', supersededBy: next.record.id } })
  })

  it('refuses a replaced id that is not an active memory and writes nothing', async () => {
    await expect(store.save(project, draft('a', 'b'), { origin: 'agent' }, ['mem_x_00000000'])).rejects.toMatchObject({ code: 'MEMORY_NOT_FOUND' })
    expect((await store.list(project)).memories).toEqual([])
  })

  it('refuses empty, long, and over-counted fields with every reason', async () => {
    const error = await store.save(project, { title: ' ', content: 'x'.repeat(201), kind: 'fact', keywords: ['a', 'b', 'c', 'd', 'k'.repeat(21)] }, { origin: 'agent' })
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(BobMemoryError)
    expect(error).toMatchObject({ code: 'MEMORY_INVALID' })
    expect((error as Error).message).toContain('the title is empty')
    expect((error as Error).message).toContain('longer than 200 characters')
    expect((error as Error).message).toContain('more than 4 keywords')
    expect((error as Error).message).toContain('a keyword is longer than 20 characters')
  })

  it('counts characters, not bytes, against the limits', async () => {
    await expect(store.save(project, draft('标'.repeat(40), '文'.repeat(200)), { origin: 'agent' })).resolves.toMatchObject({ existed: false })
    await expect(store.save(project, draft('标'.repeat(41), '文'), { origin: 'agent' })).rejects.toMatchObject({ code: 'MEMORY_INVALID' })
  })

  it.each([
    ['API key', 'The key is sk-abcdefghijklmnopqrstuvwx'],
    ['credential value', '测试账号密码：hunter2hunter2'],
    ['private key', '-----BEGIN RSA PRIVATE KEY-----'],
    ['password in a URL', 'postgres://admin:s3cretpass@db.local/app'],
  ])('refuses text holding a %s', async (label, content) => {
    const saving = store.save(project, draft('t', content), { origin: 'agent' })
    await expect(saving).rejects.toMatchObject({ code: 'MEMORY_SECRET' })
    await expect(saving).rejects.toThrow(label)
  })

  it('accepts text that names where a secret is kept', async () => {
    await expect(store.save(project, draft('Key', 'The model key comes from the account settings; the API key group is auto.'), { origin: 'agent' })).resolves.toMatchObject({ existed: false })
  })

  it('refuses a memory beyond the project limit unless it replaces one', async () => {
    const saved = []
    for (let i = 0; i < 5; i++) saved.push(await store.save(project, draft(`m${i}`, `text ${i}`), { origin: 'agent' }))
    await expect(store.save(project, draft('m5', 'text 5'), { origin: 'agent' })).rejects.toMatchObject({ code: 'MEMORY_FULL' })
    await expect(store.save(project, draft('m5', 'text 5'), { origin: 'agent' }, [saved[0]!.record.id])).resolves.toMatchObject({ existed: false })
  })
})

describe('editing and forgetting', () => {
  it('changes the title and text and records who changed it', async () => {
    const { record } = await store.save(project, draft('a', 'b', ['k']), { origin: 'extracted' })
    const edited = await store.edit(project, record.id, { title: 'A', content: 'B' }, { origin: 'user', sessionId: 's2' })
    expect(edited).toMatchObject({ id: record.id, title: 'A', content: 'B', keywords: ['k'], origin: 'user', createdAt: record.createdAt, sessionId: 's2' })
    expect((await store.list(project)).memories).toEqual([edited])
  })

  it('moves a forgotten memory to the archive', async () => {
    const { record } = await store.save(project, draft('a', 'b'), { origin: 'agent' })
    await store.forget(project, record.id)
    expect((await store.list(project)).memories).toEqual([])
    expect(await readdir(join(store.folderOf(project), 'archive'))).toEqual([`${record.id}.md`])
    await expect(store.forget(project, record.id)).rejects.toMatchObject({ code: 'MEMORY_NOT_FOUND' })
    await expect(store.forget(project, '../memories/x')).rejects.toMatchObject({ code: 'MEMORY_NOT_FOUND' })
  })

  it('announces each committed change', async () => {
    const seen: string[] = []
    const stop = store.onChange((changed) => { seen.push(changed.key) })
    const { record } = await store.save(project, draft('a', 'b'), { origin: 'agent' })
    await store.forget(project, record.id)
    await store.save(project, { title: '', content: '', kind: 'fact', keywords: [] }, { origin: 'agent' }).catch(() => undefined)
    stop()
    expect(seen).toEqual([project.key, project.key])
  })
})

describe('files edited by hand', () => {
  it('sees a changed file at the next read', async () => {
    const { record } = await store.save(project, draft('Port', 'The port is 3000.'), { origin: 'agent' })
    const file = join(store.folderOf(project), 'memories', `${record.id}.md`)
    await writeFile(file, renderMemoryFile({ ...record, content: 'The port is 4000.', updatedAt: '2030-01-01T00:00:00.000Z' }))
    expect((await store.search(project, '4000', 5)).map(memory => memory.content)).toEqual(['The port is 4000.'])
  })

  it('lists files it cannot read and keeps serving the rest', async () => {
    await store.save(project, draft('a', 'b'), { origin: 'agent' })
    await writeFile(join(store.folderOf(project), 'memories', 'notes.md'), 'just text')
    const listing = await store.list(project)
    expect(listing.unreadable).toEqual(['notes.md'])
    expect(listing.memories).toHaveLength(1)
  })

  it('orders memories changed at the same time by id', async () => {
    const folder = join(store.folderOf(project), 'memories')
    await mkdir(folder, { recursive: true })
    for (const id of ['mem_b_00000002', 'mem_a_00000001']) await writeFile(join(folder, `${id}.md`), renderMemoryFile(stored(id)))
    expect((await store.list(project)).memories.map(memory => memory.id)).toEqual(['mem_a_00000001', 'mem_b_00000002'])
  })

  it('skips a memory file that disappears while it is read', async () => {
    await store.save(project, draft('a', 'b'), { origin: 'agent' })
    await symlink(join(base, 'missing.md'), join(store.folderOf(project), 'memories', 'gone.md'))
    expect(await store.list(project)).toMatchObject({ memories: [{ title: 'a' }], unreadable: [] })
  })

  it.each([
    ['the memories folder is a file', 'ENOTDIR', async (folder: string) => {
      await mkdir(dirname(folder), { recursive: true })
      await writeFile(folder, '')
    }],
    ['a memory file links to itself', 'ELOOP', async (folder: string) => {
      await mkdir(folder, { recursive: true })
      await symlink(join(folder, 'loop.md'), join(folder, 'loop.md'))
    }],
    ['a memory file is a folder', 'EISDIR', async (folder: string) => { await mkdir(join(folder, 'folder.md'), { recursive: true }) }],
  ])('fails to read when %s', async (_case, code, arrange) => {
    await arrange(join(store.folderOf(project), 'memories'))
    await expect(store.list(project)).rejects.toMatchObject({ code })
  })
})

describe('memory files', () => {
  const record = stored('mem_a_00000001')

  it.each([
    ['no front matter', 'just text', 'mem_a_00000001', 'does not start with YAML front matter'],
    ['invalid YAML', '---\ntitle: [open\n---\n\ntext\n', 'mem_a_00000001', 'the front matter is not valid YAML: YAMLParseError'],
    ['a field of the wrong kind', '---\nid: 1\n---\n\ntext\n', 'mem_a_00000001', 'the front matter is invalid'],
    ['an id that is not the file name', renderMemoryFile(record), 'mem_b_00000002', 'the id mem_a_00000001 differs from the file name mem_b_00000002.md'],
    ['no text', renderMemoryFile(record).replace('text of mem_a_00000001', ' '), 'mem_a_00000001', 'the memory has no text after the front matter'],
  ])('reports a file with %s', (_case, text, fileId, reason) => {
    const parsed = parseMemoryFile(text, fileId)
    expect('error' in parsed ? parsed.error : 'read').toContain(reason)
  })

  it('reads a file without keywords or archive reason written by hand', () => {
    const text = renderMemoryFile(record, { at: '2026-12-07T00:00:00.000Z', reason: 'forgotten' })
      .replace('keywords: []\n', '').replace('archivedReason: forgotten\n', '')
    expect(parseMemoryFile(text, record.id)).toEqual({ record, archive: { at: '2026-12-07T00:00:00.000Z', reason: 'forgotten' } })
  })
})

describe('closing', () => {
  it('fails every later call, and a call whose index was still building', async () => {
    await store.save(project, draft('a', 'b'), { origin: 'agent' })
    const other = new BobMemoryStore(join(base, 'memory'), limits)
    const listing = other.list(project)
    other.close()
    await expect(listing).rejects.toThrow('the memory store is closed')
    await expect(other.search(project, 'a', 1)).rejects.toThrow('the memory store is closed')
  })
})

describe('search', () => {
  const memories: [string, string, string[]][] = [
    ['开发端口', '开发端口固定为 3100，端口被占用时直接报错。', ['dev server']],
    ['结束进程', '不要按进程名结束进程（例如 pkill node），只按 PID 结束。', []],
    ['登录', '本地 bob-api 登录后返回 access_token，管理接口要带 New-Api-User 头。', []],
    ['Image files', 'The image tool saves files under generated-images in the workspace.', ['图片目录']],
    ['回复语言', '用户偏好：回复用中文，进度说明要简短。', ['language']],
  ]

  beforeEach(async () => {
    for (const [title, content, keywords] of memories) await store.save(project, draft(title, content, keywords), { origin: 'agent' })
  })

  it.each([
    ['端口', '开发端口'],
    ['开发服务器用哪个端口', '开发端口'],
    ['怎么结束卡住的进程', '结束进程'],
    ['access_token', '登录'],
    ['kill', '结束进程'],
    ['图片保存在哪个目录', 'Image files'],
    ['Language', '回复语言'],
  ])('finds %s', async (query, title) => {
    const [first] = await store.search(project, query, 3)
    expect(first?.title).toBe(title)
  })

  it('treats query syntax as text', async () => {
    await expect(store.search(project, '"端口" OR NEAR(', 3)).resolves.toBeInstanceOf(Array)
  })

  it('ranks memories that match more of the query words inside longer words', async () => {
    const found = await store.search(project, 'pkill generated', 5)
    expect(found.map(memory => memory.title)).toEqual(expect.arrayContaining(['结束进程', 'Image files']))
  })

  it('lists the newest memories for an empty query, within the limit', async () => {
    const found = await store.search(project, '  ', 2)
    expect(found).toEqual((await store.list(project)).memories.slice(0, 2))
  })
})

describe('search by pieces only', () => {
  it('finds punctuation that is no word inside a memory', async () => {
    await store.save(project, draft('Front matter', 'Front matter sits between --- lines.'), { origin: 'agent' })
    await store.save(project, draft('Other', 'Nothing to see.'), { origin: 'agent' })
    expect((await store.search(project, '---', 5)).map(memory => memory.title)).toEqual(['Front matter'])
  })
})

function stored(id: string): BobMemoryRecord {
  return {
    id: brandString<BobMemoryId>(id), title: `title of ${id}`, content: `text of ${id}`, kind: 'fact', keywords: [], origin: 'user',
    createdAt: '2026-12-06T00:00:00.000Z', updatedAt: '2026-12-06T00:00:00.000Z',
  }
}
