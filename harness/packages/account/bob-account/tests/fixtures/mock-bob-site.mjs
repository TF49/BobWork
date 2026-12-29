/**
 * A local stand-in for the Bob API site, for developing and testing the account plugin without a real account.
 * It implements the desktop sign-in contract (status, slider puzzle, encrypted password login, second step,
 * session renewal and sign-out), key management, the model listing, three model protocols that answer with
 * a fixed sentence, and image generation with a scripted conversation that calls it. Each model answer carries an
 * `X-Oneapi-Request-Id` header and adds a billed log, which the usage endpoints (request log, its sum and NDJSON
 * export, hourly and daily usage) read. The skill catalog lists three skills signed with the test key in
 * `mock-skill-key.json`, serves their packages, and takes submissions, which stay pending.
 *
 * Usage: node mock-bob-site.mjs [port]            (default 8799, loopback only)
 * Point a development build at it with
 *   BOB_WORK_SITE_ORIGIN=http://127.0.0.1:8799 BOB_WORK_ALLOW_LOOPBACK_HTTP=1
 *
 * `PUT /mock/groups` replaces how the groups misbehave, so a running client meets the change; every field is optional:
 *   curl -X PUT http://127.0.0.1:8799/mock/groups -d '{"gone":["claude"],"without":{"gpt":["gpt-5"]},"failing":{"domestic":503}}'
 * `gone` groups refuse their keys with HTTP 403, `without` leaves models out of a group, and `failing` answers the
 * group's model requests with the HTTP status.
 *
 * `gpt-6-sol` and `claude-haiku-5-5` are billed in tiers of the input length and `claude-opus-5-6` by an expression with one
 * tier. MOCK_TIER_LIMIT=<tokens> moves the first tier's limit of `gpt-6-sol`, 272000 by default, so that a short conversation
 * can pass it. The answers of `gpt-6-sol` report an input length of a quarter of the request's characters.
 *
 * Test accounts (they exist only in this process):
 *   demo / bob-work-test          signs in directly
 *   demo2fa / bob-work-test       asks for the second step; the code is 246810
 */
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { constants, createHash, createPrivateKey, generateKeyPairSync, privateDecrypt, randomBytes, randomInt, sign } from 'node:crypto'
import { crc32, deflateSync } from 'node:zlib'

const port = Number(process.argv[2] ?? 8799)
const origin = `http://127.0.0.1:${port}`
/** MOCK_NODE=1 also serves the model API one port up, listed in the status as a node. */
const nodePort = process.env.MOCK_NODE === '1' ? port + 1 : undefined
const PASSWORD = 'bob-work-test'
const SECOND_STEP_CODE = '246810'
const USERS = { demo: { id: 101, twoFactor: false }, demo2fa: { id: 102, twoFactor: true } }
const MODELS = [
  { id: 'claude-sonnet-4-5', owned_by: 'anthropic', supported_endpoint_types: ['anthropic', 'openai'], context_length: 1_000_000, max_output_tokens: 64_000 },
  { id: 'claude-opus-4-1', owned_by: 'anthropic', supported_endpoint_types: ['anthropic', 'openai'] },
  { id: 'gpt-5', owned_by: 'openai', supported_endpoint_types: ['openai', 'openai-response'] },
  { id: 'gpt-6-sol', owned_by: 'openai', supported_endpoint_types: ['openai', 'openai-response'], context_length: 1_050_000, max_output_tokens: 128_000 },
  { id: 'claude-opus-5-6', owned_by: 'anthropic', supported_endpoint_types: ['anthropic', 'openai'], context_length: 1_000_000, max_output_tokens: 64_000 },
  { id: 'claude-haiku-5-5', owned_by: 'anthropic', supported_endpoint_types: ['anthropic', 'openai'], context_length: 1_000_000, max_output_tokens: 64_000 },
  { id: 'deepseek-chat', owned_by: 'deepseek', supported_endpoint_types: ['openai'], context_length: 131_072, max_output_tokens: 8_192 },
  { id: 'glm-4.6', owned_by: 'zhipu', supported_endpoint_types: ['openai'], context_length: 204_800, max_output_tokens: 131_072 },
  { id: 'text-embedding-3-small', owned_by: 'openai', supported_endpoint_types: ['embeddings'] },
  { id: 'gpt-image-1', owned_by: 'openai', supported_endpoint_types: ['image-generation'] },
  { id: 'gpt-image-2', owned_by: 'openai', supported_endpoint_types: ['image-generation'] },
  { id: 'gpt-image-2.5-flare', owned_by: 'openai', supported_endpoint_types: ['image-generation'] },
]
/** Generation requests still to fail with HTTP 503; MOCK_IMAGE_FAILS sets how many of the first ones do. */
let imageFailures = Number(process.env.MOCK_IMAGE_FAILS ?? 0)
const TIER_LIMIT = Number(process.env.MOCK_TIER_LIMIT ?? 272_000)
/** Model-square ratios: $2 per million input tokens per model ratio, output at the completion ratio. */
const PRICING = [
  { model_name: 'claude-sonnet-4-5', quota_type: 0, model_ratio: 1.5, completion_ratio: 5 },
  { model_name: 'claude-opus-4-1', quota_type: 0, model_ratio: 7.5, completion_ratio: 5 },
  { model_name: 'gpt-5', quota_type: 0, model_ratio: 0.625, completion_ratio: 8 },
  { model_name: 'deepseek-chat', quota_type: 0, model_ratio: 0.135, completion_ratio: 4 },
  { model_name: 'glm-4.6', quota_type: 0, model_ratio: 0.3, completion_ratio: 4 },
  { model_name: 'gpt-image-1', quota_type: 1, model_price: 0.04 },
  {
    model_name: 'gpt-6-sol', quota_type: 0, billing_mode: 'tiered_expr',
    billing_expr: `len <= ${TIER_LIMIT} ? tier("standard", p * 2 + c * 10 + cr * 0.2 + cc * 2.5) : tier("long_context", p * 4 + c * 15 + cr * 0.4 + cc * 5)`,
  },
  { model_name: 'claude-opus-5-6', quota_type: 0, billing_mode: 'tiered_expr', billing_expr: 'tier("base", p * 4 + c * 20 + cr * 0.2 + cc * 5 + cc1h * 8)' },
  {
    model_name: 'claude-haiku-5-5', quota_type: 0, billing_mode: 'tiered_expr',
    billing_expr: 'len <= 100000 ? tier("≤100K", p * 0.1 + c * 0.5 + cr * 0.01 + cc * 0.125) : tier(">100K", p * 0.5 + c * 2.5 + cr * 0.05 + cc * 0.625)',
  },
]
const MASTER = { width: 300, height: 180 }
const TILE = { width: 50, height: 50 }
/** Zero bits required of a dragged answer's proof of work; a keyboard answer needs four more. MOCK_POW_BITS overrides it. */
const POW_BITS = Number(process.env.MOCK_POW_BITS ?? 18)

