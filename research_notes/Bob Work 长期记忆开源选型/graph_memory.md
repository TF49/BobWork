# 基于知识图谱的开源 Agent 记忆：Graphiti/Zep、Cognee、MCP memory server、LightRAG 及 TypeScript 方案（截至 2026-12-06）

> 范围：给 Bob Work（Electron + Node.js/TypeScript，Cordis 插件，本地运行，单项目隔离，OpenAI 兼容网关且当前无 embedding 模型）判断"嵌入使用"还是"只借鉴设计"。
> 数据采集日 2026-12-06。GitHub star 数来自仓库页面或 GitHub API 当日读数；下载量来自 pypistats.org / api.npmjs.org 当日接口（含 CI 与镜像流量，只能看相对量级）。厂商自己发布的评测都标了【厂商】。

---

## 问题 1：数据模型（实体、关系、episode、双时间有效期、社区），以及如何处理随时间变化的事实

### Takeaway
只有 Graphiti/Zep 有真正的双时间（bi-temporal）模型：事实边带有效时间和录入时间，出现矛盾时自动把旧边作废，旧边不删除。Cognee 和 LightRAG 是"文档 → 实体/关系图"的 GraphRAG 模型，没有内建的事实失效语义。MCP memory server 最简单：实体 + 关系 + 字符串 observation，存在 JSONL 里，没有时间戳。

### Cited Findings

