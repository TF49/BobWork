# OS 式分层 Agent 记忆运行时调研：Letta / MemOS / MIRIX / A-MEM / MemoryOS（及 EverOS、memU）

调研日期：2026-12-06。GitHub 星数、最近 commit、release 时间取自当天的 GitHub REST API（`https://api.github.com/repos/<owner>/<repo>`），或当天抓取的 GitHub 仓库页面。npm 版本取自当天的 npm registry。凡标注“读自 npm 包”的内容，均来自 `@memtensor/memos-local-plugin@2.0.21` tarball 内的 README（与 GitHub 上 `apps/memos-local-plugin` 目录对应）。

## 1. 各项目有哪些记忆类型和层级？Agent 怎么读写（自动、模型调用工具、后台 agent）？

### Takeaway
五个项目代表三种写法。第一种是 Letta 式：模型用工具自我编辑“常驻上下文的记忆块”，再配合后台“做梦/睡眠时”子 agent 整理。第二种是 MemOS 本地插件、MIRIX、MemoryOS 式：每轮自动抽取和召回，模型基本不参与写入。第三种是 A-MEM 式：每写入一条笔记就由 LLM 生成关键词和标签，建立链接，并反向修改旧笔记。Letta 在 2026 年已把记忆形态从数据库里的 block 改成 git 管理的 Markdown 文件（MemFS），这一点对 TypeScript 重写最有参考价值。

### Cited Findings