const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
const publicKey = keys.publicKey.export({ type: 'spki', format: 'pem' })
const puzzles = new Map() // captcha id -> { x, y, session, createdAt, salt }
const proofs = new Set()
const flows = new Map() // flow token -> username
const sessions = new Map() // refresh cookie -> { sid, username }
const accessTokens = new Map() // access token -> username
const apiKeys = [] // { id, user, name, key, status, expired_time, unlimited_quota, remain_quota, group }
/** The model IDs each group offers; a key in the empty group lists no model. */
const GROUP_MODELS = {
  '': [],
  auto: MODELS.map(model => model.id),
  default: MODELS.map(model => model.id),
  claude: ['claude-sonnet-4-5', 'claude-opus-4-1', 'claude-opus-5-6', 'claude-haiku-5-5'],
  gpt: ['gpt-5', 'gpt-6-sol', 'gpt-image-1'],
  domestic: ['deepseek-chat', 'glm-4.6'],
}
const GROUPS = Object.keys(GROUP_MODELS)
/** How the groups misbehave, as `PUT /mock/groups` set it last. */
let groupFaults = { gone: [], without: {}, failing: {} }
/** The model IDs a group offers now. */
const offeredBy = group => groupFaults.gone.includes(group) ? [] : GROUP_MODELS[group].filter(id => !(groupFaults.without[group] ?? []).includes(id))
const GROUP_RATIO = { default: 1, claude: 1.2, gpt: 1, domestic: 0.5 }
const QUOTA_PER_UNIT = 500_000
/** Billed requests, newest last: { id, user, created_at, type, token_name, model_name, quota, prompt_tokens, completion_tokens, use_time, request_id }. */
const logs = []
let nextLogId = 1
let nextKeyId = 1
// MOCK_SEED_KEYS=1 gives the first account keys it made on the site itself, each in another group.
if (process.env.MOCK_SEED_KEYS === '1') {
  const seeded = [['Claude 专用', 'claude', 1], ['GPT 专用', 'gpt', 1], ['国产模型', 'domestic', 1], ['未分组', '', 1], ['已停用', 'auto', 2]]
  for (const [name, group, status] of seeded) {
    apiKeys.push({ id: nextKeyId++, user: 'demo', name, key: randomBytes(24).toString('hex'), status, expired_time: -1, unlimited_quota: true, remain_quota: 0, group })
  }
}
// MOCK_SEED_AUTO_KEY=1 gives the first account a usable key in the auto group that it made on the site itself.
if (process.env.MOCK_SEED_AUTO_KEY === '1') {
  apiKeys.push({ id: nextKeyId++, user: 'demo', name: '我的默认 Key', key: randomBytes(24).toString('hex'), status: 1, expired_time: -1, unlimited_quota: true, remain_quota: 0, group: 'auto' })
}
// MOCK_SEED_SESSION=<refresh cookie>:<session id>[:<username>] accepts a session an earlier run issued, so a desktop
// sign-in stored against that run keeps working after this site restarts.
if (process.env.MOCK_SEED_SESSION !== undefined && process.env.MOCK_SEED_SESSION !== '') {
  const [refresh, sid, username = 'demo'] = process.env.MOCK_SEED_SESSION.split(':')
  if (refresh === undefined || sid === undefined || !(username in USERS)) throw new Error('MOCK_SEED_SESSION must be <refresh>:<sid>[:<username>]')
  sessions.set(refresh, { sid, username })
}

const random = (bytes = 24) => randomBytes(bytes).toString('hex')
const now = () => Math.floor(Date.now() / 1000)

// MOCK_SEED_LOGS=<n> adds n billed requests of demo over the last ten days, half of them with the key Bob Work creates.
for (let index = 0; index < Number(process.env.MOCK_SEED_LOGS ?? 0); index++) {
  const name = index % 2 === 0 ? 'Bob Work' : '我的默认 Key'
  const model = ['deepseek-chat', 'glm-4.6', 'claude-sonnet-4-5', 'gpt-5'][index % 4]
  bill({ user: 'demo', name, group: 'default' }, model, 1_000 + index * 37, 200 + index * 11, now() - Math.floor((index * 86_400 * 10) / Math.max(1, Number(process.env.MOCK_SEED_LOGS))))
}
logs.sort((left, right) => left.created_at - right.created_at)

// Skills: each package is a zip of stored entries; the catalog is the manifest text and its Ed25519 signature.
const SKILL_KEY = JSON.parse(readFileSync(new URL('./mock-skill-key.json', import.meta.url), 'utf8'))
const skillSigner = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(SKILL_KEY.seed, 'base64')]), format: 'der', type: 'pkcs8' })

function zip(files) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content)
    const path = Buffer.from(name)
    const sum = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6)
    local.writeUInt32LE(sum, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(path.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x0800, 8)
    central.writeUInt32LE(sum, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(path.length, 28)
    central.writeUInt32LE(offset, 42)
    locals.push(local, path, data)
    centrals.push(central, path)
    offset += 30 + path.length + data.length
  }
  const directory = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}

const SKILL_RELEASES = [
  {
    id: 'bob-data-cleaner', title: '表格数据清洗', summary: '找出表格里的重复、缺失和格式不一致，给出清洗后的版本。', category: '数据', tags: ['表格', 'Excel', '数据清洗'], version: '1.1.0',
    files: {
      'SKILL.md': '---\nname: bob-data-cleaner\ndescription: 清洗表格数据：去重、补缺、统一格式。当用户给出 CSV 或 Excel 并说「清洗一下」「去重」「整理这个表」时使用。\n---\n\n# 表格数据清洗\n\n1. 先运行 `scripts/clean.py <文件>` 统计重复行和空值。\n2. 列出问题，说明每类问题的处理方式。\n3. 输出清洗后的文件，并附上改动摘要。\n',
      'scripts/clean.py': '#!/usr/bin/env python3\nimport csv, sys\nrows = list(csv.reader(open(sys.argv[1], encoding="utf-8")))\nprint(f"rows={len(rows)} duplicates={len(rows) - len(set(map(tuple, rows)))}")\n',
    },
  },
  {
    id: 'bob-ppt-outline', title: 'PPT 大纲', summary: '把一个主题或一份材料整理成可以直接做幻灯片的大纲。', category: '办公', tags: ['PPT', '汇报', '大纲'], version: '1.0.0',
    files: {
      'SKILL.md': '---\nname: bob-ppt-outline\ndescription: 把主题或材料整理成幻灯片大纲。当用户说「做个 PPT」「列一下汇报大纲」「这份材料怎么讲」时使用。\n---\n\n# PPT 大纲\n\n按 `references/structure.md` 的结构，每页给出标题、三到五个要点和建议的配图。\n',
      'references/structure.md': '# 结构\n\n封面、背景、问题、方案、计划、总结。\n',
    },
  },
  {
    id: 'bob-weekly-report', title: '周报 / 日报整理', summary: '把零散的工作记录整理成一份条理清楚的周报或日报。', category: '办公', tags: ['周报', '日报', '工作汇报'], version: '1.1.0',
    files: {
      'SKILL.md': '---\nname: bob-weekly-report\ndescription: 把零散的工作记录整理成一份周报或日报。当用户说「写周报」「写日报」「整理本周工作」时使用。\n---\n\n# 周报 / 日报整理\n\n按「本周完成、进行中、下周计划、需要支持」四部分整理，每条一句话，带上数字。\n',
    },
  },
].map((release) => {
  const data = zip(release.files)
  return { ...release, data, sha256: createHash('sha256').update(data).digest('hex') }
})
const skillManifest = JSON.stringify({
  version: 1, issued_at: Math.floor(Date.now() / 1000),
  skills: SKILL_RELEASES.map(({ id, title, summary, category, tags, version, sha256, data }) => ({
    id, title, summary, category, tags, version, sha256, size: data.length, url: `/api/skills/packages/${id}/${version}`,
  })),
})
const skillSignature = sign(null, Buffer.from(skillManifest), skillSigner).toString('base64')
const skillSubmissions = [] // { id, user, ...view }

