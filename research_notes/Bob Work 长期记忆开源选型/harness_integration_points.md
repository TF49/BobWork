# DeepSeek Harness 中长期记忆插件的集成点与可复用能力

说明：本笔记只读调研 `/Users/yuefa0009/项目/Bob Work/harness`（版本 `0.2.3-alpha.3`，HEAD `841f76d3`）。下文所有来源路径都相对于 `/Users/yuefa0009/项目/Bob Work/`，格式为 `路径:行号`。来源都是本地代码和文档，没有网络链接。Bob Work 启动 Harness 的方式是 `--profile sdk --patch bob.patch.yml`，并设置 `DSH_HOME=~/.bob-work/agent/dsh-home`（`src-tauri/src/agent_runtime.rs:525-560`）。所以 Bob Work 实际生效的是 `dsh-base` 加 `sdk-app` 两层 bundle，再叠加 Bob Work 自己生成的 patch。

## 问题 1：dsh-agent-instructions 怎样发现、加载、注入 AGENTS.md/CLAUDE.md？记忆文件能否走同一条路？

### Takeaway
插件在每个会话的首个 `agent/pre-step` 生成一条基线消息：先放用户全局链，再放从项目根到 cwd 的项目链，外面套 `<system-reminder>`，作为持久的 `user/message` 插进请求（`source.kind: 'agent-instructions'`）。之后只有一方工具 `read`/`write`/`edit` 成功触碰文件时才增量刷新。每条链默认上限 65,536 字节。项目内的记忆文件可以零代码复用：把文件名加进 `localInstructionFileCandidates` 即可。但"放在 app 数据目录、按项目区分"的记忆文件做不到，因为用户全局文件名写死为 `AGENTS.md`，位置是进程级的 `DSH_HOME`，候选名也不能带路径。

### Cited Findings
- **用户全局链**：先探测 `$DSH_HOME/AGENTS.md`，再探测 `<agentsHome>/AGENTS.md`。来源：`harness/packages/context/agent-instructions/src/files.ts:336-354`。
  - 文件名常量 `USER_GLOBAL_FILE = 'AGENTS.md'` 写死。来源：`harness/packages/context/agent-instructions/src/render.ts:105-131`。
  - `DSH_HOME` 未设置时为 `~/.dsh`，`DSH_AGENTS_HOME` 未设置时为 `~/.agents`。来源：`harness/packages/util/home-paths/src/index.ts:12-27,135`；`harness/packages/context/agent-instructions/src/config.ts:117-134`。
  - 配置行里的 `dshHome`/`agentsHome` 键会被忽略，即"Undeclared row fields cannot override the process home"。来源：`harness/packages/context/agent-instructions/src/config.ts:86-91`。
- **项目根**：从 cwd 向上查找标记目录（默认 `.git`），找不到时以 cwd 作为项目根。来源：`harness/packages/context/agent-instructions/src/files.ts:232-247`（回退在第 244 行）；`config.ts:11`。
- **项目链**：从根到 cwd 逐层遍历。每层先加载基础候选 `AGENTS.md`、`CLAUDE.md`，再加载本地覆盖 `AGENTS.local.md`、`CLAUDE.local.md`。来源：`harness/packages/context/agent-instructions/src/files.ts:255-268,356-365`；`config.ts:12-13,45-46`。
  - 同一候选组内，修剪首尾空白后内容相同的文件只渲染一次。来源：`harness/packages/context/agent-instructions/README.md:12`。
