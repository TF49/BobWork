// Checks whether a runtime can host a per-project memory index:
// node:sqlite build options, FTS5 tokenizers, extension loading, Chinese word
// segmentation, a small recall evaluation and query latency at 10,000 entries.
// Usage: probe.mjs <work-dir> <label>
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'

const [workDir, label] = process.argv.slice(2)
if (!workDir || !label) throw new Error('usage: probe.mjs <work-dir> <label>')
mkdirSync(workDir, { recursive: true })

const warnings = []
process.on('warning', w => warnings.push(`${w.name}: ${w.message}`))
const { DatabaseSync } = await import('node:sqlite')

const result = { label }
const log = (...a) => console.log(...a)

// ---------- Runtime ----------
result.runtime = {
  execPath: process.execPath.replace(homedir(), '~'),
  node: process.versions.node,
  electron: process.versions.electron ?? null,
  icu: process.versions.icu,
  unicode: process.versions.unicode,
  sqlite: process.versions.sqlite ?? null,
  segmenterLocales: Intl.Segmenter.supportedLocalesOf(['zh', 'zh-CN', 'zh-TW', 'ja', 'en']),
}
log(`== ${label} ==`)
log('runtime', JSON.stringify(result.runtime))

// ---------- SQLite build ----------
const probe = new DatabaseSync(':memory:')
const version = probe.prepare('select sqlite_version() as v').get().v
const options = probe.prepare('pragma compile_options').all().map(r => r.compile_options)
result.sqlite = { version, options }
log('sqlite', version)
log('compile options of interest:', options.filter(o => /FTS|ICU|LOAD_EXT|JSON|RTREE|MATH|THREADSAFE|STAT4|SOUNDEX|SESSION|GEOPOLY|MAX_VARIABLE|DEFAULT_FOREIGN/.test(o)).join(', '))

const tokenizers = {}
for (const [name, sql] of [
  ['fts5 unicode61', "create virtual table t using fts5(b, tokenize='unicode61')"],
  ['fts5 unicode61 remove_diacritics 2', "create virtual table t using fts5(b, tokenize='unicode61 remove_diacritics 2')"],
  ['fts5 unicode61 tokenchars _', "create virtual table t using fts5(b, tokenize=\"unicode61 tokenchars '_'\")"],
  ['fts5 porter unicode61', "create virtual table t using fts5(b, tokenize='porter unicode61')"],
  ['fts5 ascii', "create virtual table t using fts5(b, tokenize='ascii')"],
  ['fts5 trigram', "create virtual table t using fts5(b, tokenize='trigram')"],
  ['fts5 trigram case_sensitive 0 remove_diacritics 1', "create virtual table t using fts5(b, tokenize='trigram case_sensitive 0 remove_diacritics 1')"],
  ['fts5 icu', "create virtual table t using fts5(b, tokenize='icu')"],
  ['fts4 simple', "create virtual table t using fts4(b)"],
  ['fts4 icu', "create virtual table t using fts4(b, tokenize=icu)"],
  ['fts3 simple', "create virtual table t using fts3(b)"],
  ['rtree', "create virtual table t using rtree(id, a, b)"],
]) {
  try { probe.exec(sql); tokenizers[name] = 'ok' } catch (e) { tokenizers[name] = `error: ${e.message}` }
  try { probe.exec('drop table if exists t') } catch {}
}
result.sqlite.tokenizers = tokenizers
log('tokenizers', JSON.stringify(tokenizers, null, 1))

