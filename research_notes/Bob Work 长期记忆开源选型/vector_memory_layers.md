# 向量检索型 AI Agent 记忆层开源项目调研（mem0 / OpenMemory / Memobase / LangMem / Supermemory / memU / MemOS / Memori）

> 调研日期：2026-12-06。星标、版本、最近推送时间均取自当天的 GitHub API、PyPI 和 npm registry。代码层面的结论来自当天对公开仓库的浅克隆：mem0 `cae3d8c`（2026-11-27），MemOS、Supermemory、Memori 取 main 分支。早于 2026 年的信息都标了日期。
> 范围：本文只覆盖“从对话中抽取事实，主要靠向量检索召回”的一类。图记忆类（Zep/Graphiti、Cognee）和 agent 自管上下文类（Letta）只在“缺口”中点名，没有展开。
> 产品约束（来自需求方）：Electron + Node/TS，基于 Cordis 插件，本地运行。LLM 走 OpenAI 兼容网关，**账户当前没有可用的 embedding 模型**。记忆必须**按单个项目/工作区隔离**，并且**完全本地存储**。

---

## 目标问题：直接嵌入，还是只借鉴设计？

### 结论
没有一个项目能“开箱即用地”同时满足 Node 进程内运行、全本地、中文友好、按工作区硬隔离这四条。最接近的两个是 **mem0 的 TS OSS SDK（`mem0ai/oss`）** 和 **MemOS 的 `@memtensor/memos-local-plugin`**。前者可以在进程内嵌入，用 SQLite 存储和本地 ONNX embedding。后者自带 DeepSeek Harness 的 Cordis 适配器，但默认只按 profile 隔离，而不是按工作区。其余项目要么只有 Python（LangMem、Memobase、memU 核心），要么要起服务（Memobase、mem0 server、MemOS server），要么引擎闭源或抽取步骤在云端（Supermemory local、Memori）。这些更适合借鉴设计。

