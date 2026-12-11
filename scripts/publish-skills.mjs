#!/usr/bin/env node
// 发布 Bob Work 技能库（skills-library/）：
//   1. 读 skills-library/skills/<id>/skill.json 和同目录的技能文件（SKILL.md 等）；
//   2. 把技能文件打成 zip；skill.json 里 kind 为 plugin-tgz 且写了 package 的组件，先构建再 pnpm pack 成 tgz；
//   3. 算 sha256 和大小，生成清单，manifest 版本号在 catalog.json 现有版本上加 1；
//   4. 用 Ed25519 私钥签名，写 skills-library/catalog.json；
//   5. 默认在 GitHub 建 Release（标签 skills-YYYYMMDD-N，不会触发 release.yml）并上传 zip 和 tgz。
//
// 只发布新增和升了版本的技能。catalog.json 里已有、版本号没变的技能原样沿用已发布的条目：不重新上传，
// 也不重新构建它的插件。版本号没变而技能文件或 skill.json 变了，脚本会停下来要求先升版本。
//
// 用法：
//   node scripts/publish-skills.mjs                       正式发布到 GitHub（需要本机 git 凭据）
//   node scripts/publish-skills.mjs --base-url http://127.0.0.1:8765 --out /tmp/skills
//                                                          本地测试：文件放进 --out，地址用 --base-url，不碰 GitHub
//   node scripts/publish-skills.mjs --skip-build          不重新构建插件，直接打包现有 lib/
//   node scripts/publish-skills.mjs --catalog <路径>      清单写到别处（本地测试时避免改仓库里的 catalog.json）
//
// 私钥默认在 ~/.bob-work-keys/skills-signing.pem（不在仓库里），可用 BOB_WORK_SKILLS_KEY 指定。
// 提交和推送 catalog.json 不在脚本里做，发布后自己提交。

import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const HARNESS = join(ROOT, 'harness')
const LIBRARY = join(ROOT, 'skills-library')
const REPO = 'd100000/BobWork'
const SKILL_ID = /^[a-z0-9][a-z0-9-]{0,63}$/
const SEMVER = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/
const SYSTEM_FILES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini', 'skill.json'])

function fail(message) {
  console.error(`publish-skills: ${message}`)
  process.exit(1)
}

function parseArgs(argv) {
  const args = { baseUrl: undefined, out: undefined, skipBuild: false, catalog: join(LIBRARY, 'catalog.json'), key: process.env.BOB_WORK_SKILLS_KEY ?? join(homedir(), '.bob-work-keys', 'skills-signing.pem') }
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index]
    const value = () => {
      const next = argv[++index]
      if (next === undefined) fail(`${flag} 需要一个值`)
      return next
    }
    if (flag === '--base-url') args.baseUrl = value().replace(/\/+$/u, '')
    else if (flag === '--out') args.out = resolve(value())
    else if (flag === '--skip-build') args.skipBuild = true
    else if (flag === '--catalog') args.catalog = resolve(value())
    else if (flag === '--key') args.key = resolve(value())
    else fail(`不认识的参数 ${flag}`)
  }
  if ((args.baseUrl === undefined) !== (args.out === undefined)) fail('--base-url 和 --out 要一起用')
  return args
}

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

function filesOf(directory, prefix = '') {
  const files = new Map()
  for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (SYSTEM_FILES.has(entry.name) && prefix === '') continue
    if (entry.name === '.DS_Store') continue
    const path = join(directory, entry.name)
    const name = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    if (entry.isDirectory()) for (const [inner, bytes] of filesOf(path, name)) files.set(inner, bytes)
    else if (entry.isFile()) files.set(name, readFileSync(path))
    else fail(`${path} 不是普通文件`)
  }
  return files
}

/** fflate comes from bob-skills' own dependencies, so the script needs no install of its own. */
function zip(files) {
  const require = createRequire(join(HARNESS, 'packages/account/bob-skills/package.json'))
  const { zipSync } = require('fflate')
  // Fixed times make the same files give the same bytes, so an unchanged skill keeps its sha256.
  const entries = Object.fromEntries([...files].map(([name, bytes]) => [name, [new Uint8Array(bytes), { mtime: new Date('2026-01-01T00:00:00Z') }]]))
  return Buffer.from(zipSync(entries, { level: 9 }))
}