// Behaviour of the stock tokenizers on Chinese text.
probe.exec("create virtual table u using fts5(b, tokenize='unicode61')")
probe.exec("create virtual table g using fts5(b, tokenize='trigram')")
const sample = '开发端口固定为 3100，端口被占用时直接报错。DSH_HOME 必须独立'
probe.prepare('insert into u values (?)').run(sample)
probe.prepare('insert into g values (?)').run(sample)
const count = (sql, ...p) => { try { return probe.prepare(sql).all(...p).length } catch (e) { return `error: ${e.message}` } }
result.sqlite.behaviour = {
  'unicode61 MATCH 端口': count('select 1 from u where u match ?', '"端口"'),
  'unicode61 MATCH 开发端口固定为': count('select 1 from u where u match ?', '"开发端口固定为"'),
  'unicode61 MATCH 开发端口固定为 (prefix 开发*)': count('select 1 from u where u match ?', '"开发"*'),
  'unicode61 MATCH DSH_HOME': count('select 1 from u where u match ?', '"DSH_HOME"'),
  'unicode61 MATCH dsh (underscore splits)': count('select 1 from u where u match ?', '"dsh"'),
  'trigram MATCH 端口 (2 chars)': count('select 1 from g where g match ?', '"端口"'),
  'trigram MATCH 端口被 (3 chars)': count('select 1 from g where g match ?', '"端口被"'),
  'trigram MATCH dsh_home (case)': count('select 1 from g where g match ?', '"dsh_home"'),
  'trigram LIKE %端口%': count("select 1 from g where b like '%端口%'"),
  'trigram LIKE %端%': count("select 1 from g where b like '%端%'"),
}
log('behaviour', JSON.stringify(result.sqlite.behaviour, null, 1))

// Extension loading and other APIs a plugin would use.
const api = {}
try {
  const d = new DatabaseSync(':memory:', { allowExtension: true })
  api.loadExtensionMethod = typeof d.loadExtension
  try { d.loadExtension('memprobe-no-such-extension'); api.loadMissing = 'loaded?!' } catch (e) { api.loadMissing = `${e.code ?? ''} ${e.message}`.trim() }
  d.close()
} catch (e) { api.allowExtension = `error: ${e.message}` }
try {
  const d = new DatabaseSync(':memory:')
  try { d.loadExtension('memprobe-no-such-extension'); api.loadWithoutAllow = 'loaded?!' } catch (e) { api.loadWithoutAllow = `${e.code ?? ''} ${e.message}`.trim() }
  api.functionMethod = typeof d.function
  api.aggregateMethod = typeof d.aggregate
  d.function('recency', (days) => Math.pow(0.5, days / 30))
  api.userFunction = d.prepare('select recency(30) as r').get().r
  d.close()
} catch (e) { api.other = `error: ${e.message}` }
const filePath = join(workDir, `${label}-wal.db`)
try {
  const d = new DatabaseSync(filePath)
  api.walMode = d.prepare('pragma journal_mode=wal').get().journal_mode
  d.close()
} catch (e) { api.walMode = `error: ${e.message}` }
result.sqlite.api = api
log('api', JSON.stringify(api, null, 1))

// ---------- Segmentation ----------
const seg = new Intl.Segmenter('zh', { granularity: 'word' })
const segWords = s => [...seg.segment(s)].filter(x => x.isWordLike).map(x => x.segment.toLowerCase())
const samples = [
  '开发端口固定为 3100，端口被占用时直接报错',
  '上下文压缩在用到窗口的 80% 时触发',
  '本地 bob-api 服务端登录后返回 access_token',
  '中文全文检索不能直接用 unicode61 分词器',
  '推荐模型列表要读取最新的 GPT、Claude、Kimi 模型',
  '生图工具的 file_name 最长 64 个字符',
  '启动开发版桌面应用时必须设置独立的 DSH_HOME',
  '用户决定暂时不给 1M 上下文的模型加压缩上限',
  '默认使用分组名为 auto 的 API 密钥',
  '不要按进程名结束进程，只按记录的 PID 结束',
]
result.segmentation = samples.map(s => segWords(s).join(' | '))
log('segmentation:')
for (const line of result.segmentation) log('  ' + line)