**Letta（原 MemGPT）：经典 V1 形态（已退役，但概念仍是业界参照）**
- MemGPT 论文提出 “virtual context management”，借鉴操作系统的分层内存，在有限上下文窗口和外部存储之间换入换出 — [arXiv 2310.08560](https://arxiv.org/abs/2310.08560)
- 记忆块（memory block）字段有 `label`、`description`、`value`、`limit`（字符上限）和 `read_only`。文档原话是 “The `description` is the main information used by the agent to determine how to read and write to that block”。块默认可读写 — [Letta V1 docs: Memory blocks](https://docs.letta.com/v1-sdk/memory/memory-blocks/index.md)
- 记忆块以类 XML 格式拼接在 prompt 前面。每块带 `description`、`metadata`（`chars_current` / `chars_limit`）和 `value`，整体包在 `<memory_blocks>` 中 — [Letta V1 docs: Memory blocks](https://docs.letta.com/v1-sdk/memory/memory-blocks/index.md)
- 多个 agent 可挂载同一个 block（“update once, visible everywhere”）。由于写入是整体替换 `value`，并发写入时 “the last write wins and overwrites all earlier changes” — [Letta V1 docs: Memory blocks](https://docs.letta.com/v1-sdk/memory/memory-blocks/index.md)
- Archival memory 是带语义搜索的无限外部存储，模型通过 `archival_memory_insert` / `archival_memory_search` 工具读写，开发者通过 `client.agents.passages` 增删改查。`conversation_search` 用于检索已滑出上下文的旧消息（recall memory）。内置记忆编辑工具包括 `memory_replace`、`memory_rethink` 等 — [Letta V1 docs: Archival memory](https://docs.letta.com/v1-sdk/memory/archival-memory/index.md)（经搜索摘要）；[Passages API](https://docs.letta.com/api/resources/agents/subresources/passages/index.md)
- Sleep-time agent 是与主 agent 共享记忆块的后台 agent，创建时通过 `enable_sleeptime` 开启 — [Letta Python API docs](https://docs.letta.com/api/python)（经搜索摘要）
- Sleep-time compute 论文（Letta 与 UC Berkeley 作者）的结论是：空闲时预先“思考”上下文，可把达到同等准确率所需的 test-time compute 降低约 5 倍（Stateful GSM-Symbolic / Stateful AIME）；准确率最多提升 13% / 18%；多查询共享同一上下文时，单查询平均成本降低 2.5 倍 — [arXiv 2504.13171](https://arxiv.org/abs/2504.13171)

**Letta Code（2026 年的现行形态）**
- MemFS（又称 context repositories）把记忆投影为 Markdown 文件，每个文件带 YAML frontmatter（`name`、`description`），按 label 映射路径（如 `persona` → `persona.md`）。记忆根目录下的文件 “are loaded into the agent's system prompt on every turn”。带有自己 `MEMORY.md` 索引的子目录平时不进上下文，由根 `MEMORY.md` 作为路标，按需加载 — [Letta docs: MemFS](https://docs.letta.com/letta-agent/concepts/memfs)
- Agent 用普通文件工具编辑记忆。“Every memory edit is committed to the MemFS git repository”，从而获得版本历史和冲突解决。记忆子 agent（dreaming、memory doctor）在 git worktree 中并发写入，不阻塞主 agent — [Letta docs: MemFS](https://docs.letta.com/letta-agent/concepts/memfs)
- “MemFS does not include a semantic or vector index by default”。关键词搜索无需额外依赖，语义或混合搜索需要 MemFS Search mod 加 QMD 索引 — [Letta docs: MemFS](https://docs.letta.com/letta-agent/concepts/memfs)
- Sleep-time 已更名为 “dreaming”：后台子 agent 回顾最近的对话，触发条件是 “after a set number of completed agent steps or when the context window is compacted”。可选 “Agent reviews before applying”，即在第二个后台对话里复核拟议的记忆修改，代价是更多 token，且不向用户请求批准 — [Letta docs: Memory & dreaming](https://docs.letta.com/guides/agents/architectures/sleeptime)（该 URL 已重定向到 Letta Code 页面）
- README 原话是 “Agents programmatically rewrite their context to improve and adapt over time”，并说明 “All context (including memory blocks) is tracked via git”。技能分三级：全局 `~/.letta`、项目 `.agents/skills`、agent 级（存于 MemFS） — [GitHub letta-ai/letta-code](https://github.com/letta-ai/letta-code)

**MemOS（MemTensor）**
- 论文把记忆分为三类：plaintext（明文）、activation-based（KV cache 等激活态）、parameter-level（参数，如 LoRA）。基本单元 MemCube “encapsulates both memory content and metadata such as provenance and versioning”，可组合、迁移、融合 — [arXiv 2507.03724](https://arxiv.org/abs/2507.03724)（v4，2025-12-03）
- 开源服务端（MemOS 2.0 “Stardust”）提供统一的 add / retrieve / edit / delete API，记忆 “structured as a graph”。MemScheduler 负责异步写入 — [GitHub MemTensor/MemOS](https://github.com/MemTensor/MemOS)
- 本地插件 `@memtensor/memos-local-plugin`（自称 “Reflect2Evolve”）分四层：L1 trace（每步的动作、观察、反思和价值）、L2 policy（跨任务归纳出的子任务策略）、L3 world model（从 L1/L2 压缩出的环境认知）、Skill（固化为可调用能力的高价值经验）。反馈分 step 级（工具结果）和 task 级（用户显式评分加隐式信号），用 “Reflection-weighted reward is back-propagated along each trace” 计算价值 — 读自 npm 包 README；[npm @memtensor/memos-local-plugin](https://www.npmjs.com/package/@memtensor/memos-local-plugin)；[MemOS docs: local plugin](https://memos-docs.openmem.net/openclaw/local_plugin)
- 读写方式以自动为主：“The plugin retrieves local context before the agent builds its prompt, then writes conversations, tool calls, observations, and feedback into local memory after the turn finishes.” 另外向模型暴露工具 `memory_search`、`memory_get`、`memory_timeline`、`skill_list`、`skill_get`、`memory_environment` — [MemOS docs: local plugin](https://memos-docs.openmem.net/openclaw/local_plugin)
- DSH 适配器的规则：每个被接受的非空用户轮次都执行一次自动召回（问候语也不例外）。模型还可以调用 `memos_search` 补充检索。capture、relation、intent、summary 和 embedding 都在后台执行，“the next turn never waits for the previous turn's queue” — 读自 npm 包 README（DSH 段落）；[GitHub apps/memos-local-plugin](https://github.com/MemTensor/MemOS/tree/main/apps/memos-local-plugin)

**MIRIX**
- 六类记忆：Core（个人信息）、Episodic（活动）、Semantic（知识）、Procedural（工作流）、Resource（文档）、Knowledge Vault（凭证等敏感信息）。输入先由 Meta Agent 做内容分析，再路由到各组件，共 8 个专职 agent 协同工作 — [MIRIX docs](https://docs.mirix.io)
- 写入通过 `client.add(user_id, messages, session_id)`，可带 tool_calls 和工具错误，用于提炼程序性记忆；读取通过 `client.retrieve_with_conversation(...)` — [MIRIX README](https://github.com/Mirix-AI/MIRIX)
- Auto-Dream 是显式的整理接口（`POST /memory/auto_dream`）。它 “reviews existing memories, merges duplicates, resolves stale/conflicting entries where possible”，支持 `dry_run` 预览，也支持 procedural 模式（从最近 N 个会话提炼经验）。可选的 Neo4j “provenance hypergraph” 中，每条事实都引用其来源记忆行 — [MIRIX README](https://github.com/Mirix-AI/MIRIX)
- 文档写有 “Configurable retention and decay policies” — [MIRIX docs](https://docs.mirix.io)

**A-MEM**
- 基于 Zettelkasten：每条新记忆生成带上下文描述、关键词和标签的笔记，并与相关的历史记忆建立链接。新记忆还可以触发对旧记忆的更新，使记忆网络持续自我修正 — [arXiv 2502.12110](https://arxiv.org/abs/2502.12110)（NeurIPS 2025）
- 库接口为 `add_note(content, tags, category, timestamp)`、`read`、`search_agentic(query, k)`、`update`、`delete`。“Memory Evolution” 在写入或更新时自动运行：通过 ChromaDB 找语义邻居，再更新邻居的 tags 和 context — [GitHub agiresearch/A-mem](https://github.com/agiresearch/A-mem)
- 2026 年 10 月作者发布 FlexA-Mem：保留链接笔记，把它作为压缩后的历史，按需把相关笔记展开成原文，让 “the prompt fits any token budget”。评测集包括 LongMemEval-S、LoCoMo、SWE-bench Verified 和 AppWorld，代码在独立的 Flex-Amem 仓库 — [GitHub WujiangXu/A-mem](https://github.com/WujiangXu/A-mem)

**MemoryOS（BAI-LAB）**
- 三级存储：短期、中期、长期个人记忆。短期到中期按 “dialogue-chain-based FIFO principle” 转移，中期到长期使用 “segmented page organization strategy” — [arXiv 2506.06326](https://arxiv.org/abs/2506.06326)
- 运行流程如下。QA 对先进入短期记忆，满了之后由 Updater 合并成中期 segment。segment 的 “heat” 按访问频次、交互长度等累积，超过阈值后抽取用户画像、用户事实和助手知识，写入长期记忆。Retriever 同时从短期历史、中期 segment、用户画像和知识库取上下文。示例参数为 `short_term_capacity=7`、`mid_term_heat_threshold=5`、`long_term_knowledge_capacity=100` — [MemoryOS README](https://github.com/BAI-LAB/MemoryOS)
- 全部是自动管线，模型不调用工具。另有 MemoryOS-MCP，暴露 `add_memory`、`retrieve_memory`、`get_user_profile` 三个工具 — [MemoryOS README](https://github.com/BAI-LAB/MemoryOS)

**补充项目：EverOS（原 EverMemOS）和 memU**
- EverOS 的用户侧有 `episodes`、`profile`，agent 侧有 `cases`、`skills`。Reflection 是 “Offline memory evolution that merges episode clusters and refines profiles and skills between sessions”。Markdown 是事实来源（source of truth），由 SQLite 和 LanceDB 建索引 — [GitHub EverMind-AI/EverOS](https://github.com/EverMind-AI/EverOS)
- memU 定位为 “Personal memory, stored as Wiki”。“`MemoryService` makes no LLM or chat calls”，判断和综合交给宿主 agent 完成，技能以 Markdown 存储 — [GitHub NevaMind-AI/memU](https://github.com/NevaMind-AI/memU)

### Inferences
- 记忆层级可以映射到同一套概念：Letta 的 memory blocks / MemFS 根文件 ≈ core/working memory；`conversation_search` ≈ episodic/recall；archival / MemFS 子目录 ≈ semantic/archival；skills ≈ procedural。MIRIX 是把这些层显式拆成独立存储和独立 agent 的最细版本。MemOS 本地插件则以“执行轨迹 → 策略 → 世界模型 → 技能”的任务经验链为主，更偏向编码或任务型 agent，而不是个人画像。
- 写入方式与可靠性的取舍：模型通过工具自编辑（Letta）可解释、可审计，但依赖模型的判断力和工具调用质量；自动抽取管线（MemoryOS / MIRIX / MemOS）不依赖模型主动记忆，但每轮都会产生后台 LLM 开销；A-MEM 的“写时演化”会修改旧笔记，风险最高，需要版本管理。Letta 用 git 解决了自编辑的审计和回滚问题，这是值得抄的关键点。

### Gaps
- Letta Code 本地模式下是否仍有 archival memory（向量 passages），官方页面未说明。MemFS 页面只说默认无向量索引，本地后端对对话只做全文检索。
- MemOS 开源服务端是否实现了论文中的 activation memory 和 parameter memory（KV cache / LoRA），README 未提，未能确认。

## 2. 运行需要什么：Python 还是 TypeScript、是否需要服务进程、用哪些数据库？能否完全本地离线（本地模型）运行？

### Takeaway
真正能在 Node 进程内、零外部服务运行的只有两个：Letta Code（TypeScript；本地运行时以 git 仓库存记忆）和 MemOS 本地插件（TypeScript，better-sqlite3 加 transformers.js 本地 embedding，并且已有 DeepSeek Harness 的 Cordis 适配器）。MIRIX、MemoryOS、A-MEM、EverOS 和 memU 都是 Python。MemOS 服务端还需要 Neo4j 加 Qdrant，不适合嵌入桌面端。

### Cited Findings

**Letta**
- `letta-ai/letta` 主仓库已不再承载代码：“The current source code lives in `letta-ai/letta-code`”。`archive` 分支 “contains the retired Letta V1 API server”，README 说 “active projects should use the current source” — [GitHub letta-ai/letta](https://github.com/letta-ai/letta)
- V1 SDK 文档声明 V1 SDK 正在弃用，转向 Letta Agent SDK — [Letta V1 SDK docs](https://docs.letta.com/v1-sdk/index.md)（经搜索摘要）
- Letta Code 本地运行时：“The CLI runs agents in-process. All agent state, including messages, memory, and provider connections, stays on-device, and no Letta account is required.” 也可以运行自托管的 App Server（`letta server --backend local --listen ws://127.0.0.1:4500`） — [Letta docs: Self-hosting / local mode](https://docs.letta.com/letta-agent/local-mode)
- 本地存储默认位于 `~/.letta/lc-local-backend`，每个 agent 的 MemFS 仓库在 `memfs/<agent-id>/memory`，可用 `LETTA_LOCAL_BACKEND_DIR` 修改。页面未提 Postgres — [Letta docs: local mode](https://docs.letta.com/letta-agent/local-mode)
- 本地模型：文档点名 Ollama、LM Studio、llama.cpp，例如 `--base-url http://127.0.0.1:1234/v1`。“If you connect a remote model provider, prompts still go to that provider.” — [Letta docs: local mode](https://docs.letta.com/letta-agent/local-mode)
- “Letta Cloud is the default”。首次启动时选择登录或本地运行，可用 `letta backend local` 切换 — [GitHub letta-ai/letta-code](https://github.com/letta-ai/letta-code)
- `@letta-ai/letta-code` 要求 Node `^22.23.4 || ^24.22.1 || ^26.12.1`（或 bun ≥1.3.2），依赖中有 `node-pty`、`sharp`、`ink`、`@modelcontextprotocol/sdk` 等 — [npm registry: @letta-ai/letta-code](https://registry.npmjs.org/@letta-ai/letta-code)
- 关于 Docker 自托管，官方文档前后矛盾：一页说可用 `LETTA_MEMFS_SERVICE_URL=local` 让服务器把记忆仓库存在本地磁盘，另一页说开源 Docker 镜像不再支持作为 Letta Code 后端 — [Letta docs: Docker](https://docs.letta.com/letta-agent/docker)；[Letta docs: v1 docker](https://docs.letta.com/v1-sdk/docker)（经搜索摘要）

**MemOS**
- 自托管服务端：`docker compose up` 启动 “MemOS API + Neo4j + Qdrant”。不用 Docker 时需要自备 Neo4j 和 Qdrant，再运行 `uvicorn memos.api.server_api:app`（端口 8000）。配置项覆盖 LLM、embedder、向量库、图库和 scheduler — [GitHub MemTensor/MemOS](https://github.com/MemTensor/MemOS)
- 本地插件 `@memtensor/memos-local-plugin@2.0.21`（2026-10-29 发布）要求 Node ≥22。依赖为 `better-sqlite3`、`@huggingface/transformers`、`@sinclair/typebox`、`preact`、`yaml`、`uuid`、`tsx` — [npm registry: @memtensor/memos-local-plugin](https://registry.npmjs.org/@memtensor/memos-local-plugin)
- 本地插件为 “in-process TypeScript plugin”，DSH 走原生插件机制。数据 “maintains SQLite data, skill packages, and logs on your own machine”。检索通道包括 vector、FTS5、keyword pattern 和 error-signature，使用 “RRF + MMR” 融合 — [MemOS docs: local plugin](https://memos-docs.openmem.net/openclaw/local_plugin)
- 本地 embedding 默认 `provider: local`，模型为 `Xenova/all-MiniLM-L6-v2`（384 维）。可配置 `modelPath`、`cacheDir`（默认 `~/.cache/memos/models`），以及 `offline: true`（只读本地或缓存文件，不下载）。在 Windows 上本地推理放在独立的 Node 子进程中运行 — 读自 npm 包 README；[GitHub apps/memos-local-plugin](https://github.com/MemTensor/MemOS/tree/main/apps/memos-local-plugin)
- 远程 embedding 也可选，支持 OpenAI 兼容、Gemini、Cohere、Voyage、Mistral — [MemOS README](https://github.com/MemTensor/MemOS)（经搜索摘要）；npm 包 `core/embedding/providers/` 目录
- DSH 适配器 “reuses the provider/model and credentials already configured in DSH for MemOS auxiliary LLM calls by default; no second API key is required”，辅助调用会使用 `off` 推理强度。“DSH runs `MemoryCore` and the existing HTTP/SSE Viewer in the DSH Node.js process, without a JSON-RPC bridge”，“No sidecar process is started” — 读自 npm 包 README 及 `adapters/deepseek-harness/README.md`
- 没有配置 LLM 时 “falls back to defaults (local embedding, no LLM provider). Lightweight trace memory still works; LLM-dependent reflection and evolution are skipped or degraded” — 读自 npm 包 README

**MIRIX**
- 需要 Python 3.11+、PostgreSQL 17（推荐）或 SQLite，以及 LLM provider 的 API key。“the desktop app has been deprecated and is no longer shipped on `main`”，现在定位为可插入任意 agent 的纯记忆系统（0.1.6+） — [MIRIX docs](https://docs.mirix.io)
- README 的标准部署方式是 `docker compose up` 启动后端和看板（API 端口 8531，Dashboard 端口 5173），使用 PostgreSQL 原生 BM25 加向量相似度检索。Neo4j 5.23+ 图记忆为可选，默认关闭。示例配置使用 `google_ai` 作为 LLM 和 embedding 端点 — [MIRIX README](https://github.com/Mirix-AI/MIRIX)
- 致谢中写明 Letta “served as the foundation for the memory system in this project”，即代码基于 Letta 框架 — [MIRIX README](https://github.com/Mirix-AI/MIRIX)

**A-MEM**
- Python 库（`from agentic_memory.memory_system import AgenticMemorySystem`），不是服务。用 ChromaDB 做向量存储，embedding 为 `all-MiniLM-L6-v2`，LLM 后端支持 `openai` 或 `ollama`（本地） — [GitHub agiresearch/A-mem](https://github.com/agiresearch/A-mem)
- 论文复现仓库的评测脚本支持 OpenAI API、vLLM 和 Ollama，且不依赖 JSON schema — [GitHub WujiangXu/A-mem](https://github.com/WujiangXu/A-mem)

**MemoryOS**
- 需要 Python ≥3.10。“All model calls use the OpenAI API interface; you need to supply the API key and base URL”。embedding 可选 BAAI/bge-m3、Qwen/Qwen3-Embedding-0.6B 或 all-MiniLM-L6-v2。存储为 `data_storage_path` 下的本地文件，或使用 `memoryos-chromadb` 变体。官方 Docker 镜像 `ghcr.io/bai-lab/memoryos` 的运行示例带 `--gpus=all` — [MemoryOS README](https://github.com/BAI-LAB/MemoryOS)

**EverOS / memU**
- EverOS 需要 Python 3.12+，以 Markdown 加 SQLite 加 LanceDB 存储，“no MongoDB, Elasticsearch, or Redis required”。模型走 OpenAI 兼容端点，默认使用 OpenRouter，embedding 推荐托管的 `Qwen/Qwen3-Embedding-4B` — [GitHub EverMind-AI/EverOS](https://github.com/EverMind-AI/EverOS)
- memU 需要 Python 3.11+，存储后端有 inmemory、sqlite（本地默认，暴力余弦检索，单写者）和 postgres（pgvector）。embedding 只列出 openai、jina、voyage、doubao、openrouter 等云端提供方。自托管说明写有 “Embedding key required” — [GitHub NevaMind-AI/memU](https://github.com/NevaMind-AI/memU)

### Inferences
- 对 Bob Work 的约束（Node/TS、Cordis 插件、本地存储、网关无 embedding 模型）来说，MemOS 本地插件是唯一现成可嵌入的候选。它是 DSH Cordis bundle，使用 SQLite 加 FTS5 加 transformers.js 本地 embedding，复用宿主 LLM 凭证，无 sidecar。Letta Code 本身是一个完整的 agent harness，与 DSH 同层竞争，只能抄设计，无法作为“记忆库”嵌入。
- MemoryOS 和 A-MEM 的本地 embedding 依赖 Python 生态（sentence-transformers 或 ChromaDB），嵌入 Electron 需要额外打包 Python 运行时，代价高。在 TS 中可以用 transformers.js 加 SQLite 复刻其算法。
- `all-MiniLM-L6-v2` 主要面向英文。Bob Work 的中文对话若用它做语义召回，效果可能不足，需要评估多语种小模型，或以 FTS 为主。这是推断，未找到针对该插件中文效果的公开评测。SQLite FTS5 默认的 unicode61 分词器不切分中文词，中文全文检索通常需要 trigram 分词器或预分词（同为推断，需自行验证）。

### Gaps
- MemOS 本地插件每轮 capture、summary 和 relation 的具体 LLM 调用次数与 token 量，公开文档未给出。
- MIRIX 文档写 SQLite 可选，但 README 的部署说明只覆盖 PostgreSQL，SQLite 路径的完整度未能确认。MIRIX 是否支持任意 OpenAI 兼容 base_url，只在 legacy 文档的 custom-models 页面有链接，内容未抓到。

## 3. 是否有 TypeScript/Node SDK？是只能作为服务端的客户端，还是记忆逻辑能在进程内运行？

### Takeaway
在 Node 进程内运行记忆逻辑的只有 MemOS 本地插件（核心代码就是 TS），以及 Letta Code 的本地运行时（但整个 agent 都是 Letta 的）。Letta 的 TS SDK、MemOS 云端和服务端的客户端都只是 API 客户端。MIRIX、A-MEM、MemoryOS、EverOS 和 memU 没有 TS 版本的记忆逻辑（memU 的 npm 包只是 Python 引擎的启动器）。

### Cited Findings
- `@letta-ai/letta-client@1.12.1`（2026-06-02）是 “The official TypeScript library for the Letta API”，零依赖，属于纯 HTTP 客户端 — [npm registry: @letta-ai/letta-client](https://registry.npmjs.org/@letta-ai/letta-client)
- `@letta-ai/letta-agent-sdk@0.8.90`（2026-11-13）提供 `LettaAgentClient`。`backend: "local"` 时 “The SDK starts App Server automatically as a subprocess on the current machine”，`backend: "remote"` 时连接已运行的 App Server — [Letta docs: local mode](https://docs.letta.com/letta-agent/local-mode)；[npm registry](https://registry.npmjs.org/@letta-ai/letta-agent-sdk)
- Letta Code CLI 的本地运行时 “runs agents in-process” — [Letta docs: local mode](https://docs.letta.com/letta-agent/local-mode)
- MemOS 本地插件目录结构：`core/`（与宿主无关的算法：memory、reward、retrieval、skill、hub）、`agent-contract/`（稳定类型和 JSON-RPC 协议）、`server/`（Viewer 用的 HTTP+SSE）、`bridge.cts`（供 Hermes 的 Python 适配器使用）、`adapters/openclaw|hermes|deepseek-harness` — 读自 npm 包 README（Layout 段）
- DSH 适配器以 Cordis 配置行接入，配置项有 `profileId`、`home`、`recallEnabled`、`captureEnabled`、`toolsEnabled`、`hostLlmEnabled`、`viewerEnabled`、`viewerPort: 18801`、`recallTimeoutMs: 3000`、`contextMaxChars: 6000`、`toolResultMaxChars: 1200`、`failOnStartupError: false` — 读自 npm 包 `adapters/deepseek-harness/cordis.patch.yml`
- MemOS 官方于 2026-08-17 宣布通过本地和云端两种插件为 DeepSeek Harness 提供持久记忆。云插件为 “fail-open”，云端故障不中断 DSH 任务 — [GitHub MemTensor/MemOS](https://github.com/MemTensor/MemOS)
- MIRIX 只有 Python 客户端 `pip install mirix-client`（npm 上无 `mirix-client`） — [MIRIX README](https://github.com/Mirix-AI/MIRIX)；[npm registry 查询结果为 Not found](https://registry.npmjs.org/mirix-client)
- memU 提供 `npx memu-cli` 启动器，包装的是 Python 引擎 — [GitHub NevaMind-AI/memU](https://github.com/NevaMind-AI/memU)
- EverOS 只有 Python 库加 REST（`/api/v2`）加 EverOS-MCP，官方集成列表中包含 DeepSeek Harness — [GitHub EverMind-AI/EverOS](https://github.com/EverMind-AI/EverOS)

### Inferences
- 如果要“嵌入现成实现”，MemOS 本地插件是唯一一个技术栈（TS、Cordis、better-sqlite3）与 Bob Work 一致、而且已针对 DSH 处理过 pre-step 时序、超时和取消的选项。如果只想要轻量设计，可以把它的 `core/retrieval`（多通道加 RRF/MMR）和 `core/embedding`（transformers.js 本地模型加离线缓存）当参考实现阅读。
- Bob Work 仓库内 `harness/package.json` 版本为 `0.2.3-alpha.3`，而 MemOS DSH 适配器 README 写的 “initial compatibility target for this adapter is DSH `0.1.0-rc.5`”。版本跨度较大，嵌入前必须实测 Cordis 钩子（`agent/pre-step` 等）的兼容性（本地文件对比得出的推断）。

### Gaps
- 未确认 MemOS 本地插件的 `core/` 能否脱离 adapter 作为普通库 import（README 只说明了 adapter 用法）。

## 4. 怎样把记忆隔离到单个项目（agent、身份、项目、命名空间）？

### Takeaway
没有一个项目原生支持“按工作区或项目隔离”。都要映射到自身的命名空间：Letta 是 agent-id（每个 agent 一个 MemFS 仓库），MemOS 本地插件是 `profileId` 或 `home`，MIRIX 是 `user_id`，MemoryOS 是 `user_id`/`assistant_id` 加存储目录，MemOS 服务端是 cube。Bob Work 要做到“每个项目一份”，需要自己把 workspace 路径映射为这些 ID，并注意跨 agent 搜索类功能会穿透隔离。

### Cited Findings
- Letta Code：每个 agent 一个 MemFS 仓库（`memfs/<agent-id>/memory`）。项目技能放在 `.agents/skills` — [Letta docs: local mode](https://docs.letta.com/letta-agent/local-mode)；[GitHub letta-code](https://github.com/letta-ai/letta-code)
- Letta Code 的 `/search` 可以 “Search across all messages and agents”，agent 也能搜索其他 agent 的对话 — [GitHub letta-ai/letta-code](https://github.com/letta-ai/letta-code)
- Letta 的 Shared memory 是组织级 git 仓库，多个云端 agent 可挂载，必须使用云托管 agent。V1 的 block 可以被多个 agent 共享挂载 — [Letta docs: shared memory](https://docs.letta.com/concepts/shared-memory)（经搜索摘要）；[Letta V1 docs: Memory blocks](https://docs.letta.com/v1-sdk/memory/memory-blocks/index.md)
- MemOS 本地插件（DSH）：`profileId`（默认 `default`）是 “Stable memory namespace for recall, capture, tools and Viewer; independent of session `agentPreset`”。“The default runtime home is shared across DSH profiles”，“Profiles using the same home and memory profile ID intentionally share memories. Set a unique `profileId` per profile (or a separate `home`)” — 读自 npm 包 `adapters/deepseek-harness/README.md`
- MemOS 本地插件采集的行包含会话的工作区路径（`cwd`），但这只是记录字段，不作为隔离边界。默认数据目录为 `$DSH_HOME/memos-plugin/`（默认 `~/.dsh/memos-plugin/`） — 读自 npm 包 README 与 DSH 适配器 README
- MemOS 本地插件的每个宿主 agent 有独立的运行目录、数据库和 Viewer。团队共享默认关闭（“Isolated by default”），开启后可在局域网或 VPN 上共享固化的 Skill 和可选的 trace 片段 — [MemOS docs: local plugin](https://memos-docs.openmem.net/openclaw/local_plugin)
- MemOS 服务端：所有 API 以 `user_id` 为作用域，cube 层面用 `cube_id`、`owner_id`、`writable_cube_ids`、`readable_cube_ids` 控制读写 — [GitHub MemTensor/MemOS](https://github.com/MemTensor/MemOS)
- MIRIX：数据按 `user_id` 划分，procedural skill 带有由所属 client 派生的 `scope` 标签 — [MIRIX README](https://github.com/Mirix-AI/MIRIX)
- MemoryOS：`Memoryos` 用 user ID、assistant ID 和 `data_storage_path` 初始化，“sets up dedicated storage for each user and assistant” — [MemoryOS README](https://github.com/BAI-LAB/MemoryOS)

### Inferences
- 对 MemOS 本地插件来说，最稳妥的项目隔离方式是每个项目一个独立的 `home`（各自一个 SQLite 文件），而不只是改 `profileId`。共享 home 时 Viewer 和 Hub 仍在同一数据库上。但 Cordis 配置是按 DSH profile 静态写的，“按当前 workspace 动态切换 home 或 profileId” 很可能需要改适配器，或为每个项目起独立的 profile 或进程。这是推断，需读源码确认。
- 自研 TS 插件可以直接把存储放在 `~/.bob-work/projects/<workspace-hash>/memory/`，并让所有检索工具只打开当前项目的库，从物理上杜绝跨项目召回。这比依赖查询过滤更符合“不跨项目共享”的硬要求。

### Gaps
- 未找到 Letta Code 本地模式下“按项目目录自动选择 agent”的官方机制说明。

## 5. 许可证（SPDX，含 open-core 部分）、星数、最新 release、提交活跃度（截至 2026-12）；哪些是已停止维护的研究原型？

### Takeaway
五个核心项目都是宽松许可（Apache-2.0 或 MIT），没有 AGPL 风险。最活跃的是 Letta Code（npm 几乎每天发版）和 MemOS（11 月仍有 release，12 月 5 日仍有 push）。A-MEM 主仓库自 2025-12 起停更。MemoryOS 的 release 停在 2025-07，属于半维护的研究原型。Letta 原仓库已“退役”为指向 letta-code 的门面。

### Cited Findings
| 项目 | SPDX | 星数（2026-12-06） | 最新 release / 版本 | 最近提交 | 来源 |
|---|---|---|---|---|---|
| letta-ai/letta | Apache-2.0 | 25,667 | 0.16.8（2026-05-14） | 2026-10-18；README 声明 V1 服务器已退役 | [API](https://api.github.com/repos/letta-ai/letta)；[仓库](https://github.com/letta-ai/letta) |
| letta-ai/letta-code | Apache-2.0 | 约 4.0k | npm 0.34.93（2026-12-06） | 持续发版 | [仓库](https://github.com/letta-ai/letta-code)；[npm](https://registry.npmjs.org/@letta-ai/letta-code) |
| MemTensor/MemOS | Apache-2.0（仓库） | 12,585 | v2.0.36（2026-11-09）；memos-local-plugin v2.0.21（2026-10-29）、2.0.21-beta.1（2026-11-04） | push 2026-12-05 | [API](https://api.github.com/repos/MemTensor/MemOS) |
| @memtensor/memos-local-plugin | npm `package.json` 写 **MIT** | — | 2.0.21 | — | [npm](https://registry.npmjs.org/@memtensor/memos-local-plugin) |
| Mirix-AI/MIRIX | Apache-2.0 | 3,527 | v0.1.6（2025-12-25）；tag `naacl-2027-demo`（2026-12-05） | 2026-11-11 | [API](https://api.github.com/repos/Mirix-AI/MIRIX) |
| agiresearch/A-mem | MIT | 1,240 | 无 release | 2025-12-12 | [API](https://api.github.com/repos/agiresearch/A-mem) |
| WujiangXu/A-mem（论文复现） | MIT | 1,021 | 无 release | 2026-10-28（FlexA-Mem 公告） | [API](https://api.github.com/repos/WujiangXu/A-mem)；[仓库](https://github.com/WujiangXu/A-mem) |
| BAI-LAB/MemoryOS | Apache-2.0 | 1,634 | V1.2（2025-07-18） | 2026-07-07 | [API](https://api.github.com/repos/BAI-LAB/MemoryOS) |
| EverMind-AI/EverOS（原 EverMemOS） | Apache-2.0 | 约 14.1k | 页面未显示 release；README 提到 1.8.0 pre-release | — | [仓库](https://github.com/EverMind-AI/EverOS) |
| NevaMind-AI/memU | Apache-2.0 | 约 14.7k | 页面未显示 | 512 commits | [仓库](https://github.com/NevaMind-AI/memU) |
| 参照：mem0ai/mem0 | Apache-2.0 | 70,124 | v2.2.1 / ts-v3.3.1（2026-09-25） | 2026-11-27 | [API](https://api.github.com/repos/mem0ai/mem0) |
| 参照：getzep/graphiti | Apache-2.0 | 33,344 | v0.32.1（2026-11-24） | 2026-12-01 | [API](https://api.github.com/repos/getzep/graphiti) |

- Open-core 与云端部分如下。Letta Code 默认使用 Letta Cloud，自托管 agent 不能通过 chat.letta.com 访问，也不会自动备份。MemFS 云端仓库在 Free 计划下限 5 MiB，Pro 计划 50 MiB — [Letta docs: local mode](https://docs.letta.com/letta-agent/local-mode)；[Letta docs: Memory & dreaming](https://docs.letta.com/guides/agents/architectures/sleeptime)
- MemOS 有 Cloud API 和 Cloud Plugin（数据在 MemOS Cloud），与开源自托管版和本地插件并列 — [GitHub MemTensor/MemOS](https://github.com/MemTensor/MemOS)
- memU 有免费云端（memu.so），自托管只支持单设备 — [GitHub NevaMind-AI/memU](https://github.com/NevaMind-AI/memU)
- MIRIX 桌面应用已弃用，不再随 `main` 发布 — [MIRIX docs](https://docs.mirix.io)
- A-MEM 主仓库自述为供构建 agent 使用的系统，复现论文要用另一个仓库（WujiangXu/AgenticMemory）。复现仓库又把构建 agent 的用户指向 A-mem-sys — [GitHub agiresearch/A-mem](https://github.com/agiresearch/A-mem)；[GitHub WujiangXu/A-mem](https://github.com/WujiangXu/A-mem)
- MemoryOS 论文于 2025-08 被 EMNLP 2025 主会接收（README 标注 Oral）。README 最新动态是 2026-01-15 发布的 AI Memory 综述 — [MemoryOS README](https://github.com/BAI-LAB/MemoryOS)

### Inferences
- 维护状态排序：Letta Code ≈ MemOS > MIRIX > EverOS / memU（星数高，release 节奏未知）> MemoryOS > A-MEM（研究原型，作者精力已转向 FlexA-Mem）。
- Letta 的 API 形态两年内变了两次（MemGPT → Letta V1 server/blocks → Letta Code/MemFS），依赖其 SDK 的长期稳定性风险高，更适合抄设计。

### Gaps
- MemOS 仓库为 Apache-2.0，而本地插件 npm 包声明 MIT。未核实 `apps/memos-local-plugin` 目录下是否有独立 LICENSE 文件；嵌入前需法务确认。
- GitHub API 当天达到匿名限流，letta-code、EverOS、memU 的精确 release 日期和最近 commit 未能取到（星数取自仓库页面）。

## 6. 公开基准结果（LoCoMo、LongMemEval 等）：由谁跑的？有无争议？

### Takeaway
所有厂商自报的 LoCoMo 分数（MemOS 88.83、MIRIX 85.4、EverOS 94.61、Letta 文件系统 74.0）都由各自团队运行，设置互不可比。LoCoMo 本身也被审计出答案键错误和裁判过宽的问题。唯一找到的统一复现（arXiv 2604.01707，2026 年，开源 9B/27B 模型，全部重新实现）中，MemOS 和 Zep 居前，MemoryOS 在 LongMemEval 上最好，A-MEM 和 MemGPT/Letta 垫底。

### Cited Findings
- **Letta（厂商自测）**：一个只有 grep、search_files、open、close 工具的“文件系统 agent”，在 LoCoMo 上用 GPT-4o mini 得 74.0%，高于 Mem0 自报的 68.5%（图版本） — [Letta blog, 2025-08-12](https://www.letta.com/blog/benchmarking-ai-agent-memory)
- **Letta 与 Mem0 的争议**：Letta 表示 Mem0 未回应其如何跑出 MemGPT 基准数字的询问。Letta CTO Sarah Wooders 称不明白在不大改 MemGPT 的情况下如何回填 LoCoMo 数据 — [Letta blog](https://www.letta.com/blog/benchmarking-ai-agent-memory)；[36kr 报道](https://www.36kr.com/p/3423823155252610)
- Zep 也指出 Mem0 对 Zep 的实现有误，修正后 Zep 在 LoCoMo 得 75.14% ±0.17 — [Zep blog](https://blog.getzep.com/lies-damn-lies-statistics-is-mem0-really-sota-in-agent-memory/)（厂商撰写）
- **MemOS（厂商自测）**：LoCoMo 88.83、LongMemEval 89.20、PersonaMem v2 40.58、HaluMem 80.91、BEAM-10M 56.75 等，“Evaluated via OmniMemEval”（MemTensor 自己的评测仓库）。另称 token 节省 35.24%，云插件 token 降低 72%，在 OpenClaw 五项任务上完成率从 36.63% 提升到 50.87% — [GitHub MemTensor/MemOS](https://github.com/MemTensor/MemOS)
- **MIRIX（论文自测）**：LoCoMo 85.4%（SOTA 自称）；ScreenshotVQA 准确率比 RAG 基线高 35%，存储减少 99.9% — [arXiv 2507.07957](https://arxiv.org/abs/2507.07957)。当前 README 只用雷达图展示 LoCoMo、LongMemEval-S、MemoryAgentBench、ALFWorld 和 WebShop 的结果（基线为 A-Mem、Graphiti、MemoryBank、mem0、HyperMem），并称 agent 评测用的是 “GPT-6 Luna”（此模型名未能核实） — [MIRIX README](https://github.com/Mirix-AI/MIRIX)
- **A-MEM（论文自测）**：摘要只说在六个基础模型上优于 SOTA 基线，没有给出具体数字 — [arXiv 2502.12110](https://arxiv.org/abs/2502.12110)
- **MemoryOS（论文自测）**：在 GPT-4o-mini 上，LoCoMo 的 F1 平均提升 49.11%，BLEU-1 平均提升 46.18%（相对基线的提升幅度，不是绝对分数） — [arXiv 2506.06326](https://arxiv.org/abs/2506.06326)
- **EverOS（自测）**：LoCoMo 94.61%（gpt-4.1-mini，其中 99 题按审计修正后的答案重判），LongMemEval 94.00% — [GitHub EverMind-AI/EverOS](https://github.com/EverMind-AI/EverOS)
- **独立统一复现**（arXiv 2604.01707，2026-04，v3 为 2026-08）。在统一框架内重新实现 12 种方法，backbone 为 Qwen3.5-9B/27B，embedding 为 all-MiniLM-L6-v2，裁判为 GPT-5.4-mini。LoCoMo F1（9B/27B）：MemOS 42.21/48.88、Zep 42.89/46.62、MemoryOS 37.36/44.36、Mem0 34.55/41.68、MemGPT/Letta 30.27/39.20、A-MEM 27.62/27.63。LongMemEval F1（9B/27B）：MemoryOS 41.02/51.50、MemOS 37.29/44.96、MemGPT/Letta 30.36/34.80、A-MEM 26.81/34.85。MemoryArena（agent 任务）平均成功率普遍很低：Zep 最高为 12.45，MemGPT/Letta 8.72，MemOS 6.36。单次检索延迟：MemGPT/Letta 105.8 ms、MemOS 346.7 ms、A-MEM 617.1 ms、MemoryOS 2329.6 ms。论文还指出 MemOS 的 token 开销高，MemoryOS 的性价比较好 — [arXiv 2604.01707v3](https://arxiv.org/html/2604.01707v3)
- **基准本身的可信度**：Penfield Labs 审计 LoCoMo，称 6.4% 的答案键有误，LLM 裁判最多会接受 63% 故意答错的答案 — [Penfield Labs](https://penfieldlabs.substack.com/p/we-audited-locomo-64-of-the-answer)（第三方，方法未独立核实）

### Inferences
- 厂商自报的 85% 至 95% LoCoMo 分数与独立复现中 9B 模型约 40 F1 的结果，口径差距很大（LLM-judge 准确率与 F1 不同，模型规模也不同），不能直接横比。对 Bob Work 而言，小模型或经济模型下的表现，以及 agent 任务（MemoryArena 一类）的表现更相关，而这两项上所有系统都不理想。
- 在独立复现中，“自编辑”的 MemGPT/Letta 在 9B 小模型上明显落后，说明自编辑式记忆强依赖模型能力。这与 Letta 自己用 GPT-4o mini 得出的 74% 并不矛盾，但提示若 Bob Work 用便宜模型做记忆维护，自编辑的质量需要单独评测。

### Gaps
- 2604.01707 的逐方法 token 成本只在图中给出，正文无具体数值。该研究未评测 MIRIX、Letta Code 的 MemFS，也未评测 MemOS 本地插件（Reflect2Evolve）。
- 未找到对 MemOS 自报分数的具体复现争议，也未找到对 MemOS 本地插件的任何独立评测。

## 7. 已知问题：token 和延迟成本、复杂度、自编辑记忆的可靠性

### Takeaway
主要代价有三类。一是每轮自动召回或抽取带来的额外 LLM 调用和延迟（MemOS 插件以 3 秒硬截止加后台队列缓解）。二是多 agent 或图数据库带来的部署复杂度（MIRIX、MemOS 服务端）。三是自编辑和自演化的正确性与并发问题（Letta block “最后写入者获胜”，A-MEM 会改写旧笔记）。Letta 转向 git 化的 MemFS，本质上是为自编辑补上审计、回滚和并发能力。

### Cited Findings
- Letta：共享 block 并发写入时 “the last write wins and overwrites all earlier changes” — [Letta V1 docs: Memory blocks](https://docs.letta.com/v1-sdk/memory/memory-blocks/index.md)
- Letta 的 dreaming 复核选项 “uses more model tokens and does not ask you for approval” — [Letta docs: Memory & dreaming](https://docs.letta.com/guides/agents/architectures/sleeptime)
- Letta 本地 agent 只提交到本机仓库，需要自行备份。本地后端的对话检索只有全文匹配 — [Letta docs: MemFS](https://docs.letta.com/letta-agent/concepts/memfs)
- Letta 在 Windows 原生环境默认关闭客户端自动 dreaming，需设置 `LETTA_ENABLE_WINDOWS_AUTO_REFLECTION=1` 才开启 — [GitHub letta-ai/letta-code](https://github.com/letta-ai/letta-code)
- Letta 的 App Server “has shell and filesystem access on its host”，其 token 不应暴露给浏览器 — [Letta docs: local mode](https://docs.letta.com/letta-agent/local-mode)
- MemOS 本地插件（DSH）的召回成本控制：自动召回和 `memos_search` 共享一个绝对截止时间 `min(recallTimeoutMs, 3000)` ms。超时、模型输出格式错误或 provider 失败时，退回到对候选做机械的 `safeCutoff`，不重试。capture、relation、intent、summary 和 embedding 都在后台执行 — 读自 npm 包 README（DSH 段落）
- MemOS 本地插件的隐私与安全面：Viewer 在 `127.0.0.1:18801` 暴露可读写的记忆 API，本机任何软件都能访问，Viewer 密码保护默认关闭。采集内容包括用户原文、助手文本和推理、工具名、参数和结果，以及 `cwd`，README 提醒 “Treat the SQLite file as sensitive”。召回的记忆和辅助 LLM 提示都会发往 DSH 选定的模型提供方 — 读自 npm 包 `adapters/deepseek-harness/README.md`（Privacy and security 段）
- MemOS 本地插件的核心配置默认 `telemetry.enabled: true`（匿名使用事件，可 opt-out），包内带有 `telemetry.credentials.json`。但 “The DSH adapter does not construct a MemOS telemetry sender” — 读自 npm 包 `core/config/defaults.ts`、`templates/config.openclaw.yaml` 与 DSH 适配器 README
- MemOS 本地插件依赖原生模块（better-sqlite3、sharp），DSH 安装需要 pnpm 的 build-script 审批流程。README 写明 “A failed prebuilt probe is an installation failure”，Windows 桌面需用最终包重新验证。DSH 一键安装目前只支持 macOS/Linux — 读自 npm 包 README
- MemOS 服务端自托管需要 Neo4j 加 Qdrant — [GitHub MemTensor/MemOS](https://github.com/MemTensor/MemOS)
- MIRIX 的每次写入都要经过 Meta Agent 路由和 8 个专职 agent 协同，并需要 PostgreSQL — [MIRIX docs](https://docs.mirix.io)
- 独立复现：MemGAS 和 MemOS 的 token 开销高；带查询期 LLM 调用的方法普遍更慢；MemoryOS 检索约 2.3 s；Mem0g（图版）检索约 3.8 s；上下文越长 F1 越低，且存在近因偏差 — [arXiv 2604.01707v3](https://arxiv.org/html/2604.01707v3)
- A-MEM 的演化在每次 add 或 update 时自动运行，会修改相关旧笔记的 tags 和 context — [GitHub agiresearch/A-mem](https://github.com/agiresearch/A-mem)

### Inferences
- A-MEM 的每次写入至少需要一次 LLM 调用来生成笔记属性，再加一次或多次调用来做链接和演化判断。高频写入（例如每轮对话）成本线性增长，所以应改成批量或后台写入（推断，基于其流程描述）。
- 自编辑和自演化记忆最需要的三项保障是：版本化（Letta 的 git）、写入范围限制（Letta 的 `read_only` 和 `limit`）、可人工审阅（MemOS 的 Viewer、MIRIX 的 `dry_run`）。自研插件应把这三项作为一期必备功能。

### Gaps
- 未找到 Letta 自编辑记忆出错率（误删、幻觉写入）的量化研究。未找到 MIRIX 单次 `add` 的 token 和延迟数据。

## 8. 对 Bob Work 的结论：直接嵌入，还是只抄设计？哪些设计能在小型 TypeScript 插件里重做？

### Takeaway
能“直接嵌入”的现实选项只有 MemOS 本地插件：TypeScript Cordis bundle，已适配 DSH，SQLite 加 FTS5 加 transformers.js 本地 embedding，复用宿主 LLM。代价是体量大（L1/L2/L3、Skill 进化、Viewer、Hub），默认不按项目隔离，原生依赖多，兼容目标停留在 DSH 0.1.0-rc.5。其余项目（Letta、MIRIX、A-MEM、MemoryOS、EverOS、memU）都适合抄设计，不适合嵌入。最值得在小型 TS 插件里复刻的组合是：Letta 的 MemFS 式“Markdown 记忆文件加 git 版本加常驻或按需两级上下文加自编辑工具”，配合 dreaming 式后台整理；MemoryOS 的短、中、长期热度晋升；A-MEM 的笔记链接与演化。检索层用 SQLite FTS5 为主，本地小 embedding 为辅。

### Cited Findings（可复刻的设计点及其出处）
- **常驻记忆块加自编辑工具**：block 有 `label`、`description`（指导模型如何读写）、`value` 和 `limit`，以带 `chars_current/limit` 元数据的 XML 拼进 system prompt。工具有 `memory_replace`、`memory_insert`、`memory_rethink`，`read_only` 用于保护 — [Letta V1 docs](https://docs.letta.com/v1-sdk/memory/memory-blocks/index.md)；[Letta archival docs](https://docs.letta.com/v1-sdk/memory/archival-memory/index.md)
- **文件化记忆（MemFS）**：Markdown 加 YAML frontmatter（`name`、`description`）。根目录文件每轮注入，子目录用 `MEMORY.md` 做索引、按需加载。用普通文件工具编辑，每次修改都 git commit。后台子 agent 在 worktree 中并发写入 — [Letta docs: MemFS](https://docs.letta.com/letta-agent/concepts/memfs)
- **后台整理（dreaming / sleep-time）**：按“完成 N 步”或“上下文压缩时”触发，可选二次复核 — [Letta docs: Memory & dreaming](https://docs.letta.com/guides/agents/architectures/sleeptime)。理论依据是空闲期预计算可让 test-time compute 降低约 5 倍 — [arXiv 2504.13171](https://arxiv.org/abs/2504.13171)
- **每轮自动召回加硬超时加后台写入**：前台召回设 3 s 绝对截止，失败时退回机械截断。写入、摘要、embedding 全部后台化，不阻塞下一轮 — 读自 MemOS 本地插件 npm 包 README（DSH 段落）
- **混合检索**：vector、FTS5、关键词模式、error-signature 多通道检索，经 RRF 融合，再用 MMR 去冗余 — [MemOS docs: local plugin](https://memos-docs.openmem.net/openclaw/local_plugin)
- **本地 embedding**：`@huggingface/transformers` 加 `Xenova/all-MiniLM-L6-v2`（384 维），支持 `offline` 模式和自定义 `cacheDir`。embedding 失败进入重试队列（migration `002-embedding-retry-queue.sql`），导入后可 “Repair embeddings” 重建 — 读自 MemOS 本地插件 npm 包（README 与 `core/storage/migrations/`）
- **经验到技能的提炼**：L1 trace 到 L2 policy 到 L3 world model 到 Skill，用工具错误和修复作为强信号 — 读自 MemOS 本地插件 npm 包 README；MIRIX 的 procedural 记忆同样从工具报错和重试中提炼 — [MIRIX README](https://github.com/Mirix-AI/MIRIX)
- **整理接口带 dry-run**：去重、解决冲突和过期条目，先预览计数再应用 — [MIRIX README](https://github.com/Mirix-AI/MIRIX)
- **Zettelkasten 链接与演化**：笔记带 content、keywords、tags、context、timestamp。写入时检索 top-k 邻居，由 LLM 决定是否建立链接并更新邻居的 tags 和 context — [arXiv 2502.12110](https://arxiv.org/abs/2502.12110)；[GitHub agiresearch/A-mem](https://github.com/agiresearch/A-mem)
- **按 token 预算展开**：用链接笔记作为压缩历史，按预算把相关笔记展开为原文 — [GitHub WujiangXu/A-mem（FlexA-Mem 公告）](https://github.com/WujiangXu/A-mem)
- **热度晋升**：短期 FIFO（容量约 7）溢出后进入中期 segment，按访问频次和交互长度累积 heat，超过阈值后抽取到长期画像和知识（容量上限约 100） — [MemoryOS README](https://github.com/BAI-LAB/MemoryOS)
- **Markdown 作事实来源，SQLite 和向量库只做可重建的索引**，会话间离线反思合并 episode 簇 — [GitHub EverMind-AI/EverOS](https://github.com/EverMind-AI/EverOS)
- **记忆服务本身不调用 LLM，判断交给宿主 agent** — [GitHub NevaMind-AI/memU](https://github.com/NevaMind-AI/memU)

### Inferences
- **建议的最小 TS 插件形态**（综合以上设计，属推断）：
  1. 存储：每个项目一个目录（例如 `~/.bob-work/projects/<ws-hash>/memory/`），内含 Markdown 记忆文件（frontmatter 含 description 和 limit）和一个 SQLite（FTS5 加可选向量列）索引。目录用 git 或简单快照做版本。
  2. Core 层：少量常驻文件（项目约定、用户偏好、当前目标），带字符上限，每轮注入。模型通过 `memory_replace`、`memory_insert` 等工具自编辑。
  3. Recall 层：SQLite FTS5 检索本项目的历史会话（DSH 本地会话可直接索引）。
  4. Archival 层：按需检索的笔记，借鉴 A-MEM 的 keywords、tags 和 links，但演化只在后台批量执行。
  5. 后台整理：在上下文压缩时或每 N 轮触发一个子 agent，做去重、晋升（MemoryOS 热度思路）和过期清理，先 dry-run 再提交，所有修改留版本。
  6. 前台召回设硬超时（参照 MemOS 的 3 s），失败时降级为不注入。
- 网关没有 embedding 模型，这一点让“FTS 为主，本地小模型 embedding 为可选增强”成为自然选择。MemOS 插件已证明 transformers.js 加 MiniLM 在 DSH 进程内可行（Windows 上需子进程隔离）。中文场景需另选多语种模型或依赖 FTS（推断）。
- 如果团队愿意先嵌入 MemOS 本地插件做验证，需要解决四件事：按项目设置独立的 `home`；`viewerEnabled: false`（或开启密码）；确认 DSH 0.2.x 下的钩子兼容性；确认 MIT 与 Apache 许可的归属。长期看，它的 L1/L2/L3 加 Skill 进化体系远超“项目级长期记忆”的需求，维护和理解成本较高。

### Gaps
- 未对 MemOS 本地插件在 Bob Work 所用 DSH 版本上做实测，也未阅读其 TS 源码中 namespace resolver 的实现。按项目动态切换的可行性待验证。
- 未找到 Letta MemFS 记忆文件 frontmatter 中 `limit` 字段的官方说明（MemFS 页面只展示了 `name` 和 `description`）。