function frontMatterName(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(text)
  return match?.[1].match(/^name:\s*(.+)$/mu)?.[1].trim().replace(/^['"]|['"]$/gu, '')
}

/** The catalog already published: its version and its entries by skill id. Nothing published yet reads as version 0. */
function publishedCatalog(path) {
  if (!existsSync(path)) return { version: 0, skills: new Map() }
  try {
    const manifest = JSON.parse(JSON.parse(readFileSync(path, 'utf8')).manifest)
    return { version: manifest.version, skills: new Map(manifest.skills.map(skill => [skill.id, skill])) }
  } catch (error) {
    return fail(`读不了现有的 ${path}：${error.message}`)
  }
}

/**
 * What differs between a skill's source and its published entry of the same version, if anything. A plugin component
 * is compared by kind only: its bytes are published once per skill version.
 */
function changeSincePublished(source, archive, published) {
  if (published.sha256 !== sha256(archive)) return '技能文件变了'
  const { components: declared = [], ...fields } = source
  const { components: listed = [], sha256: _sha256, size: _size, url: _url, ...shown } = published
  if (!isDeepStrictEqual(fields, shown)) return 'skill.json 变了'
  const same = declared.length === listed.length && declared.every((component, index) =>
    component.kind === 'plugin-tgz' && component.package !== undefined
      ? listed[index].kind === 'plugin-tgz' && isDeepStrictEqual(component.platforms, listed[index].platforms)
      : isDeepStrictEqual(component, listed[index]))
  return same ? undefined : 'skill.json 的组件变了'
}

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, stdio: 'inherit', env: process.env })
  if (result.status !== 0) fail(`${command} ${args.join(' ')} 失败（退出码 ${String(result.status)}）`)
}

function pnpm(args, cwd) {
  run('corepack', ['pnpm', ...args], cwd)
}

/** Build a plugin package and pack it; the tgz's workspace: ranges become the runtime's versions. */
function packPlugin(packageDir, skipBuild, workDir) {
  const dir = join(ROOT, packageDir)
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  if (!skipBuild) {
    pnpm(['exec', 'tsc', '-b', relative(HARNESS, join(dir, 'tsconfig.json'))], HARNESS)
    pnpm(['exec', 'tsx', 'scripts/generate-typert.ts'], HARNESS)
    pnpm(['run', 'bundle'], dir)
  }
  for (const file of ['lib/index.js', 'lib/client.js']) if (!existsSync(join(dir, file))) fail(`${packageDir}/${file} 不存在，先构建`)
  pnpm(['pack', '--pack-destination', workDir], dir)
  const name = `${manifest.name.replace(/^@/u, '').replace('/', '-')}-${manifest.version}.tgz`
  const path = join(workDir, name)
  if (!existsSync(path)) fail(`pnpm pack 没有生成 ${name}`)
  return { name: manifest.name, version: manifest.version, file: path }
}

function githubToken() {
  const output = execFileSync('git', ['credential', 'fill'], { input: 'protocol=https\nhost=github.com\n\n', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).toString()
  const token = /^password=(.+)$/mu.exec(output)?.[1]
  if (token === undefined) fail('本机没有 github.com 的 git 凭据')
  return token
}

async function github(token, method, url, body, type = 'application/json') {
  const response = await fetch(url.startsWith('https://') ? url : `https://api.github.com${url}`, {
    method,
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'content-type': type, 'user-agent': 'bob-work-publish-skills' },
    ...body === undefined ? {} : { body: type === 'application/json' ? JSON.stringify(body) : body },
  })
  const text = await response.text()
  if (!response.ok) fail(`GitHub ${method} ${url} 返回 ${String(response.status)}：${text.slice(0, 500)}`)
  return text === '' ? {} : JSON.parse(text)
}