// ---------- Recall evaluation ----------
const memories = {
  m01: '开发端口固定为 3100，Vite 设置了 strictPort，端口被占用时直接报错，不会换端口。',
  m02: '不要按进程名结束进程（例如 pkill node），只按记录的 PID 或监听端口查到的 PID 结束。',
  m03: 'Node 和 Go 工具链都装在仓库的 .tooling 目录，命令前要把 .tooling/node/bin 加到 PATH。',
  m04: '启动开发版桌面应用时必须设置独立的 DSH_HOME 和 DSH_DESKTOP_USER_DATA_DIR，不能碰用户真实的 ~/.dsh。',
  m05: '本地 bob-api 服务端登录后返回 access_token，管理接口要带 Authorization: Bearer 和 New-Api-User 两个请求头，只带 Cookie 会 401。',
  m06: '生图工具的 file_name 最长 64 个字符，只取第一个点之前的部分作为文件名。',
  m07: '模型的上下文窗口优先用站点 /v1/models 返回的 context_length，其次用 pi-ai 内置目录，最后才用路由默认值。',
  m08: '上下文压缩在用到窗口的 80% 时触发，压缩后保留约 16% 的原文。',
  m09: '用户决定暂时不给 1M 上下文的模型加压缩上限。',
  m10: '发布前要跑 pnpm typecheck、test:security 和 cargo test，Rust 测试必须单线程运行。',
  m11: '提交信息遵循 Conventional Commits，例如 fix(cursor): 或 feat(agent):。',
  m12: '不要提交 dist/、release/、安装包、打包的运行时二进制和签名密钥。',
  m13: '用户偏好：回复用中文，进度说明要简短。',
  m14: 'bob-api 仓库有别人（Codex）同时在改，修改前先读 EDIT_LOG.md 和 REQUIREMENT_LOG.md，改完记录一条。',
  m15: 'bob-api 涉及数据库结构的改动要在 SQLite、MySQL、PostgreSQL 三种数据库上验证。',
  m16: '登录由用户本人完成，不要替用户输入密码，也不要处理站点的验证码。',
  m17: 'models.dev 的目录每 24 小时同步一次，失败 10 分钟后重试，可以用 MODEL_LIMITS_SYNC_ENABLED=false 关闭。',
  m18: '截图和 UI 自动化脚本放在 scratchpad/tools，eval.mjs 通过远程调试端口执行页面脚本。',
  m19: '真实站点的生图请求会消耗额度，测试要尽量少，并告诉用户用了几次。',
  m20: '欢迎界面的产品名改为 Bob Work，意见反馈和去充值入口已经去掉。',
  m21: '推荐模型列表要从账号的模型列表里读取最新的 GPT、Claude、Kimi、GLM、DeepSeek 模型，不要写死旧型号。',
  m22: '默认使用分组名为 auto 的 API 密钥；读不到模型列表时提示用户登录。',
  m23: 'Harness 的会话存放在 $DSH_HOME/sessions 下，按 cwd 分目录，文件是 zstd 压缩的 JSONL。',
  m24: 'session-search 插件默认关闭，因为它会给每次请求多加 5 个工具定义。',
  m25: '中文全文检索不能直接用 unicode61 分词器，连续汉字会被当成一个词。',
  m26: 'FTS5 的 trigram 分词器查询词少于 3 个字符时不会命中，两个字的词要用 LIKE 兜底。',
  m27: 'Electron 版本是 44，宿主进程以 ELECTRON_RUN_AS_NODE 模式运行。',
  m28: '图片编辑时模型如果被拒绝后重试，可能会丢掉参考图，导致多花额度。',
  m29: '遥测默认要关闭，不能把用户数据发到第三方服务。',
  m30: 'Kimi 模型曾经把一长串说明塞进 file_name，导致尺寸和参考图参数丢失。',
  m31: '编译 Go 服务端：GOTOOLCHAIN=local，GOWORK=off，GOPATH 和 GOCACHE 都放在 .tooling 下。',
  m32: '本地模拟站点 mock-bob-site.mjs 跑在 8799 端口，需要 BOB_WORK_ALLOW_LOOPBACK_HTTP=1 才能用 http。',
  m33: '开发版应用的渲染进程调试端口是 9334，主进程 9341，宿主 9342。',
  m34: '下载文件前要先征得用户同意，下载的东西不能直接执行。',
  m35: '测试在默认工作区生成的文件，测试结束后要删除。',
  m36: '翻译配对：中英文 README 要逐行对齐，改完运行 verify-translation-pairing。',
  m37: '工具目录文档 docs/tool-catalog.md 由 gen-tool-catalog 生成，不要手改。',
  m38: 'bob-api 开启 MEMORY_CACHE_ENABLED=true 时，修改渠道后要等缓存刷新。',
  m39: '部署到生产环境还没有做，服务端改动目前都没提交。',
  m40: 'The image tool saves files under generated-images in the workspace, with the extension of the returned format.',
  m41: 'Use corepack pnpm, not a global pnpm; COREPACK_ENABLE_DOWNLOAD_PROMPT=0 avoids the prompt.',
  m42: 'exactOptionalPropertyTypes is on, so optional fields need an explicit | undefined.',
}
// [query, expected ids, kind]. K2: two-character Chinese word; K3: longer
// Chinese word; ID: identifier or English term; S: question in a sentence;
// P: paraphrase or other language, words absent from the memory.
const queries = [
  ['端口', ['m01', 'm32', 'm33'], 'K2'],
  ['登录', ['m05', 'm16', 'm22'], 'K2'],
  ['缓存', ['m38'], 'K2'],
  ['遥测', ['m29'], 'K2'],
  ['额度', ['m19', 'm28'], 'K2'],
  ['截图', ['m18'], 'K2'],
  ['密钥', ['m12', 'm22'], 'K2'],
  ['压缩', ['m08', 'm09', 'm23'], 'K2'],
  ['部署', ['m39'], 'K2'],
  ['验证', ['m15', 'm16'], 'K2'],
  ['上下文窗口', ['m07'], 'K3'],
  ['文件名', ['m06'], 'K3'],
  ['验证码', ['m16'], 'K3'],
  ['数据库', ['m15'], 'K3'],
  ['分词器', ['m25', 'm26'], 'K3'],
  ['模型列表', ['m21', 'm22'], 'K3'],
  ['工作区', ['m35'], 'K3'],
  ['工具链', ['m03'], 'K3'],
  ['DSH_HOME', ['m04', 'm23'], 'ID'],
  ['access_token', ['m05'], 'ID'],
  ['trigram', ['m26'], 'ID'],
  ['ELECTRON_RUN_AS_NODE', ['m27'], 'ID'],
  ['file_name', ['m06', 'm30'], 'ID'],
  ['corepack', ['m41'], 'ID'],
  ['3100', ['m01'], 'ID'],
  ['Conventional Commits', ['m11'], 'ID'],
  ['generated-images', ['m40'], 'ID'],
  ['开发服务器用哪个端口', ['m01'], 'S'],
  ['怎么结束卡住的进程', ['m02'], 'S'],
  ['Go 服务端怎么编译', ['m31'], 'S'],
  ['管理接口为什么返回 401', ['m05'], 'S'],
  ['上下文用到多少时会触发压缩', ['m08'], 'S'],
  ['提交信息用什么格式', ['m11'], 'S'],
  ['中文搜索为什么搜不到', ['m25'], 'S'],
  ['用户喜欢用什么语言回复', ['m13'], 'S'],
  ['下载的文件能直接运行吗', ['m34'], 'S'],
  ['上线', ['m39'], 'P'],
  ['杀进程', ['m02'], 'P'],
  ['费用', ['m19', 'm28'], 'P'],
  ['隐私', ['m29'], 'P'],
  ['埋点', ['m29'], 'P'],
  ['kill process by name', ['m02'], 'P'],
  ['图片保存在哪个目录', ['m40'], 'P'],
]

