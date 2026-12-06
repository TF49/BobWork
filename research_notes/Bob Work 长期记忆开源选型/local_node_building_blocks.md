# Bob Work 长期记忆：可在本地嵌入的 Node.js/TypeScript 构件（存储、全文检索、向量检索、本地嵌入）

> 调研日期：2026-12-06。只用公开资料，未下载或运行任何包和模型。日期早于 2026 年下半年的信息已标注日期。
> 本地仓库事实（非公开来源，供写报告的人对照）：
> - Harness 源码 `harness/package.json` 依赖 `"electron": "^44.11.5"`，`engines.node` 为 `^24.22.3 || >=26.13.1`。
> - Bob Work 当前**不是**在 Electron 里跑 Harness：`scripts/build-runtime.sh` 调用 Harness 的 `scripts/build-exe-for-python-sdk.ts`，用 `@yao-pkg/pkg --sea` 打成单文件可执行程序，目标固定为 `node24`（`NODE_RANGE = 'node24'`），构建前提是 Node 24.22.3 以上；`.tooling/dl` 里是 `node-v24.23.0-darwin-arm64`。
> - 该 SEA 构建的资产清单已包含 `node_modules/**/*.node`、`*.dylib`、`*.dll`、`*.so`、`*.wasm`，并且对 `node-pty` 原生插件和 macOS 的 `spawn-helper` 做了专门处理（拷到运行时旁边）。
> 结论是：记忆插件要同时适配两种宿主，即 Harness 自带的 Electron 44（内置 Node 24.x）和 Bob Work 的 pkg SEA 单文件运行时（Node 24.2x）。两者的 Node 主版本都是 24。

## 问题 1：Node/Electron 里的 SQLite 选哪个（`node:sqlite` 还是 better-sqlite3），FTS5 能不能用

### Takeaway
`node:sqlite` 自 Node 22.13 / 23.4 起不再需要 flag，Node 24.15.0 和 25.7.0 起稳定性升为 1.2 Release candidate（截至 2026-12 仍未标为 Stable）。Node 自带的 SQLite 编译时开启了 FTS5，也支持 `loadExtension`。Bob Work 的两种宿主（Electron 44 内置 Node 24.18+，pkg SEA 用 Node 24.2x）都在这个范围内，所以 `node:sqlite` 是零原生依赖的首选。better-sqlite3 v13 已改用 N-API 并在包内自带预编译二进制，可作后备。上线前必须在 Electron 44 主进程和 SEA 运行时里分别实测 FTS5 与扩展加载。