function cookies(request) {
  const jar = {}
  for (const pair of (request.headers.cookie ?? '').split(';')) {
    const index = pair.indexOf('=')
    if (index > 0) jar[pair.slice(0, index).trim()] = pair.slice(index + 1).trim()
  }
  return jar
}

function send(response, status, body, headers = {}) {
  response.writeHead(status, { 'content-type': 'application/json', ...headers })
  response.end(JSON.stringify(body))
}

async function readJson(request) {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  const raw = Buffer.concat(chunks)
  const type = String(request.headers['content-type'] ?? '')
  if (type.startsWith('multipart/form-data')) {
    // An image edit: the text fields, and the media type and size of each `image[]` part.
    const form = await new Response(raw, { headers: { 'content-type': type } }).formData()
    const fields = Object.fromEntries([...form.entries()].filter(([, value]) => typeof value === 'string'))
    return { ...fields, images: form.getAll('image[]').filter(value => typeof value !== 'string').map(part => ({ type: part.type, size: part.size })) }
  }
  const text = raw.toString('utf8')
  if (text === '') return {}
  try { return JSON.parse(text) } catch { return {} }
}

function svg(markup, width, height) {
  const text = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${markup}</svg>`
  return `data:image/svg+xml;base64,${Buffer.from(text).toString('base64')}`
}

function grant(username, response, extraHeaders = {}) {
  const user = USERS[username]
  const refresh = random()
  const sid = random(8)
  const access = random()
  sessions.set(refresh, { sid, username })
  accessTokens.set(access, username)
  send(response, 200, {
    success: true, message: '',
    data: {
      access_token: access, token_type: 'Bearer', access_expires_at: now() + 900,
      user: { id: user.id, username, display_name: username === 'demo' ? 'Demo User' : 'Demo 2FA' },
      session: { sid, expires_at: now() + 30 * 86400 },
    },
  }, { 'set-cookie': `new_api_refresh=${refresh}; Path=/api/user/auth; Max-Age=2592000; HttpOnly; SameSite=Strict`, ...extraHeaders })
}

function bearerUser(request) {
  const header = request.headers.authorization ?? ''
  return header.startsWith('Bearer ') ? accessTokens.get(header.slice(7)) : undefined
}

function modelKey(request) {
  const header = request.headers.authorization ?? request.headers['x-api-key'] ?? ''
  const value = header.startsWith('Bearer ') ? header.slice(7) : header
  return apiKeys.find(key => `sk-${key.key}` === value && key.status === 1)
}

/**
 * Bill one model request the way the site does and log it: tokens at the model's ratio and the key group's ratio, or
 * a fixed price per request.
 * @returns the response header that carries the log's request id.
 */
function bill(key, model, promptTokens, completionTokens, at = now()) {
  const price = PRICING.find(entry => entry.model_name === model)
  const group = GROUP_RATIO[key.group] ?? 1
  let quota = 0
  if (price?.billing_mode === 'tiered_expr') {
    // The factors of the tier that bills this input length, in dollars per million tokens.
    const tiers = [...price.billing_expr.matchAll(/p \* ([\d.]+) \+ c \* ([\d.]+)/gu)]
    const [, input, output] = tiers.length > 1 && promptTokens > Number(/len <= (\d+)/u.exec(price.billing_expr)[1]) ? tiers[1] : tiers[0]
    quota = Math.round((promptTokens * input + completionTokens * output) / 1_000_000 * QUOTA_PER_UNIT * group)
  } else if (price?.quota_type === 1) quota = Math.round(price.model_price * QUOTA_PER_UNIT * group)
  else if (price !== undefined) quota = Math.round((promptTokens + completionTokens * price.completion_ratio) * price.model_ratio * group)
  const requestId = `${new Date(at * 1000).toISOString().replace(/\D/gu, '').slice(0, 14)}${random(4)}`
  logs.push({
    id: nextLogId++, user: key.user, created_at: at, type: 2, token_name: key.name, model_name: model, quota,
    prompt_tokens: promptTokens, completion_tokens: completionTokens, use_time: 1, request_id: requestId,
  })
  return { 'x-oneapi-request-id': requestId }
}

/** The logs of a user that a usage query selects, newest first. */
function selectLogs(username, query) {
  const number = name => (query.get(name) === null || query.get(name) === '' ? undefined : Number(query.get(name)))
  const type = number('type')
  const start = number('start_timestamp')
  const end = number('end_timestamp')
  const model = query.get('model_name') ?? ''
  const token = query.get('token_name') ?? ''
  return logs.filter(log => log.user === username
    && (type === undefined || type === 0 || log.type === type)
    && (start === undefined || log.created_at >= start) && (end === undefined || log.created_at <= end)
    && (model === '' || log.model_name === model) && (token === '' || log.token_name === token)).reverse()
}

function sumUsage(entries) {
  const total = { count: 0, quota: 0, token_used: 0 }
  for (const log of entries) {
    total.count++
    total.quota += log.quota
    total.token_used += log.prompt_tokens + log.completion_tokens
  }
  return total
}

/** The server's trace rules for the stricter slider policy. */
function traceValid(body, puzzle) {
  const trace = body.trace
  if ((body.interaction !== 'pointer' && body.interaction !== 'keyboard') || !Array.isArray(trace) || trace.length < 2 || trace.length > 256) return false
  const first = trace[0]
  const last = trace.at(-1)
  const elapsed = Date.now() - puzzle.createdAt
  if (first.x !== 0 || first.y !== 0 || first.t !== 0 || last.x !== body.x || last.t < 100 || last.t > 30000 || elapsed < 100 || last.t > elapsed + 100) return false
  let previous = -1
  for (const point of trace) {
    if (!Number.isInteger(point.x) || !Number.isInteger(point.y) || !Number.isInteger(point.t)) return false
    if (point.x < 0 || point.x > MASTER.width - TILE.width || point.y < -2 * MASTER.height || point.y > 2 * MASTER.height
      || point.t <= previous || (body.interaction === 'keyboard' && point.y !== 0)) return false
    previous = point.t
  }
  return true
}

/** The site's proof-of-work rule: SHA-256 of `<id>:<salt>:<nonce>` begins with enough zero bits; the nonce is decimal text. */
function proofValid(body, puzzle) {
  const bits = POW_BITS + (body.interaction === 'keyboard' ? 4 : 0)
  if (bits <= 0) return true
  if (typeof body.pow_nonce !== 'string' || !/^(?:0|[1-9][0-9]{0,15})$/u.test(body.pow_nonce)) return false
  let zeros = 0
  for (const byte of createHash('sha256').update(`${body.captcha_id}:${puzzle.salt}:${body.pow_nonce}`).digest()) {
    if (byte === 0) { zeros += 8; continue }
    zeros += Math.clz32(byte) - 24
    break
  }
  return zeros >= bits
}

/** The site also asks how the slider was moved and refuses a window that reports automation. */
function clientValid(body) {
  const pointers = body.interaction === 'keyboard' ? [''] : ['mouse', 'touch', 'pen']
  return pointers.includes(body.pointer_type) && body.automation === false && Array.isArray(body.trace) && body.trace.length <= 128
}

/** The text of one message's content, whether it is a string or a list of parts. */
function messageText(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map(part => part.text ?? '').join(' ')
  return ''
}

function lastUserText(messages) {
  const message = [...(messages ?? [])].reverse().find(item => item.role === 'user')
  const content = message?.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map(part => part.text ?? '').join(' ')
  return ''
}

/** A PNG of the given size: a diagonal color gradient with a darker frame, so a rendered copy is recognizable. */
function gradientPng(width, height, edited = false) {
  const rows = Buffer.alloc((width * 3 + 1) * height)
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1)
    for (let x = 0; x < width; x++) {
      const frame = x < 8 || y < 8 || x >= width - 8 || y >= height - 8
      const at = row + 1 + x * 3
      rows[at] = frame ? 40 : edited ? 230 : Math.round(255 * x / width)
      rows[at + 1] = frame ? 40 : edited ? Math.round(160 * y / height) + 60 : Math.round(255 * y / height)
      rows[at + 2] = frame ? 60 : edited ? Math.round(120 * x / width) : 200
    }
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const frame = Buffer.alloc(8)
    frame.writeUInt32BE(data.length, 0)
    frame.writeUInt32BE(crc32(body), 4)
    return Buffer.concat([frame.subarray(0, 4), body, frame.subarray(4)])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8)
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}

const COUNTS = { 两: 2, 二: 2, 三: 3, 四: 4, 几: 3, 多: 3 }

/**
 * The next step of the scripted image conversation, for a chat request whose latest request from the person asks for
 * images: call `generate_images` with one image, a batch, or an edit of the image the person attached or else of the
 * latest saved image, then show the saved files. Undefined for every other request.
 */
function imageStep(body) {
  const messages = Array.isArray(body.messages) ? body.messages : []
  // An Agent request carries reminders as further user text, so the person's request is the latest user text outside them.
  const said = item => messageText(item.content).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gu, ' ').trim()
  const at = messages.findLastIndex(item => item.role === 'user' && said(item) !== '')
  if (at < 0) return undefined
  const asked = said(messages[at])
  const editing = /改图|修改|编辑|改成|换成|edit/iu.test(asked)
  const batch = /批量|(\d+|[两二三四几多])张|batch/iu.exec(asked)
  if (!editing && batch === null && !/生图|画一|generate an image/iu.test(asked)) return undefined
  const offered = new Set((Array.isArray(body.tools) ? body.tools : []).map(tool => tool?.function?.name))
  // A request that offers no tool, such as the one that names the conversation, gets the plain reply.
  if (offered.size === 0) return undefined
  if (!offered.has('generate_images')) return { text: '这个会话没有可用的生图工具。' }
  const results = item => item.role === 'tool' ? messageText(item.content) : ''
  const since = messages.slice(at + 1)
  if (since.some(item => item.role === 'assistant' && Array.isArray(item.tool_calls) && item.tool_calls.some(call => call.function?.name === 'generate_images'))) {
    const result = since.map(results).filter(Boolean).at(-1) ?? ''
    const saved = [...result.matchAll(/Image saved to (.+?) \(image\//gu)].map(match => match[1])
    const missing = [...result.matchAll(/Not created: (.+)/gu)].map(match => match[1])
    if (saved.length === 0) return { text: `生成失败：${result}` }
    return {
      text: [`已生成 ${String(saved.length)} 张图片：`, ...saved.map((path, index) => `![图片 ${String(index + 1)}](<${path}>)`),
        ...missing.map(reason => `未生成：${reason}`)].join('\n\n'),
    }
  }
  if (editing) {
    // An image the person attached comes with the path of its read-only copy; otherwise the latest saved image is edited.
    const attached = /Normalized copy \(read-only[^)]*\): "([^"]+)"/u.exec(messageText(messages[at].content))?.[1]
    const earlier = messages.slice(0, at).map(results).join('\n')
    const source = attached ?? [...earlier.matchAll(/Image saved to (.+?) \(image\//gu)].at(-1)?.[1]
    if (source === undefined) return { text: '这个会话里还没有可以修改的图片。' }
    return { call: { name: 'generate_images', arguments: { images: [{ prompt: asked, references: [source], file_name: 'mock-edit' }] } } }
  }
  const count = batch === null ? 1 : Math.min(4, Math.max(2, Number(batch[1]) || COUNTS[batch[1]] || 3))
  const images = Array.from({ length: count }, (_, index) => ({ prompt: count === 1 ? asked : `${asked}（第 ${String(index + 1)} 张）`, size: '1024x1024', file_name: count === 1 ? 'mock-image' : `mock-batch-${String(index + 1)}` }))
  return { call: { name: 'generate_images', arguments: { images } } }
}

function replyText(model, prompt) {
  return `Mock Bob API reply from ${model}. You said: ${String(prompt).slice(0, 80)}`
}

function sse(response, headers = {}) {
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', ...headers })
  return (event, data) => { response.write(`${event === undefined ? '' : `event: ${event}\n`}data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`) }
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url, origin)
  const path = url.pathname
  const jar = cookies(request)
  response.on('finish', () => { console.log(`${request.method} ${path} -> ${response.statusCode}`) })
  try {
    if (request.method === 'PUT' && path === '/mock/groups') {
      groupFaults = { gone: [], without: {}, failing: {}, ...await readJson(request) }
      return send(response, 200, groupFaults)
    }
    if (request.method === 'GET' && path === '/api/status') {
      return send(response, 200, {
        success: true, message: '',
        data: {
          system_name: 'Mock Bob API', password_login_enabled: true, password_login_encryption_enabled: true,
          captcha_enabled: true, captcha_type: 'slide', slide_captcha_check: true, turnstile_check: false,
          quota_per_unit: QUOTA_PER_UNIT, quota_display_type: process.env.MOCK_CURRENCY === 'CNY' ? 'CNY' : 'USD', usd_exchange_rate: 7.3,
          bob_work_api_nodes: nodePort === undefined ? [] : [{ id: 'node-b', name: 'Mock node B', url: `http://127.0.0.1:${nodePort}` }],
        },
      })
    }
    if (request.method === 'GET' && path === '/api/pricing') {
      return send(response, 200, {
        success: true,
        data: PRICING.map(entry => ({ ...entry, enable_groups: GROUPS.filter(group => GROUP_MODELS[group].includes(entry.model_name)) })),
        group_ratio: GROUP_RATIO,
        auto_groups: ['default'],
      })
    }
    if (request.method === 'GET' && path === '/api/captcha/generate') {
      if (url.searchParams.get('action') !== 'login') return send(response, 200, { success: false, message: 'missing action' })
      const session = jar.new_api_slide_session ?? random(12)
      const id = random(12)
      const x = randomInt(110, MASTER.width - TILE.width - 10)
      const y = randomInt(30, MASTER.height - TILE.height - 30)
      const salt = random(16)
      puzzles.set(id, { x, y, session, createdAt: Date.now(), salt })
      const master = svg(
        `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8ec5fc"/><stop offset="1" stop-color="#e0c3fc"/></linearGradient></defs>`
        + `<rect width="100%" height="100%" fill="url(#g)"/><circle cx="60" cy="50" r="26" fill="#ffffff66"/><circle cx="230" cy="130" r="34" fill="#ffffff55"/>`
        + `<rect x="${x}" y="${y}" width="${TILE.width}" height="${TILE.height}" rx="6" fill="#00000066" stroke="#ffffff" stroke-width="2"/>`,
        MASTER.width, MASTER.height)
      const tile = svg(`<rect x="1" y="1" width="${TILE.width - 2}" height="${TILE.height - 2}" rx="6" fill="#4f7df5" stroke="#ffffff" stroke-width="2"/>`, TILE.width, TILE.height)
      return send(response, 200, {
        success: true, message: '',
        data: {
          captcha_id: id, master_image: master, tile_image: tile, master_width: MASTER.width, master_height: MASTER.height,
          tile_width: TILE.width, tile_height: TILE.height, thumb_display_x: 0, thumb_display_y: y, policy: 'strict', expires_in: 120,
          ...POW_BITS > 0 ? { pow_salt: salt, pow_bits: POW_BITS } : {},
        },
      }, { 'set-cookie': `new_api_slide_session=${session}; Path=/api; Max-Age=600; HttpOnly` })
    }
    if (request.method === 'POST' && path === '/api/captcha/verify') {
      const body = await readJson(request)
      const puzzle = puzzles.get(body.captcha_id)
      puzzles.delete(body.captcha_id)
      const good = puzzle !== undefined && puzzle.session === jar.new_api_slide_session && body.action === 'login'
        && Math.abs(body.x - puzzle.x) <= 5 && body.y === puzzle.y && traceValid(body, puzzle) && clientValid(body) && proofValid(body, puzzle)
      if (!good) return send(response, 200, { success: false, message: '验证失败，请重试' })
      const proof = random(12)
      proofs.add(proof)
      return send(response, 200, { success: true, message: '', expires_in: 90 }, { 'set-cookie': `new_api_slide_captcha_login=${proof}; Path=/api; Max-Age=90; HttpOnly` })
    }
    if (request.method === 'GET' && path === '/api/user/login/encryption-key') {
      return send(response, 200, { success: true, message: '', data: { enabled: true, kid: 'mock-key-1', public_key: publicKey } })
    }
    if (request.method === 'POST' && path === '/api/user/login') {
      const body = await readJson(request)
      const proof = jar.new_api_slide_captcha_login
      const proven = proof !== undefined && proofs.delete(proof) && jar.new_api_slide_session !== undefined
      if (!proven) return send(response, 200, { success: false, message: '请先完成滑块验证' })
      let password
      try {
        password = privateDecrypt({ key: keys.privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(String(body.password_encrypted), 'base64')).toString('utf8')
      } catch { return send(response, 200, { success: false, message: '密码解密失败' }) }
      const user = USERS[body.username]
      if (body.encryption_key_id !== 'mock-key-1' || user === undefined || password !== PASSWORD) return send(response, 200, { success: false, message: '用户名或密码错误' })
      if (user.twoFactor) {
        const flow = random()
        flows.set(flow, body.username)
        return send(response, 200, { success: true, message: '', data: { require_2fa: true, flow_token: flow, expires_at: now() + 300 } })
      }
      return grant(body.username, response)
    }
    if (request.method === 'POST' && path === '/api/user/login/2fa') {
      const body = await readJson(request)
      const username = flows.get(body.flow_token)
      if (username === undefined) return send(response, 200, { success: false, message: '验证已过期，请重新登录' })
      if (body.code !== SECOND_STEP_CODE) return send(response, 200, { success: false, message: '验证码错误' })
      flows.delete(body.flow_token)
      return grant(username, response)
    }
    if (request.method === 'POST' && path === '/api/user/auth/refresh') {
      if (request.headers.origin !== origin) return send(response, 403, { success: false, code: 'AUTH_ORIGIN_FORBIDDEN', message: 'origin' })
      const session = sessions.get(jar.new_api_refresh)
      if (session === undefined) return send(response, 401, { success: false, code: 'AUTH_UNAUTHORIZED', message: 'signed out' })
      const sid = request.headers['x-auth-session']
      if (sid !== undefined && sid !== session.sid) return send(response, 409, { success: false, code: 'AUTH_SESSION_MISMATCH', message: 'session' })
      sessions.delete(jar.new_api_refresh)
      return grant(session.username, response)
    }
    if (request.method === 'POST' && path === '/api/user/auth/logout') {
      sessions.delete(jar.new_api_refresh)
      return send(response, 200, { success: true, message: '' }, { 'set-cookie': 'new_api_refresh=; Path=/api/user/auth; Max-Age=0' })
    }
    if (path.startsWith('/api/skills/')) {
      const username = bearerUser(request)
      if (username === undefined) return send(response, 401, { success: false, message: 'unauthorized' })
      if (request.method === 'GET' && path === '/api/skills/catalog') {
        if (process.env.MOCK_SKILLS === 'off') return send(response, 404, { success: false, message: 'not found' })
        return send(response, 200, { success: true, message: '', data: { manifest: skillManifest, signature: skillSignature, key_id: SKILL_KEY.keyId } })
      }
      const download = /^\/api\/skills\/packages\/([^/]+)\/([^/]+)$/.exec(path)
      if (request.method === 'GET' && download !== null) {
        const release = SKILL_RELEASES.find(item => item.id === download[1] && item.version === download[2])
        if (release === undefined) return send(response, 404, { success: false, message: 'not found' })
        response.writeHead(200, { 'content-type': 'application/zip', 'content-length': String(release.data.length) })
        return response.end(release.data)
      }
      if (request.method === 'POST' && path === '/api/skills/submissions') {
        const chunks = []
        for await (const chunk of request) chunks.push(chunk)
        const form = await new Response(Buffer.concat(chunks), { headers: { 'content-type': String(request.headers['content-type'] ?? '') } }).formData()
        const file = form.get('file')
        const title = String(form.get('title') ?? '').trim()
        if (typeof file === 'string' || file === null || title === '') return send(response, 200, { success: false, message: '请选择技能包并填写标题' })
        const data = Buffer.from(await file.arrayBuffer())
        const view = {
          id: skillSubmissions.length + 1, user_id: USERS[username].id, username, title, summary: String(form.get('summary') ?? ''),
          category: String(form.get('category') ?? ''), tags: form.getAll('tags').flatMap(value => String(value).split(',')).filter(Boolean),
          skill_id: String(form.get('skill_id') ?? ''), version: String(form.get('version') || '1.0.0'), skill_name: String(form.get('skill_id') ?? ''),
          skill_description: '', sha256: createHash('sha256').update(data).digest('hex'), size: data.length, file_count: 1, has_scripts: false,
          status: 'pending', reject_reason: '', reviewed_at: 0, created_at: now(),
        }
        skillSubmissions.push(view)
        console.log(`[mock-bob-site] skill submission ${String(view.id)} "${title}" (${String(data.length)} bytes)`)
        return send(response, 200, { success: true, message: '', data: view })
      }
      if (request.method === 'GET' && path === '/api/skills/submissions/self') {
        const items = skillSubmissions.filter(item => item.username === username).reverse()
        return send(response, 200, { success: true, message: '', data: { page: 1, page_size: 100, total: items.length, items } })
      }
      return send(response, 404, { success: false, message: 'not found' })
    }
    if (path.startsWith('/api/user/') || path.startsWith('/api/token/') || path.startsWith('/api/log/') || path.startsWith('/api/data/')) {
      const username = bearerUser(request)
      if (username === undefined) return send(response, 401, { success: false, message: 'unauthorized' })
      const user = USERS[username]
      if (request.method === 'GET' && path === '/api/user/self') {
        return send(response, 200, { success: true, message: '', data: { id: user.id, username, display_name: username === 'demo' ? 'Demo User' : 'Demo 2FA', email: '', quota: 6_250_000, used_quota: 1_250_000, group: 'default' } })
      }
      if (request.method === 'GET' && path === '/api/user/self/groups') {
        const usable = GROUPS.filter(group => group !== '' && !groupFaults.gone.includes(group))
        const data = Object.fromEntries(usable.map(group => [group, { ratio: group === 'auto' ? '自动' : GROUP_RATIO[group], desc: `Mock group ${group}` }]))
        return send(response, 200, { success: true, message: '', data, order: usable })
      }
      if (request.method === 'GET' && path === '/api/user/self/models') {
        // MOCK_NO_SELF_MODELS=1 mimics a site without this listing, so the client prices models from /api/pricing.
        if (process.env.MOCK_NO_SELF_MODELS === '1') return send(response, 404, { success: false, message: 'not found' })
        const usd = (entry, group) => {
          const ratio = GROUP_RATIO[group] ?? 1
          if (entry.quota_type === 1) return { unit: 'request', request: entry.model_price * ratio }
          const input = entry.model_ratio * 2 * ratio
          return { unit: 'million-tokens', input, output: input * (entry.completion_ratio || 1) }
        }
        const models = PRICING.map((entry) => {
          const groups = GROUPS.filter(group => offeredBy(group).includes(entry.model_name))
          const auto = groups.includes('default') ? 'default' : undefined
          // The site names the billing mode of a model an expression prices and gives no price.
          if (entry.billing_mode === 'tiered_expr') {
            return { id: entry.model_name, groups, endpoints: ['openai'], billing_mode: entry.billing_mode, ...auto === undefined ? {} : { auto_group: auto } }
          }
          return {
            id: entry.model_name, groups, endpoints: ['openai'],
            ...auto === undefined ? {} : { auto_group: auto, price_group: auto, price: usd(entry, auto) },
            group_prices: Object.fromEntries(groups.map(group => [group, usd(entry, group)])),
          }
        }).filter(model => model.groups.length > 0)
        return send(response, 200, { success: true, message: '', data: { currency: 'USD', user_group: 'default', auto_groups: ['default'], models } })
      }
      if (request.method === 'GET' && path === '/api/log/self') {
        const page = Math.max(1, Number(url.searchParams.get('p') ?? 1))
        const size = Math.min(100, Math.max(1, Number(url.searchParams.get('page_size') ?? 10)))
        const selected = selectLogs(username, url.searchParams)
        const items = selected.slice((page - 1) * size, page * size).map(({ user: _owner, ...log }) => ({ ...log, username }))
        return send(response, 200, { success: true, message: '', data: { items, total: selected.length, page, page_size: size } })
      }
      if (request.method === 'GET' && path === '/api/log/self/stat') {
        return send(response, 200, { success: true, message: '', data: { quota: sumUsage(selectLogs(username, url.searchParams)).quota, rpm: 0, tpm: 0 } })
      }
      if (request.method === 'GET' && path === '/api/log/self/export') {
        // MOCK_NO_EXPORT=1 mimics a site where the administrator turned export off.
        if (process.env.MOCK_NO_EXPORT === '1') return send(response, 403, { success: false, message: '导出已关闭' })
        const selected = selectLogs(username, url.searchParams)
        response.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8' })
        for (const { user: _owner, ...log } of selected) response.write(`${JSON.stringify({ ...log, username })}\n`)
        return response.end(`${JSON.stringify({ success: true, message: '', data: { count: selected.length } })}\n`)
      }
      if (request.method === 'GET' && path === '/api/data/self') {
        const hours = new Map()
        for (const log of selectLogs(username, url.searchParams).reverse()) {
          const at = log.created_at - (log.created_at % 3600)
          const key = `${String(at)}/${log.model_name}`
          hours.set(key, [...hours.get(key) ?? [], log])
        }
        const data = [...hours.values()].map(entries => ({ model_name: entries[0].model_name, created_at: entries[0].created_at - (entries[0].created_at % 3600), user_id: user.id, username, ...sumUsage(entries) }))
        return send(response, 200, { success: true, message: '', data })
      }
      if (request.method === 'GET' && path === '/api/data/self/daily') {
        // MOCK_NO_DAILY=1 mimics a site without the daily endpoint, so the client sums the hourly usage.
        if (process.env.MOCK_NO_DAILY === '1') return send(response, 404, { success: false, message: 'not found' })
        const days = Number(url.searchParams.get('days'))
        const offset = Number(url.searchParams.get('tz_offset') ?? 0)
        if (!Number.isInteger(days) || days < 1 || days > 30) return send(response, 200, { success: false, message: 'days 须在 1 到 30 之间' })
        const dateOf = seconds => new Date((seconds + offset * 60) * 1000).toISOString().slice(0, 10)
        const today = dateOf(now())
        const first = dateOf(Date.parse(`${today}T00:00:00Z`) / 1000 - offset * 60 - (days - 1) * 86_400 + 43_200)
        const groups = new Map()
        const query = new URLSearchParams({ type: '2', token_name: url.searchParams.get('token_name') ?? '' })
        for (const log of selectLogs(username, query)) {
          const date = dateOf(log.created_at)
          if (date < first) continue
          const key = `${date}/${log.model_name}`
          groups.set(key, [...groups.get(key) ?? [], log])
        }
        const data = [...groups.values()].map(entries => ({ date: dateOf(entries[0].created_at), model_name: entries[0].model_name, ...sumUsage(entries) }))
        return send(response, 200, { success: true, message: '', data })
      }
      if (request.method === 'GET' && path === '/api/token/search') {
        const keyword = url.searchParams.get('keyword') ?? ''
        const items = apiKeys.filter(key => key.user === username && key.name.includes(keyword)).map(({ key: _secret, user: _owner, ...rest }) => rest)
        return send(response, 200, { success: true, message: '', data: { items, total: items.length, page: 1, page_size: 100 } })
      }
      if (request.method === 'GET' && path === '/api/token/') {
        const page = Math.max(1, Number(url.searchParams.get('p') ?? 1))
        const size = Math.max(1, Number(url.searchParams.get('page_size') ?? 10))
        const own = apiKeys.filter(key => key.user === username)
        // Like the site, a listing shows a masked key only.
        const items = own.slice((page - 1) * size, page * size).map(({ key: secret, user: _owner, ...rest }) => ({ ...rest, key: `${secret.slice(0, 4)}**********${secret.slice(-4)}` }))
        return send(response, 200, { success: true, message: '', data: { items, total: own.length, page, page_size: size } })
      }
      if (request.method === 'POST' && path === '/api/token/') {
        const body = await readJson(request)
        // MOCK_UNGROUPED_KEYS=1 creates keys without a group, like keys made before the client asked for one.
        const group = process.env.MOCK_UNGROUPED_KEYS === '1' ? '' : typeof body.group === 'string' ? body.group : ''
        if (!GROUPS.includes(group)) return send(response, 200, { success: false, message: `分组 ${group} 不可用` })
        apiKeys.push({ id: nextKeyId++, user: username, name: String(body.name), key: random(24), status: 1, expired_time: -1, unlimited_quota: true, remain_quota: 0, group })
        return send(response, 200, { success: true, message: '' })
      }
      if (request.method === 'PUT' && path === '/api/token/') {
        const body = await readJson(request)
        const key = apiKeys.find(item => item.id === body.id && item.user === username)
        if (key === undefined) return send(response, 200, { success: false, message: '令牌不存在' })
        if (typeof body.group !== 'string' || !GROUPS.includes(body.group)) return send(response, 200, { success: false, message: '您的账号无权使用该分组' })
        // Like the site, a whole-key update replaces every setting with the value sent, missing ones included.
        Object.assign(key, { name: String(body.name ?? ''), expired_time: body.expired_time ?? 0, unlimited_quota: body.unlimited_quota === true, remain_quota: body.remain_quota ?? 0, group: body.group })
        return send(response, 200, { success: true, message: '' })
      }
      const match = /^\/api\/token\/(\d+)(\/key|\/group)?$/u.exec(path)
      if (match !== null) {
        const key = apiKeys.find(item => item.id === Number(match[1]) && item.user === username)
        if (key === undefined) return send(response, 200, { success: false, message: '令牌不存在' })
        if (match[2] === '/group') {
          // MOCK_NO_GROUP_ROUTE=1 mimics a site without the group-only operation.
          if (request.method !== 'PATCH' || process.env.MOCK_NO_GROUP_ROUTE === '1') return send(response, 404, { success: false, message: 'not found' })
          const body = await readJson(request)
          if (typeof body.group !== 'string' || body.group === '' || !GROUPS.includes(body.group)) return send(response, 200, { success: false, message: '您的账号无权使用该分组' })
          key.group = body.group
          return send(response, 200, { success: true, message: '' })
        }
        if (match[2] === undefined && request.method === 'GET') {
          const { key: _secret, user: _owner, ...rest } = key
          return send(response, 200, { success: true, message: '', data: rest })
        }
        if (match[2] === '/key' && request.method === 'POST') return send(response, 200, { success: true, message: '', data: { key: key.key } })
      }
    }
    if (path.startsWith('/v1/')) {
      const used = modelKey(request)
      if (used === undefined) return send(response, 401, { error: { message: 'invalid api key', type: 'authentication_error' } })
      // The site refuses a key whose group is gone on every path of the model API, the model listing included.
      if (groupFaults.gone.includes(used.group)) return send(response, 403, { error: { message: `无权访问 ${used.group} 分组`, type: 'new_api_error' } })
      if (request.method === 'GET' && path === '/v1/models') {
        // The account's own group offers no model; a key lists the models of the group it carries.
        const offered = MODELS.filter(model => offeredBy(used.group).includes(model.id))
        return send(response, 200, { object: 'list', success: true, data: offered.map(model => ({ ...model, object: 'model', created: 1 })) })
      }
      const body = await readJson(request)
      if (request.method === 'POST' && ['/v1/chat/completions', '/v1/messages', '/v1/responses'].includes(path)) {
        const refuse = (status, message) => send(response, status, { error: { message, type: 'new_api_error', code: 'mock_group_fault' } })
        const failing = groupFaults.failing[used.group]
        if (failing !== undefined) return refuse(failing, `mock upstream of ${used.group} answered ${String(failing)}`)
        if (used.group !== '' && !offeredBy(used.group).includes(body.model)) return refuse(503, `分组 ${used.group} 下模型 ${String(body.model)} 无可用渠道`)
      }
      const edit = path === '/v1/images/edits'
      if (request.method === 'POST' && (path === '/v1/images/generations' || edit)) {
        const what = edit ? `image edit with ${String(body.images?.length ?? 0)} reference(s)` : 'image request'
        const refuse = (status, message) => {
          console.log(`[mock-bob-site] ${what} for ${String(body.model)} -> HTTP ${String(status)}`)
          return send(response, status, { error: { message, type: 'new_api_error' } })
        }
        if (!GROUP_MODELS[used.group].includes(body.model) || !/^gpt-image/u.test(String(body.model))) return refuse(503, `分组 ${used.group} 下模型 ${String(body.model)} 无可用渠道`)
        if (typeof body.prompt !== 'string' || body.prompt === '') return refuse(400, 'prompt is required')
        if (edit && (body.images?.length ?? 0) === 0) return refuse(400, 'image is required')
        if (edit && body.images.some(part => !/^image\/(?:png|jpeg|webp)$/u.test(part.type))) return refuse(400, 'unsupported image type')
        if (imageFailures > 0) {
          imageFailures--
          return refuse(503, 'upstream image channel is busy')
        }
        const [width, height] = /^(\d+)x(\d+)$/u.exec(String(body.size))?.slice(1).map(Number) ?? [512, 512]
        console.log(`[mock-bob-site] ${what} for ${String(body.model)} -> HTTP 200`)
        return send(response, 200, { created: now(), data: [{ b64_json: gradientPng(Math.min(width, 1536) / 4, Math.min(height, 1536) / 4, edit).toString('base64') }] }, bill(used, body.model, 0, 0))
      }
      if (request.method === 'POST' && path === '/v1/chat/completions') {
        const billed = bill(used, body.model, 12, 9)
        const step = imageStep(body)
        const text = step?.text ?? replyText(body.model, lastUserText(body.messages))
        if (step?.call !== undefined) {
          const call = { id: `call_${random(6)}`, type: 'function', function: { name: step.call.name, arguments: JSON.stringify(step.call.arguments) } }
          if (body.stream !== true) {
            return send(response, 200, {
              id: 'chatcmpl-mock', object: 'chat.completion', created: now(), model: body.model,
              choices: [{ index: 0, message: { role: 'assistant', content: null, tool_calls: [call] }, finish_reason: 'tool_calls' }],
              usage: { prompt_tokens: 12, completion_tokens: 9, total_tokens: 21 },
            }, billed)
          }
          const emit = sse(response, billed)
          const chunk = (delta, finish = null) => ({ id: 'chatcmpl-mock', object: 'chat.completion.chunk', created: now(), model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] })
          emit(undefined, chunk({ role: 'assistant', content: null, tool_calls: [{ index: 0, ...call }] }))
          emit(undefined, chunk({}, 'tool_calls'))
          emit(undefined, { id: 'chatcmpl-mock', object: 'chat.completion.chunk', created: now(), model: body.model, choices: [], usage: { prompt_tokens: 12, completion_tokens: 9, total_tokens: 21 } })
          emit(undefined, '[DONE]')
          return response.end()
        }
        if (body.stream !== true) {
          return send(response, 200, {
            id: 'chatcmpl-mock', object: 'chat.completion', created: now(), model: body.model,
            choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 12, completion_tokens: 9, total_tokens: 21 },
          }, billed)
        }
        const emit = sse(response, billed)
        const chunk = (delta, finish = null) => ({ id: 'chatcmpl-mock', object: 'chat.completion.chunk', created: now(), model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] })
        emit(undefined, chunk({ role: 'assistant', content: '' }))
        for (const word of text.split(' ')) emit(undefined, chunk({ content: `${word} ` }))
        emit(undefined, chunk({}, 'stop'))
        emit(undefined, { id: 'chatcmpl-mock', object: 'chat.completion.chunk', created: now(), model: body.model, choices: [], usage: { prompt_tokens: 12, completion_tokens: 9, total_tokens: 21 } })
        emit(undefined, '[DONE]')
        return response.end()
      }
      if (request.method === 'POST' && path === '/v1/messages') {
        const billed = bill(used, body.model, 12, 9)
        const text = replyText(body.model, lastUserText(body.messages))
        const message = { id: 'msg_mock', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 12, output_tokens: 1 } }
        if (body.stream !== true) {
          return send(response, 200, { ...message, content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 12, output_tokens: 9 } }, billed)
        }
        const emit = sse(response, billed)
        emit('message_start', { type: 'message_start', message })
        emit('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
        for (const word of text.split(' ')) emit('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `${word} ` } })
        emit('content_block_stop', { type: 'content_block_stop', index: 0 })
        emit('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 9 } })
        emit('message_stop', { type: 'message_stop' })
        return response.end()
      }
      if (request.method === 'POST' && path === '/v1/responses') {
        const inputTokens = body.model === 'gpt-6-sol' ? Math.ceil(JSON.stringify(body).length / 4) : 12
        const billed = bill(used, body.model, inputTokens, 9)
        console.log(`responses ${body.model}: ${String(inputTokens)} input tokens${JSON.stringify(body).includes('CONTEXT CHECKPOINT COMPACTION') ? ' (summary)' : ''}`)
        const input = Array.isArray(body.input) ? body.input : [{ role: 'user', content: body.input }]
        const text = replyText(body.model, lastUserText(input.map(item => ({ role: item.role, content: Array.isArray(item.content) ? item.content : item.content }))))
        const item = { id: 'msg_mock', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }
        const base = { id: 'resp_mock', object: 'response', created_at: now(), model: body.model, status: 'in_progress', output: [] }
        const done = { ...base, status: 'completed', output: [item], usage: { input_tokens: inputTokens, output_tokens: 9, total_tokens: inputTokens + 9, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } }
        if (body.stream !== true) return send(response, 200, done, billed)
        const emit = sse(response, billed)
        let sequence = 0
        const event = (type, data) => { emit(type, { type, sequence_number: sequence++, ...data }) }
        event('response.created', { response: base })
        event('response.in_progress', { response: base })
        event('response.output_item.added', { output_index: 0, item: { ...item, status: 'in_progress', content: [] } })
        event('response.content_part.added', { item_id: item.id, output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } })
        for (const word of text.split(' ')) event('response.output_text.delta', { item_id: item.id, output_index: 0, content_index: 0, delta: `${word} ` })
        event('response.output_text.done', { item_id: item.id, output_index: 0, content_index: 0, text })
        event('response.content_part.done', { item_id: item.id, output_index: 0, content_index: 0, part: item.content[0] })
        event('response.output_item.done', { output_index: 0, item })
        event('response.completed', { response: done })
        return response.end()
      }
    }
    return send(response, 404, { success: false, message: `no route for ${request.method} ${path}` })
  } catch (error) {
    console.error('mock site error', error)
    return send(response, 500, { success: false, message: 'mock site error' })
  }
})

server.listen(port, '127.0.0.1', () => { console.log(`mock Bob API site listening on ${origin}`) })
if (nodePort !== undefined) {
  createServer((request, response) => { server.emit('request', request, response) })
    .listen(nodePort, '127.0.0.1', () => { console.log(`mock model API node listening on http://127.0.0.1:${String(nodePort)}`) })
}