const HAN = /\p{Script=Han}/u
const unique = a => [...new Set(a)]
const quote = t => `"${t.replaceAll('"', '""')}"`
const escLike = t => t.replace(/[\\%_]/g, c => '\\' + c)
const isSingleHan = t => [...t].length === 1 && HAN.test(t)
// Overlapping two-character grams for runs of Han characters; other words as they are.
function bigramTokens(s) {
  const tokens = []
  for (const run of s.toLowerCase().match(/\p{Script=Han}+|[\p{L}\p{N}_]+/gu) ?? []) {
    const chars = [...run]
    if (!HAN.test(chars[0])) { tokens.push(run); continue }
    if (chars.length === 1) { tokens.push(run); continue }
    for (let i = 0; i + 1 < chars.length; i++) tokens.push(chars[i] + chars[i + 1])
  }
  return tokens
}
const rawTerms = q => unique(q.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [])
const segTerms = q => unique(segWords(q)).filter(t => !isSingleHan(t))
const bigramTerms = q => unique(bigramTokens(q)).filter(t => !isSingleHan(t))
// Segmenter words, with runs of single Han characters kept as a phrase, so a
// word the segmenter splits (端 | 口) still matches the same split in a memory.
function segPhraseTerms(q) {
  const terms = []
  let run = []
  const flush = () => { if (run.length >= 2) terms.push(run.join(' ')); run = [] }
  for (const w of segWords(q)) { if (isSingleHan(w)) run.push(w); else { flush(); terms.push(w) } }
  flush()
  return unique(terms)
}