### Cited Findings
**`node:sqlite`**
- Node.js v26.14.0 文档：`node:sqlite` 的稳定性是 "1.2 – Release candidate"。版本历史：v22.5.0 加入；v22.13.0 / v23.4.0 起 "no longer behind `--experimental-sqlite` but still experimental"；v25.7.0 起 "SQLite is now a release candidate"。— [Node.js v26 sqlite 文档](https://nodejs.org/api/sqlite.html)
- Node.js v24.23.0 文档：同样是 1.2 Release candidate，v24 线的变更记录为 "v24.15.0: SQLite is now a release candidate"。— [Node.js v24 sqlite 文档](https://nodejs.org/docs/latest-v24.x/api/sqlite.html)
- `database.loadExtension(path[, entryPoint])` 和 `enableLoadExtension()` 在 v23.5.0 / v22.13.0 加入。构造时必须传 `allowExtension: true`（默认 false），否则之后也不能打开扩展加载。v24 文档示例：`new DatabaseSync(':memory:', { allowExtension: true })`。— [Node.js v24 sqlite 文档](https://nodejs.org/docs/latest-v24.x/api/sqlite.html)
- 抓取时发现 v26 文档示例写的是 `const { Database } = require('node:sqlite')`，v24 文档写的是 `DatabaseSync`。两条主线的类名可能不同，需要核实。— [v26](https://nodejs.org/api/sqlite.html)；[v24](https://nodejs.org/docs/latest-v24.x/api/sqlite.html)
- Node 源码 `deps/sqlite/sqlite.gyp`（main 分支）里的编译宏包括 `SQLITE_ENABLE_FTS5`、`SQLITE_ENABLE_FTS3`、`SQLITE_ENABLE_FTS3_PARENTHESIS`、`SQLITE_ENABLE_RTREE`、`SQLITE_ENABLE_GEOPOLY`、`SQLITE_ENABLE_MATH_FUNCTIONS`、`SQLITE_ENABLE_PERCENTILE`、`SQLITE_ENABLE_SESSION`、`SQLITE_ENABLE_PREUPDATE_HOOK`、`SQLITE_ENABLE_RBU`、`SQLITE_ENABLE_DBSTAT_VTAB`、`SQLITE_ENABLE_COLUMN_METADATA`。没有 ICU 相关宏。— [nodejs/node deps/sqlite/sqlite.gyp](https://raw.githubusercontent.com/nodejs/node/main/deps/sqlite/sqlite.gyp)

**Electron 对 `node:sqlite` 的支持**
- Electron 44.0.0 内置 Chromium 152、Node.js v24.18.1、V8 15.2。44.1.0 升到 Node 24.19.0，44.2.0 升到 Node 24.20.0。44.0.0 不再发布 Windows x86（win32-ia32）和 Linux armv7l 预编译包，且要求 macOS 13（Ventura）以上。— [Electron v44.0.0](https://releases.electronjs.org/release/v44.0.0)；[v44.1.0](https://releases.electronjs.org/release/v44.1.0)；[v44.2.0](https://releases.electronjs.org/release/v44.2.0)；[Electron 44 博客](https://electronjs.org/blog/electron-44-0)
- Electron PR #47756 "fix: missing SQLite builtin support in Node.js"，release note 为 "Fixed an issue where `require('node:sqlite')` didn't work"。它是 #47706 的 backport，目标分支 37-x-y，2025-07-16 合并。同一修复也出现在 v36.7.3 和 v37.2.3 的发布说明里（2025 年）。— [electron/electron PR #47756](https://github.com/electron/electron/pull/47756)；[v37.2.3](https://releases.electronjs.org/release/v37.2.3)；[v36.7.3](https://releases.electronjs.org/release/v36.7.3)
- Issue #45532 中有用户称 Electron 35.0.2（Node 22.14.0）默认可用 `node:sqlite`、无需 flag。这是用户评论，不是官方说明（2025 年）。— [electron/electron issue #45532](https://github.com/electron/electron/issues/45532)
- 已有第三方项目为了用内置 `node:sqlite` 升级到 Electron 44，并删掉 better-sqlite3。— [beamlynx-desktop PR #19](https://github.com/beamlynx/beamlynx-desktop/pull/19)；[ergosense PR #4](https://github.com/TheSadishGautam/ergosense/pull/4)
- RxDB 的文章（厂商内容，2026-07 发布，2026-11 更新）认为：`sqlite3` / better-sqlite3 每次升级 Electron 都要用 `@electron/rebuild` 重编，`node:sqlite` 不需要；`node:sqlite` 只能在主进程用，渲染进程不能直接访问。— [RxDB: Electron SQLite](https://rxdb.info/articles/electron-sqlite.html)

**better-sqlite3**
- 最新版 v13.2.0（发布页显示 "14 Nov"，没有年份，推断为 2026）。v13.1.0 被标为 "NOT A VIABLE RELEASE"（Windows Arm64 构建失败）。v13.0.0 改用 N-API，移除了 `prebuild-install`，预编译二进制直接随包发布，"theoretically work across different versions of Node.js and Electron"；没有预编译的平台在安装时编译。v12.11.2 曾加入 Electron v43 预编译。— [better-sqlite3 releases](https://github.com/WiseLibs/better-sqlite3/releases)
- 内置 SQLite 3.54.1，开启了 FTS3/FTS3_PARENTHESIS/FTS4/FTS5、JSON1、RTREE、GEOPOLY、MATH_FUNCTIONS、STAT4 等，没有 ICU。自定义 SQLite 构建要走 node-gyp，需要 Python 和 C++ 编译器。— [better-sqlite3 docs/compilation.md](https://github.com/WiseLibs/better-sqlite3/blob/master/docs/compilation.md)
- 许可证 MIT，约 7.6k stars。README 新增了赞助呼吁。支持 extensions / virtual tables。— [better-sqlite3 README](https://github.com/WiseLibs/better-sqlite3)

### Inferences
- Bob Work 现在的 SEA 运行时固定在 Node 24.2x，Harness 的 Electron 44 内置 Node 24.18–24.20+，都高于 24.15.0，所以 `node:sqlite` 在两边都是 Release candidate 级别、不需要 flag。在这个场景下，它比 better-sqlite3 少一个原生模块：不用为 SEA 处理 `.node` 抽取，也不用 electron-rebuild。
- RC 不是 Stable，API 可能小改（v24 与 v26 文档示例的类名就不同）。建议在插件里加一层很薄的 DB 适配层，让 better-sqlite3 能作为后备直接替换。两者都是同步 API。
- `node:sqlite` 和 better-sqlite3 都是同步 API。记忆库规模是几千到几万条，单次查询通常是毫秒级，可以接受。如果担心阻塞，可以放进 worker 线程。
- Electron 用自己的 GN 构建 Node，"Node 的 `sqlite.gyp` 开了 FTS5" 不能直接等同于 "Electron 里的 `node:sqlite` 有 FTS5"。2025 年 Electron 还修过 `node:sqlite` 缺失的 bug。上线前应在 Electron 44 主进程跑 `CREATE VIRTUAL TABLE t USING fts5(x, tokenize='trigram')` 和 `PRAGMA compile_options` 实测。

### Gaps
- 没有找到 Electron 官方文档或发布说明里关于 `node:sqlite` 编译选项（FTS5、loadExtension 是否启用）的明确说明，只有修 bug 的记录和用户报告。
- 没有找到 Node 24.x 内置 SQLite 的确切版本号（文档截断处未提及）。
- v26 文档示例中的 `Database` 与 v24 的 `DatabaseSync` 是改名、别名还是抓取摘要有误，没有核实。

## 问题 2：中文全文检索怎么做（FTS5 trigram / unicode61 / ICU / simple / 应用层预分词），打包代价多大

### Takeaway
零依赖的选项只有 FTS5 内置的 `trigram` 和 `unicode61`。trigram 能做中文子串匹配，但少于 3 个字符的查询不走全文匹配（比如"记忆""缓存"这类两字词），需要用 LIKE 兜底。unicode61 会把连续的汉字当成一个 token，基本不能直接用于中文。ICU 分词器只属于 FTS3/4，Node 和 better-sqlite3 的 SQLite 都没编进去。中文分词质量最好的是在应用层预分词（`Intl.Segmenter` 零依赖，或 `@node-rs/jieba` 预编译原生模块），分好的词用空格拼接后交给 unicode61 建索引。wangfenjin/simple 功能最全（jieba + 拼音），但要额外分发原生扩展和词典文件，打包成本最高。

### Cited Findings
- FTS5 trigram："Substrings consisting of fewer than 3 unicode characters do not match any rows when used with a full-text query." 除非设了 `remove_diacritics`，trigram 表支持走索引的 LIKE/GLOB；如果 LIKE/GLOB 模式里没有至少一段非通配字符，就退化为全表线性扫描。选项有 `case_sensitive`（默认 0）和 `remove_diacritics`（默认 0）。用 `detail=none` 或 `detail=column` 时，全文查询的 token 不能超过 3 个字符。— [SQLite FTS5 文档](https://www.sqlite.org/fts5.html)
- FTS5 unicode61：Unicode 类别 L*、N*、Co 的字符算 token 字符（默认 `categories "L* N* Co"`），"Each contiguous run of one or more token characters is considered to be a token"。可以用 `tokenchars` 和 `separators` 调整。— [SQLite FTS5 文档](https://www.sqlite.org/fts5.html)
- FTS5 `bm25()`：值越小匹配越好，k1=1.2、b=0.75 是硬编码；可以给每列加权，例如 `bm25(email, 10.0, 5.0)`；`ORDER BY rank` 比 `ORDER BY bm25(ft)` 快。— [SQLite FTS5 文档](https://www.sqlite.org/fts5.html)
- ICU 分词器：在 FTS3/FTS4 文档中描述，需要以 `SQLITE_ENABLE_ICU` 编译并且有 C 版 ICU 库可用，按 ICU 词边界规则切分，参数是 locale（如 `tokenize=icu th_TH`）。— [SQLite FTS3/4 文档](https://www.sqlite.org/fts3.html)
- Node 的 `sqlite.gyp` 和 better-sqlite3 的内置构建都没有 ICU 宏。— [sqlite.gyp](https://raw.githubusercontent.com/nodejs/node/main/deps/sqlite/sqlite.gyp)；[better-sqlite3 compilation.md](https://github.com/WiseLibs/better-sqlite3/blob/master/docs/compilation.md)
- wangfenjin/simple：一个 SQLite FTS5 tokenizer，"supports Chinese and PinYin"，用 cppjieba 做分词（可以用 `-DSIMPLE_WITH_JIEBA=OFF` 关掉）。提供 `simple_query()`、`jieba_query()`、`simple_highlight()`、`simple_snippet()`、`jieba_dict()`（设置词典目录，要在 `jieba_query()` 前调用一次）、`pinyin_dict()`。许可证为 MIT 或 GPLv3+ 双许可。Releases 页提供预编译插件（页面未列出具体平台）。README 的 TODO 记录：加载扩展约 2 ms，首次用拼音约 500 ms，首次用 jieba 约 4 s。examples 里有 node-sqlite3 示例。— [wangfenjin/simple](https://github.com/wangfenjin/simple)
- `Intl.Segmenter`：按 locale 做 grapheme / word / sentence 切分，word 粒度会给出 `isWordLike`。MDN 说按空格切分不适用于中文、日文、泰文等，并给出了日文示例；从 2024-04 起是 Baseline Widely available。— [MDN Intl.Segmenter](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Intl/Segmenter)
- `@node-rs/jieba` 2.0.4：MIT，描述为 "Fastest Chinese word segmentation in Node.js"，用 napi-rs 按平台发布预编译包（含 `@node-rs/jieba-darwin-arm64`、`@node-rs/jieba-win32-x64-msvc` 等 13 个平台），主包 unpackedSize 约 11.3 MB。— [npm registry: @node-rs/jieba](https://registry.npmjs.org/@node-rs/jieba/latest)
- Orama 的中文（mandarin）、日文、韩文 tokenizer 都标为 experimental，用法是 `import { createTokenizer } from "@orama/tokenizers/mandarin"`。— [orama packages/tokenizers](https://github.com/oramasearch/orama/tree/main/packages/tokenizers)
- LanceDB FTS 的 `base_tokenizer` 可选 `simple`（默认）、`icu`、`ngram`、`jieba/default`、`lindera/ipadic`、`lindera/ko-dic`。`icu` 使用内置 ICU4X 数据，不需要外部文件。jieba 和 lindera 只有 Python 文档，需要把模型文件放在 `LANCE_LANGUAGE_MODEL_HOME` 下；文档没说明 TypeScript 是否支持。— [LanceDB 全文检索文档](https://docs.lancedb.com/search/full-text-search)

### Inferences
- 中文常见 2 字词（"记忆""部署""端口"）在 trigram 下无法用 MATCH 命中，只能 `LIKE '%端口%'` 走线性扫描。几千到几万条记忆的线性扫描在毫秒到十几毫秒量级，可以接受，但这样就没有 BM25 打分。
- 按上面 unicode61 的规则，CJK 汉字（Unicode 类别 Lo）是 token 字符，一整句不带标点的中文会成为一个 token。中英混排时英文单词能正常切分，中文基本不能用。这是从规则推出的结论，需要实测。
- 推荐的零原生依赖方案：写入时用 `Intl.Segmenter('zh', {granularity:'word'})` 分词，只保留 `isWordLike` 的片段，用空格拼成"影子列"，交给 unicode61 建 FTS5 索引；查询时用同样的方式分词后组装 MATCH 表达式。也可以同时建一个 trigram 表兜底子串和代码标识符。Electron（Chromium ICU）和官方 Node（默认 full-icu）都带 ICU 词典，但分词结果取决于 ICU 数据版本，跨版本升级后可能需要重建索引。pkg SEA 用的 Node 二进制是否 full-icu 需要核实。
- `@node-rs/jieba` 分词质量和自定义词典更可控（可以加项目术语），代价是多一个 napi 原生模块，要像 node-pty 一样进入 SEA 的 `.node` 资产处理流程。
- wangfenjin/simple 要同时分发两样东西：SQLite 可加载扩展（`.dylib` / `.dll`，必须是磁盘上的真实路径，见问题 3 的推断）和 jieba 词典目录。首次加载 jieba 约 4 s，macOS 上还要签名和公证。在三个中文方案里它的工程成本最高。可以选 MIT 许可来规避 GPL。

### Gaps
- 没有找到 `Intl.Segmenter` 中文分词质量与 jieba 的公开对比数据。
- wangfenjin/simple 最新版本号、发布日期，以及是否提供 macOS arm64 和 Windows x64 预编译，页面上没显示。
- `@node-rs/jieba` 平台子包的体积、是否内置默认词典，没有核实。

## 问题 3：向量检索库对比（sqlite-vec、LanceDB、Orama、Vectra、hnswlib-node、usearch、libSQL）

### Takeaway
记忆量只有几千到几万条，暴力 KNN 就够快，所以不需要 ANN 索引。和 SQLite 方案最契合的是 sqlite-vec：一个可加载扩展，MIT/Apache-2.0 双许可，npm 包按平台提供预编译，可以跟 FTS5 放在同一个数据库文件里做混合检索。它的问题是仍处在 pre-v1 阶段，最新稳定版 v0.1.9 发布于 2026-03-31，ANN 功能还在 alpha。另一种做法是不引入任何向量库：把 Float32 向量存成 BLOB，在 JS 里算余弦相似度。这在万级数据上也可行。纯 JS 的 Orama 自带 BM25+向量混合检索且零依赖，但中文分词是实验性的，持久化要整库序列化。LanceDB（Rust napi 原生模块，Apache-2.0）能力最强，但对这个规模来说太重。hnswlib-node 从 2024-03 起没有新版本，并且安装时要 node-gyp 编译，不建议使用。

### Cited Findings
**sqlite-vec**
- README 写着 "sqlite-vec is a pre-v1, so expect breaking changes!"。支持 float、int8、binary 向量，存在 `vec0` 虚拟表里，非向量数据可以放进 metadata、auxiliary 或 partition key 列。双许可 Apache-2.0 / MIT。主要赞助方是 Mozilla Builders，另有 Fly.io、Turso、SQLite Cloud 等。约 8.3k stars，168 个 open issues。— [asg017/sqlite-vec](https://github.com/asg017/sqlite-vec)
- Releases：最新稳定版 v0.1.9（资产时间戳 2026-03-31）。v0.1.10-alpha.1 到 alpha.4（2026-03-31 至 05-18 前后，pre-release）加入了 rescore、IVF（实验性，未启用）和 DiskANN 等 ANN 索引。alpha.2 提到 DiskANN 的 DELETE 目前代价较高。没有 v1.0。— [sqlite-vec releases](https://github.com/asg017/sqlite-vec/releases)
- npm `sqlite-vec` 0.1.9 的 optionalDependencies 包括 `sqlite-vec-darwin-arm64`、`sqlite-vec-windows-x64`、`sqlite-vec-darwin-x64`、`sqlite-vec-linux-x64`、`sqlite-vec-linux-arm64`，许可 "MIT OR Apache"。— [npm registry: sqlite-vec](https://registry.npmjs.org/sqlite-vec/latest)
- `sqliteVec.load(db)` 可用于 `node:sqlite`（需 Node ≥ 23.5.0 且 `new DatabaseSync(..., { allowExtension: true })`）、better-sqlite3、node-sqlite3、Bun、Deno。向量用 `Float32Array` 绑定。— [sqlite-vec JS 文档](https://alexgarcia.xyz/sqlite-vec/js.html)

**LanceDB（@lancedb/lancedb）**
- npm 0.42.1，Apache-2.0，`engines.node >= 22`。napi targets 包括 `aarch64-apple-darwin`、`x86_64-pc-windows-msvc`、`aarch64-pc-windows-msvc` 和 linux gnu/musl。peerDependency 是 `apache-arrow >=15 <22`。optionalDependencies 里有 `@huggingface/transformers` 4.3.2 和 `openai`。主包 unpackedSize 约 1.94 MB（原生库在平台子包里）。— [npm registry: @lancedb/lancedb](https://registry.npmjs.org/@lancedb/lancedb/latest)
- 嵌入式用法 `lancedb.connect("data/sample-lancedb")`。预编译平台为 Linux x64/arm64、macOS arm64、Windows x64/arm64，Intel Mac 不在列表里。— [lancedb nodejs README](https://github.com/lancedb/lancedb/tree/main/nodejs)
- TS SDK 支持原生 BM25 FTS（`Index.fts()`、`fullTextSearch`、`MatchQuery` / `PhraseQuery` / `BooleanQuery`）。嵌入式模式下新写入的行要调用 `optimize()` 才会进入索引。— [LanceDB FTS 文档](https://docs.lancedb.com/search/full-text-search)

**Orama（@orama/orama）**
- npm 3.1.18，Apache-2.0，**没有运行时依赖**，unpackedSize 约 2.19 MB。— [npm registry: @orama/orama](https://registry.npmjs.org/@orama/orama/latest)
- 支持全文、向量和混合检索（`mode: 'vector' | 'hybrid' | 'fulltext'`），BM25，30 种语言的词干和分词，有官方持久化插件 Plugin Data Persistence。`@orama/plugin-embeddings` 依赖 TensorFlow.js，示例是 512 维。约 10.6k stars。— [oramasearch/orama](https://github.com/oramasearch/orama)
- 中文 tokenizer 是 experimental。— [orama tokenizers](https://github.com/oramasearch/orama/tree/main/packages/tokenizers)

**Vectra**
- "a local, file-backed, in-memory vector database"，支持 MongoDB 风格的元数据过滤，有可选的 Protocol Buffers 二进制格式（文件小 40–50%），MIT，约 637 stars。— [Stevenic/vectra](https://github.com/Stevenic/vectra)
- npm 0.15.0，描述中提到 "hybrid BM25 search"。运行时依赖很多：openai、@grpc/grpc-js、cheerio、turndown、wink-nlp、wink-bm25-text-search、yargs 等。unpackedSize 约 2.18 MB。— [npm registry: vectra](https://registry.npmjs.org/vectra/latest)

**hnswlib-node**
- 最新版 3.0.0，发布于 **2024-03-11**，之后没有新版本。依赖 `bindings` 和 `node-addon-api`，`scripts.install` 是 `node-gyp rebuild`，也就是没有预编译、安装时就地编译。Apache-2.0。— [npm registry: hnswlib-node](https://registry.npmjs.org/hnswlib-node)
- 用 `writeIndexSync` / `readIndexSync` 持久化，README 没提元数据过滤。— [yoshoku/hnswlib-node](https://github.com/yoshoku/hnswlib-node)

**USearch**
- npm `usearch` 2.26.5，Apache-2.0，Node ≥ 22。依赖 `node-addon-api`、`node-gyp-build`、`bindings`，用 `prebuildify --napi` 做预编译（包括 macOS x64+arm64 universal）。unpackedSize 约 25.2 MB，共 544 个文件。— [npm registry: usearch](https://registry.npmjs.org/usearch/latest)
- 核心是 header-only C++，支持 BF16 / I8 / U1X8 等量化类型，索引存为可移植的 "SafeGraphs" 格式，约 4.4k stars。— [unum-cloud/usearch](https://github.com/unum-cloud/usearch)

**libSQL 原生向量**
- 有 `F32_BLOB`、`F16_BLOB`、`FB16_BLOB`、`F8_BLOB`、`F1BIT_BLOB` 等列类型，提供 `vector_distance_cos` / `vector_distance_l2`，DiskANN 索引通过 `libsql_vector_idx` 创建、用 `vector_top_k` 查询，维度上限 65,536。— [Turso: AI & Embeddings](https://docs.turso.tech/features/ai-and-embeddings)

**现成的同类做法**
- OpenClaw 内置记忆后端是 SQLite。文档里 vector 和 keyword 两路并行，`provider: "none"` 时只用关键词（报告为 `fts-only`）。本地嵌入用 llama.cpp provider 加 GGUF 模型。— [OpenClaw memory search 文档](https://docs.openclaw.ai/concepts/memory-search)
- 搜索结果中有说法称 OpenClaw 会在 sqlite-vec 加载失败时退回进程内余弦相似度，但上面的官方页面没有提到 sqlite-vec。这一点无法确认。— [OpenClaw memory-builtin](https://docs.openclaw.ai/concepts/memory-builtin)

### 对比表（数据来自上面各条来源，"推断"列是我的判断）

| 库 | 形态 | Electron / SEA 打包 | 持久化 | 许可 | 维护状态（2026-12） | 推断：在 1 万条规模下是否合适 |
|---|---|---|---|---|---|---|
| sqlite-vec 0.1.9 | SQLite 可加载扩展（C） | 平台子包提供 `.dylib` / `.dll`，需要 `allowExtension` | 和 FTS5 同一个 `.db` 文件 | MIT/Apache-2.0 | pre-v1；稳定版发布于 2026-03，之后是 alpha | 合适；暴力 KNN 足够 |
| 纯 JS 余弦 + BLOB | 无依赖 | 无 | 同一个 `.db` 文件 | — | — | 合适；最省事 |
| Orama 3.1.18 | 纯 TS，零依赖 | 无原生 | 整库序列化（插件） | Apache-2.0 | 活跃 | 可用；中文分词是实验性的 |
| LanceDB 0.42.1 | Rust napi 原生 | 按平台分包；需要 apache-arrow | Lance 列式目录 | Apache-2.0 | 活跃 | 能力过剩、体积大 |
| Vectra 0.15.0 | 纯 JS，依赖多 | 无原生，但依赖树很重 | 文件夹里的 JSON/protobuf，内存加载 | MIT | 社区小 | 一般 |
| usearch 2.26.5 | C++ N-API | prebuildify；包约 25 MB | 自有索引文件 | Apache-2.0 | 活跃 | 能力过剩 |
| hnswlib-node 3.0.0 | C++ addon | 安装时 node-gyp 编译 | 自有索引文件 | Apache-2.0 | 2024-03 后无更新 | 不建议 |
| libSQL 向量 | 替换 SQLite 实现 | 要换驱动（@libsql/client） | `.db` 文件 | 未核实 | 未核实 | 要替换掉 `node:sqlite`，不划算 |

### Inferences
- 规模估算：1 万条 × 512 维 float32 ≈ 20 MB，1 万条 × 1024 维 ≈ 40 MB。在 JS 或 sqlite-vec 里做一次暴力点积，大约是几毫秒到十几毫秒，ANN 索引不是必要的。这是估算，没有找到正好对应这个规模的基准。
- sqlite-vec 和 wangfenjin/simple 一样，是 SQLite 用 C 的 `dlopen` 加载的 `.dylib` / `.dll`。pkg SEA 的虚拟文件系统对 `process.dlopen(.node)` 有特殊处理，但 SQLite 的 `loadExtension` 直接走系统 dlopen，大概率要先把文件拷到磁盘上的真实路径（比如 `~/.bob-work/agent/...`）再加载。Electron 下同理，要放进 `asarUnpack`。macOS 上这个 `.dylib` 还要随应用签名。这些都需要实测。
- 第一版最稳的组合是：`node:sqlite` + FTS5（中文预分词）+ 可选向量列，向量以 BLOB 形式存进普通表，用 JS 算余弦。等真的需要时再引入 sqlite-vec，迁移成本很低，因为两者用同一个数据库文件、同一种向量编码（Float32 little-endian）。
- Orama 适合"整库放内存"的场景。它是纯 JS，打包最简单，但持久化要整库序列化和反序列化，而且中文分词要么用实验性 tokenizer，要么自己预分词。和 SQLite 方案比，它少了事务和并发写安全，这对 Harness 多会话并发写记忆不利。这条是推断。

### Gaps
- `@lancedb/lancedb-darwin-arm64` / `-win32-x64-msvc` 原生子包的实际体积没有核实。
- sqlite-vec 平台子包的 `.dylib` / `.dll` 体积、是否已签名，没有核实。
- libSQL 本地嵌入模式（`@libsql/client` 的 `file:` URL）是否带 FTS5 和向量，Turso 文档页没说。Turso 的 Rust 重写版（Turso Database）的向量支持状态也没查到。
- Orama 持久化插件的文件格式和大数据量下的加载耗时，没找到数据。
- Orama 公司当前的产品重心（开源库和云服务之间）是否影响维护，没找到可靠说明。

## 问题 4：Node 里的本地嵌入运行时（transformers.js、onnxruntime-node、fastembed-js、node-llama-cpp）

### Takeaway
主线选项是 transformers.js（`@huggingface/transformers`，Apache-2.0）。v4 于 2026-02 发布预览、之后正式发布（至少到 4.3.x），在 Node 里底层用 onnxruntime-node（原生 N-API 模块），支持 fp32 / fp16 / q8 / q4，可以完全离线（`env.allowRemoteModels = false` + `env.localModelPath`）。fastembed-js 原仓库已于 2026-09-24 归档。node-llama-cpp 走 GGUF 路线，Metal 加速可以用上，并且自带 reranker 能力，适合"模型可选下载"的设计。不管选哪个，都会多一个几十 MB 的原生运行时，外加 24 MB 到 600 MB 的模型文件。

### Cited Findings
- transformers.js：npm 包名 `@huggingface/transformers`，Apache-2.0，约 16.5k stars。dtype 有 `fp32`（WebGPU 默认）、`fp16`、`q8`（WASM 默认）、`q4`。`env.allowRemoteModels = false` 可禁止从 Hub 下载，`env.localModelPath` 指定本地模型目录。— [huggingface/transformers.js](https://github.com/huggingface/transformers.js)
- Node 教程：需要 Node 20+。transformers.js 是 ESM，CommonJS 要用动态 `import()`。默认缓存在 `./node_modules/@huggingface/transformers/.cache/`，可以用 `env.cacheDir` 修改。— [Transformers.js Node 教程](https://huggingface.co/docs/transformers.js/tutorials/node)
- v4：2026-02-09 发布预览，之后在 npm 发布 4.0.0，后续有 4.2.0、4.3.0（4.3.0 升级了 ONNX Runtime）。v4 可以在 Node / Bun / Deno 里跑 WebGPU 加速，在 Node 中通过 onnxruntime-node 的实验性 WebGPU EP（基于 Dawn）实现；浏览器里用 onnxruntime-web。— [HF 博客 Transformers.js v4](https://huggingface.co/blog/transformersjs-v4)；[transformers.js releases](https://github.com/huggingface/transformers.js/releases)
- LanceDB 0.42.1 的 optionalDependencies 锁定 `@huggingface/transformers` 4.3.2，说明 4.3.x 已经是正式版本线。— [npm registry: @lancedb/lancedb](https://registry.npmjs.org/@lancedb/lancedb/latest)
- fastembed-js（Anush008）："This repository was archived by the owner on Sep 24, 2026"，并提示改用 `qdrant-labs/fastembed-js`。支持的模型包括 `BAAI/bge-base-zh-v1.5`、`intfloat/multilingual-e5-large`、bge-small-en-v1.5 等，**没有** bge-small-zh。分词依赖原生绑定 `@anush008/tokenizers`。MIT。— [Anush008/fastembed-js](https://github.com/Anush008/fastembed-js)
- node-llama-cpp：用 `model.createEmbeddingContext()` 和 `context.getEmbeddingFor(text)` 计算嵌入；`model.createRankingContext()` 和 `rankAndSort()` 做重排，示例用 `bge-reranker-v2-m3-Q8_0.gguf`。模型从本地 GGUF 文件加载。官方提醒只能比较同一个模型文件产生的向量。站点有单独的 Electron 指南。— [node-llama-cpp 嵌入指南](https://node-llama-cpp.withcat.ai/guide/embedding)
- OpenClaw 的本地嵌入就是 llama.cpp provider 加 GGUF 模型；`provider: "local"` 失败时会退回纯关键词检索并记日志。— [OpenClaw memory search](https://docs.openclaw.ai/concepts/memory-search)

### Inferences
- transformers.js 在 Node 中依赖 onnxruntime-node。这个包带一个 `.node` 插件和 onnxruntime 动态库（`.dylib` / `.dll`），在 pkg SEA 里要确认 `.node` 被抽取后还能在旁边找到它依赖的动态库；在 Electron 里要放进 `asarUnpack`。从工程风险看，它和 node-pty 是同一类问题，不过多了一个动态库依赖。需要实测。
- 另一条路是用 onnxruntime-web 的 WASM 后端在 Node 里跑（transformers.js 在浏览器默认就用 WASM），可以完全避开原生模块，代价是 CPU 推理更慢。transformers.js 在 Node 中能否强制使用 WASM 后端，需要查 v4 的文档确认。
- 嵌入模型不应该打进 SEA 单文件：体积 24 MB 到 600 MB 不等，且 Bob API 网关目前没有嵌入模型。建议做成"首次启用语义检索时下载到 `~/.bob-work/agent/models/`"，并校验 SHA256。下载必须得到用户同意，这与产品的下载许可要求一致。
- 选 node-llama-cpp 意味着用 GGUF 生态（Qwen3-Embedding 和 EmbeddingGemma 都有 GGUF / QAT 版本），在 Apple Silicon 上能用 Metal，同一个运行时还能做重排。代价是原生包体积大，Windows 上要在 CPU / Vulkan / CUDA 等构建之间选择。没有核实这些包的具体体积。

### Gaps
- 没有找到 onnxruntime-node 和 node-llama-cpp 在 darwin-arm64 / win32-x64 上的安装体积。
- 没有找到 transformers.js 官方的 Electron 指南或已知问题（例如 asar、签名）。
- 没有核实 `qdrant-labs/fastembed-js` 的状态和支持的模型。
- 各运行时在 CPU 上嵌入一条短文本的延迟，没有找到可信的公开基准（见问题 5 的 Gaps）。

## 问题 5：适合中英文的小型嵌入模型（维度、体积、许可、中文检索质量）

### Takeaway
从"中英混合、可商用、能在 Node 里跑 ONNX"三个条件看，候选分三档：
（1）最小档 bge-small-zh-v1.5（24M 参数，512 维，MIT，int8 ONNX 约 24 MB，C-MTEB 平均 57.82、检索 61.77）。它主要针对中文，英文能力有限。
（2）均衡档 multilingual-e5-small（384 维，MIT，int8 约 118 MB，C-MTEB 平均 55.38、检索 59.95），或 EmbeddingGemma-300m（768 维，MRL 可降到 128，q4 约 197 MB，MTEB 多语言 61.15；Gemma 许可，下载需在 HF 同意条款）。
（3）质量档 Qwen3-Embedding-0.6B（Apache-2.0，MRL 32–1024 维，MTEB 多语言 64.33、C-MTEB 66.33，int8 ONNX 约 614 MB）。
jina-embeddings-v3 是 CC BY-NC 4.0 非商用许可，应排除。bge-m3（MIT，1024 维，int8 约 570 MB）比 Qwen3-0.6B 更大、多语言分数更低，没有优势。

### Cited Findings
| 模型 | 参数 / 维度 / 上下文 | 许可 | 质量数据 | ONNX 体积（HF 社区转换版） | 来源 |
|---|---|---|---|---|---|
| BAAI/bge-small-zh-v1.5 | 24M；512 维 | MIT（可免费商用） | C-MTEB 平均 57.82、检索 61.77（base-zh 63.13/69.49，large-zh 64.53/70.46） | int8/quantized 约 24 MB；fp16 47.5 MB；fp32 94.9 MB | [模型卡](https://huggingface.co/BAAI/bge-small-zh-v1.5)；[Xenova ONNX](https://huggingface.co/Xenova/bge-small-zh-v1.5/tree/main/onnx) |
| intfloat/multilingual-e5-small | 12 层；384 维；512 tokens | MIT（元数据） | C-MTEB 平均 55.38、检索 59.95（据 BGE 表）；Mr.TyDi MRR@10 平均 64.4（没有 zh 列） | int8/quantized 118 MB；fp16 235 MB；fp32 470 MB | [BGE 表](https://huggingface.co/BAAI/bge-small-zh-v1.5)；[e5 README](https://huggingface.co/intfloat/multilingual-e5-small/raw/main/README.md)；[Xenova ONNX](https://huggingface.co/Xenova/multilingual-e5-small/tree/main/onnx) |
| google/embeddinggemma-300m | 0.3B；768 维（MRL 512/256/128）；2048 tokens；100+ 语言 | Gemma 条款；HF 上需登录并同意 | MTEB 多语言 v2 61.15（Mean Task）；英文 v2 69.67；QAT Q8_0 60.93、Q4_0 60.62 | q4 约 197 MB；quantized 309 MB；fp16 617 MB；fp32 1.23 GB | [模型卡](https://huggingface.co/google/embeddinggemma-300m)；[onnx-community](https://huggingface.co/onnx-community/embeddinggemma-300m-ONNX/tree/main/onnx) |
| Alibaba-NLP/gte-multilingual-base | 305M；768 维（可弹性降到 128）；8192 tokens；70+ 语言 | Apache-2.0 | 页面上的分数只有图片，文本中没有数值 | 没有核实 | [模型卡](https://huggingface.co/Alibaba-NLP/gte-multilingual-base) |
| BAAI/bge-m3 | 1024 维；8192 tokens；100+ 语言；dense + sparse + multi-vector | MIT | MTEB 多语言 59.56（据 Qwen3 表） | int8/quantized 约 570 MB；fp16 1.13 GB；fp32 2.27 GB | [模型卡](https://huggingface.co/BAAI/bge-m3)；[Qwen3 表](https://huggingface.co/Qwen/Qwen3-Embedding-0.6B)；[Xenova ONNX](https://huggingface.co/Xenova/bge-m3/tree/main/onnx) |
| Qwen/Qwen3-Embedding-0.6B | 0.6B，28 层；最高 1024 维（MRL 32–1024）；32K 上下文；100+ 语言 | Apache-2.0 | MTEB 多语言 64.33；C-MTEB 66.33（对比 multilingual-e5-large-instruct 63.22 / 58.08） | int8/quantized 614 MB；q4f16 567 MB；fp16 约 1.2 GB；fp32 约 2.4 GB | [模型卡](https://huggingface.co/Qwen/Qwen3-Embedding-0.6B)；[onnx-community](https://huggingface.co/onnx-community/Qwen3-Embedding-0.6B-ONNX/tree/main/onnx) |
| jinaai/jina-embeddings-v3 | — | **cc-by-nc-4.0（非商用）** | — | — | [模型卡 README](https://huggingface.co/jinaai/jina-embeddings-v3/raw/main/README.md) |

使用细节：
- bge-small-zh-v1.5 检索查询要加前缀 "为这个句子生成表示以用于检索相关文章："，段落不需要。模型卡说 v1.5 缓解了相似度分布问题，但仍提示"what matters is the relative order of the scores"，阈值要按自己的数据来定。— [bge-small-zh-v1.5 模型卡](https://huggingface.co/BAAI/bge-small-zh-v1.5)
- multilingual-e5 必须加 "query: " / "passage: " 前缀，"otherwise you will see a performance degradation"。超过 512 tokens 截断。— [e5 README](https://huggingface.co/intfloat/multilingual-e5-small/raw/main/README.md)
- EmbeddingGemma 推荐的查询格式是 `task: search result | query: {content}`，文档格式是 `title: {title | "none"} | text: {content}`。"activations do not support float16"，要用 float32 或 bfloat16。论文 arXiv 2509.20354 发表于 2025-09-24。— [EmbeddingGemma 模型卡](https://huggingface.co/google/embeddinggemma-300m)
- Qwen3-Embedding 支持指令，加指令通常能提升 1%–5%，模型卡建议用英文写指令。论文发表于 2025-06-05。— [Qwen3-Embedding-0.6B 模型卡](https://huggingface.co/Qwen/Qwen3-Embedding-0.6B)
- gte-multilingual-base 在 `transformers>=5.18.0` 下不再需要 `trust_remote_code`，同时能输出稀疏权重。— [gte-multilingual-base 模型卡](https://huggingface.co/Alibaba-NLP/gte-multilingual-base)

### Inferences
- 用户中英混写，bge-small-zh 只标注了中文。实际英文查询能否用要测，模型卡没有给出英文分数。如果追求最小体积，可以把它当作"中文为主"的默认选项，同时保留 FTS 兜住英文关键词。
- 在 C-MTEB 检索上，bge-small-zh（61.77）略高于 multilingual-e5-small（59.95），体积却只有约五分之一（24 MB 对 118 MB）。
- EmbeddingGemma 的 MRL 可以降到 256 或 128 维，存储和计算成本低。但它的许可是 Gemma 条款，不是 OSI 许可证，HF 下载还要求同意条款（gated），这给"应用内自动下载"带来法律和流程问题。需要法务确认后才能用。
- Qwen3-Embedding-0.6B 的质量明显最好（C-MTEB 66.33），许可也友好（Apache-2.0），但 int8 也要约 600 MB，CPU 推理成本大约是 24M 小模型的 25 倍（按参数量粗算）。适合作为"高质量可选下载"，不适合默认开启。
- 不论选哪个模型，都要把"模型 ID + 维度 + 前缀约定"写进数据库元数据。换模型时全量重算向量，不同模型的向量不能混比（node-llama-cpp 文档也特别提醒了这一点）。

### Gaps
- **CPU 单条短文本延迟**：没有找到这些模型在 transformers.js 或 onnxruntime-node 下、Apple Silicon 或 Windows x64 CPU 上的可信公开基准。只能按参数量做相对推断，24M ≪ 118M < 300M < 600M。
- EmbeddingGemma、gte-multilingual-base、bge-m3 的 C-MTEB（中文）分数，在抓到的模型卡文本里没有数值（gte 的分数只在图片里）。MTEB 排行榜页面没有抓取。
- jina-embeddings-v4 的参数量和许可没有核实。v3 的参数量和维度也因页面过大未能确认，但它的非商用许可已经足以排除。
- gte-multilingual-base 是否有官方或社区 ONNX 版本、在 transformers.js 里是否可用（它用了自定义架构），没有核实。
- 没有核实 onnx-community 的 Qwen3-Embedding 和 EmbeddingGemma ONNX 版本在 transformers.js v4 中能否直接用 `feature-extraction` 管线加载。

## 问题 6：混合检索（BM25 + 向量 + RRF + 时间衰减 + 去重），这个规模下纯关键词够不够

### Takeaway
标准做法是两路召回（FTS5 BM25 + 向量），用 RRF（k=60）融合，或者把两路分数归一化后加权求和，再乘时间衰减（例如半衰期 30 天）和重要度，最后用 MMR 或 Jaccard 去重。OpenClaw 的做法可以直接参考：加权合并而不是 RRF，30 天半衰期，常青文件不衰减，MMR λ=0.7。几千条记忆的规模下，做好中文分词的 FTS 已经能覆盖大部分"找回某个术语、文件名、端口、配置项"的需求。向量主要补的是同义改写和跨语言召回（中文问、英文记）。

### Cited Findings
- RRF 公式：对每个文档 d，把它在各路结果中的 `1/(k + rank)` 相加，rank 从 1 开始。Elasticsearch 默认 `rank_constant` k = 60；k 越大，排名靠后的文档影响越大。原始论文是 Cormack 等人发表于 SIGIR 2009 的论文。— [Elastic RRF 文档](https://www.elastic.co/docs/reference/elasticsearch/rest-apis/reciprocal-rank-fusion)；[Cormack et al. PDF](https://plg.uwaterloo.ca/~gvcormac/cormacksigir09-rrf.pdf)
- OpenClaw 的记忆检索：
  - 向量和关键词两路并行，用**加权合并**而不是 RRF；关键词分数按每次查询缩放，最强的关键词匹配最多等于最好的语义分数。
  - 最终排名 = 混合相关度 × 时间衰减 × 重要度系数；默认半衰期 30 天；`MEMORY.md`、`USER.md` 和不带日期的文件属于常青，不衰减；`minScore` 在衰减之前判断。
  - 打分后用 MMR 去冗余，λ=0.7，基于片段 token 的 Jaccard 重叠；每一路默认取 200 个候选。FTS-only 或 vector-only 的降级路径会跳过 MMR。
  - 查询向量为零向量时跳过向量召回，维度不匹配会报错而不是硬比。
  — [OpenClaw memory search 文档](https://docs.openclaw.ai/concepts/memory-search)
- 有第三方文章称 OpenClaw 默认权重是向量 70% + BM25 30%，但官方文档没有写默认权重，无法确认。— [DEV: Hybrid local memory in OpenClaw](https://dev.to/clawsetup/hybrid-local-memory-in-openclaw-setupclaw-basic-setup-bm25-vectors-sqlite-vec-local-3184)；对照 [OpenClaw 官方文档](https://docs.openclaw.ai/concepts/memory-search)
- FTS5 的 `bm25()` 可以按列加权，例如把标题或标签列权重设高；`ORDER BY rank` 更快。— [SQLite FTS5](https://www.sqlite.org/fts5.html)
- Orama 原生提供 `mode: 'hybrid'`。— [oramasearch/orama](https://github.com/oramasearch/orama)
- LanceDB TS SDK 支持 FTS，文档另有混合检索页面（这次没有抓取其中的 reranker 细节）。— [LanceDB FTS](https://docs.lancedb.com/search/full-text-search)

### Inferences
- 推荐的流程（伪代码级）：
  1. FTS5 召回 top-50，中文用预分词列，trigram 或 LIKE 兜底短词和标识符。
  2. 如果启用了向量，余弦召回 top-50。
  3. RRF（k=60）融合；只有一路时直接用该路排名。
  4. 乘以 `0.5^(age_days/30)` 的时间衰减，"钉住"或常青条目不衰减。
  5. 用 MMR 或 Jaccard 去重，阈值约 0.7，同时合并同一主题的多次记录。
  6. 截断到 token 预算后注入上下文。
  RRF 只依赖排名，不需要像加权求和那样把 BM25（无界、越小越好）和余弦（0–1）归一化，实现更简单、更稳。这是推断，OpenClaw 选了加权合并。
- 写入时去重比检索时去重更重要：新记忆写入前先用 FTS（如果有向量，再加上向量）查高度相似的旧条目，命中就更新或合并，避免记忆库膨胀。这对"没有嵌入"的第一版同样适用。
- 纯 FTS 够不够：记忆条目通常是 agent 自己写的短句，用词相对稳定（同一个 agent 用同样的术语记录和检索），所以关键词命中率会比通用 RAG 高。纯 FTS 的明显短板有两个，一是同义或改写（"端口被占用" vs "address already in use"），二是中英跨语言。这两类可以靠写入时让 LLM 生成中英关键词和标签（存进单独的 FTS 列）部分弥补。这些都是推断，没有找到针对 agent 记忆、只用 FTS 的公开评测。

### Gaps
- 没有找到在"几千条 agent 记忆、中英混合"这个规模下，比较 FTS-only 和混合检索召回率的公开评测。
- LanceDB 混合检索默认 reranker 的细节没有抓取。

## 问题 7：不依赖嵌入的第一版（只用 FTS，或让 LLM 从记忆索引里挑）是否合理

### Takeaway
合理，而且已有成熟产品采用。Claude Code 的 auto memory 完全基于文件：会话开始时加载 `MEMORY.md` 索引的前 200 行或 25 KB（先到为准），具体的 topic 文件由模型按需用文件工具读取，文档没有提到嵌入或向量检索。OpenClaw 把 `provider: "none"`（FTS-only）作为正式支持的模式，嵌入失败时也会自动退回 FTS-only。考虑到 Bob API 网关目前没有嵌入模型，第一版用"LLM 维护的索引 + FTS5（中文预分词）"是低风险方案。向量作为可选增强，等本地模型下载或网关提供嵌入后再开启，表结构提前预留即可。

### Cited Findings
- Claude Code auto memory："the first 200 lines or 25KB of `MEMORY.md`, whichever comes first, load at session start"；"Claude Code doesn't load topic files such as `user_role.md` … at startup. Claude reads them on demand using its standard file tools"。文件超过限制时会提示 Claude 重写索引（每条一行，细节放进 topic 文件，合并或删除过时条目）。记忆文件不受会话记录的定期清理影响。— [Claude Code 记忆文档](https://code.claude.com/docs/en/memory)
- OpenClaw：`provider: "none"` 是有意为之的纯关键词模式，状态报告为 `fts-only`；`auto` 或 `local` 模式在嵌入失败时退回纯关键词，关键词索引照常建立；显式指定云 provider 但不可用时，报告记忆不可用，不做静默降级。— [OpenClaw memory search](https://docs.openclaw.ai/concepts/memory-search)
- OpenClaw 的本地嵌入需要 llama.cpp provider 加 GGUF 模型文件；默认 provider 是远程 OpenAI（可以配置 `baseUrl`）。— [OpenClaw memory search](https://docs.openclaw.ai/concepts/memory-search)

### Inferences
- 推荐第一版分两层：
  1. **索引层**：每个项目一个 `MEMORY.md` 风格的短索引（每条一行：标题、标签、日期），每次会话把它注入上下文，让 LLM 自己判断要读哪条。这部分零依赖，并且对用户可见、可编辑。
  2. **检索层**：`node:sqlite` + FTS5，中文用 `Intl.Segmenter` 预分词后交给 unicode61，再加一个 trigram 或 LIKE 兜底。提供一个 `memory_search` 工具给 LLM，在索引放不下（条目超过约 200 条）时使用。
- 表结构里先预留 `embedding BLOB NULL`、`embed_model TEXT NULL` 两列。之后接入本地模型（建议先评估 bge-small-zh-v1.5 int8，约 24 MB）或网关嵌入时只做增量回填，不改表结构。
- 让 LLM 从索引里挑的方案，成本是每次会话都要占用一段固定上下文（例如 25 KB 约合数千 token）。记忆条目超过几百条以后必须配合检索工具，否则索引会被截断。这就是 Claude Code 设置 200 行 / 25 KB 上限并要求模型维护索引的原因（推断）。
- 第一版先不上嵌入，可以避开问题 3、4 里的主要打包风险：onnxruntime 原生模块、SQLite 扩展的 dlopen、模型下载许可和体积。它的风险集中在中文分词质量上，而这一点可以用一小批真实记忆做离线评测来验证。

### Gaps
- 没有找到"LLM 挑索引"与"FTS 检索"在 agent 记忆任务上的公开对比数据。
- Anthropic API 的 memory tool 等其他纯文件式记忆实现，这次没有展开调研。