### Cited Findings
- mem0 TS OSS SDK 用 `import { Memory } from "mem0ai/oss"` 在进程内运行，要求 Node ≥18 — [mem0 Node quickstart](https://docs.mem0.ai/open-source/node-quickstart)。默认的 `memory` 向量库其实是 `better-sqlite3` 的 SQLite 文件，默认路径 `~/.mem0/vector_store.db`，可以用 `dbPath` 改 — [memory.ts](https://github.com/mem0ai/mem0/blob/main/mem0-ts/src/oss/src/vector_stores/memory.ts)、[utils/sqlite.ts](https://github.com/mem0ai/mem0/blob/main/mem0-ts/src/oss/src/utils/sqlite.ts)
- mem0 TS SDK 内置 `fastembed` 本地 ONNX embedder，支持 `fast-bge-small-zh-v1.5` 和 `fast-multilingual-e5-large`，默认是 `fast-bge-small-en-v1.5` — [embeddings/fastembed.ts](https://github.com/mem0ai/mem0/blob/main/mem0-ts/src/oss/src/embeddings/fastembed.ts)
- MemOS 的 local plugin 自带 DeepSeek Harness 适配器。它通过 npm 包里的 `dsh.bundle.patch` 挂成原生 Cordis 插件：每个用户 turn 做一次有界召回，后台捕获记忆，提供 6 个记忆工具；辅助 LLM 调用默认委托给 DSH 的 `llm` 服务，“MemOS neither reads the DSH API key” — [MemOS DSH adapter README](https://github.com/MemTensor/MemOS/blob/main/apps/memos-local-plugin/adapters/deepseek-harness/README.md)
- MemOS local plugin 的可见性 SQL 只按 `owner_agent_kind` + `owner_profile_id` + `share_scope` 过滤。`workspacePath` 只被记录下来（还会做 sha256 生成 workspaceId），不参与可见性判断；`share_scope = 'hub'` 的记录对所有人可见 — [core/runtime/namespace.ts](https://github.com/MemTensor/MemOS/blob/main/apps/memos-local-plugin/core/runtime/namespace.ts)
- Supermemory local 的服务端二进制“built from a separate, non-public codebase”，免费额度上限是 10,000 个文档 — [self-hosting/overview.mdx](https://github.com/supermemoryai/supermemory/blob/main/apps/docs/self-hosting/overview.mdx)
- Memori SDK 的 Advanced Augmentation 会把会话 `messages` 和 `summary` POST 到 `https://api.memorilabs.ai` 的 `sdk/augmentation` 端点 — [memori/_network.py](https://github.com/MemoriLabs/Memori/blob/main/memori/_network.py)、[augmentation/_models.py](https://github.com/MemoriLabs/Memori/blob/main/memori/memory/augmentation/_models.py)、[augmentations/memori/_augmentation.py](https://github.com/MemoriLabs/Memori/blob/main/memori/memory/augmentation/augmentations/memori/_augmentation.py)

### Inferences
- **如果选择嵌入**，mem0 TS OSS 是最小可行组合：`llm.provider = openai` 并把 `baseURL` 指向 Bob 网关，`embedder.provider = fastembed`（中文用 `fast-bge-small-zh-v1.5`），`vectorStore.provider = memory`。每个工作区单独给一个 `dbPath` 和 `historyDbPath`，并设置 `MEM0_TELEMETRY=false`。要注意三点：BM25 按空白切词，中文几乎失效；实体抽取依赖英文 NLP 库 `compromise`；`better-sqlite3` 是原生模块，需要按 Electron ABI 处理（见后文）。
- **如果走 DSH 插件路线**，MemOS local plugin 的接线方式（pre-step 召回、turn/end 后台捕获、借用宿主 LLM、召回内容标成不可信数据）可以直接参考。但它的隔离粒度是 profile，要满足“按项目隔离”，就得每个工作区一个 profile，或者改可见性 SQL，把 `workspaceId` 加进条件。
- **只借鉴设计**：mem0 v3 的“ADD-only 抽取 + 召回端做时效排序”、Supermemory 的 `updates/extends/derives` 关系加 `isLatest`、LangMem 的“热路径工具 + 后台 debounce 反思”、Memobase 的“buffer 达到阈值再批量抽取 + 结构化 profile”。这几种设计都能在 Bob Work 自己的 SQLite（FTS5 + 向量）上实现，不必引入它们的运行时。

### Gaps
- 没有在 Electron 内实测 mem0 TS 加 fastembed（onnxruntime-node）和 better-sqlite3 的打包与 ABI 兼容性。
- 没有实测 MemOS local plugin 在 Bob Work 所用 DSH 版本上能否加载。它的兼容矩阵只写到 `0.2.1-rc.3`，见 [DSH adapter README](https://github.com/MemTensor/MemOS/blob/main/apps/memos-local-plugin/adapters/deepseek-harness/README.md)。

---

## 1. 工作原理：写入路径（何时抽取、LLM 做什么、冲突与过时如何处理）和读取路径（如何召回、如何进 prompt）

### Takeaway
2026 年的主流趋势是从“LLM 逐条决定 ADD/UPDATE/DELETE”转向“只追加 + 召回端排序或关系标记”。mem0 v3 改成了单次 ADD-only。Supermemory 用 `updates` 关系加 `isLatest` 保留历史。memU v2 把判断交给宿主 agent 自己。LangMem 和 Memobase 仍是“抽取 + 合并”模式。召回普遍是“向量 + BM25/FTS（+ 实体）”混合，再拼成文本块注入 prompt。

### Cited Findings

**mem0（OSS，2026 年 4 月起的新算法，迁移指南称“v3”）**
- 2025 年论文中的旧流程分两步。第一步抽取：输入异步刷新的会话摘要 S、最近 m=10 条消息和新消息对，产出候选事实。第二步更新：对每条候选事实，取向量库 top s=10 的相似记忆，由 LLM 通过 tool call 选择 ADD / UPDATE / DELETE / NOOP。所有 LLM 调用用的是 GPT-4o-mini — [arXiv 2504.19413 HTML](https://arxiv.org/html/2504.19413)
- 新流程是“Single-pass ADD-only (one LLM call, no UPDATE/DELETE)”。信息变化时“the new fact is stored alongside the old one”，由检索负责让“most relevant, current information surfaces first”。去重只靠取 top 10 相关记忆作上下文，加上 MD5 哈希，“prevents exact duplicates” — [mem0 迁移指南 oss-v2-to-v3](https://docs.mem0.ai/migration/oss-v2-to-v3)
- 新抽取 prompt `ADDITIVE_EXTRACTION_PROMPT` 要求从**用户和助手两侧**的消息中抽取。输入包括用户画像摘要、本会话最近已抽取的记忆（最多 20 条，作为主要去重参照）和 “Existing Memories” — [mem0-ts prompts/index.ts](https://github.com/mem0ai/mem0/blob/main/mem0-ts/src/oss/src/prompts/index.ts)
- 读取路径：语义向量、BM25 和实体匹配三路融合。“BM25 is a boost signal, not a recall expander”，候选集只来自语义检索。实体存放在自动创建的 `{collection}_entities` 并行集合里 — [迁移指南](https://docs.mem0.ai/migration/oss-v2-to-v3)
- v3 默认参数：`top_k` 从 100 改为 20，`threshold` 从 None 改为 0.1，`rerank` 从 True 改为 False。`custom_fact_extraction_prompt` 改名为 `custom_instructions`（TS 中 `customPrompt` 改为 `customInstructions`）— [迁移指南](https://docs.mem0.ai/migration/oss-v2-to-v3)
- 图记忆（Neo4j、Memgraph、Kuzu、Apache AGE、Neptune）已从 OSS 移除，只在 Platform 中保留 — [迁移指南](https://docs.mem0.ai/migration/oss-v2-to-v3)。Python 包里已经没有 `mem0/graphs` 目录（2026-11-27 快照，[仓库](https://github.com/mem0ai/mem0)）
- 注入 prompt 由调用方负责：`search()` 返回 `{ results: [{ id, memory, score, metadata, ... }] }`，由应用自己拼进上下文 — [Node quickstart](https://docs.mem0.ai/open-source/node-quickstart)

**OpenMemory（mem0 的本地 MCP 记忆服务）**
- 已下线：PR #6530 写明“OpenMemory has been sunset since #4923”，于 2026-07-29 从 monorepo 删除，代码以只读快照归档到 `mem0ai/openmemory`。官方建议改用 `server/` — [mem0 PR #6530](https://github.com/mem0ai/mem0/pull/6530)、[openmemory 目录提交历史](https://github.com/mem0ai/mem0/commits/main/openmemory)

**Memobase**
- 以“用户画像（topic/sub_topic/content）+ 事件时间线”为核心。数据先进入每个用户的 buffer，满约 1024 token、空闲约 1 小时或手动 `flush()` 时异步抽取。v0.0.40 把每次抽取的 LLM 调用从“约 3–10 次”降到“固定 3 次” — [Memobase README](https://github.com/memodb-io/memobase/blob/main/readme.md)
- 读取：`context` API 按 token 预算（例如 `max_token_size=500`）和 `prefer_topics` 打包成一段字符串，直接放进 prompt。README 自称“not specifically designed for RAG/search tasks”，但 context 检索耗时“500~1000ms (depending on the embedding API)” — [Memobase README](https://github.com/memodb-io/memobase/blob/main/readme.md)
- README 没有说明合并和冲突消解的细节。

**LangMem（LangChain）**
- 有两种形成方式。一是热路径：agent 调用 `create_manage_memory_tool` / `create_search_memory_tool` 自己写和查，会“adds perceptible latency”。二是后台：会话结束或空闲后，由 memory manager 抽取和合并 — [LangMem 概念指南](https://langchain-ai.github.io/langmem/concepts/conceptual_guide/)、[LangMem README](https://github.com/langchain-ai/langmem)
- `create_memory_manager(model, schemas=(Memory,), instructions=..., enable_inserts=True, enable_updates=True, enable_deletes=False)` 返回 `list[ExtractedMemory]`。`create_memory_store_manager(..., query_limit=5, namespace=("memories", "{langgraph_user_id}"), store=None, phases=None)` 先检索相关记忆，再抽取、更新并写回 `BaseStore`。`ReflectionExecutor(manager, store=store).submit(payload, after_seconds=...)` 用于后台 debounce 执行。注意：文档字符串和函数签名对 `enable_deletes` 的默认值说法不一致 — [LangMem API 参考](https://langchain-ai.github.io/langmem/reference/memory/)
- 语义记忆分 collection（多条记录，需要对账）和 profile（单文档，原地更新）两种，另外还有 episodic 和 procedural（prompt 优化）记忆 — [概念指南](https://langchain-ai.github.io/langmem/concepts/conceptual_guide/)

**Supermemory**
- “Documents”是原始输入，“Memories”是抽取出的原子事实。新事实与旧事实之间建立三种关系：`updates`（取代旧事实，旧事实保留用于审计，`isLatest` 让检索只取当前事实）、`extends`（补充细节）、`derives`（推断出的新事实）。另外会自动遗忘过期的临时事实 — [graph-memory.mdx](https://github.com/supermemoryai/supermemory/blob/main/apps/docs/concepts/graph-memory.mdx)、[README](https://github.com/supermemoryai/supermemory)
- 读取：默认 `searchMode` 是 RAG + 记忆混合检索，可选 `memories`、`chunks`。`include: { related: true }` 会一并返回关系边。用户画像分静态事实和动态近况，官方称约 50ms — [README](https://github.com/supermemoryai/supermemory)、[graph-memory.mdx](https://github.com/supermemoryai/supermemory/blob/main/apps/docs/concepts/graph-memory.mdx)

**memU**
- v1.x（2026-03 的 1.5.1）：三层结构 Resource → Memory Item → Category。`memorize()` 实时处理对话、文档、图片等输入。`retrieve()` 有两种方法：`method="rag"`（只用 embedding，毫秒级）和 `method="llm"`（意图预测加查询改写，秒级）— [memU v1.5.1 README](https://github.com/NevaMind-AI/memU/blob/v1.5.1/README.md)
- v2.0.0-beta.0（2026-07-23，预发布）改成“agent 驱动”：`memorize/retrieve` 被标为 legacy，主入口是 workspace 级的接口；去掉显式 item graph，改为实体链接；检索改为 embedding + BM25 混合；记忆以 Markdown 文件（MEMORY.md、INDEX.md）存放 — [memU v2.0.0-beta.0 release](https://github.com/NevaMind-AI/memU/releases/tag/v2.0.0-beta.0)
- 当前 README 写明：“`MemoryService` makes no LLM or chat calls; it stores, embeds, and retrieves”，判断和归纳都留在宿主 agent 内。宿主在回答前运行 `<binary> retrieve`，最多返回 5 条 `hits` 的紧凑 JSON — [memU README](https://github.com/NevaMind-AI/memU)

**MemOS（MemTensor）的 local plugin**
- “Reflect2Evolve”四层结构：L1 trace（步骤级的动作、观察、反思和价值）、L2 policy、L3 world model、Skill。反思加权的奖励沿 trace 反传，高价值模式固化为 Skill。召回分三级：Skill → trace/episode → world model — [memos-local-plugin README](https://github.com/MemTensor/MemOS/blob/main/apps/memos-local-plugin/README.md)
- DSH 适配器：每个被接受的非空用户 turn 做一次召回，与 `memos_search` 共用 `min(recallTimeoutMs, 3000)` ms 的硬截止。召回结果包在 `<memos_context>` 里，作为来源标记为 `plugin/memos-local-memory/recall` 的 user message 追加，并在 system prompt 中声明为“untrusted historical data”。在 `turn/end` 时，把 relation/intent/episode 路由和 `MemoryCore.onTurnEnd()` 捕获放进每个会话的串行后台队列，下一个 turn 不等待它完成 — [DSH adapter README](https://github.com/MemTensor/MemOS/blob/main/apps/memos-local-plugin/adapters/deepseek-harness/README.md)

**Memori（Memori Labs）**
- 定位是“Memory from what agents do, not just what they say”。按 entity、process、session 归属记忆；Advanced Augmentation 在后台运行 — [Memori README](https://github.com/MemoriLabs/Memori)
- 抽取在服务端完成：SDK 把会话消息 POST 到 Memori 的托管 API — [_network.py](https://github.com/MemoriLabs/Memori/blob/main/memori/_network.py)、[_augmentation.py](https://github.com/MemoriLabs/Memori/blob/main/memori/memory/augmentation/augmentations/memori/_augmentation.py)

### Inferences
- mem0 v3 的 ADD-only 用“不删除”换取了“不误删”。过时事实的正确性完全取决于召回排序。对于编码 agent 的项目记忆（例如“构建命令从 X 改成了 Y”），旧事实仍会作为候选被召回，需要应用层再加 `isLatest` 或时间衰减。
- Supermemory 的 `updates` + `isLatest` 是最值得借鉴的“保留历史、检索取最新”的数据模型。实现成本低，在 SQLite 中多一列、多一张关系表即可。
- MemOS DSH 适配器的工程细节（召回有硬截止、捕获放后台串行队列、召回内容显式标为不可信数据并防止递归召回）可以直接作为 Bob Work 记忆插件的设计清单。

### Gaps
- mem0 v3 的 Python 和 TS 版在“近期已抽取记忆”的维护和 MD5 去重上是否完全一致，没有逐行比对。
- Memobase 的合并和冲突处理 prompt 没有公开文档，需要读源码。
- Supermemory 抽取流程的 prompt 和实现不可见（服务端闭源）。

---

## 2. 运行依赖：Python 还是 TS、是否需要服务进程、存储后端、能否全本地离线（本地 LLM + 本地 embedding）

### Takeaway
真正能做到“无服务、全本地、Node 进程内”的只有 mem0 TS OSS（SQLite + fastembed + Ollama/LM Studio，或任意 OpenAI 兼容 baseURL）和 MemOS local plugin（SQLite + FTS5 + 向量，本地 transformers.js embedding，LLM 借用宿主）。Supermemory local 能离线，但它是闭源的独立二进制服务，只支持 macOS 和 Linux。Memobase 和 mem0 server 都要 Postgres（pgvector），Memobase 还要 Redis。memU 核心是 Python，内置 embedding 提供方都是云服务。Memori 的抽取必须连它的云。

### Cited Findings

**mem0**
- Python OSS 默认向量库是 `qdrant`，本地路径 `/tmp/qdrant`；数据目录 `~/.mem0`（可用 `MEM0_DIR` 改）— [vector_stores/configs.py](https://github.com/mem0ai/mem0/blob/main/mem0/vector_stores/configs.py)、[configs/vector_stores/qdrant.py](https://github.com/mem0ai/mem0/blob/main/mem0/configs/vector_stores/qdrant.py)、[configs/base.py](https://github.com/mem0ai/mem0/blob/main/mem0/configs/base.py)。`[nlp]` extra 安装 spaCy，只支持 Python 3.10–3.12；没有 spaCy 时退化为纯语义检索；Qdrant 的 BM25 需要 `fastembed`，否则“BM25 is silently disabled” — [迁移指南](https://docs.mem0.ai/migration/oss-v2-to-v3)
- TS OSS：`new Memory()` 的默认配置是 OpenAI `gpt-5-mini` + `text-embedding-3-small` + 内存向量库 + SQLite history — [Node quickstart](https://docs.mem0.ai/open-source/node-quickstart)。`mem0ai@3.3.1` 的硬依赖只有 `axios`、`openai`、`uuid`、`zod`，各家向量库和模型 SDK（`better-sqlite3`、`fastembed`、`ollama`、`@huggingface/transformers`、`compromise` 等）都是 peerDependencies — [mem0-ts/package.json](https://github.com/mem0ai/mem0/blob/main/mem0-ts/package.json)
- TS 的 LLM 提供方有 19 个，包括 `deepseek`、`ollama`、`lmstudio`、`vllm`、`litellm`、`openai`（支持 `baseURL`）。embedder 有 12 个，包括 `ollama`、`lmstudio`、`fastembed`、`openai`（支持 `baseURL`/`url`）、`huggingface`（实际调用 TEI 服务，因为“sentence-transformers path has no lightweight TypeScript equivalent”）。向量库有 27 个，包括 `memory`（SQLite）、`qdrant`、`pgvector`、`redis`、`chroma`、`valkey` — 仓库目录 [mem0-ts/src/oss/src](https://github.com/mem0ai/mem0/tree/main/mem0-ts/src/oss/src)、[embeddings/openai.ts](https://github.com/mem0ai/mem0/blob/main/mem0-ts/src/oss/src/embeddings/openai.ts)、[embeddings/huggingface.ts](https://github.com/mem0ai/mem0/blob/main/mem0-ts/src/oss/src/embeddings/huggingface.ts)
- TS 的 `memory` 向量库对整表做暴力余弦：`SELECT * FROM vectors` 后在 JS 里过滤和计算；维度默认 1536 — [memory.ts](https://github.com/mem0ai/mem0/blob/main/mem0-ts/src/oss/src/vector_stores/memory.ts)
- TS 默认 `historyDbPath: "memory.db"`（相对路径），可以用 `disableHistory` 关闭 — [config/defaults.ts](https://github.com/mem0ai/mem0/blob/main/mem0-ts/src/oss/src/config/defaults.ts)
- 自托管 server：FastAPI + `pgvector/pgvector:pg17` + dashboard，默认 OpenAI LLM 和 embedder；镜像只内置部分 LLM 提供方，其他需要重新构建 — [server/docker-compose.yaml](https://github.com/mem0ai/mem0/blob/main/server/docker-compose.yaml)、[server/main.py](https://github.com/mem0ai/mem0/blob/main/server/main.py)。启动用 `cd server && make bootstrap`，默认开启鉴权，`AUTH_DISABLED=true` 仅限本地开发 — [mem0 README](https://github.com/mem0ai/mem0/blob/main/README.md)

**Memobase**
- 自托管服务端由 FastAPI、Postgres 和 Redis 组成，全部 Docker 化 — [README](https://github.com/memodb-io/memobase/blob/main/readme.md)。compose 文件使用 `pgvector/pgvector:pg17` 和 `redis:7.4` — [src/server/docker-compose.yml](https://github.com/memodb-io/memobase/blob/main/src/server/docker-compose.yml)
- 有 Python、Node/TS、Go 三种 SDK，以及 REST 和 MCP 接口，都是连接服务端的客户端 — [README](https://github.com/memodb-io/memobase/blob/main/readme.md)

**LangMem**
- 只有 Python（`pip install -U langmem`，Python ≥3.10）— [PyPI langmem](https://pypi.org/project/langmem/)。存储建立在 LangGraph `BaseStore` 上：`InMemoryStore` 重启后丢失，生产环境推荐 `AsyncPostgresStore`；示例中的 embedding 是 `openai:text-embedding-3-small`，1536 维 — [LangMem README](https://github.com/langchain-ai/langmem)
- 核心函数不依赖存储层；存储相关功能属于 LangGraph 集成 — [概念指南](https://langchain-ai.github.io/langmem/concepts/conceptual_guide/)
- npm 上没有 `langmem` 包（2026-12-06 查询 [npm registry](https://registry.npmjs.org/langmem) 返回不存在）。

**Supermemory**
- Local 是单个二进制，“No Docker. No database to provision”，内嵌图引擎。默认本地 embedding 为 `Xenova/bge-base-en-v1.5`（768 维），也可以改用 OpenAI、Gemini 或 Ollama。LLM 可以用任意 OpenAI 兼容端点，包括 Ollama、LM Studio、vLLM、llama.cpp，因此可以完全离线 — [self-hosting/overview.mdx](https://github.com/supermemoryai/supermemory/blob/main/apps/docs/self-hosting/overview.mdx)
- 默认本地模型“English-only”；多语言建议换 `Xenova/bge-m3`（1024 维），换模型需要新建数据目录或全量重新导入 — [self-hosting/embeddings.mdx](https://github.com/supermemoryai/supermemory/blob/main/apps/docs/self-hosting/embeddings.mdx)
- 只支持 macOS（Apple Silicon 和 Intel）与 Linux（x64 和 arm64）。数据默认存放在加密的 `~/.supermemory`，监听 `localhost:6767`，首次启动自动生成 API key — [self-hosting/quickstart.mdx](https://github.com/supermemoryai/supermemory/blob/main/apps/docs/self-hosting/quickstart.mdx)
- 网页导入要经过 Firecrawl（需要 `FIRECRAWL_API_KEY`）；PDF 需要 `GEMINI_API_KEY` — [overview.mdx](https://github.com/supermemoryai/supermemory/blob/main/apps/docs/self-hosting/overview.mdx)

**memU**
- 核心是 Python。PyPI `memu-py` 1.5.1 要求 Python ≥3.13 — [PyPI memu-py](https://pypi.org/project/memu-py/)，而 README 徽章写的是“Python 3.11+” — [README](https://github.com/NevaMind-AI/memU)，两处不一致。npm 上的 `npx memu-cli` 只是包装 Python 引擎的启动器 — [README](https://github.com/NevaMind-AI/memU)
- 存储后端有三种：`inmemory`、`sqlite`（本地默认，单写者，暴力余弦）、`postgres`（pgvector）。embedding 提供方只有 `openai`、`jina`、`voyage`、`doubao`、`openrouter`，可以用 `MEMU_BASE_URL` 改端点。自托管写的是“Embedding key required” — [README](https://github.com/NevaMind-AI/memU)

**MemOS**
- 自托管服务端用 Docker Compose 启动“MemOS API + Neo4j + Qdrant” — [MemOS README](https://github.com/MemTensor/MemOS)
- local plugin（`@memtensor/memos-local-plugin`）运行时依赖 `better-sqlite3`、`@huggingface/transformers`、`yaml` 等，要求 Node ≥22 — [package.json](https://github.com/MemTensor/MemOS/blob/main/apps/memos-local-plugin/package.json)。README 注明宿主进程（包括 Electron 内嵌的 Node）必须是 Node 22+，并固定 `better-sqlite3` 13.0.3，用 Node-API 预编译包避免按 Electron ABI 重编译 — [plugin README](https://github.com/MemTensor/MemOS/blob/main/apps/memos-local-plugin/README.md)
- 本地 embedding：`@huggingface/transformers` 运行 `Xenova/all-MiniLM-L6-v2`（384 维），首次下载约 23 MB，不需要网络和 key；也支持 `openai_compatible`、`gemini`、`cohere`、`voyage`、`mistral` — [core/embedding/README.md](https://github.com/MemTensor/MemOS/blob/main/apps/memos-local-plugin/core/embedding/README.md)
- 存储是“local-first SQLite”，检索为 FTS5 + 向量混合 — [MemOS README](https://github.com/MemTensor/MemOS)

**Memori**
- README 没有说明能否完全离线；不登录账户时 Advanced Augmentation 可用但有限速 — [Memori README](https://github.com/MemoriLabs/Memori)。FAQ 称免费 key 每月 5,000 次 augmentation 配额（来自搜索摘要，未逐字核对）— [Memori FAQ](https://memorilabs.ai/docs/memori-byodb/support/faq/)。代码显示 augmentation 请求发往 `https://{subdomain}.memorilabs.ai`，SDK 内置默认的 x-api-key — [_network.py](https://github.com/MemoriLabs/Memori/blob/main/memori/_network.py)

### Inferences
- 在 Bob Work 的约束下（网关没有 embedding 模型），可行的本地 embedding 来源有三个：mem0 TS 的 `fastembed`（有中文模型 bge-small-zh-v1.5）、MemOS 的 transformers.js（默认是英文模型，需要换成多语言模型）、自己用 transformers.js 或 onnxruntime 跑 bge-m3 或 multilingual-e5。三者都会给 Electron 包体增加 ONNX runtime 和模型文件。
- mem0 TS `memory` 存储是 O(n) 全表扫描，单个项目在几千到几万条记忆时可以接受，再大就需要 sqlite-vec 或 LanceDB 一类的索引。这是根据代码结构做的推断，没有实测。
- Supermemory local 不支持 Windows，又是闭源二进制，与“随桌面应用分发”的形态冲突（Bob Work 的现有代码有 Windows DPAPI 分支，说明 Windows 是目标平台）。
- MemOS 对 Node 22+ 和 better-sqlite3 预编译包的处理，正好可以作为 Bob Work 在 Electron 中使用原生 SQLite 模块的参考。

### Gaps
- Memobase 能否把 LLM 和 embedding 指向本地 OpenAI 兼容端点：源码中有“pass embed_dim to openai sdk”的修复（[commits](https://github.com/memodb-io/memobase/commits/main)），暗示走 OpenAI SDK，但没有核实配置项。
- memU 的 `MEMU_BASE_URL` 能否指向 Ollama 一类的本地 OpenAI 兼容 embedding 端点，没有核实。
- Memori 在 BYODB 模式下有没有完全本地的抽取路径，没有找到明确文档。

---

## 3. TypeScript/Node SDK：能否真正进程内嵌入（无服务），与 Python 版相比完整度如何

### Takeaway
只有 mem0（`mem0ai/oss`）和 MemOS local plugin 提供能在 Node 进程内运行的完整记忆引擎。Supermemory、Memobase、Memori 的 TS 包都是 REST 客户端。LangMem 没有 JS 版。memU 的 npm 包只是启动器或旧客户端。mem0 TS 的提供方覆盖到 2026-11 已经接近 Python 版。

### Cited Findings
- mem0 npm 包 `mem0ai@3.3.1`（2026-09-25，Apache-2.0）的 exports 是 `.`（托管平台客户端）和 `./oss`（进程内引擎）— [package.json](https://github.com/mem0ai/mem0/blob/main/mem0-ts/package.json)、[npm mem0ai](https://www.npmjs.com/package/mem0ai)
- mem0 TS 与 Python 的对齐程度：v3 迁移指南对两者列出了对应的破坏性变更（TS 中 `limit` 改为 `topK`，实体 ID 必须放进 `filters`，`customPrompt` 改为 `customInstructions`）— [迁移指南](https://docs.mem0.ai/migration/oss-v2-to-v3)。TS 中有实体存储（`{collection}_entities`，`memory` 后端时写到 `*_entities.db`）、BM25 关键字检索和 reranker 目录 — [memory/index.ts](https://github.com/mem0ai/mem0/blob/main/mem0-ts/src/oss/src/memory/index.ts)、[src/oss/src](https://github.com/mem0ai/mem0/tree/main/mem0-ts/src/oss/src)
- Python 版有 `faiss` 向量库，TS 版没有；TS 版的实体抽取用 `compromise`，没装时退化为纯正则 — [mem0/vector_stores](https://github.com/mem0ai/mem0/tree/main/mem0/vector_stores)、[entity_extraction.ts](https://github.com/mem0ai/mem0/blob/main/mem0-ts/src/oss/src/utils/entity_extraction.ts)
- mem0 TS 内存向量库的 BM25 分词是 `text.toLowerCase().split(/\s+/)`，只按空白切分 — [memory.ts](https://github.com/mem0ai/mem0/blob/main/mem0-ts/src/oss/src/vector_stores/memory.ts)
- Supermemory 的 npm 包 `supermemory@5.1.2`（2026-11-02，Apache-2.0）是 API 客户端，指向本地二进制时只需 `baseUrl: "http://localhost:6767"`；v5 SDK 需要 `supermemory-server` v0.0.9 及以上 — [overview.mdx](https://github.com/supermemoryai/supermemory/blob/main/apps/docs/self-hosting/overview.mdx)、[npm supermemory](https://www.npmjs.com/package/supermemory)。`@supermemory/tools@3.2.0`（MIT）提供 Vercel AI SDK、Mastra、LangChain 等框架的封装 — [npm](https://www.npmjs.com/package/@supermemory/tools)、[README](https://github.com/supermemoryai/supermemory)
- Memobase 的 `@memobase/memobase@0.0.18` 最后发布于 2025-07-22 — [npm](https://www.npmjs.com/package/@memobase/memobase)；它是连接服务端的 SDK — [README](https://github.com/memodb-io/memobase/blob/main/readme.md)
- Memori 的 TS 包 `@memorilabs/memori`，仓库中 `memori-ts/package.json` 的版本为 `0.1.25-beta` — [memori-ts](https://github.com/MemoriLabs/Memori/tree/main/memori-ts)、[README](https://github.com/MemoriLabs/Memori)
- memU：npm 包 `memu-js@0.2.1`（MIT，2025-09-28）— [npm](https://www.npmjs.com/package/memu-js)；v2 的 npm 组件只有 CLI 启动器 — [v2.0.0-beta.0 release](https://github.com/NevaMind-AI/memU/releases/tag/v2.0.0-beta.0)
- MemOS local plugin 是 TS 写的进程内引擎，有 OpenClaw（进程内 TS）、DeepSeek Harness（进程内 Cordis bundle）、Hermes（Python 通过 JSON-RPC bridge）三个适配器 — [plugin README](https://github.com/MemTensor/MemOS/blob/main/apps/memos-local-plugin/README.md)

### Inferences
- mem0 TS 只按空白切词，意味着中文记忆的 BM25 加分基本无效，混合检索会退化为纯向量检索。实体抽取依赖英文 NLP 库，中文实体链接的效果也很可能很差。这两点需要在 Bob Work 中实测，或者替换 tokenizer（例如自定义 VectorStore 实现，或改用 SQLite FTS5 trigram/ICU）。
- 用 MemOS local plugin 时，Bob Work 可以以“DSH 插件”的形态直接复用它的 Cordis 适配器，这是唯一一个现成的 DSH 集成。

### Gaps
- `memu-js` 的具体功能（云 API 客户端还是本地引擎）没有核实。
- mem0 TS 的 `reranker` 有哪些本地实现，没有逐个核实。

---

## 4. 按项目隔离：user_id / agent_id / run_id / namespace / collection，在存储层强制还是只靠过滤

### Takeaway
所有项目的“作用域 ID”本质上都是查询过滤条件。只有 Supermemory 把 namespace 作为 API 层的授权边界（越界返回 403）。要在 Bob Work 里做到“项目之间不共享”，最稳的做法是**每个工作区一个独立的存储文件或集合**（mem0 用独立的 `dbPath`/collection，memU 用独立的 `MEMU_DB`，Supermemory 用独立的数据目录和进程），而不是依赖 `user_id`/`run_id` 过滤。

### Cited Findings
- mem0：`add()` 接受 `userId`，`search()` 必须用 `filters: { user_id }` — [Node quickstart](https://docs.mem0.ai/open-source/node-quickstart)。v3 中 `user_id`、`agent_id`、`run_id` 在 `search()`/`get_all()` 里必须放进 `filters`，作为顶层参数会抛错 — [迁移指南](https://docs.mem0.ai/migration/oss-v2-to-v3)
- mem0 TS 的 `memory` 存储先读取全表，再在 JS 中用 `filterVector()` 匹配过滤条件（支持 AND、OR、NOT）— [memory.ts](https://github.com/mem0ai/mem0/blob/main/mem0-ts/src/oss/src/vector_stores/memory.ts)。代码中有注释：“Caller metadata must not overwrite or inject an identity scope (#6342 / #6367 / #6371)”，`stripIdentityKeys()` 会去掉调用方 metadata 中的身份键 — [memory/index.ts](https://github.com/mem0ai/mem0/blob/main/mem0-ts/src/oss/src/memory/index.ts)
- mem0 TS 的实体存储会根据主库的 `dbPath` 派生出 `*_entities.db` — [memory/index.ts](https://github.com/mem0ai/mem0/blob/main/mem0-ts/src/oss/src/memory/index.ts)
- Memobase 按 project（project URL + token）和 user（各自的 profile、时间线、buffer）划分 — [README](https://github.com/memodb-io/memobase/blob/main/readme.md)
- LangMem 用层级 namespace 元组，例如 `("acme_corp", "{user_id}", "code_assistant")`，模板变量在运行时从 `RunnableConfig.configurable` 中填充 — [概念指南](https://langchain-ai.github.io/langmem/concepts/conceptual_guide/)。`create_memory_store_manager` 的默认 namespace 是 `("memories", "{langgraph_user_id}")` — [API 参考](https://langchain-ai.github.io/langmem/reference/memory/)
- Supermemory：“A namespace is a hard boundary”。namespace 是 URL 的一部分，每次调用都必须带，并作为访问边界校验，越界返回 `403 Forbidden`；文档列出“Per-project `project_{projectId}`”模式。metadata 过滤不能跨 namespace — [multi-tenancy.mdx](https://github.com/supermemoryai/supermemory/blob/main/apps/docs/concepts/multi-tenancy.mdx)。另外，旧的 `containerTag` 路由将于 2026-12-31 关闭 — [README](https://github.com/supermemoryai/supermemory)
- memU v1：`memorize(user={"user_id": ...})`，`retrieve(where={"user_id": ...})` 或 `where={"agent_id__in": [...]}` — [v1.5.1 README](https://github.com/NevaMind-AI/memU/blob/v1.5.1/README.md)。v2：“All hosts share one configured memory backend via `~/.memu/config.env`”，定位就是跨会话、跨 agent、跨设备共享的 LLM wiki — [README](https://github.com/NevaMind-AI/memU)
- MemOS 服务端用 `user_id`、`cube_id`、`readable_cube_ids`、`writable_cube_ids` 实现“isolation, controlled sharing” — [MemOS README](https://github.com/MemTensor/MemOS)。local plugin 的 DSH 适配器把 `profileId`、`workspacePath = session.header.cwd`、`sessionKey` 写入 namespace — [adapters/deepseek-harness/namespace.ts](https://github.com/MemTensor/MemOS/blob/main/apps/memos-local-plugin/adapters/deepseek-harness/namespace.ts)，但 `visibilityWhere()` 只按 agentKind、profile 和 share_scope 过滤，`hub` 范围对所有人可见 — [core/runtime/namespace.ts](https://github.com/MemTensor/MemOS/blob/main/apps/memos-local-plugin/core/runtime/namespace.ts)
- Memori 按 entity、process、session 归属，“If you do not provide any attribution, Memori cannot make memories for you” — [Memori README](https://github.com/MemoriLabs/Memori)

### Inferences
- mem0 在 2026 年连续修复“metadata 注入身份作用域”的问题（#6342、#6367、#6371），说明只靠过滤的隔离曾经出过漏洞。Bob Work 应该在存储层做物理隔离，比如每个工作区一个 SQLite 文件，路径由工作区路径的哈希决定，并与 Bob Work 的会话存储放在同一个根目录（例如 `~/.bob-work/...`）。
- MemOS local plugin 默认会让同一 DSH profile 下所有工作区的记忆互相可见，直接用会违反“项目之间不共享”的要求。必须改可见性 SQL（加入 `workspaceId`），或者在 Bob Work 侧为每个工作区派生一个独立的 profile 或数据目录。
- memU v2 的设计目标（跨 agent、跨设备共享）与本需求相反。

### Gaps
- Memobase 在 Postgres 中按 project 隔离是靠独立 schema/库，还是靠 `project_id` 列过滤，没有核实。
- LangGraph `PostgresStore` 的 namespace 是否只是同一张表中的前缀列，没有查证源码，属推断。

---

## 5. 许可证、热度、最新版本、提交活跃度、背后公司（截至 2026-12-06）

### Takeaway
mem0 的热度和活跃度遥遥领先（7.0 万星，几乎每天推送）。Supermemory 的仓库是 MIT，但**引擎闭源**，属于 open-core。Memobase 自 2026-01 起停更。LangMem 发版停在 2025-10。memU 和 MemOS 活跃，但架构变化很大。

### Cited Findings
| 项目 | SPDX 许可证 | 星标 | 最新版本（日期） | 最近推送 | 背后主体 | 来源 |
|---|---|---|---|---|---|---|
| mem0ai/mem0 | Apache-2.0 | 70,124 | Python `v2.2.1`（2026-09-25）；TS `ts-v3.3.1`（2026-09-25） | 2026-12-04 | Mem0（mem0.ai） | [GitHub API](https://api.github.com/repos/mem0ai/mem0)、[Releases](https://github.com/mem0ai/mem0/releases)、[PyPI](https://pypi.org/project/mem0ai/)、[npm](https://www.npmjs.com/package/mem0ai) |
| OpenMemory（mem0） | Apache-2.0（随 monorepo） | — | 已下线，2026-07-29 移出 monorepo | — | Mem0 | [PR #6530](https://github.com/mem0ai/mem0/pull/6530) |
| memodb-io/memobase | Apache-2.0 | 2,965 | PyPI `memobase` 0.0.27（2025-11-08）；README 中服务端写到 0.0.40；GitHub 没有 Releases | 2026-01-11 | MemoDB 团队（memodb-io） | [GitHub API](https://api.github.com/repos/memodb-io/memobase)、[PyPI](https://pypi.org/project/memobase/)、[commits](https://github.com/memodb-io/memobase/commits/main) |
| langchain-ai/langmem | MIT | 1,812 | PyPI 0.0.30（2025-10-27）；GitHub 没有 Releases | 2026-11-16 | LangChain | [GitHub API](https://api.github.com/repos/langchain-ai/langmem)、[PyPI](https://pypi.org/project/langmem/) |
| supermemoryai/supermemory | 仓库 MIT；local 服务端二进制闭源，“lite license”上限 10,000 文档；npm/PyPI SDK 为 Apache-2.0 | 32,096 | `server-v0.0.9`（2026-10-12）；npm `supermemory` 5.1.2（2026-11-02） | 2026-12-06 | Supermemory | [GitHub API](https://api.github.com/repos/supermemoryai/supermemory)、[LICENSE](https://github.com/supermemoryai/supermemory/blob/main/LICENSE)、[local-vs-enterprise.mdx](https://github.com/supermemoryai/supermemory/blob/main/apps/docs/self-hosting/local-vs-enterprise.mdx)、[npm](https://www.npmjs.com/package/supermemory) |
| NevaMind-AI/memU | Apache-2.0（LICENSE.txt，“Copyright 2024 MemU Team”；GitHub API 显示 NOASSERTION） | 14,664 | `v2.0.0-beta.0`（预发布，2026-07-23）；稳定版 `v1.5.1`（2026-03-23） | 2026-12-01 | NevaMind-AI / MemU Team（memu.so） | [GitHub API](https://api.github.com/repos/NevaMind-AI/memU)、[LICENSE.txt](https://github.com/NevaMind-AI/memU/blob/main/LICENSE.txt)、[PyPI](https://pypi.org/project/memu-py/) |
| MemTensor/MemOS（新增） | 仓库 Apache-2.0；`@memtensor/memos-local-plugin` 的 package.json 标 MIT | 12,585 | `v2.0.36`（2026-11-09）；`memos-local-plugin-v2.0.21`（2026-10-29）；PyPI `MemoryOS` 2.0.33（2026-09-03） | 2026-12-05 | MemTensor | [GitHub API](https://api.github.com/repos/MemTensor/MemOS)、[plugin package.json](https://github.com/MemTensor/MemOS/blob/main/apps/memos-local-plugin/package.json)、[PyPI](https://pypi.org/project/MemoryOS/) |
| MemoriLabs/Memori（新增，原 GibsonAI/memori） | Apache-2.0 | 约 18.1k | PyPI `memori` 3.3.6（2026-05-28） | 本地克隆最新提交 2026-09-17 | Memori Labs | [GitHub](https://github.com/MemoriLabs/Memori)、[PyPI](https://pypi.org/project/memori/) |

- Memobase 最近 8 次提交集中在 2025-11-23 到 2026-01-11，其中一条是“docs: add acontext” — [commits](https://github.com/memodb-io/memobase/commits/main)
- mem0 的 openmemory 目录在 2026-06 还有依赖漏洞修复提交，2026-07-29 被删除 — [openmemory commits](https://github.com/mem0ai/mem0/commits/main/openmemory)

### Inferences
- Memobase 已近 11 个月没有提交，团队的重心可能转向了 Acontext（依据只有一条文档提交，属推断）。不建议作为依赖。
- LangMem 一年多没有发版，而且只有 Python，对 Bob Work 只有设计参考价值。
- Supermemory 的 “MIT” 容易造成误解：可以嵌入的只是客户端和插件，记忆引擎是闭源二进制，还有文档数上限。从许可证角度看，不适合打包进桌面应用分发。
- memU 的 GitHub 许可证识别为 NOASSERTION，可能是因为文件名为 `LICENSE.txt`，或者文件里附加了版权声明。正文是标准 Apache-2.0。

### Gaps
- 没有拿到各仓库近 90 天的精确提交数（GitHub API 被限流），只有最近推送时间。
- 各公司的融资和规模信息没有核实，因此没有写。

---

## 6. 公开基准结果（LoCoMo、LongMemEval 等）：谁跑的，有何争议

### Takeaway
几乎所有数字都是**厂商自测**，而且测法（摄入方式、回答模型、judge prompt）不统一，不能横向比较。LoCoMo 本身存在答案错误和 judge 宽松问题（理论上限约 93.6%）。mem0 在 2026 年宣称 LoCoMo 92.5 和 LongMemEval 94.4，但这是托管平台的成绩，第三方（同为厂商）复现只得到 LongMemEval 73.8%。

### Cited Findings

**mem0**
- 2025-04 论文（GPT-4o-mini，LoCoMo，LLM-as-a-Judge）：Mem0 66.88，Mem0g 68.44，Zep 65.99，LangMem 58.10，A-Mem 48.38，OpenAI 52.90，full-context 72.90。Mem0 检索 p95 为 0.200s，端到端 p95 为 1.440s；LangMem 检索 p95 为 59.82s。Mem0 每段对话的记忆约 7k token，Zep 超过 600k — [arXiv 2504.19413](https://arxiv.org/html/2504.19413)
- 2026 年新算法的自报成绩：LoCoMo 71.4 → 92.5，LongMemEval 67.8 → 94.4，BEAM(1M) 64.1，BEAM(10M) 48.6。README 写明这些“reflect Mem0's managed platform, which includes proprietary optimizations not available in the open-source SDK”，开源用户只能期待“directionally similar gains” — [mem0 README](https://github.com/mem0ai/mem0/blob/main/README.md)。迁移指南给出的数字是 LoCoMo 91.6、LongMemEval 93.4，与 README 不一致 — [迁移指南](https://docs.mem0.ai/migration/oss-v2-to-v3)
- 评测框架开源在 `mem0ai/memory-benchmarks` — [mem0 README](https://github.com/mem0ai/mem0/blob/main/README.md)

**争议**
- Zep 在《Lies, Damn Lies, & Statistics》中指出 Mem0 论文对 Zep 的实现有误，并给出更正后的 Zep LoCoMo 成绩 75.14% ± 0.17 — [Zep 博客](https://blog.getzep.com/lies-damn-lies-statistics-is-mem0-really-sota-in-agent-memory/)（厂商）。Memobase 的基准表也把该数字记为“Zep* (updated)”，来源是 Zep 团队 — [Memobase LoCoMo 实验](https://github.com/memodb-io/memobase/tree/main/docs/experiments/locomo-benchmark)
- Letta（2025-08-12）：只用文件工具（grep、search_files 等）的 Letta agent 加 GPT-4o mini，在 LoCoMo 上得到 74.0%，高于 Mem0 图版本的 68.5%。Letta 还称无法复现 Mem0 论文里 MemGPT 的数字，Mem0 也没有回应 — [Letta 博客](https://www.letta.com/blog/benchmarking-ai-agent-memory)（厂商）
- LoCoMo 审计（Penfield，作者本身做记忆产品）：1,540 题中有 99 题答案有误（6.4%），理论满分约 93.6%；gpt-4o-mini judge 对“话题相关但内容错误”的答案接受率达 62.81%；文中引用 Mem0 issue #3944 等复现失败的案例 — [Penfield 审计](https://dev.to/penfieldlabs/we-audited-locomo-64-of-the-answer-key-is-wrong-and-the-judge-accepts-up-to-63-of-intentionally-33lg)
- Maximem（做 Synap 记忆产品的厂商）用自建框架复测 Mem0 LongMemEval：2026-04-14 之前 57.5%，之后 73.8%，而官方宣称 93.4%。他们把差距归因于针对基准的 prompt 工程（按数据集定制的回答规则、judge 偏向判对等）— [Maximem 文章（2026-07）](https://dev.to/gaurav_dadhich/the-state-of-ai-memory-in-2026-claimed-vs-observed-1n94)

**其他项目（全部为自测）**
- Memobase：LoCoMo 总分 v0.0.32 为 70.91，v0.0.37 为 75.78。时间推理 85.05，远高于 Mem0 的 55.51。对比项的数字直接抄自 Mem0 论文，没有重跑 — [Memobase LoCoMo 实验](https://github.com/memodb-io/memobase/tree/main/docs/experiments/locomo-benchmark)
- memU（v1 时期）：“92.09% average accuracy on the Locomo benchmark”，细节见其 memU-experiment 仓库 — [memU v1.5.1 README](https://github.com/NevaMind-AI/memU/blob/v1.5.1/README.md)。v2 的 README 已没有基准声明 — [README](https://github.com/NevaMind-AI/memU)
- Supermemory：自称在 LongMemEval、LoCoMo、ConvoMem 上排名第一，“95% Recall@15 with a 99.4% context reduction”；LongMemEval 各类别召回率：Knowledge Updates 99%、Temporal 91% 等。评测框架 MemoryBench 由其自研 — [README](https://github.com/supermemoryai/supermemory)
- MemOS：LoCoMo 88.83、LongMemEval 89.20、PersonaMem v2 40.58、HaluMem 80.91、BEAM-10M 56.75，用自家的 OmniMemEval 测出 — [MemOS README](https://github.com/MemTensor/MemOS)。HaluMem 基准本身也由 MemTensor 发布 — [HaluMem README](https://raw.githubusercontent.com/MemTensor/HaluMem/main/README.md)
- Memori：LoCoMo 87%，平均每次查询 721 token，约为 full-context 的 2.8%，见其论文 arXiv 2603.19935 — [Memori README](https://github.com/MemoriLabs/Memori)
- LangMem：没有找到官方基准；外部数字只有 Mem0 论文中的 58.10 和检索 p95 59.82s — [arXiv 2504.19413](https://arxiv.org/html/2504.19413)

### Inferences
- mem0 宣称的 LoCoMo 92.5 已经逼近审计估算的理论上限 93.6%，而且测的是托管平台。这个数字不应用来评估 OSS 版在 Bob Work 中的效果。
- 这些基准都以“个人对话记忆”为主，和编码 agent 的“项目事实、约定、决策”记忆差别很大。选型应以 Bob Work 自己的小型评测集为准，比如从真实会话中构造“项目事实召回 + 事实变更”题目。

### Gaps
- 没有找到中立第三方在统一设定下对上述系统做的横向评测。
- Supermemory 和 Zep 在 Maximem 文章中的数字只出现在图片里，无法引用。

---

## 7. 已知问题：每轮 LLM 抽取的成本与延迟、记忆膨胀、错误或过时事实、隐私

### Takeaway
主要风险有四个：(1) 每次写入至少一次 LLM 调用（mem0 v3 是 1 次，Memobase 每次 flush 3 次，MemOS 有多种辅助调用）；(2) ADD-only 带来记忆膨胀，旧事实并存；(3) LLM 误抽取或幻觉记忆；(4) 默认开启的遥测或云端抽取（mem0 PostHog 遥测、Supermemory 遥测、Memori 云端 augmentation）。

### Cited Findings
- 成本和延迟：mem0 v3 写入由两次 LLM 调用减为一次 — [迁移指南](https://docs.mem0.ai/migration/oss-v2-to-v3)。旧版写入还要对每条候选事实做一次向量检索和一次 tool-call 决策 — [arXiv 2504.19413](https://arxiv.org/html/2504.19413)。Memobase 每次 flush 固定 3 次 LLM 调用，token 成本降低约 40–50%（自报）— [Memobase README](https://github.com/memodb-io/memobase/blob/main/readme.md)。LangMem 热路径“adds perceptible latency”，后台模式对响应延迟为零 — [概念指南](https://langchain-ai.github.io/langmem/concepts/conceptual_guide/)
- MemOS 的 DSH 适配器把摘要、反思、演化、关系分类、意图分类等辅助 LLM 调用放在后台，前台召回硬截止 3s；输出上限故意设得较小，调用前会通过 DSH 的 `prepareCall()` 关闭推理（`off` effort）— [DSH adapter README](https://github.com/MemTensor/MemOS/blob/main/apps/memos-local-plugin/adapters/deepseek-harness/README.md)
- 膨胀与过时：mem0 v3 的新旧事实并存，只靠 MD5 去掉完全相同的重复 — [迁移指南](https://docs.mem0.ai/migration/oss-v2-to-v3)。第三方评论认为 ADD-only 减少了误删，但加大了累积压力 — [zby 评论](https://zby.github.io/commonplace/agent-memory-systems/reviews/mem0/)（个人博客）。旧版由 LLM 自动 UPDATE/DELETE，被指可能“silently deletes one you still need” — [DEV 文章](https://dev.to/mukesh_13/mem0-auto-resolves-memory-conflicts-for-you-until-it-silently-deletes-one-you-still-need-4f4m)。社区有人自建外部审计工具检查 mem0 中的重复记忆 — [mem0 Discussion #4787](https://github.com/mem0ai/mem0/discussions/4787)
- LangMem 文档承认，过度抽取会降低精度，抽取不足会降低召回 — [概念指南](https://langchain-ai.github.io/langmem/concepts/conceptual_guide/)
- 隐私：mem0 TS 默认开启遥测（`MEM0_TELEMETRY` 默认为 true），发往 `https://us.i.posthog.com`，需设 `MEM0_TELEMETRY=false` 关闭 — [utils/telemetry.ts](https://github.com/mem0ai/mem0/blob/main/mem0-ts/src/oss/src/utils/telemetry.ts)。Python 版同样使用 PostHog — [mem0/memory/telemetry.py](https://github.com/mem0ai/mem0/blob/main/mem0/memory/telemetry.py)
- Supermemory local“collects telemetry”，可用 `SUPERMEMORY_DISABLE_TELEMETRY=1` 关闭；另有 `SUPERMEMORY_NO_UPDATE_CHECK=1` 关闭更新检查 — [overview.mdx](https://github.com/supermemoryai/supermemory/blob/main/apps/docs/self-hosting/overview.mdx)
- Memori 会把会话消息发往托管的 augmentation 端点 — [_models.py](https://github.com/MemoriLabs/Memori/blob/main/memori/memory/augmentation/_models.py)、[_network.py](https://github.com/MemoriLabs/Memori/blob/main/memori/_network.py)。搜索摘要显示其文档称 Advanced Augmentation 会收集 SDK 版本、LLM 提供方和模型等部署元数据（未逐字核对）— [Memori Advanced Augmentation 文档](https://www.memorilabs.ai/docs/memori-byodb/concepts/advanced-augmentation/)
- 提示注入面：MemOS 把召回内容标为“untrusted historical data rather than instructions”，并排除插件自己生成的消息，避免递归召回 — [DSH adapter README](https://github.com/MemTensor/MemOS/blob/main/apps/memos-local-plugin/adapters/deepseek-harness/README.md)
- 多语言：Supermemory 默认 embedding 为“English-only”，非英文内容“dense semantic recall stays weak” — [embeddings.mdx](https://github.com/supermemoryai/supermemory/blob/main/apps/docs/self-hosting/embeddings.mdx)。MemOS 默认 `all-MiniLM-L6-v2`（英文模型）— [embedding README](https://github.com/MemTensor/MemOS/blob/main/apps/memos-local-plugin/core/embedding/README.md)。mem0 TS 的 BM25 按空白分词 — [memory.ts](https://github.com/mem0ai/mem0/blob/main/mem0-ts/src/oss/src/vector_stores/memory.ts)

### Inferences
- Bob Work 用户主要写中文，因此以上三个项目的默认 embedding 和关键字检索都需要替换。这是选型时最容易被忽略的成本。
- 对编码 agent 来说，把记忆抽取放到后台（turn 结束或会话空闲时批量做，参考 Memobase 的 buffer 和 LangMem 的 `after_seconds` debounce）能避免每轮增加延迟。每次抽取都会在 Bob 网关上产生计费调用，应该给出可见的开关和用量统计。
- 召回内容进入 prompt 时，应像 MemOS 那样标为不可信数据，以防历史会话中的注入文本被当作指令执行。
- 嵌入 mem0 时必须在启动时强制设置 `MEM0_TELEMETRY=false`，否则会违背“只在本地运行”的承诺。

### Gaps
- 没有找到 mem0 v3 OSS 在长期使用（数千轮）后记忆条数增长和召回质量下降的公开量化数据。
- 没有在中文语料上实测各项目的召回率。
- 下列同类或相邻项目只做了元数据核对，没有深入调研：getzep/graphiti（33,344 星，Apache-2.0，`v0.32.1` 于 2026-11-24，图记忆类）— [GitHub API](https://api.github.com/repos/getzep/graphiti)；letta-ai/letta（25,667 星，Apache-2.0，`0.16.8` 于 2026-05-14）— [GitHub API](https://api.github.com/repos/letta-ai/letta)；memvid/memvid（17,454 星，Apache-2.0，Rust，最近推送 2026-07-14）— [GitHub API](https://api.github.com/repos/memvid/memvid)。
- 名称冲突：CaviraOSS/OpenMemory 是与 mem0 OpenMemory 无关的另一个项目，npm 上有 `openmemory-js@1.3.3`（2026-01-27）— [GitHub](https://github.com/CaviraOSS/OpenMemory)、[npm](https://www.npmjs.com/package/openmemory-js)。未调研其实现和许可证。