function buildIndex(db, docs) {
  db.exec(`
    create virtual table raw using fts5(id unindexed, body, tokenize='unicode61');
    create virtual table seg using fts5(id unindexed, body, tokenize='unicode61');
    create virtual table bi using fts5(id unindexed, body, tokenize='unicode61');
    create virtual table tri using fts5(id unindexed, body, tokenize='trigram');`)
  const ins = Object.fromEntries(['raw', 'seg', 'bi', 'tri'].map(t => [t, db.prepare(`insert into ${t}(id, body) values (?, ?)`)]))
  db.exec('begin')
  for (const [id, text] of docs) {
    ins.raw.run(id, text)
    ins.seg.run(id, segWords(text).join(' '))
    ins.bi.run(id, bigramTokens(text).join(' '))
    ins.tri.run(id, text)
  }
  db.exec('commit')
}

function makeSearch(db) {
  const fts = (table, terms) => terms.length === 0 ? [] : db.prepare(`select id from ${table} where ${table} match ? order by bm25(${table}) limit 10`).all(terms.map(quote).join(' OR ')).map(r => r.id)
  const triMatch = db.prepare('select id from tri where tri match ?')
  const triLike = db.prepare("select id from tri where body like ? escape '\\'")
  function trigram(q) {
    const scores = new Map()
    for (const t of segTerms(q)) {
      const len = [...t].length
      const rows = len >= 3 ? triMatch.all(quote(t)) : triLike.all(`%${escLike(t)}%`)
      for (const r of rows) scores.set(r.id, (scores.get(r.id) ?? 0) + len)
    }
    return [...scores].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 10).map(x => x[0])
  }
  const rrf = (...lists) => {
    const s = new Map()
    for (const l of lists) l.forEach((id, i) => s.set(id, (s.get(id) ?? 0) + 1 / (60 + i + 1)))
    return [...s].sort((a, b) => b[1] - a[1]).slice(0, 10).map(x => x[0])
  }
  return {
    'S1 unicode61 原文': q => fts('raw', rawTerms(q)),
    'S2 Segmenter 预分词': q => fts('seg', segTerms(q)),
    'S2b Segmenter+单字短语': q => fts('seg', segPhraseTerms(q)),
    'S5b RRF(S2b,S4)': q => rrf(fts('seg', segPhraseTerms(q)), trigram(q)),
    'S3 二元切分': q => fts('bi', bigramTerms(q)),
    'S4 trigram+LIKE': trigram,
    'S5 RRF(S2,S4)': q => rrf(fts('seg', segTerms(q)), trigram(q)),
    'S6 RRF(S3,S4)': q => rrf(fts('bi', bigramTerms(q)), trigram(q)),
  }
}