- **配置字段**：
  - `maxBytes` 必填。
  - `maxSourceBytes` 默认 1,048,576，单个文件超过这个大小会被忽略。
  - 另有 `projectRootMarkers`、`instructionFileCandidates`、`localInstructionFileCandidates`。
  - 来源：`harness/packages/context/agent-instructions/src/config.ts:14,18-47`。
  - 候选名里含 `/`、`\`，或者是 `.`/`..` 的，都会被过滤掉，所以只能是同目录下的裸文件名。来源：`config.ts:15,136-139`。
- **Bob Work 中默认开启**：
  - base bundle 中这一行的配置是 `maxBytes: 65536`。来源：`harness/packages/bundle/base/cordis.patch.yml:338-341`。
  - sdk-app 叠在 dsh-base 之上。来源：`harness/packages/bundle/sdk-app/cordis.patch.yml:1`。
  - Bob Work 的 patch 只禁用了 `session-log-deepseek`，没有动这一行。来源：`src-tauri/src/agent_runtime.rs:257-260`。
- **注入时机与形式**：
  - 插件注册 `agent/pre-step` waterfall 监听器：先 `await next()`，再 `compose()`，然后把消息插在本步已认领的用户消息之后。来源：`harness/packages/context/agent-instructions/src/index.ts:330-356`。
  - 消息由 `createUserMessage({content, source:{kind:'agent-instructions', form:'instructions', baseline, baselineIdentity, changes}})` 构造。来源：`index.ts:233-242`。
- **持久性**：README 原话是"workspace instructions are durable conversation content"，即 baseline 和刷新消息都是普通的带来源 `user/message` 事件，会随历史一起回放、压缩、恢复。来源：`harness/packages/context/agent-instructions/README.md:90`。
  - 仓库总规则"Model-visible ⟺ logged"：任何进入模型请求的内容都必须能从会话日志重建。来源：`harness/AGENTS.md:139`。
- **提示词模板**：内容是 `<system-reminder>`，加一句前言（大意是"这些工作区指令可能相关……不能覆盖系统、开发者或用户的直接指令"），再按 `Instructions from: <path>` 分段。来源：`harness/packages/context/agent-instructions/README.md:136-155`。
- **刷新机制**：
  - 只有一方工具 `read`/`write`/`edit` 成功执行后，触碰的路径才会触发刷新。来源：`index.ts:75,358-374`。
  - 刷新要等到 `step/end` 才统一处理。来源：`index.ts:322-328`。
  - 没有文件监听。外部修改要等下一次 read/write/edit 触碰、会话恢复，或者基线被遮蔽后重新进入时才可见。来源：`README.md:222`。
- **压缩后重注入**：`visibleBaselineSource` 只在 surface 节点里查找基线。基线被压缩遮蔽后，下一次 pre-step 会重新组装基线。来源：`index.ts:47-64,131-140`；`README.md:222`。
- **预算规则**：两条链各自受 `maxBytes` 约束，同一条消息最多是 2×`maxBytes`。超预算时先丢弃较宽泛的文件，再截断最具体的文件，绝不让模型去摘要压缩。来源：`config.ts:21-26`；`README.md:12,228`。
- **baselineIdentity 的组成**：包括项目根（相对路径）、标记、`maxBytes`、`maxSourceBytes` 和两组候选名。这些配置一变，就会追加一份替换基线。来源：`config.ts:71-84`。
- **有意不支持的写法**：小写文件名、`.claude/rules/`、`@path` import 都不解析。来源：`README.md:223`。
- **patch 会替换整行 config**：patch 替换目标行的整个 `config`，不做合并。来源：`harness/packages/bundle/base/cordis.patch.yml:6-10`。

### Inferences
- **方案 A（零代码，有局限）**：Bob Work 在 `bob.patch.yml` 中重写 `agent-instructions` 行，例如 `localInstructionFileCandidates: ['AGENTS.local.md','CLAUDE.local.md','<记忆文件名>.md']`。注意必须同时写出 `maxBytes`，因为 patch 会替换整行 config。局限有四点：
  - 记忆文件只能放在用户项目目录中，可能被 git 提交，或打扰用户。
  - 它与 AGENTS.md 共享项目链的 64 KiB 预算，而且"宽泛文件先丢"。当 cwd 在子目录、记忆文件在根目录时，记忆可能先被挤掉。
  - 如果记忆工具不经过 `read`/`write`/`edit` 写文件，同一会话内不会刷新。
  - 注入在会话开头，属于追加式消息，对 KV cache 友好。
- **方案 B（推荐方向）**：写一个独立的记忆插件，照搬 agent-instructions 的模式：
  - 在 `agent/pre-step` 中折入一条自定义 `source.kind` 的 `user/message`。
  - 检测基线是否被压缩遮蔽，被遮蔽就重注入。
  - 内容从 app 数据目录里按项目键读取。
  - 这样既满足"model-visible ⟺ logged"规则，又能完全控制位置和预算。
- **"把当前项目记忆写进 `$DSH_HOME/AGENTS.md`"不可取**：Bob Work 的 `DSH_HOME` 是固定的 `~/.bob-work/agent/dsh-home`（`src-tauri/src/agent_runtime.rs:525`），所有项目共用，会串项目。

### Gaps
- 没有实测：在 Bob Work 的打包 SEA 运行时中，用 patch 重写 `agent-instructions` 行后的实际效果（本次只读，不运行）。

## 问题 2：会话存在哪里、什么格式？会话如何关联到项目？有哪些读取历史会话的 API？

### Takeaway
会话以 zstd 压缩的追加式 JSONL 存放在 `$DSH_HOME/sessions/--<规范化cwd>--/<编码id>/session.v3.jsonl.zstd`，Bob Work 中即 `~/.bob-work/agent/dsh-home/sessions`。会话和项目的关联靠 `SessionHeader.cwd`（创建时的规范绝对路径）。sdk 档还挂载了 `dsh-workspace`：项目 id 是随机 UUID，`path` 是 realpath。历史读取统一走 `ctx.sessionQuery`：精确读取和过滤随时可用，全文搜索需要打开 SQLite FTS 索引。

### Cited Findings
- **存储位置**：base 行 `session-persistence-jsonl` 的配置是 `root: !!js dshHomePath('sessions')`。来源：`harness/packages/bundle/base/cordis.patch.yml:163-166`。
- **目录布局**：`<root>/--<normalized-cwd>--/<encoded-id>/session.v3.jsonl.zstd`。
  - 每个持久事件存一行；默认用带校验的 Zstandard 帧，`compression: 'none'` 时为纯 JSONL。
  - cwd 规范化后相同的会话共用一个项目目录。
  - 来源：`harness/packages/session/session-persistence-jsonl/README.md:12,59-75`。
- **SessionHeader**：`cwd?` 是"Canonical absolute working directory the session was created in (if any)"。header 还有 `id`、`createdAt`、`parentSession`。来源：`harness/packages/core/session/src/types.ts:95-120`。
- **会话可以中途换目录**：由 `dsh-working-directory` 负责，在 base 中挂载。来源：`harness/packages/bundle/base/cordis.patch.yml:191-192`。
  - 当前 cwd 通过 `ctx.workingDirectory.ensure(agent, signal)` 获取。来源：`harness/packages/session/working-directory/src/index.ts:168`。
  - agent-instructions 也是这样取 cwd 的。来源：`harness/packages/context/agent-instructions/src/index.ts:126`。
- **Workspace（sdk 档已挂载）**：
  - 挂载位置：`harness/packages/bundle/sdk-app/cordis.patch.yml:86-87`。
  - `WorkspaceId` 是"A generated uuid, never the path"。来源：`harness/packages/workspace/workspace/src/types.ts:12-16`。
  - `path` 是创建时的 `fs.realpath`，之后不再改写。来源：`types.ts:73-78`。
  - 成员资格用会话 header 的 cwd 校验。来源：`types.ts:62-68,89-100`。
  - 按路径查找用 `resolveByPath(path)`。来源：`harness/packages/workspace/workspace/src/index.ts:527-546`。
  - 移除后再添加同一目录会生成新项目。来源：`harness/packages/workspace/workspace/README.md:12`。
- **Workspace 的存储**：storage domain 名为 `workspace`，版本 2，表名 `workspaces`，记录含 path、title、sessionIds、createdAt、updatedAt。来源：`harness/packages/workspace/workspace/src/spec.ts:20-29,71-83`。
  - 底层是 JSON 存储后端，目录 `dshHomePath('storages')`。来源：`harness/packages/bundle/base/cordis.patch.yml:201-216`。
- **读取 API**：`ctx.sessionQuery` 提供下列方法。来源：`harness/packages/session-query/session-query/src/index.ts:172-374`。
  - `listSessions`、`readSession`、`filterSessions`
  - `listEvents`、`filterEvents`、`readSurface`、`readEvent`
  - `traceSession`、`traceEvent`
  - 抽象方法 `searchSessions`、`searchEvents`
- **哪些能力依赖 SQLite**：精确读取、过滤、追踪适用于任何存储；排序全文搜索需要 `dsh-session-query-sqlite` 这类后端。来源：`harness/packages/session-query/session-query/README.md:12`。
  - 需要字面子串扫描时，用 `filterEvents()` 加 `text` 子句。来源：`harness/packages/session-query/session-query-sqlite/README.md:63`。
- **SQLite 持久化后端**：存在 `dsh-session-persistence-sqlite`，但需显式选用，shipped 档仍用 JSONL。来源：`harness/packages/session/session-persistence-sqlite/README.md:12`。
- **会话事件**：`turn/start`、`turn/end`、`step/start`、`step/end`。来源：`harness/packages/core/session/src/types.ts:309-322`。
- **Bob Work 的默认 cwd**：未指定工作目录时用 `~/BobWork`。来源：`src-tauri/src/agent_runtime.rs:513-523`。

### Inferences
- "单项目记忆"的项目键最好用规范 realpath。它与 `SessionHeader.cwd`、`Workspace.path` 和 JSONL 目录分组一致，而且语义就是"同一目录即同一项目"。
- `WorkspaceId` 更稳定，但移除后再添加会换 id，目录被重命名或移动后也会对不上。可以考虑同时存 path 和 WorkspaceId 两个键。
- Bob Work 中所有"未选文件夹"的对话都落在 `~/BobWork`，在记忆层面会被当成同一个项目，产品上需要单独决定怎么处理。

### Gaps
- 没有核对 JSONL 中 cwd 目录名的具体规范化算法（只读了 README，没读实现）。

## 问题 3：dsh-session-reference 与 dsh-experimental-session-search 做什么？暴露哪些工具？怎么建索引、用哪个 SQLite？为什么默认关闭？

### Takeaway
- **session-reference** 不提供模型工具。它把用户消息中的 `@会话` 提及展开成一份有界、只读、标注为"不可信背景"的快照消息（`form: 'recall'`），只挂在 web-app bundle 中。Bob Work 的 sdk 档没有它。
- **session-search** 是一个纯配置 bundle：挂载 `session-query-sqlite`（`node:sqlite` + FTS5，`unicode61` 分词，`:memory:`，首次搜索时打开）和五个只读工具，跨会话访问要求目标会话的 cwd 与调用方完全一致。
- **默认关闭的原因**：它会给每次请求加 5 个工具 schema 和一段提示词，没有用户要求过；是否承担派生 FTS 索引（`node:sqlite` 导入、每次搜索前的对账、派生存储）属于部署选择。

### Cited Findings
- **session-reference 的功能**：宿主把 `@label` 转成 `dsh-session:` URI，服务端为被引用的会话准备有界、只读的快照，作为持久的不可信背景；候选列表按工作目录亲和度排序；不需要 SQLite FTS。来源：`harness/packages/context/session-reference/README.md:12`。
  - `listCandidates` 把同目录的会话排在前面。来源：`README.md:42`。
  - 配置：`maxReferences` 为 3；`referenceContextFraction` 为 0.2；自动预算为 `max(65536, floor(contextWindow×4×fraction))` 字节/源。来源：`README.md:48-53`。
- **session-reference 的实现方式**：注入 `sessionQuery`、`sessions`、`sessionProjections`，通过 `agent/pre-step` 监听器工作，对外提供 `listCandidates`/`prepare` 两个服务方法，没有 `ctx.tools.register`。来源：`harness/packages/context/session-reference/src/index.ts:108,149,215,334`。
  - 注入消息的来源是 `kind:'session-reference', form:'recall'`。来源：`src/index.ts:377-378`；`src/types.ts:16,36`。
- **只在 web-app 中挂载**：来源 `harness/packages/bundle/web-app/cordis.patch.yml:98-99`。sdk-app 中没有这一行（`harness/packages/bundle/sdk-app/cordis.patch.yml` 全文）。
  - 另有说明：TUI 的 `/resume` 也经由 `ctx.sessionQuery` 使用它。来源：`harness/.agents/notes/archived/feature/2026-08-02-session-search-not-shipped-default.md:16`。
- **session-search 包本身没有运行时代码**：来源 `harness/packages/experimental/session-search/src/index.ts:1-2`。
  - patch 插入一个 `cordis:group`，组内隔离 `sessionQuery`，包含 `session-query-sqlite`（`path: ':memory:'`、`openAt: first-search`）和 `tool-session-query`。来源：`harness/packages/experimental/session-search/cordis.patch.yml:1-14`。
  - `package.json` 中 `dsh.bundle.listedByDefault: false`。来源：`harness/packages/experimental/session-search/package.json:39-44`。
  - README 的描述是"five experimental read-only global tools… index opens on the first search… ships switched off in Web and Desktop and is hidden"。来源：`harness/packages/experimental/session-search/README.md:12`。
- **五个工具**：`session_search`、`session_event_search`、`session_trace`、`session_event_trace`、`session_event_read`。来源：`harness/packages/experimental/tool-session-query/src/index.ts:66-122`。
  - 同时注册一段系统提示词 `tool:session-query`，顺序为 `TOOL_SESSION_QUERY` = 2300。来源：`src/index.ts:51-64`；`harness/packages/core/system-prompt/src/index.ts:212`。
  - 配置：`maxSearchResults` 默认 100，`searchTimeoutMs` 默认 30000。来源：`src/index.ts:21-39`。
- **授权规则**：跨会话访问要求 `header.cwd === caller.header.cwd`。没有 cwd 的调用方只能看自己。搜索结果排除调用方自身的会话。来源：`harness/packages/experimental/tool-session-query/src/workspace-access.ts:74-97`；`README.md:12`。
- **SQLite 库与索引结构**：用 Node 内置的 `node:sqlite`，`DatabaseSync` 动态导入，不是 better-sqlite3，也不是 sql.js。来源：`harness/packages/session-query/session-query-sqlite/src/schema.ts:3,46-53`。
  - 持久 FTS5 表 `persisted_docs`，加上连接本地的 `temp.live_docs`，都用 `tokenize = 'unicode61'`。来源：`schema.ts:103-168`。
  - `persisted_sessions` 表带 `cwd` 列。来源：`schema.ts:113-125`。
  - `SESSION_QUERY_SQLITE_SCHEMA_VERSION = 8`，版本不符时重建派生 schema。来源：`schema.ts:8,64-67`。
- **配置**：`path` 必填；`openAt` 取值 `startup|first-search|never`，默认 `startup`；`journalMode` 默认 `wal`。来源：`harness/packages/session-query/session-query-sqlite/src/index.ts:89-124,207-209`。
- **内存还是磁盘**：所有 shipped 配置都是 `:memory:`。
  - base 中是 `:memory:` 加 `openAt: never`。来源：`harness/packages/bundle/base/cordis.patch.yml:174-186`。
  - web-app 重申同样的值。来源：`harness/packages/bundle/web-app/cordis.patch.yml:22-30`。
  - 改成持久文件路径后，持久化的 FTS 行可以跨重启保留，每次搜索只增量对账有变化的会话。来源：`harness/packages/session-query/session-query-sqlite/README.md:104`。
- **分词的取舍**：`unicode61` 只匹配 token 和短语，不匹配任意子串；trigram 方案测过但被否决（为了控制索引大小）。来源：`harness/packages/session-query/session-query-sqlite/README.md:63,145,158`。
- **默认关闭的原因（工具层）**：默认挂载这些工具与 opt-in 立场矛盾，还会带上"没有用户要求过"的提示词段；决定是 TUI、Web、headless 都不挂载。来源：`harness/.agents/notes/archived/feature/2026-08-02-session-search-not-shipped-default.md:10-16,26`。
- **默认关闭的原因（索引层）**：是否承担 FTS 索引（node:sqlite 导入、每次搜索对账、派生存储）是部署选择。又因为 api-gateway 把 `sessionQuery` 声明为必需注入，provider 不能卸载，于是新增了 `openAt: never`。默认部署没有派生索引，也没有"experimental-SQLite startup warning"。来源：`harness/.agents/notes/archived/architecture/2026-08-13-session-content-search-opt-in.md:10-18,30-33`。

### Inferences
- **中文检索效果存疑**：`unicode61` 不做中文分词，大概率把一整串连续汉字当成一个 token，中文按词检索的召回会很差。这一点是根据 SQLite unicode61 的一般行为推断的，仓库里没有中文相关的说明，需要实测。如果 Bob Work 用户以中文为主，记忆检索就不能直接沿用这个索引。
- **可以作为"情景记忆"的低成本选项**：session-search 的"同 cwd 才能访问"刚好就是单项目边界。但它是 `:memory:`，每个进程首次搜索时要全量重建索引；Bob Work 如果启用，应在 patch 里把 `path` 设到 app 数据目录。启用后每次请求还会多 5 个工具 schema 和一段提示词，有固定的 token 成本。
- **session-reference 对 Bob Work 帮助有限**：它要求用户主动 @ 提及会话，不会自动回忆，而且 sdk 档本来就没挂载。它的"不可信背景快照 + `form:'recall'`"消息格式，可以作为"注入检索到的记忆"的参考。

### Gaps
- 没有实测 FTS5 `unicode61` 对中文语句的分词结果，也没有实测 `:memory:` 重建的耗时。

## 问题 4：上下文压缩何时运行？有没有可以在压缩前或压缩后做记忆抽取的挂点？

### Takeaway
`compaction-basic` 在三种情况下触发：每步的 `agent/pre-step` 压力检查（默认上下文窗口 80% 触发，保留约 16%）、切换模型时、上下文溢出错误后；手动 `/compact` 也可以。没有专门的"压缩前"waterfall 钩子，唯一的 compaction waterfall 是用于失败恢复的 `compaction/summary-error`。但压缩会写入可观察的会话事件 `compaction/start`、`compaction/summary`（带 `shadowedSeqs` 和摘要）、`compaction/end`，而且被遮蔽的原文仍然留在日志中。所以记忆抽取可以安全地在压缩之后，或每轮结束时异步进行。

### Cited Findings
- **服务定义**：抽象服务 `CompactionEngine` 以 `ctx.compaction` 提供，负责触发策略、保留和摘要；成功一次会把选中的 surface 区间替换为一个摘要节点。来源：`harness/packages/compaction/compaction/src/index.ts:110-122`。
  - 被遮蔽的内容留在会话日志里，回放结果确定。来源：`harness/packages/compaction/compaction/README.md:12`。
- **挂载与默认阈值**：base 挂载 `compaction-basic`。来源：`harness/packages/bundle/base/cordis.patch.yml:391-397`。
  - 默认 `thresholdRatio` 0.8，`retainRatio` 0.16。来源：`harness/packages/compaction/compaction-basic/src/config.ts:20,23`。
- **三个触发点**：
  - `agent/pre-step` 中先处理切换模型的情况，再做压力检查 `compactIfNeeded(agent,'pressure')`。来源：`harness/packages/compaction/compaction-basic/src/index.ts:191-228`。
  - 溢出恢复走 `agent/request-error`。来源：`index.ts:240+`。
  - cookbook 的原话是"automatic pressure runs on serial `agent/pre-step`, canonical overflow recovery runs on `agent/request-error`"。来源：`harness/docs/cookbook/extension-cookbook.md:146-169`（表格）。
- **压缩事件（只写日志）**：
  - `compaction/start {compactionId, turn}`
  - `compaction/summary {summary, shadowedRange, shadowedSeqs, shadowedTokenCount, provider, model, usage…}`，摘要之后紧跟一条替换用的 `user/message`
  - `compaction/end`、`compaction/prune`
  - 来源：`harness/packages/compaction/compaction/src/types.ts:17-90`。
- **事件可观察性**：这些事件通过 `session/event` 送达。`session/event` 是"Post-commit, fire-and-forget append feed"，模式为 emit。来源：`harness/packages/core/session/src/index.ts:73-85`。
- **唯一的 compaction waterfall**：`compaction/summary-error`，用于在摘要失败时做恢复。来源：`harness/packages/compaction/compaction/src/index.ts:92-107`。
- **摘要指令写死在代码中**：`COMPACTION_INSTRUCTION` 是常量，不是 Config 字段。它包含 "Critical Context" 小节，要求记录决定、约束、用户偏好；还规定再次压缩时要合并旧的检查点。来源：`harness/packages/compaction/compaction-basic/src/summarizer.ts:35-70`。
- **listener 顺序**：waterfall 和 serial 的 listener 按注册顺序执行；只有必须抢在普通注册之前运行时才用 `prepend: true`。来源：`harness/docs/cordis-primer.md:21-33`。
- **agent-instructions 基线也会被压缩**：基线是普通历史，会随历史一起压缩，被遮蔽后下一次 pre-step 会重新注入（见问题 1）。来源：`harness/packages/context/agent-instructions/README.md:90,222`。

### Inferences
- **记忆抽取的三个候选挂点**：
  - (a) 监听 `session/event` 中的 `compaction/summary`，拿到 `shadowedSeqs` 后用 `ctx.sessionQuery.readEvent` 或 `listEvents` 异步读取被遮蔽的原文，再做抽取。不阻塞对话，原文仍在日志中，不会丢失。
  - (b) 在 `turn/end` 事件或 `agent/turn-stopping`（serial）中，每轮增量抽取。
  - (c) 用 `prepend: true` 注册 `agent/pre-step`，抢在 compaction-basic 之前根据 token 压力先抽取。这会阻塞当前这一步，还要自己复现压力判断，不推荐。
- **记忆注入要能扛住压缩**：注入的记忆如果是普通历史消息，就会被压缩进摘要。插件应像 agent-instructions 那样，检测自己的消息被遮蔽后重新注入。另一种做法是放进 system prompt section：system prompt 不会被压缩，但变化时会产生 supersession 更新，见问题 5。
- **不能靠改压缩摘要来顺带抽记忆**：`COMPACTION_INSTRUCTION` 是常量，要改只能 fork 包，或者另写一个 compaction 后端，代价太大。

### Gaps
- 没有核实插件自己发起一次 LLM 抽取调用的具体 API。只看到 compaction 通过 `ctx.llm.stream()` 调用，事件里的 `llmStreamCall` 字段（`harness/packages/compaction/compaction/src/types.ts:57-59`）说明了这一点。

## 问题 5：记忆插件需要的扩展点：注册工具、加系统提示或每轮上下文、监听生命周期、配置 schema、数据目录、bundle 默认启用

### Takeaway
所有扩展点都已经存在且有文档。cookbook 对 Memory 的定位就是"section provider + tool"。一个记忆插件需要五样东西：
- `ctx.tools.register(defineTool(...))` 注册工具；
- 用 `ctx.systemPrompt.section()` / `context()`，或者在 `agent/pre-step` 中注入带来源的 `user/message`，把记忆带进上下文；
- 监听 `session/event` 和 `agent/*` 生命周期事件；
- 用 schemastery 导出 `Config`；
- 用 `!!js dshHomePath('...')` 配置数据路径，或用 `ctx.storageDomain` 存数据。

Bob Work 已经有现成的接入路径：每次启动时生成 `bob.patch.yml`，按绝对路径插入自己的 `.mjs` 插件（`bob-bridge`）。

### Cited Findings
- **cookbook 映射**：
  - "Memory | section provider + tool"。来源：`harness/docs/cookbook/extension-cookbook.md:169`。
  - "AGENTS.md (subdir, on-touch) … `agent.inject()` from a watcher / tool-result listener"。来源：`extension-cookbook.md:157`。
  - "MCP | one plugin per server"。来源：`extension-cookbook.md:167`。
  - 总原则："Every product feature maps to a listener on a documented extension point… No row modifies the loop"。来源：`extension-cookbook.md:140-142`。
- **插件形式**：函数式插件导出 `name`、`inject`、`Config`、`apply`，并且不能有 default export。来源：`harness/packages/AGENTS.md:5`。
  - 示例：`harness/packages/experimental/tool-session-query/src/index.ts:16-19,57`。
  - 可选服务用 `ctx.get(name)` 获取。来源：`harness/packages/AGENTS.md:6`。
- **工具**：`ctx.tools.register(defineTool({name, description, parameters, output, execute, presentCall}))`。来源：`harness/packages/experimental/tool-session-query/src/index.ts:66-122`；`defineTool` 定义在 `harness/packages/core/tools/src/schema.ts:557`。
  - 工具事件：`tools/pre-execute`、`tools/execute`、`tools/post-execute`（waterfall）和 `tools/result`（emit）。来源：`harness/packages/core/tools/src/events.ts:18-63`。
- **系统提示 section**：`ctx.systemPrompt.section({name, order, text, retirement, ...})`。来源：`harness/packages/core/system-prompt/src/index.ts:64-100,547`。
  - `text` 可以是 `(AssembleContext) => string`，而 `AssembleContext` 里带 `session`。来源：`index.ts:51-62,79`。
  - 每个会话只接收新增或变化的系统文本。来源：`harness/packages/core/system-prompt/README.md` 的 Summary。
  - 顺序表 `SECTION_ORDERS` 是固定枚举，`getSectionOrder` 只接受枚举里的名字。来源：`index.ts:191-231,573`。
- **系统提示 context**：`ctx.systemPrompt.context({name, order, text, required})`，注释是"Dynamic model context materialized as a durable user-role snapshot"，在组装和准入刷新时求值。来源：`harness/packages/core/system-prompt/src/index.ts:112-124,592-601`。
- **在 pre-step 中注入带来源的消息**：agent-instructions、time-context、session-reference 都这样做。来源：`harness/packages/context/agent-instructions/src/index.ts:330-356`；`harness/packages/context/time-context/src/index.ts:14-18`（`declare module` 声明自己的 source kind）；`harness/packages/context/session-reference/src/index.ts:149`。
  - `agent.inject(message)` 的作用是"Queue model-facing context for the next pre-step without waking the driver"。来源：`harness/packages/core/agent/src/runtime-types.ts:263-271`。
  - 同一位置还有 `followup`/`steer`。来源：`runtime-types.ts:247-261`。
- **消息来源类型**：`MessageSourceMap` 可合并扩展，每个生产者在自己的模块里声明 `kind`，消费方遇到未知 kind 会直接跳过。来源：`harness/packages/llm/llm/src/message.ts:128-140`。
  - `ContextFormed` 有 `instructions`、`catalog`、`snapshot`、`notice`、`relay`、`recall` 几种形式。来源：`message.ts:111-126`。
- **生命周期事件（agent）**：来源 `harness/packages/core/agent/src/runtime-types.ts:280-430`。
  - `agent/created`（serial）
  - `agent/disposed`、`agent/status`
  - `agent/pre-step`（waterfall）、`agent/request`（waterfall）、`agent/request-error`
  - `agent/assistant-stream`、`agent/turn-stopping`（serial）、`agent/error`
- **生命周期事件（session）**：来源 `harness/packages/core/session/src/index.ts:55-93`。
  - `session/created`、`session/disposed`
  - `session/event`（emit，提交后触发）
  - `session/flush`（parallel）
- **配置 schema**：用 `@deepseek-ai/schemastery` 的 `z.object(...)` 导出 `Config`。来源：`harness/packages/context/agent-instructions/src/config.ts:41-47`；`harness/packages/experimental/tool-session-query/src/index.ts:28-39`。
  - 仓库规则：部署可变的取值必须是 Config 字段，不能写死。来源：`harness/AGENTS.md:145`。
  - cordis.yml 的插件 `config` 允许 `!!js` 表达式。来源：`harness/AGENTS.md:129`。
- **数据目录**：没有专门的"每插件数据目录"API。
  - 惯例是在 cordis.yml 里用 `!!js dshHomePath('xxx')` 设置路径字段，例如 `harness/packages/bundle/base/cordis.patch.yml:166,211` 和 `harness/packages/bundle/sdk-app/cordis.patch.yml:52`。
  - `dshHomePath` 由 app-boot 提供。来源：`harness/packages/boot/app-boot/src/index.ts:21,1293`。
- **KV 存储**：`ctx.storageDomain.open(spec)` 提供带 schema 校验的 KV：同步读、持久写、只在宿主侧、对模型不可见。来源：`harness/packages/storage/storage-domain/README.md:12`；`harness/packages/storage/storage/README.md:12`。
  - workspace 包就是这样使用的。来源：`harness/packages/workspace/workspace/src/index.ts:188,225`；`spec.ts:71-83`。
  - 后端是 JSON，目录 `$DSH_HOME/storages`。来源：`harness/packages/bundle/base/cordis.patch.yml:201-216`。
- **bundle 启用方式**：
  - bundle 是 `cordis.patch.yml` 中的 `insert` 行，后面的层按 `id` 覆盖同一行，最后写入的生效，并且整行替换 config。来源：`harness/packages/bundle/base/cordis.patch.yml:1-13`。
  - 一行可以用 `disabled: true` 或 `!!js` 条件禁用。来源：`base/cordis.patch.yml:25-30`。
  - 可选 bundle 由 `package.json` 中的 `dsh.bundle.patch` 和 `listedByDefault` 声明。来源：`harness/packages/experimental/session-search/package.json:39-44`。
  - 用户层 patch 文件是 `$DSH_HOME/cordis.patch.yml` 和 `$DSH_HOME/profiles/<name>/cordis.patch.yml`。来源：`harness/docs/user/guide/mcp-memory.md:33`。
- **Bob Work 的接入方式**：`build_patch` 每次启动都会生成 `bob.patch.yml`，用 `- id: bob-bridge, name: <插件 .mjs 绝对路径>` 插入自己的插件。来源：`src-tauri/src/agent_runtime.rs:257-293,527-532,553-557`。
  - `bob-bridge-plugin.mjs` 是不 import 任何东西的函数式插件，导出 `name` 和 `apply`，使用 `ctx.on('agent/status'|'agent/assistant-stream'|'agent/disposed')` 和 `ctx.effect`。来源：`src-tauri/resources/bob-bridge-plugin.mjs:6-37`。
  - 它的注释说明这只是验证用的写法，正式实现应自带服务端插件。来源：`src-tauri/resources/bob-bridge-plugin.mjs:1-5`。
- **相关仓库规则**：来源 `harness/AGENTS.md:135,139,141`；`harness/packages/AGENTS.md:7`。
  - 所有注册都要做成 effect。
  - 进入模型的内容必须能从会话日志重建。
  - 新行为应写成插件，不改 agent loop。
  - 产品可见的插件需要真实组装测试。

### Inferences
- **最小插件形态**：
  - 注册工具（例如 `memory_save`、`memory_search`、`memory_forget`）。
  - 在 `agent/pre-step` 中注入一条自定义 `source.kind`（如 `bob-memory`）的项目记忆消息，带"压缩后重注入"逻辑。
  - 在 `session/event`（`turn/end`、`compaction/summary`）中异步抽取。
  - 存储用 `node:sqlite` 文件或 `ctx.storageDomain`，路径通过 Config 字段传入，例如 `!!js dshHomePath('bob-memory')`，在 Bob Work 中会落到 `~/.bob-work/agent/dsh-home/bob-memory`。
- **section 与 pre-step 消息的取舍**：`systemPrompt.section` 的文本函数虽然能拿到 `session`，但每次记忆变化都会触发 supersession 更新，而且 section 位于请求前缀，对 KV cache 不友好。pre-step 追加消息的方式更符合 agent-instructions 的既有做法。
- **最大的工程不确定点**：Bob Work 的外部 `.mjs` 插件，在 SEA 打包运行时下能否 import `@deepseek-ai/dsh-tools`（`defineTool`）、`@deepseek-ai/dsh-llm`（`createUserMessage`）、`@deepseek-ai/schemastery`。bob-bridge 刻意没有 import。如果不能 import，就要手写工具定义对象，或者把插件作为 Harness 工作区包编进运行时。

### Gaps
- 没有验证 SEA 运行时中外部 `.mjs` 插件的模块解析能力，也没有验证 `ctx.tools.register` 能否接受未经 `defineTool` 包装的对象（`defineTool` 内部会包装 `execute`/`render` 等，见 `harness/packages/core/tools/src/schema.ts:557-569`）。
- 没有找到"每插件私有数据目录"的统一 API，只有 `dshHomePath` 这个惯例。

## 问题 6：运行时事实：Electron/Node 版本、node:sqlite 是否可用、原生依赖、嵌入/向量/搜索依赖

### Takeaway
Harness 要求 Node `^24.22.3 || >=26.13.1`。Bob Work 打包的 SEA 运行时内嵌 Node 24.22.3，桌面端用的 Electron ^44.11.5 也内嵌同一版本。`node:sqlite`（含 FTS5）在所有受支持的运行时上不需要任何开关就能用，已有三个包在用。原生依赖只有 node-pty、koffi 和自家 node-addon-system。仓库里没有任何嵌入、向量或 ONNX 依赖；唯一的检索库是 plugin-market 用的 `minisearch`。

### Cited Findings
- **Node 版本要求**：`engines.node` 为 `^24.22.3 || >=26.13.1`。来源：`harness/package.json:8-9`。
- **SEA 运行时**：内嵌 Node 版本取自 `scripts/primary-runtime/lock.json` 的 `"nodeVersion": "24.22.3"`。来源：`harness/scripts/primary-runtime/lock.json:2`；`harness/scripts/build-exe-for-python-sdk.ts:32-35`。
  - 构建方式是 `@yao-pkg/pkg --sea`。来源：`build-exe-for-python-sdk.ts:3,265,413`。
  - Bob Work 的 `scripts/build-runtime.sh` 调用的正是这个脚本。来源：`scripts/build-runtime.sh:1-10`。
  - 本机 `.tooling/node` 为 24.23.0。来源：`.tooling/node/include/node/node_version.h`。
- **Electron**：`"electron": "^44.11.5"`。来源：`harness/apps/desktop/package.json:79`。
  - Node 24.22.3 是 Electron 44.11.4 及以后版本内嵌的 Node。来源：`harness/.agents/notes/implemented/process/2026-10-15-node-24-runtime-floor.md` 的 Decision 段。
  - Bob Work 本身是 Tauri 应用，不用 Electron，Harness 以 SEA 子进程运行。来源：`src-tauri/src/agent_runtime.rs:534-557`。
- **node:sqlite 可用性**：原话是"Supported runtimes provide `node:sqlite` and native TypeScript stripping without opt-in flags"。来源：`harness/.agents/notes/implemented/process/2026-10-15-node-24-runtime-floor.md:24`。
  - 使用者：`session-query-sqlite`（`harness/packages/session-query/session-query-sqlite/src/schema.ts:52`）、`storage-sqlite`、`session-persistence-sqlite`。
  - 启用时会有"experimental-SQLite startup warning"。来源：`harness/.agents/notes/archived/architecture/2026-08-13-session-content-search-opt-in.md:30`。
- **原生依赖**：允许执行构建脚本的包有 `esbuild`、`lefthook`、`node-pty`、`koffi`。来源：`harness/pnpm-workspace.yaml:37-55`。
  - 另有自家原生插件 `native/`，即 `@deepseek-ai/node-addon-system`。来源：`harness/AGENTS.md:73`。
- **检索、嵌入、向量依赖**：
  - 在全部工作区 `package.json` 中检索 better-sqlite3、sqlite3、sql.js、sqlite-vec、onnxruntime、transformers、hnswlib、usearch、faiss、lancedb、fastembed、minisearch、flexsearch、lunr、fuse.js、orama、jieba、tiktoken 等名字，只命中一项：`"minisearch": "^7.2.0"`，在 `harness/packages/boot/plugin-market/package.json:69`。
  - session-reference 的候选过滤用的是自家模糊匹配工具 `util/text-search`。来源：`harness/packages/context/session-reference/README.md:42`。

### Inferences
- 记忆存储用 `node:sqlite` 加 FTS5，零新增原生依赖，与 Harness 现有做法一致。
- 语义检索有两条路：
  - 新增嵌入依赖（例如 sqlite-vec 扩展或 ONNX 模型），会增加 SEA 打包和原生构建的负担；
  - 经 Bob API 调用远端 embedding，需要符合 Bob Work 的凭据外发策略（`credential_policy.rs`，见 Bob Work 的 CLAUDE.md）。
- `minisearch` 是纯 JS、已在依赖树中，可以作为轻量 BM25 候选。但它在 plugin-market 包内，记忆插件要用就得自己声明依赖。

### Gaps
- 没有核实 Node 24.22.3 的 `node:sqlite` 是否支持 `loadExtension`/`allowExtension`（加载 sqlite-vec 需要这一能力），也没有核实 SEA 打包后能否加载外部 `.dylib`/`.so`。
- 没有核实 Node 内置 SQLite 是否默认编译了 FTS5 的 trigram tokenizer。仓库只说 trigram"测过但被否决"，说明它可用，但没给版本细节。来源：`harness/packages/session-query/session-query-sqlite/README.md:158`。

## 问题 7：仓库中已有的 "memory"、"remember"、"记忆" 相关代码、文档或 TODO

### Takeaway
Harness 没有第一方的长期记忆插件，也没有相关 TODO。已有的东西有两类：
- 一份"连接第三方记忆 MCP 服务"的用户指南，附三份默认关闭的 overlay：Memorix、MCP Reference Memory、Engram；
- cookbook 中"Memory = section provider + tool"的定位。

Bob Work 自己的代码里也没有记忆功能。

### Cited Findings
- **第三方记忆 MCP 指南**：`harness/docs/user/guide/mcp-memory.md:1-101`，中文版为 `mcp-memory.zh.md`。
  - 三份默认关闭的参考配置：Memorix `1.3.0`、`@modelcontextprotocol/server-memory@2026.7.4`、Engram `v1.20.0`，都走 stdio。来源：`mcp-memory.md:5,17-21`。
  - DSH 不负责下载服务器、初始化数据库或选择 embedding 模型。来源：`mcp-memory.md:11`。
  - shipped 组合中没有任何记忆服务器。来源：`mcp-memory.md:31`。
  - Memorix 不需要 LLM 或 embedding 也能运行，并从 DSH 工作目录推导 Git 项目身份。来源：`mcp-memory.md:44`。
  - Reference Memory 只做大小写不敏感的子串匹配，没有语义检索、自动摘要、冲突消解或遗忘策略。来源：`mcp-memory.md:55`。
  - Engram 自己管理存储（`~/.engram`）和项目识别（Git）。来源：`mcp-memory.md:64`。
  - 指南给了一段建议追加的模型指令。来源：`mcp-memory.md:68-70`。
  - 指南给了跨会话验证步骤：同一宿主里新开会话，不用重启。来源：`mcp-memory.md:74-82`。
  - 接入方式是通用的 `dsh-mcp-client` 行，工具名为 `mcp__<server>__<tool>`。来源：`mcp-memory.md:11,86-99`。
- **对应的 overlay 文件**：`harness/apps/cli/config/examples/mcp-memory/memorix.cordis.yml:1-11`、`mcp-reference-memory.cordis.yml:1-13`、`engram.cordis.yml:1-11`。
  - 都是 `- insert` 一行 `@deepseek-ai/dsh-mcp-client`，并设 `cwd: !!js process.cwd()`。
- **cookbook 定位**：`| Memory | section provider + tool |`。来源：`harness/docs/cookbook/extension-cookbook.md:169`。
- **tool-ralph 中的"长期记忆"**：说的是"工作区就是唯一的跨轮长期记忆"，不是记忆功能。来源：`harness/packages/experimental/tool-ralph/README.md:163`；`harness/packages/experimental/tool-ralph/src/index.ts:160`。
- **无关的"记忆"**：其余命中都是 UI 阅读位置、函数结果缓存这类意思，与长期记忆无关。例如 `harness/packages/client/ui-session-status/README.md:74` 和 `harness/packages/identity/anonymous-user-id/README.zh.md:67`。
- **`form: 'recall'` 已有的用法**：session-reference 和 plugin-reference 两处。来源：`harness/packages/llm/llm/src/message.ts:126`；`harness/packages/context/session-reference/src/index.ts:378`；`harness/packages/boot/plugin-manager/src/plugin-reference.ts:27,214`。
- **Bob Work 侧**：在 `src`、`src-tauri/src`、`docs` 中检索"记忆/memory"，没有记忆功能相关的命中，只有登录意图缓存、内存释放之类的无关代码，例如 `src/components/workbench/AgentMatrixLobby.tsx:624`。

### Inferences
- **最快的验证路线**：在 `bob.patch.yml` 中插入一行 `dsh-mcp-client`，连接一个第三方记忆 MCP。不改 Harness 代码，但要用户本机安装 Node 或 Go 二进制。另外，三者都按 Git 项目或自身规则识别项目，不一定与 Bob Work 的项目键一致。
- **长期路线**：做自研插件（问题 5 的形态），或者把选定开源方案的核心库嵌入插件。这样可以控制中文检索、项目键和数据目录（`~/.bob-work/...`）。
- **"remember"检索的局限**：在 packages 和 docs 中只用了有限的模式（如 "remember that"、"TODO.*memor"），没有发现记忆相关 TODO。宽泛的 "remember" 一词噪声太大，没有逐条筛查。

### Gaps
- 没有搜索 GitHub 上游的 issue 或 PR，确认 DeepSeek Harness 官方有没有记忆功能的规划。本次只看本地代码，`.agents/notes` 中也没有找到相关的设计笔记。