async function nextTag(token) {
  const day = new Date().toISOString().slice(0, 10).replaceAll('-', '')
  const releases = await github(token, 'GET', `/repos/${REPO}/releases?per_page=100`)
  const used = new Set(releases.map(release => release.tag_name))
  for (let n = 1; n < 100; n++) if (!used.has(`skills-${day}-${String(n)}`)) return `skills-${day}-${String(n)}`
  fail('今天的发布次数太多')
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!existsSync(args.key)) fail(`找不到签名私钥 ${args.key}`)
  const privateKey = createPrivateKey(readFileSync(args.key))
  const raw = Buffer.from(createPublicKey(privateKey).export({ format: 'jwk' }).x, 'base64url')
  const keyId = sha256(raw).slice(0, 16)

  const previous = publishedCatalog(args.catalog)
  const workDir = args.out ?? mkdtempSync(join(tmpdir(), 'bob-skills-'))
  mkdirSync(workDir, { recursive: true })
  const assets = []
  const entries = []
  /** Entries built in this run; the others are carried over from the published catalog. */
  const fresh = []
  const packed = new Map()
  for (const id of readdirSync(join(LIBRARY, 'skills')).sort()) {
    const dir = join(LIBRARY, 'skills', id)
    if (!statSync(dir).isDirectory()) continue
    if (!SKILL_ID.test(id)) fail(`技能目录名 ${id} 不合法`)
    const source = JSON.parse(readFileSync(join(dir, 'skill.json'), 'utf8'))
    if (source.id !== id) fail(`${id}/skill.json 的 id 是 ${source.id}`)
    if (!SEMVER.test(source.version)) fail(`${id} 的版本 ${source.version} 不是语义化版本`)
    const files = filesOf(dir)
    const skill = files.get('SKILL.md')
    if (skill === undefined) fail(`${id} 没有 SKILL.md`)
    if (frontMatterName(skill.toString('utf8')) !== id) fail(`${id}/SKILL.md 的 name 要和目录名一致`)
    const archive = zip(files)
    const published = previous.skills.get(id)
    if (published?.version === source.version) {
      const changed = changeSincePublished(source, archive, published)
      if (changed !== undefined) fail(`${id}：${changed}，但版本还是 ${source.version}；先在 skill.json 里升版本`)
      entries.push(published)
      continue
    }
    const archiveName = `${id}-${source.version}.zip`
    writeFileSync(join(workDir, archiveName), archive)
    assets.push(archiveName)
    const components = []
    for (const component of source.components ?? []) {
      if (component.kind !== 'plugin-tgz' || component.package === undefined) {
        components.push(component)
        continue
      }
      let plugin = packed.get(component.package)
      if (plugin === undefined) {
        plugin = packPlugin(component.package, args.skipBuild, workDir)
        packed.set(component.package, plugin)
        assets.push(basename(plugin.file))
      }
      const bytes = readFileSync(plugin.file)
      components.push({
        kind: 'plugin-tgz', name: plugin.name, version: plugin.version, url: basename(plugin.file), sha256: sha256(bytes), size: bytes.byteLength,
        ...component.platforms === undefined ? {} : { platforms: component.platforms },
      })
    }
    const { components: _sourceComponents, ...fields } = source
    const entry = { ...fields, sha256: sha256(archive), size: archive.byteLength, url: archiveName, ...components.length === 0 ? {} : { components } }
    entries.push(entry)
    fresh.push(entry)
  }
  if (entries.length === 0) fail('skills-library/skills 下没有技能')
  const removed = [...previous.skills.keys()].filter(id => !entries.some(entry => entry.id === id))
  if (fresh.length === 0 && removed.length === 0) fail('没有新增、升了版本或删除的技能，不需要发布')

  // Removing skills changes only the catalog; a Release is for files.
  let base = args.baseUrl
  let release
  let token
  if (base === undefined && fresh.length > 0) {
    token = githubToken()
    const tag = await nextTag(token)
    release = await github(token, 'POST', `/repos/${REPO}/releases`, {
      tag_name: tag, target_commitish: 'main', name: `技能库 ${tag.slice('skills-'.length)}`, prerelease: true, make_latest: 'false',
      body: `Bob Work 技能库组件：${fresh.map(entry => `${entry.title} ${entry.version}`).join('、')}。由 scripts/publish-skills.mjs 发布，清单见 skills-library/catalog.json。`,
    })
    base = `https://github.com/${REPO}/releases/download/${tag}`
  }
  const absolute = name => `${base}/${encodeURIComponent(name)}`
  for (const entry of fresh) {
    entry.url = absolute(entry.url)
    for (const component of entry.components ?? []) if (component.kind === 'plugin-tgz' || component.kind === 'helper-zip') component.url = absolute(component.url)
  }

  const manifest = JSON.stringify({ version: previous.version + 1, issued_at: Math.floor(Date.now() / 1000), skills: entries }, null, 2)
  const signature = sign(null, Buffer.from(manifest, 'utf8'), privateKey).toString('base64')
  const catalog = `${JSON.stringify({ manifest, signature, key_id: keyId }, null, 2)}\n`

  if (release !== undefined) {
    for (const name of assets) {
      const url = release.upload_url.replace(/\{.*\}$/u, `?name=${encodeURIComponent(name)}`)
      await github(token, 'POST', url, readFileSync(join(workDir, name)), name.endsWith('.zip') ? 'application/zip' : 'application/gzip')
      console.log(`已上传 ${name}`)
    }
  }
  if (args.out === undefined) rmSync(workDir, { recursive: true, force: true })
  mkdirSync(dirname(args.catalog), { recursive: true })
  writeFileSync(args.catalog, catalog)
  if (args.out !== undefined) writeFileSync(join(args.out, 'catalog.json'), catalog)
  console.log(`清单版本 ${String(previous.version + 1)}，${String(entries.length)} 个技能，密钥 ${keyId}`)
  console.log(`本次发布：${fresh.map(entry => `${entry.id} ${entry.version}`).join('、') || '无'}；沿用：${entries.filter(entry => !fresh.includes(entry)).map(entry => entry.id).join('、') || '无'}；删除：${removed.join('、') || '无'}`)
  if (release !== undefined) console.log(`Release：${release.html_url}`)
  console.log(args.out === undefined ? `接下来提交并推送 ${relative(ROOT, args.catalog)}` : `本地文件在 ${workDir}`)
}

await main()