const evalDb = new DatabaseSync(':memory:')
buildIndex(evalDb, Object.entries(memories))
const strategies = makeSearch(evalDb)
const kinds = ['K2', 'K3', 'ID', 'S', 'P']
result.eval = {}
for (const [name, search] of Object.entries(strategies)) {
  const rows = queries.map(([q, expected, kind]) => {
    const ranked = search(q)
    const first = ranked.findIndex(id => expected.includes(id))
    return { q, kind, top3: ranked.slice(0, 3), hit1: first === 0, hit3: first >= 0 && first < 3, rr: first >= 0 ? 1 / (first + 1) : 0 }
  })
  const agg = rs => ({ n: rs.length, hit1: rs.filter(r => r.hit1).length, hit3: rs.filter(r => r.hit3).length, mrr: +(rs.reduce((a, r) => a + r.rr, 0) / rs.length).toFixed(3) })
  result.eval[name] = {
    all: agg(rows),
    byKind: Object.fromEntries(kinds.map(k => [k, agg(rows.filter(r => r.kind === k))])),
    misses: rows.filter(r => !r.hit3).map(r => `${r.kind} ${r.q} → [${r.top3.join(',')}]`),
  }
}
log('\nrecall (hit@3 / n, by kind; MRR overall):')
for (const [name, e] of Object.entries(result.eval)) {
  log(`  ${name.padEnd(22)} all ${e.all.hit3}/${e.all.n} mrr ${e.all.mrr} | ` + kinds.map(k => `${k} ${e.byKind[k].hit3}/${e.byKind[k].n}`).join('  '))
}
for (const name of ['S2b Segmenter+单字短语', 'S3 二元切分', 'S5b RRF(S2b,S4)', 'S6 RRF(S3,S4)']) {
  log(`  misses of ${name}: ${result.eval[name].misses.join('; ') || 'none'}`)
}

// ---------- Scale: 10,000 entries in a file database ----------
let seed = 42
const rand = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
const texts = Object.values(memories)
const N = 10_000
const synthetic = []
for (let i = 0; i < N; i++) {
  const a = texts[Math.floor(rand() * texts.length)]
  const b = texts[Math.floor(rand() * texts.length)]
  synthetic.push([`x${i}`, `${a.slice(0, Math.ceil(a.length / 2))}${b.slice(Math.floor(b.length / 2))} 编号 ${i}`])
}
let t0 = performance.now()
for (const [, text] of synthetic) segWords(text)
const segMs = performance.now() - t0
const scalePath = join(workDir, `${label}-scale.db`)
rmSync(scalePath, { force: true })
const scaleDb = new DatabaseSync(scalePath)
scaleDb.exec('pragma journal_mode=wal')
t0 = performance.now()
buildIndex(scaleDb, synthetic)
const buildMs = performance.now() - t0
const scaleSearch = makeSearch(scaleDb)
const latency = {}
for (const name of ['S2b Segmenter+单字短语', 'S3 二元切分', 'S4 trigram+LIKE', 'S6 RRF(S3,S4)']) {
  const times = []
  for (const [q] of queries) { const s = performance.now(); scaleSearch[name](q); times.push(performance.now() - s) }
  times.sort((a, b) => a - b)
  latency[name] = { p50: +times[Math.floor(times.length / 2)].toFixed(2), p95: +times[Math.floor(times.length * 0.95)].toFixed(2), max: +times.at(-1).toFixed(2) }
}
scaleDb.close()
const sizeKb = Math.round(statSync(scalePath).size / 1024)
result.scale = { entries: N, segmentAllMs: Math.round(segMs), buildAllTablesMs: Math.round(buildMs), dbFileKb: sizeKb, latencyMs: latency }
log('\nscale', JSON.stringify(result.scale, null, 1))
rmSync(scalePath, { force: true }); rmSync(scalePath + '-wal', { force: true }); rmSync(scalePath + '-shm', { force: true })
rmSync(filePath, { force: true }); rmSync(filePath + '-wal', { force: true }); rmSync(filePath + '-shm', { force: true })

result.warnings = warnings
log('\nwarnings', JSON.stringify(warnings))
writeFileSync(join(workDir, `${label}.json`), JSON.stringify(result, null, 2))