**Graphiti / Zep**
- 图分三层：Episode 子图（原始消息、文本或 JSON，无损保存，并链接到其中提到的实体）；语义实体子图（实体，以及承载事实的边）；Community 子图（强连通实体的聚类，带摘要和嵌入的名称）— [Zep 论文 arXiv 2501.13956 HTML](https://arxiv.org/html/2501.13956v1)
- 社区检测用 label propagation，不用 Leiden。新实体加入其邻居所属最多的社区，仍需定期全量刷新 — [Zep 论文](https://arxiv.org/html/2501.13956v1)
- 双时间：时间线 T 是事件时间，T′ 是录入事务时间。每条边有四个时间戳：`t_valid`、`t_invalid`（属于 T），`t′_created`、`t′_expired`（属于 T′）— [Zep 论文](https://arxiv.org/html/2501.13956v1)
- 事实变化的处理：新边与时间上重叠的旧边矛盾时，由 LLM 判定，然后把旧边的 `t_invalid` 设为新边的 `t_valid`，以新信息为准。旧边保留，不删除 — [Zep 论文](https://arxiv.org/html/2501.13956v1)
- README 描述为 "Explicit bi-temporal tracking with automatic fact invalidation"。Episode 是派生事实的来源（provenance），可以是文本或结构化 JSON — [Graphiti README](https://github.com/getzep/graphiti)
- MCP server 默认启用 10 种内置实体类型（含 Preference、Requirement、Procedure、Person、Organization），默认配置会存储带类型的属性 — [Graphiti mcp_server README](https://github.com/getzep/graphiti/tree/main/mcp_server)
- 提供 `add_triplet`，可以跳过抽取直接写入单条事实 — [Graphiti mcp_server README](https://github.com/getzep/graphiti/tree/main/mcp_server)
- README 原话："Graphiti is the graph construction framework inside Zep"，以及 "Neither is an agent memory product." — [Graphiti README](https://github.com/getzep/graphiti)

**Cognee**
- v1.0 的主 API 是 `remember` / `recall` / `improve` / `forget` — [Cognee README](https://github.com/topoteretes/cognee)
- 文档把 `cognify()` 标为 legacy："most users should use remember() instead, which replaces the add() + cognify() + memify() workflow with a single call" — [Cognee cognify 文档](https://docs.cognee.ai/core-concepts/main-operations/cognify)
- 图中有 Document、Chunk、实体/关系和 `TextSummary` 节点。`memify` 在已有图上跑 enrichment 任务，补充派生事实，不重新摄入数据 — [Cognee cognify 文档](https://docs.cognee.ai/core-concepts/main-operations/cognify)
- 可以用 OWL ontology 或自定义 graph model 约束实体命名 — [Cognee cognify 文档](https://docs.cognee.ai/core-concepts/main-operations/cognify)
- 本次查到的文档没有描述类似 Graphiti 的事实失效/双时间语义（见 Gaps）。

**MCP reference memory server（`@modelcontextprotocol/server-memory`）**
- 数据模型：Entity（唯一 `name`、`entityType`、`observations` 字符串列表）、Relation（`from`、`to`、`relationType`，要求主动语态）、Observation（挂在实体上，每条一个事实）— [src/memory README](https://github.com/modelcontextprotocol/servers/tree/main/src/memory)
- 页面没有提到创建或修改时间戳，唯一的顺序是 observation 的插入顺序。事实变化只能靠 `delete_observations` 再 `add_observations` 手工覆盖 — [src/memory README](https://github.com/modelcontextprotocol/servers/tree/main/src/memory)

**LightRAG**
- 对每个 chunk 做实体-关系抽取，建成图后配合向量做 "dual-level retrieval"（低层实体检索和高层主题检索）。有 "incremental update algorithm" — [LightRAG 论文摘要 arXiv 2410.05779](https://arxiv.org/abs/2410.05779)
- 支持 "Incremental Updates & Selective Deletion"。删除文档后可以利用索引时留下的 LLM cache 重建受影响的实体和关系 — [LightRAG README](https://github.com/HKUDS/LightRAG)、[LightRAG README raw](https://raw.githubusercontent.com/HKUDS/LightRAG/main/README.md)
- 有 `MAX_SOURCE_IDS_PER_RELATION` 和 `FORCE_LLM_SUMMARY_ON_MERGE` 等合并控制。达到来源上限后的默认行为是 "stop updating" — [LightRAG README raw](https://raw.githubusercontent.com/HKUDS/LightRAG/main/README.md)

### Inferences
- 对编码/工作 agent，"会变的事实"很常见：约定改了、依赖升级了、决策被推翻了。Graphiti 的双时间模型是这几个项目里唯一直接解决这个问题的设计，也最值得借鉴：边上存 valid/invalid 加 created/expired，矛盾时作废旧边而不删除，并保留 episode 溯源。
- LightRAG 和 Cognee 的模型面向"文档语料 → 知识图谱"（GraphRAG），更适合给项目文档、代码库建索引，不适合"会话中不断修正的偏好和决定"。
- MCP memory 的模型简单到可以直接照抄，但缺时间戳和失效语义，需要自己补（例如给 observation 加 `createdAt`、`supersededBy`）。

### Gaps
- 没有找到 Cognee 当前文档里是否有 temporal/双时间事实失效功能的一手描述（cognify 页面未提及 `temporal_cognify`）。
- LightRAG 的实体描述合并在冲突事实下的确切行为（拼接、LLM 摘要还是覆盖），README 没有说清楚。

---

## 问题 2：写入路径（每条消息或文档的 LLM 调用次数与成本）和读取路径（图遍历、BM25 + 向量混合检索、重排）

### Takeaway
写入成本：Graphiti 每个 episode 要多次 LLM 调用（抽取、反思、实体消解、事实抽取与去重、时间抽取、失效判断），最重。Cognee 默认每个 chunk 1 次。LightRAG 每个 chunk 至少 1 次，查询时还要再加一次关键词抽取。MCP memory 写入时零额外 LLM 调用，由 agent 自己调工具写。读取：Graphiti 是 cosine + BM25 + BFS，再用 RRF/MMR/图距离/cross-encoder 重排，不需要在查询时调 LLM。LightRAG 用 local/global/hybrid/naive/mix 模式，可加 reranker。MCP memory 只有文本匹配。

### Cited Findings

**Graphiti 写入**
- 论文列出的写入 LLM 步骤如下 — [Zep 论文](https://arxiv.org/html/2501.13956v1)：
  - 实体抽取：输入当前消息加前 4 条消息，总会抽出说话者。
  - Reflexion 式反思，用来减少幻觉、提高覆盖。
  - 实体消解：用 cosine 加全文检索找候选，再由 LLM 判断是否重复。
  - 事实抽取。
  - 事实去重：LLM 判断，只比较同一实体对之间的边。
  - 时间抽取：LLM 设定 valid_at / invalid_at。
  - 边失效：LLM 检测矛盾。
  - 社区摘要：map-reduce。
- 论文实验用 `gpt-4o-mini-2024-07-18` 建图，用 BGE-m3 做嵌入（1024 维）和重排 — [Zep 论文](https://arxiv.org/html/2501.13956v1)
- 官方 MCP 文档："Each episode makes several LLM calls"，所以实际并发请求数是 `SEMAPHORE_LIMIT` 的数倍。默认值 10，对应 OpenAI Tier 3；Ollama 建议 1–5，OpenAI Tier 1 建议 1–2 — [Graphiti mcp_server README](https://github.com/getzep/graphiti/tree/main/mcp_server)
- 【二手，未核实】每个 episode 约需实体抽取 2–3 次、实体去重 1–2 次、事实抽取 2–3 次、摘要 1–2 次，合计约 6–10 次 LLM 调用 — [mintlify 镜像文档 performance-tuning](https://mintlify.com/getzep/graphiti/advanced/performance-tuning)
- 【二手】`add_episode_bulk` 适合批量导入，但会跳过边失效处理 — [搜索结果汇总，含 lin-guanguo 研究笔记](https://lin-guanguo.github.io/llm-memory-research/graphiti.research/)
- 对 LLM 的硬要求："Graphiti works best with LLM services that support Structured Output"，否则 "may result in incorrect output schemas and ingestion failures" — [Graphiti README](https://github.com/getzep/graphiti)
- 如果端点接受 `json_schema` 但不强制执行，可设 `structured_output_mode: "json_object"`。小型本地模型常产出不合 schema 的 JSON，导致摄入失败 — [Graphiti mcp_server README](https://github.com/getzep/graphiti/tree/main/mcp_server)

**Graphiti 读取**
- 检索函数：cosine 相似度、Okapi BM25 全文检索（Neo4j/Lucene）、n 跳 BFS。重排器：RRF、MMR、episode-mentions 频次、到中心节点的图距离、cross-encoder（成本最高）— [Zep 论文](https://arxiv.org/html/2501.13956v1)
- README：混合检索结合语义嵌入、BM25 和图遍历；quickstart 演示按图距离重排；cross-encoder reranker 支持 OpenAI 和 Gemini — [Graphiti README](https://github.com/getzep/graphiti)
- 查询返回给 LLM 的平均上下文约 1.6k token，全上下文基线是 115k token — [Zep 论文 LongMemEval 表](https://arxiv.org/html/2501.13956v1)

**Cognee**
- `cognify` 分两条流水线 — [Cognee cognify 文档](https://docs.cognee.ai/core-concepts/main-operations/cognify)：
  - `indexing_pipeline`：无 LLM 调用。分块、写 chunk 节点、做嵌入。实体抽取完成前 chunk 就已可检索。
  - `cognify_pipeline`：默认 **每个 chunk 1 次 LLM 调用**（图抽取）。设 `summary_method="llm"` 时每 chunk 2 次。
  - 总调用数 = `ceil(document_tokens / chunk_size)` × 1（或 × 2）。chunk_size 自动取 `min(embedding_token_limit, llm_max_tokens ÷ 2)`，通常为 512–4096。
  - `incremental_loading` 默认开启，已完成的文档会跳过。
- 没有 LLM key 时，抽取用本地 GLiNER，嵌入用本地模型，"Runs locally for free — no API key required"。但 README 称 GLiNER extractor 是 demo，生产版需联系厂商 — [Cognee README](https://github.com/topoteretes/cognee)
- 无 LLM 时 `recall()` 只返回组装好的 prompt，不返回回答。图像、音频、视频 loader 需要 LLM — [Cognee 配置总览](https://docs.cognee.ai/setup-configuration/overview)
- 读取支持 "automatic routing or a chosen search strategy"，在 graph/vector/code 上下文之间选择，并提供 "hybrid retrieval" — [Cognee README](https://github.com/topoteretes/cognee)

**LightRAG**
- "Entity-relation extraction runs on every text chunk"，每个 chunk 一次 LLM 调用 — [LightRAG README raw](https://raw.githubusercontent.com/HKUDS/LightRAG/main/README.md)
- LLM 分 EXTRACT、QUERY、KEYWORD、VLM 四个角色，抽取推荐非 thinking 模型。查询时先由 KEYWORD 角色做一次 "lightweight, latency-sensitive" 关键词抽取，再由 QUERY 角色生成回答 — [LightRAG README](https://github.com/HKUDS/LightRAG)、[README raw](https://raw.githubusercontent.com/HKUDS/LightRAG/main/README.md)
- 查询模式 local / global / hybrid / naive / mix，默认 mix。2025.08 起支持 reranker，会增加 1–2 秒延迟，本地推荐 `BAAI/bge-reranker-v2-m3` — [LightRAG README](https://github.com/HKUDS/LightRAG)
- LightRAG 对 LLM 的能力要求高于传统 RAG。本地抽取模型以 Qwen3-30B-A3B-Instruct 为 "a reasonable minimum" — [LightRAG README](https://github.com/HKUDS/LightRAG)

**MCP memory server**
- 写入完全由调用方 agent 通过工具（`create_entities`、`create_relations`、`add_observations` 等）完成，服务器本身不调 LLM。`search_nodes` 匹配实体名、类型和 observation 文本，query 上限 2048 字符 — [src/memory README](https://github.com/modelcontextprotocol/servers/tree/main/src/memory)
- 每次写入都会读入并重写整个文件，成本随图大小线性增长。官方举例：笔记本上 10 万实体约 0.4 秒 — [src/memory README](https://github.com/modelcontextprotocol/servers/tree/main/src/memory)

### Inferences
- 按 Graphiti 的设计，如果每轮对话都作为 episode 写入，一轮就是多次（文档暗示约 6–10 次）结构化输出调用。用 DeepSeek 一类按 token 计费的网关，每轮对话的记忆写入成本可能是主对话的数倍，而且要求网关支持可靠的 JSON 结构化输出。这是推断，需要实测。
- 对单项目 agent，更经济的做法是借鉴 MCP memory 的"agent 自己决定写什么"：主模型在对话中顺带调用 `remember` 工具，或者在会话结束时做一次批量提炼。这样只多花 0–1 次 LLM 调用，再在写入时用一次 LLM 判断矛盾，模仿 Graphiti 的失效逻辑。
- Graphiti 的读取路径（BM25 + 向量 + BFS + RRF）在查询时不调 LLM，这部分设计便宜，值得照抄。BM25 部分在没有 embedding 模型时也能单独工作。

### Gaps
- 官方没有给出 Graphiti 每个 episode 的精确 LLM 调用数和 token 消耗，只有 "several LLM calls" 的定性说法。6–10 次的数字来自非官方镜像。
- LightRAG 的 gleaning 次数（`entity_extract_max_gleaning`）在当前 README 中未出现，无法确认默认值。
- MCP memory 的 `search_nodes` 是否大小写不敏感、是否是子串匹配，页面没有明说。

---

## 问题 3：运行依赖（Python 还是 TypeScript，用哪种图库/向量库），有没有无服务器、完全离线的嵌入式方案；Kuzu 是否仍在维护

### Takeaway
三个"重型"项目（Graphiti、Cognee、LightRAG）都是 Python。其中有零服务器、文件型默认存储的是 Cognee（Ladybug + LanceDB + SQLite）和 LightRAG（JSON + NanoVectorDB + NetworkX，官方称不适合生产）。Graphiti 的嵌入式选项从 Kuzu 换成了 Neo4j 的 Relate（Python）或 FalkorDB Lite。**Kuzu 已于 2025-10-10 被 Apple 收购后归档**，下游项目已迁走：Graphiti 删除了 Kuzu driver，Cognee 改用社区分支 LadybugDB，Mem0 OSS 连同整个图记忆一起删除。MCP memory server 是唯一纯 Node、只用一个 JSONL 文件的方案。

### Cited Findings

**Graphiti**
- 后端：Neo4j 5.26、FalkorDB 1.1.2、Amazon Neptune（Database Cluster 或 Analytics Graph，全文检索另需 OpenSearch Serverless）、Relate。Relate 标注为 "embedded, Python 3.11+, no server"。FalkorDB Lite 通过 `falkordblite` extra 提供，要求 Python 3.12+ — [Graphiti README](https://github.com/getzep/graphiti)
- v0.32.0 移除 Kuzu driver（#2151）。v0.32.1（2026-11-24）新增嵌入式 Relate driver（#2176）— [Graphiti Releases](https://github.com/getzep/graphiti/releases)、[PyPI graphiti-core](https://pypi.org/project/graphiti-core/)
- MCP server 默认在同一 Docker 容器里打包 FalkorDB（"the default and recommended setup"），也可以用 `uv` 直接运行并连接外部 FalkorDB 或 Neo4j — [Graphiti mcp_server README](https://github.com/getzep/graphiti/tree/main/mcp_server)
- LLM 默认 OpenAI；也支持 Anthropic、Gemini、Groq、Azure OpenAI，以及 Ollama、vLLM 等 OpenAI 兼容端点。嵌入默认 OpenAI，本地可走 Ollama（示例 `nomic-embed-text`）— [Graphiti README](https://github.com/getzep/graphiti)
- MCP server 默认 LLM `gpt-6-luna`，embedder `text-embedding-3-small`。另支持 Voyage、Sentence Transformers、Gemini 嵌入 — [Graphiti mcp_server README](https://github.com/getzep/graphiti/tree/main/mcp_server)
- `graphiti-core` 要求 Python >=3.10,<4 — [PyPI graphiti-core JSON](https://pypi.org/pypi/graphiti-core/json)

**Relate（Neo4j Labs，Graphiti 的新嵌入式后端）**
- Rust 编写的嵌入式属性图引擎，用 Cypher 查询，自称 "SQLite for graphs" — [Neo4j Labs Relate](https://neo4j.com/labs/genai-ecosystem/relate/)
- 存储形态：单个 `.rl` 文件、目录、markdown 文件夹，或纯内存。持久化靠 WAL 加 Parquet checkpoint — [Neo4j Labs Relate](https://neo4j.com/labs/genai-ecosystem/relate/)
- 支持向量索引，以及向量 + 全文混合 `SEARCH` — [Neo4j Labs Relate](https://neo4j.com/labs/genai-ecosystem/relate/)
- 限制：working set 必须能放进内存；每个 store 一张图；每个进程一个 writer — [Neo4j Labs Relate](https://neo4j.com/labs/genai-ecosystem/relate/)
- 带 MCP server（`relate serve --mcp stdio`）和长期 agent 记忆 cookbook — [Neo4j Labs Relate](https://neo4j.com/labs/genai-ecosystem/relate/)
- 许可证 Apache-2.0 — [Neo4j Labs Relate](https://neo4j.com/labs/genai-ecosystem/relate/)
- 发布情况：PyPI `relate-db` 1.5.0 于 2026-12-01 发布；npm `@relate/relate` 1.5.0（"Relate Node.js client (C ABI via koffi)"）于 2026-12-01 发布 — [PyPI relate-db](https://pypi.org/project/relate-db/)、[npm @relate/relate](https://www.npmjs.com/package/@relate/relate)

**Cognee**
- 默认全部是文件型存储，随 `pip install cognee` 一起装好，无需单独服务：图库 Ladybug（`GRAPH_DATABASE_PROVIDER=ladybug`）、向量库 LanceDB、关系库 SQLite — [Cognee 配置总览](https://docs.cognee.ai/setup-configuration/overview)
- 默认 LLM 是 OpenAI `gpt-6-luna`，嵌入是 `text-embedding-3-large`。没有可用 key 时，嵌入回退到本地 fastembed `perplexity-ai/pplx-embed-v1-0.6b` — [Cognee 配置总览](https://docs.cognee.ai/setup-configuration/overview)
- 本地模型首次使用时下载：GLiNER 约 750 MB，fastembed 约 0.7 GB，GLiNER 运行时（PyTorch）需单独安装 — [Cognee 配置总览](https://docs.cognee.ai/setup-configuration/overview)
- 遥测默认开启，除非设置 `TELEMETRY_DISABLED` — [Cognee 配置总览](https://docs.cognee.ai/setup-configuration/overview)
- 支持的图库：Ladybug（嵌入式，默认，别名 `kuzu`）、ladybug-remote、Neo4j（自托管/Desktop/Aura）、Postgres（demo）、Turso（本地文件）、Neptune、Neptune Analytics、Memgraph — [Cognee 图库文档](https://docs.cognee.ai/setup-configuration/graph-stores)
- Kuzu 迁移：Cognee 改装 `ladybug` 包，`KUZU_*` 环境变量保留。ladybug 0.15.0 以前（Kuzu 时代）的图文件会在首次打开时自动导出再导入 — [Cognee 图库文档](https://docs.cognee.ai/setup-configuration/graph-stores)
- 支持 Ollama 跑 LLM 和嵌入，有 Ollama + Fastembed 的本地配置指南 — [Cognee 配置总览](https://docs.cognee.ai/setup-configuration/overview)
- PyPI `cognee` 要求 Python >=3.10,<3.15 — [PyPI cognee JSON](https://pypi.org/pypi/cognee/json)

**LightRAG**
- 默认存储 JsonKVStorage、NanoVectorDBStorage、NetworkXStorage、JsonDocStatusStorage："All four default storages are in-memory databases"，持久化到 `WORKING_DIR` 下的文件，"not suitable for production" — [LightRAG README](https://github.com/HKUDS/LightRAG)
- 生产推荐 PostgreSQL；也可用 MongoDB、OpenSearch，向量用 Milvus/Qdrant，图用 Neo4j/Memgraph — [LightRAG README](https://github.com/HKUDS/LightRAG)
- 要求 Python 3.11+。嵌入模型一旦选定，更换就要重新嵌入（`lightrag-rebuild-vdb`），本地推荐 `BAAI/bge-m3` — [LightRAG README](https://github.com/HKUDS/LightRAG)

**MCP memory server**
- 纯 Node，`npx -y @modelcontextprotocol/server-memory`，要求 Node.js 24+。存储是一个 JSONL 文件（`MEMORY_FILE_PATH`）— [src/memory README](https://github.com/modelcontextprotocol/servers/tree/main/src/memory)
- 原子写入：写临时文件后 rename。多进程写用 `<file>.lock` 串行化；30 秒未刷新的锁视为过期，等待 60 秒后放弃。网络文件系统上不安全 — [src/memory README](https://github.com/modelcontextprotocol/servers/tree/main/src/memory)
- 可选上限：`MEMORY_MAX_ENTITIES`、`MEMORY_MAX_RELATIONS`、`MEMORY_MAX_FILE_BYTES`；也可用 streamable-http 模式 — [src/memory README](https://github.com/modelcontextprotocol/servers/tree/main/src/memory)

**Kuzu 现状（多个项目曾依赖）**
- `kuzudb/kuzu` 仓库 "archived by the owner on Oct 10, 2025"。README 写着 "Kuzu is working on something new!"，最后版本 0.11.3，MIT 许可，约 4.0k star — [kuzudb/kuzu](https://github.com/kuzudb/kuzu)
- Apple 收购：EU 文件显示 Apple 于 2025-10-09 达成协议收购 Kuzu 全部股份并雇用部分员工，消息在 2026-02 公开 — [MacRumors 2026-02-11](https://www.macrumors.com/2026/02/11/apple-acquires-new-database-app/)、[滑铁卢大学新闻](https://uwaterloo.ca/computer-science/news/waterloo-based-graph-database-start-up-kuzu-acquired-apple)、[The Register 2025-10-14](https://www.theregister.com/2025/10/14/kuzudb_abandoned/)
- 社区分支 LadybugDB：README 称 "formerly known as Kuzu"，MIT 许可，约 2.0k star，main 分支 7,129 次提交。嵌入式、无服务器，原生支持全文检索和向量索引。Node 包为 `@ladybugdb/core` — [LadybugDB/ladybug](https://github.com/LadybugDB/ladybug)
- LadybugDB 最新版：PyPI `ladybug` 0.23.1（2026-11-29），npm `@ladybugdb/core` 0.23.1（2026-11-29）— [PyPI ladybug](https://pypi.org/project/ladybug/)、[npm @ladybugdb/core](https://www.npmjs.com/package/@ladybugdb/core)
- 【二手】LadybugDB 由 Arun Sharma 于 2025-10 发起，目标是做 "DuckDB for graphs" — [communityone.io](https://communityone.io/ar/servers/787399249741479977/neo4j/news/ladybugdb-launch-community-fork-kuzudb-2025-10-16/)
- Mem0 开源版已删除全部图记忆："Graph memory is removed from the open-source SDK."，删掉的外部图库 driver 包括 Neo4j、Memgraph、Kuzu、Apache AGE、Neptune，约 4000 行。替代方案是付费 Mem0 Platform — [Mem0 OSS graph-memory 文档](https://docs.mem0.ai/open-source/graph-memory)

### Inferences
- Bob Work 是 Electron + Node 产品。嵌入 Graphiti、Cognee 或 LightRAG，都意味着要随应用打包一个 Python 运行时。Cognee 若要完全离线，还要带 PyTorch 和约 1.5 GB 模型。这个打包和维护成本，与 Bob Work 已经把 DeepSeek Harness 作为子进程打包的做法类似，但更重。
- 如果需要"嵌入式图库 + 全文 + 向量"且留在 Node 内，可选 `@ladybugdb/core`（Kuzu 社区分支，社区小但活跃）或 `@relate/relate`（Neo4j Labs，2026-11/12 才出 Node 与 WASM 版本，较新）。两者都是原生二进制，Electron 需处理 ABI 和跨平台打包。这是推断。
- 依赖 Kuzu 的方案在 2025-10 之后都被迫迁移过一次。图库本身的长期可用性，是选型风险的一部分。

### Gaps
- Relate 正式发布或公告的具体日期未取到（Neo4j 博客未抓取）；只知道 npm 的 `@relate/relate-wasm` 创建于 2026-11-11。
- LadybugDB 的维护者规模和商业支持情况未查到一手来源。
- Graphiti 的 Relate driver 是否支持全部检索特性（BM25、向量），Releases 页面没有说明。

---

## 问题 4：TypeScript/Node 支持（原生库、MCP server，还是只有 REST 客户端）

### Takeaway
截至 2026-12，**没有一个被广泛使用的、TypeScript 原生的时间知识图谱记忆库**。Graphiti 只有 Python，可以通过它的 MCP server（HTTP/stdio）接入；Zep 的 TS SDK 只连 Zep Cloud。Cognee 有 Node 原生绑定 `@cognee/cognee-ts`（Rust 核心，版本 0.2.0，下载量很低）。LightRAG 官方推荐走 REST。TS 生态里真正大规模使用的图记忆只有 MCP 官方的 `@modelcontextprotocol/server-memory`（npm 月下载约 118 万）。

### Cited Findings
- **Graphiti**：README 的安装和示例全部是 Python，没有提到 TypeScript/Node — [Graphiti README](https://github.com/getzep/graphiti)
  - MCP server 支持 stdio 和 HTTP（默认 `/mcp/`）— [Graphiti mcp_server README](https://github.com/getzep/graphiti/tree/main/mcp_server)
  - 参考 server 没有认证或授权（"Do not use the server as a production deployment"）— 同上
- **Zep**：`@getzep/zep-cloud` 4.2.0（2026-11-24）描述为 "The TypeScript SDK for Zep, the context layer for AI agents"，对应云服务 — [npm @getzep/zep-cloud](https://www.npmjs.com/package/@getzep/zep-cloud)
- **Cognee**：`@cognee/cognee-ts` 是 "Node.js bindings for the cognee-rs AI-memory SDK, built with Neon"，不是 REST 客户端 — [Cognee TS 文档](https://docs.cognee.ai/typescript/getting-started)
  - API 有 `remember`/`recall`/`improve`/`forget`、datasets、sessions，以及 legacy 的 `add`/`cognify`/`search`/`memify`；可用 `serve`/`disconnect` 连接 Cognee Cloud — [Cognee TS 文档](https://docs.cognee.ai/typescript/getting-started)
  - npm 最新版 0.2.0（2026-07-30），首发于 2026-06-25，许可证 `MIT OR Apache-2.0`，仓库为 `topoteretes/cognee-rs`，近 30 天下载 2,793 — [npm @cognee/cognee-ts](https://www.npmjs.com/package/@cognee/cognee-ts)
  - Python 版另带 MCP server（默认端口 8001）— [Cognee README](https://github.com/topoteretes/cognee)
- **LightRAG**：没有 TS/JS 客户端。LightRAG Server 提供 REST API，并 "strongly recommend" 用 REST 集成；Python SDK 面向嵌入式应用和研究 — [LightRAG README raw](https://raw.githubusercontent.com/HKUDS/LightRAG/main/README.md)
  - 服务端带 WebUI（`/webui`、`/workspace`）和 `/docs` 接口文档，默认端口 9621 — [LightRAG README](https://github.com/HKUDS/LightRAG)
- **MCP memory server**：TS 实现，npm 包 `@modelcontextprotocol/server-memory` 2.2.3（2026-12-05）。近 30 天（2026-11-06 至 2026-12-05）npm 下载 1,178,972 — [npm registry](https://www.npmjs.com/package/@modelcontextprotocol/server-memory)、[npm downloads API](https://api.npmjs.org/downloads/point/last-month/@modelcontextprotocol/server-memory)
- **其他 TS 图记忆或图库（2026-12 npm 数据）**：
  - `@neo4j-labs/agent-memory` 0.6.0（2026-10-22，Apache-2.0）："TypeScript client for the Neo4j Agent Memory Service (NAMS)"，是服务客户端，不是嵌入式库；月下载 740 — [npm @neo4j-labs/agent-memory](https://www.npmjs.com/package/@neo4j-labs/agent-memory)
  - `@graphmemory/server` 1.9.5（2026-03-31）：许可证 **Elastic-2.0**（source-available，不是 OSI 开源）；把 markdown 和 TS/JS 源码索引成图，提供约 70 个 MCP 工具，嵌入模型约 560 MB；月下载 119 — [npm @graphmemory/server](https://www.npmjs.com/package/@graphmemory/server)
  - `mcp-knowledge-graph`（shaneholloman，MCP memory 的 fork）1.3.2（2025-12-22，MIT），月下载 538 — [npm mcp-knowledge-graph](https://www.npmjs.com/package/mcp-knowledge-graph)
  - `@jamesanz/memory-mcp` 1.0.2（2025-10-29，MIT）：嵌入式 KuzuDB 加本地 HuggingFace 嵌入；月下载 70，且依赖已归档的 Kuzu — [npm @jamesanz/memory-mcp](https://www.npmjs.com/package/@jamesanz/memory-mcp)、[GitHub JamesANZ/memory-mcp](https://github.com/JamesANZ/memory-mcp)
  - 嵌入式图库 Node 绑定：`@ladybugdb/core` 0.23.1（MIT）、`@relate/relate` 1.5.0（Apache-2.0）、`@relate/relate-wasm`（浏览器版，月下载 12,970）— [npm @ladybugdb/core](https://www.npmjs.com/package/@ladybugdb/core)、[npm @relate/relate](https://www.npmjs.com/package/@relate/relate)、[npm @relate/relate-wasm](https://www.npmjs.com/package/@relate/relate-wasm)
  - Mem0 的 TS OSS 版本过去有 Kuzu/Neo4j 图存储，现已整体删除（见问题 3）— [Mem0 OSS graph-memory 文档](https://docs.mem0.ai/open-source/graph-memory)

### Inferences
- 对 Bob Work（Cordis 插件，Node 进程内），技术上最顺的路线有三条：
  1. 直接复用或改写 MCP memory server（MIT/Apache，纯 TS，单 JSONL 文件），补上时间戳和失效字段。
  2. 在 Node 内用 `@ladybugdb/core` 或 `@relate/relate` 作为嵌入式图库，加全文检索，自写 Graphiti 风格的写入和检索逻辑。
  3. 把 Graphiti MCP server 或 LightRAG Server 作为 Python 子进程挂上。第三条要打包 Python 和图库，还要承担它们没有认证的风险。
- `@cognee/cognee-ts` 是唯一"原生 TS + 完整记忆框架"的选项，但版本 0.x、下载量低、本地存储和嵌入配置文档缺失，现在不适合作为核心依赖。

### Gaps
- `@cognee/cognee-ts` 的本地存储后端、预编译平台（macOS arm64、Windows）和 OpenAI 兼容 base URL 支持，文档未说明。
- 没有找到 Graphiti 官方或社区维护且活跃的 TS 移植版。

---

## 问题 5：如何按项目隔离记忆（group_id、dataset、namespace、独立文件）

### Takeaway
四个项目都能做到"一项目一记忆"。最干净的是物理隔离：MCP memory 每个项目一个 JSONL 文件；Graphiti 在 FalkorDB 上每个 `group_id` 一张独立的图；Cognee 嵌入式默认后端支持按 dataset 隔离；LightRAG 的文件存储按 `WORKSPACE` 分子目录。对桌面应用而言，"每个项目一个独立存储目录"比依赖逻辑过滤字段更稳。

### Cited Findings
- **Graphiti**：
  - `group_id` 用来分区图 — [Graphiti README](https://github.com/getzep/graphiti)
  - v0.32.0 加强了组隔离：UUID 操作会校验 group，跨组 UUID 报 not found；`add_episode(uuid=...)` 不传 `group_id` 时只搜默认组 — [Graphiti Releases](https://github.com/getzep/graphiti/releases)
  - MCP server："On FalkorDB, each `group_id` is stored in its own graph"，默认 group 为 "main"，`delete_episode` 等工具会拒绝组外 UUID — [Graphiti mcp_server README](https://github.com/getzep/graphiti/tree/main/mcp_server)
  - 参考 server 没有授权："any caller can read, change, or delete data in any `group_id`" — [Graphiti README](https://github.com/getzep/graphiti)
- **Cognee**：
  - `remember` 用 `dataset_name`，`recall` 用 `datasets`，`forget` 可删除整个 dataset — [Cognee README](https://github.com/topoteretes/cognee)
  - `ENABLE_BACKEND_ACCESS_CONTROL` 默认为 `true`，"Dataset boundaries are enforced by default"。关闭时 "dataset parameters are ignored during searches" — [Cognee datasets 权限文档](https://docs.cognee.ai/core-concepts/multi-user-mode/permissions-system/datasets)
  - 真正支持隔离的后端：关系库 SQLite、Postgres；向量库 LanceDB、PGVector、Qdrant；图库 Kùzu、Neo4j Aura；混合 FalkorDB。其它后端不支持 dataset 隔离 — [Cognee datasets 权限文档](https://docs.cognee.ai/core-concepts/multi-user-mode/permissions-system/datasets)
  - 每个 dataset 的 cognify 状态和 token 计数独立 — [Cognee cognify 文档](https://docs.cognee.ai/core-concepts/main-operations/cognify)
- **LightRAG**：
  - 【二手镜像】`WORKSPACE` 作用于所有存储类型，用于隔离不同 LightRAG 实例的数据，名称限 a-z、A-Z、0-9 和 _。文件型存储（JsonKVStorage、NetworkXStorage 等）用子目录隔离，PostgreSQL 用 workspace 字段，Neo4j 用 label；`NEO4J_WORKSPACE` 可单独覆盖，默认 `base` — [HF 镜像 env.example](https://huggingface.co/spaces/rm-lht/lightrag/blob/main/env.example)
  - 官方 README 提到 `lightrag-clear-storage`，"Drops every data storage of one workspace offline" — [LightRAG README raw](https://raw.githubusercontent.com/HKUDS/LightRAG/main/README.md)
  - 最简单的隔离方式：每个项目一个 `WORKING_DIR` — [LightRAG README](https://github.com/HKUDS/LightRAG)
- **MCP memory server**：用 `MEMORY_FILE_PATH` 指定文件，每个项目可指向不同的 JSONL。官方建议用自己掌控的绝对路径，因为 `node_modules` 下的文件会被包更新删除；目录必须预先存在 — [src/memory README](https://github.com/modelcontextprotocol/servers/tree/main/src/memory)

### Inferences
- Bob Work 已有"按工作区存会话"的本地存储，最直接的隔离是把记忆存放在每个工作区自己的目录（或 app data 中以工作区 ID 命名的目录）。这样就不依赖库内的逻辑过滤，也天然满足"不跨项目共享"。
- 如果采用 Graphiti，应使用"一个 `group_id` 对应一张独立图"的后端（FalkorDB），或者每个项目一个独立的嵌入式库文件。不要只依赖 `group_id` 字段过滤，因为参考 server 没有授权，任何调用方都能访问任意 group。

### Gaps
- LightRAG `WORKSPACE` 的说明只在 Hugging Face 镜像中找到，没有在当前官方 README 中直接核实。
- Cognee 在嵌入式默认后端（Ladybug、LanceDB）上，到底是为每个 dataset 建独立文件还是在同一文件中逻辑隔离，文档没有说明。

---

## 问题 6：许可证（SPDX，open-core 部分）、GitHub star、最新版本与日期、提交活跃度（截至 2026-12）

### Takeaway
核心库的许可证都很宽松：Graphiti、Cognee 是 Apache-2.0，LightRAG、Kuzu、LadybugDB 是 MIT，MCP servers 仓库是 Apache-2.0（新贡献）加 MIT（旧代码）。open-core 风险集中在 Zep（社区版已停更，只剩云服务）和 Cognee（Cloud、生产级 Postgres 图存储、生产级 GLiNER 需商业授权）。四个主项目在 2026-11/12 都还有发布，活跃度健康。

### Cited Findings

| 项目 | SPDX 许可证 | Star（2026-12-06） | 最新版本与日期 | 活跃度与使用量 |
|---|---|---|---|---|
| Graphiti | Apache-2.0 | 33,344（[GitHub API](https://api.github.com/repos/getzep/graphiti)） | `graphiti-core` 0.32.1，2026-11-24（[PyPI](https://pypi.org/pypi/graphiti-core/json)）；`mcp-v1.1.5`，2026-11-24（[Releases](https://github.com/getzep/graphiti/releases)） | 最后 push 2026-12-04（[GitHub API](https://api.github.com/repos/getzep/graphiti)）；1,138 commits（[README](https://github.com/getzep/graphiti)）；PyPI 月下载 932,858（[pypistats](https://pypistats.org/packages/graphiti-core)） |
| Zep Community Edition | Apache-2.0，已停更 | 未取到 | 无 | 2025-04-02 宣布停止维护（[Zep 博客](https://www.getzep.com/blog/announcing-a-new-direction-for-zeps-open-source-strategy/)） |
| Zep Cloud TS SDK | npm 未声明 license 字段 | — | `@getzep/zep-cloud` 4.2.0，2026-11-24（[npm](https://www.npmjs.com/package/@getzep/zep-cloud)） | 只连云服务 |
| Cognee | Apache-2.0（[README](https://github.com/topoteretes/cognee)、[PyPI](https://pypi.org/pypi/cognee/json)） | 约 33.9k，3.6k forks，776 open issues，392 open PRs（[README](https://github.com/topoteretes/cognee)） | PyPI `cognee` 1.6.12，2026-12-04（[PyPI](https://pypi.org/pypi/cognee/json)）；GitHub Releases 页显示 v1.6.1，2026-09-24，落后于 PyPI | PyPI 月下载 240,974（[pypistats](https://pypistats.org/packages/cognee)） |
| `@cognee/cognee-ts` | MIT OR Apache-2.0 | — | 0.2.0，2026-07-30（[npm](https://www.npmjs.com/package/@cognee/cognee-ts)） | 月下载 2,793 |
| MCP memory server | 仓库：新贡献 Apache-2.0，旧代码 MIT，文档 CC-BY-4.0；npm 写 "SEE LICENSE IN LICENSE"（[servers 仓库](https://github.com/modelcontextprotocol/servers)、[src/memory](https://github.com/modelcontextprotocol/servers/tree/main/src/memory)） | 整个 servers 仓库 92.6k，5,539 commits（[servers 仓库](https://github.com/modelcontextprotocol/servers)） | 2.2.3，2026-12-05（[npm](https://www.npmjs.com/package/@modelcontextprotocol/server-memory)） | npm 月下载 1,178,972；仍是 7 个保留的参考 server 之一 |
| LightRAG | MIT（[README](https://github.com/HKUDS/LightRAG)、[PyPI](https://pypi.org/pypi/lightrag-hku/json)） | 约 41.0k，5.9k forks（[README](https://github.com/HKUDS/LightRAG)） | `lightrag-hku` 1.5.8，2026-11-23（[PyPI](https://pypi.org/pypi/lightrag-hku/json)） | 最近 news 条目 2026.07；PyPI 月下载 181,857（[pypistats](https://pypistats.org/packages/lightrag-hku)） |
| Kuzu | MIT | 约 4.0k | 0.11.3（最终版） | 2025-10-10 归档（[kuzudb/kuzu](https://github.com/kuzudb/kuzu)） |
| LadybugDB | MIT | 约 2.0k | 0.23.1，2026-11-29（[PyPI](https://pypi.org/project/ladybug/)、[npm](https://www.npmjs.com/package/@ladybugdb/core)） | 7,129 commits，包含继承自 Kuzu 的历史（[GitHub](https://github.com/LadybugDB/ladybug)） |
| Relate（Neo4j Labs） | Apache-2.0 | 未取到 | 1.5.0，2026-12-01（[npm](https://www.npmjs.com/package/@relate/relate)、[PyPI](https://pypi.org/project/relate-db/)） | Neo4j Labs 项目（[Labs 页](https://neo4j.com/labs/genai-ecosystem/relate/)） |

- **Zep 开源现状**：
  - 官方原话："we've decided to stop maintaining and releasing Zep Community Edition"，"The existing repository will remain open under the Apache 2.0 license"，"we will no longer provide updates or active support"，"our open-source efforts will concentrate on Graphiti"（2025-04-02）— [Zep 博客](https://www.getzep.com/blog/announcing-a-new-direction-for-zeps-open-source-strategy/)
  - 帮助中心称 CE 已弃用，推荐 Zep Cloud（含免费层）或 Graphiti — [Zep CE 弃用通知](https://help.getzep.com/ce-deprecation-notice)
- **Cognee 的 open-core 部分**：
  - Cognee Cloud 为托管服务。
  - Postgres 图存储标为 demo："The production-ready version is available as a licensed product"。
  - GLiNER extractor 标为 demo，生产版需联系厂商。
  - 来源：[Cognee README](https://github.com/topoteretes/cognee)
- **Graphiti 的定位**：README 称其为 Zep 内部的图构建框架，并说 "Neither is an agent memory product." — [Graphiti README](https://github.com/getzep/graphiti)
- **MCP 参考 server 的定位**："intended as reference implementations to demonstrate MCP features and SDK usage"，不是 "production-ready solutions" — [servers 仓库](https://github.com/modelcontextprotocol/servers)

### Inferences
- 只看许可证，这几个项目都可以嵌入闭源桌面产品，需要保留 NOTICE 和版权声明。
- MCP memory 的许可证是混合的（Apache-2.0 加 MIT）。代码如果直接复制进产品，需要核对其 `LICENSE` 文件中具体文件属于哪种许可。
- Cognee 和 Zep 的商业化路线意味着部分"生产级"能力不在开源版里；Graphiti 本身目前没有这类限制。

### Gaps
- `getzep/zep` 仓库当前的 star 数和目录结构（二手资料称 CE 代码已移入 `legacy/`）未能用一手来源核实，GitHub API 当日被限流。
- 各仓库近 90 天的精确提交次数未取到（限流）；活跃度只能用最近发布日期和 push 时间替代。
- MCP memory 的精确 SPDX 表达式（例如 `Apache-2.0 AND MIT`）未在包元数据中声明。

---

## 问题 7：已发表的基准结果（LongMemEval、DMR、LoCoMo、BEAM、GraphRAG 评测）、由谁执行，以及争议

### Takeaway
几乎所有"图记忆更强"的数字都由厂商自己发布，并且存在公开争议：Zep 和 Mem0 在 LoCoMo 上互相指责对方实现有误；Cognee 的 HotPotQA 对比只调优了自家系统。独立结果反而对图记忆不利：Letta 用"文件 + grep"在 LoCoMo 上得到 74.0%，高于 Mem0 图版本的 68.5%；对 GraphRAG（含 LightRAG）去除评测偏差后，收益 "much more moderate than reported previously"。Graphiti/Zep 在 LongMemEval 上相对全上下文的提升（gpt-4o 下 60.2% → 71.2%）是最有说服力的一组数字，但同样由厂商执行，而且某些题型反而下降。

### Cited Findings

**Zep/Graphiti（【厂商】Zep 论文，2025-01-20）**
- DMR — [Zep 论文](https://arxiv.org/html/2501.13956v1)：
  - gpt-4-turbo：Zep 94.8%，MemGPT 93.4%（MemGPT 自报），全对话 94.4%。
  - gpt-4o-mini：Zep 98.2%，全对话 98.0%。
- 也就是说，在 DMR 上 Zep 与"直接塞全对话"几乎持平（推断依据为同上数据）。
- LongMemEval（LongMemEval_s）— [Zep 论文](https://arxiv.org/html/2501.13956v1)：
  - gpt-4o-mini：全上下文 55.4% / 31.3 s / 115k token；Zep 63.8% / 3.20 s / 1.6k token。
  - gpt-4o：全上下文 60.2% / 28.9 s；Zep 71.2% / 2.58 s。
  - 摘要宣称 "up to 18.5%" 的准确率提升和 90% 的延迟下降 — [arXiv 摘要](https://arxiv.org/abs/2501.13956)
  - 下降的题型：gpt-4o 下 single-session-assistant 从 94.6% 降到 80.4%；gpt-4o-mini 下 knowledge-update 从 76.9% 降到 74.4% — [Zep 论文](https://arxiv.org/html/2501.13956v1)

**Zep 与 Mem0 的 LoCoMo 争议**
- Mem0 论文报告 Zep 在 LoCoMo 上为 65.99%。Zep 反驳称更正后为 75.14% ± 0.17，比 Mem0 最佳配置 Mem0 Graph（68.44%）高约 10%。Zep 博文首发 2025-05-06，2026-06-03 修改，承认 "we erred in how we calculated Zep's LoCoMo score" — [Zep 博客](https://www.getzep.com/blog/lies-damn-lies-statistics-is-mem0-really-sota-in-agent-memory/)
- Zep 指出 Mem0 评测的问题 — [Zep 博客](https://www.getzep.com/blog/lies-damn-lies-statistics-is-mem0-really-sota-in-agent-memory/)：
  - 串行搜索，推高了 p95 延迟（Mem0 报告 0.778 s，Zep 并发配置下为 0.632 s）。
  - 两个说话者都被设成 user 角色。
  - 时间戳拼接在消息文本里，没有用 `created_at` 字段。
- Zep 对 LoCoMo 本身的批评 — [Zep 博客](https://www.getzep.com/blog/lies-damn-lies-statistics-is-mem0-really-sota-in-agent-memory/)：
  - 对话平均只有 16k–26k token，全上下文基线（约 73%）就已超过 Mem0 最佳成绩（约 68%）。
  - 没有考察知识更新的题。
  - Category 5 没有标准答案。
- 页面横幅另称 "80% at <200ms latency"，正文未解释 — [Zep 博客](https://www.getzep.com/blog/lies-damn-lies-statistics-is-mem0-really-sota-in-agent-memory/)
- 【二手，未核实一手】Mem0 在 Zep 的 GitHub 上回应，标题为 "Revisiting Zep's 84% LoCoMo Claim: Corrected Evaluation & 58.44% Accuracy"，指 Zep 把 adversarial 类（Category 5）计入了 J score — [搜索汇总，来源 atlan.com 等](https://atlan.com/know/zep-vs-mem0/)

**独立结果：Letta 文件系统基线**
- 2025-08-12，Letta 把 LoCoMo 对话历史放入附加给 agent 的文件，只给 grep、search_files、open、close 四个工具。GPT-4o mini 得到 **74.0%**，高于 Mem0 报告的图版本 68.5%。结论："simple filesystem tools are sufficient to perform well on retrieval benchmarks such as LoCoMo" — [Letta 博客](https://www.letta.com/blog/benchmarking-ai-agent-memory)
- 注意：Letta 本身也是 agent 记忆厂商，与 Mem0 有竞争关系，所以这组结果不算完全中立。不过它的实验方法（文件加 grep）简单，容易复现。

**Cognee（【厂商】）**
- BEAM 基准：100K token 下 0.79（20 题、单个对话、4 轮）；10M token 下 0.67（探索性结果，同一批题上选路由并评分）。README 自己提示不宜与其它系统直接比较，10M 分布式摄入仍有复现缺口 — [Cognee README](https://github.com/topoteretes/cognee)
- 2026-01 的 HotPotQA 对比：24 题子集，每个系统跑 45 次，对比 Cognee、Mem0、Graphiti、LightRAG。文章承认 Cognee 做了调优，竞品没有做调优扫描。LightRAG 的 human-like correctness 是 0.96，高于 Cognee 的 0.93，但 F1 只有 0.09，厂商解释为评审偏好流畅回答 — [Cognee 基准页](https://www.cognee.ai/knowledge-graph-memory-benchmarks)
- 2025-08 的早期评测中，Graphiti 无法直接运行，用的是 Graphiti 方面此前提供的小规模数字 — [Cognee 基准页](https://www.cognee.ai/knowledge-graph-memory-benchmarks)、[Cognee 评测博客](https://www.cognee.ai/blog/deep-dives/ai-memory-tools-evaluation)

**LightRAG 与 GraphRAG 类方法**
- LightRAG 论文（arXiv 2410.05779，v3 2025-04-28）摘要只宣称 "considerable improvements in retrieval accuracy and efficiency"，没有给具体数字。仓库标题标注 "[EMNLP2025]" — [arXiv](https://arxiv.org/abs/2410.05779)、[LightRAG README](https://github.com/HKUDS/LightRAG)
- 原论文用 LLM 评审的胜率比较。独立无偏评测框架（arXiv 2506.06331，2025-05-31 v1，2026-08-13 v2）发现三种 GraphRAG 方法的收益 "much more moderate than reported previously" — [arXiv 2506.06331](https://arxiv.org/abs/2506.06331)
- 【据搜索摘要，未逐字核对全文】在原评审设置下 LightRAG 以 72% 对 28% 胜过 naive RAG；纠正位置偏差和长度偏差后 naive RAG 略占上风 — [arXiv 2506.06331 HTML](https://arxiv.org/html/2506.06331v1)
- ICLR 2026 论文 "When to use Graphs in RAG"（arXiv 2506.05690）引述已有研究：GraphRAG 在许多真实任务上经常不如传统 RAG — [arXiv 2506.05690](https://arxiv.org/html/2506.05690v3)

**MCP memory server**
- 没有找到任何已发表的基准结果。

### Inferences
- 公开基准几乎都是"长对话问答"（LoCoMo、LongMemEval、DMR）或"多跳文档问答"（HotPotQA），不是"编码 agent 跨会话记住项目约定和决策"，与 Bob Work 的场景只是间接相关。
- Zep 在 LongMemEval 上的优势主要来自跨会话、时间推理和压缩上下文（115k 降到 1.6k token）。对 128k 以上上下文、单项目、记忆量小的场景，这些优势会被削弱。
- LoCoMo 不测知识更新，而知识更新恰好是双时间图的卖点，所以现有基准既没有证明、也没有证伪图记忆在"事实会变"场景下的价值。

### Gaps
- 没有找到针对编码 agent 项目记忆（跨会话约定、决策）的独立基准，也没有图记忆与文件/向量记忆在这类场景的对比。
- Mem0 对 Zep 的反驳原文（GitHub issue）未直接打开核实。
- Cognee 的学术论文（如有）未核实。
- LightRAG 在 EMNLP 2025 的正式发表信息只见于仓库标题，未在 ACL Anthology 核实。

---

## 问题 8（综合）：对单项目编码/工作 agent，图记忆值不值得？应嵌入还是只借鉴设计？

### Takeaway
对 Bob Work 这种"单项目、本地、Node/TS、网关没有 embedding 模型"的桌面 agent，**不建议嵌入 Graphiti、Cognee 或 LightRAG**：都是 Python，写入成本高，依赖嵌入或结构化输出，独立证据也不支持其收益。建议**借鉴设计**，参照 MCP memory server（TS、单 JSONL 文件、按项目一个文件），加上 Graphiti 的双时间失效字段和 episode 溯源，再加上"BM25 为主、本地向量为辅"的检索。只有当记忆规模明显增大、需要多跳关系查询时，再考虑在 Node 内引入嵌入式图库（`@ladybugdb/core` 或 `@relate/relate`）。

### Cited Findings
- 文件加 grep 工具在 LoCoMo 上达到 74.0%，超过 Mem0 图版本的 68.5% — [Letta 博客](https://www.letta.com/blog/benchmarking-ai-agent-memory)
- 全上下文基线约 73%，也超过 Mem0 最佳成绩（Zep 自己的论点）— [Zep 博客](https://www.getzep.com/blog/lies-damn-lies-statistics-is-mem0-really-sota-in-agent-memory/)
- DMR 上 Zep 与全对话几乎持平（gpt-4o-mini 98.2% 对 98.0%）— [Zep 论文](https://arxiv.org/html/2501.13956v1)
- 去偏后 GraphRAG 收益 "much more moderate" — [arXiv 2506.06331](https://arxiv.org/abs/2506.06331)
- Graphiti 每个 episode 要多次 LLM 调用，需要能稳定输出结构化 JSON 的模型 — [Graphiti mcp_server README](https://github.com/getzep/graphiti/tree/main/mcp_server)、[Graphiti README](https://github.com/getzep/graphiti)
- LightRAG 的本地抽取模型以 30B MoE 为 "reasonable minimum" — [LightRAG README](https://github.com/HKUDS/LightRAG)
- Cognee 完全离线需 GLiNER（约 750 MB）、fastembed（约 0.7 GB）和 PyTorch，遥测默认开启 — [Cognee 配置总览](https://docs.cognee.ai/setup-configuration/overview)
- Mem0 已把图记忆从 OSS 整体移除，改为付费平台功能 — [Mem0 OSS graph-memory 文档](https://docs.mem0.ai/open-source/graph-memory)
- Kuzu 被收购后归档，依赖它的项目被迫迁移 — [kuzudb/kuzu](https://github.com/kuzudb/kuzu)、[Graphiti Releases](https://github.com/getzep/graphiti/releases)、[Cognee 图库文档](https://docs.cognee.ai/setup-configuration/graph-stores)
- MCP memory server 在 TS 生态的使用量远超其他图记忆（npm 月下载约 118 万），单文件原子写、锁文件、容量上限的设计已经成熟 — [npm downloads API](https://api.npmjs.org/downloads/point/last-month/@modelcontextprotocol/server-memory)、[src/memory README](https://github.com/modelcontextprotocol/servers/tree/main/src/memory)

### 各项目一句话定位（给架构师）

| 项目 | 建议 | 理由 |
|---|---|---|
| Graphiti | **借鉴设计，不嵌入** | 双时间边、矛盾失效、episode 溯源、BM25 + 向量 + BFS + RRF 检索是这一领域最好的参考设计。但它只有 Python，写入时多次结构化 LLM 调用，嵌入式后端刚从 Kuzu 换到 Relate（v0.32，2026-11），参考 server 也没有认证。 |
| Zep | 不考虑 | CE 自 2025-04 停更；Zep Cloud 违反"本地运行"要求。 |
| Cognee | 观察 | 默认零服务器（Ladybug + LanceDB + SQLite），有本地抽取和嵌入回退，还有 Node 原生绑定。但 Python 体积大，TS 绑定是 0.x；部分生产能力需商业授权；遥测默认开启。 |
| MCP memory server | **可直接复用或改写作为起点** | 纯 TS，一个 JSONL 文件，天然按项目隔离，零额外 LLM 成本。缺时间戳和失效语义；检索只有文本匹配；每次写入重写全文件。 |
| LightRAG | 只作为"项目文档/代码库索引"的候选，不作为会话记忆 | 面向语料的 GraphRAG，必须有 embedding，抽取模型要求高；默认文件存储 "not suitable for production"；只有 Python/REST。 |
| LadybugDB / Relate | 需要真正的图查询时，作为 Node 内嵌入式存储候选 | 都是 MIT 或 Apache-2.0，都有 npm 包，都支持全文和向量索引。Ladybug 是 Kuzu 社区分支，社区较小；Relate 很新，working set 要能放进内存。 |

### Inferences
- **图记忆在单项目编码 agent 中的边际价值有限。** 这类 agent 的长期记忆通常只有几百到几千条事实（约定、决策、偏好、坑），主要靠精确关键词（文件名、函数名、命令）召回。BM25 或 grep 在这类查询上本来就强，多跳关系推理的需求较少。图提取的主要收益（跨大量会话的实体聚合、时间推理）要在记忆规模和时间跨度都很大时才显现。这是基于上述基准与设计的推断。
- **真正该借鉴的是"事实会变"的处理，而不是图本身。** 可以在扁平的记忆条目上实现 Graphiti 的语义：`validFrom`、`invalidAt`、`createdAt`、`expiredAt`、`sourceSessionId`，并在写入时用一次 LLM 判断新条目是否取代旧条目。这样就有了双时间和溯源的大部分价值，成本只有 Graphiti 的一小部分。
- **网关缺少 embedding 模型时的检索策略：**
  - BM25（例如 SQLite FTS5，或 LadybugDB/Relate 的全文索引）作为主检索。
  - 可选的本地小型嵌入模型作为补充（Cognee 选用 fastembed 模型的思路可参考）。
  - 用 Graphiti 的 RRF 融合两路结果。
  - 这样不依赖云嵌入 API。
- **隔离**：每个工作区一个独立存储文件或目录，比 `group_id` 或 `dataset` 逻辑过滤更符合"禁止跨项目共享"的要求，也便于用户整体删除。
- **何时再评估引入图**：记忆条目达到万级以上，出现大量"实体之间关系"类查询（例如"哪些模块依赖 X 并且被 Y 决策影响"），或者要把代码库结构本身当记忆时。届时应优先选 Node 内嵌入式图库自建，而不是挂 Python 服务。

### Gaps
- 没有找到在编码 agent 场景下比较图记忆、向量记忆和文件记忆的独立实验，上述"边际价值有限"的判断属于推断。
- DeepSeek 一类网关对 Graphiti 所需结构化输出（`json_schema` 或 `json_object`）的兼容性，没有查到一手资料，需要实测。
- `@ladybugdb/core` 与 `@relate/relate` 在 Electron（ABI、签名、Windows/macOS 预编译）上的打包可行性未验证。
