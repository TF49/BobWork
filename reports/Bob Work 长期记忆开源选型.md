# 借开源设计，自建单项目本地记忆

本次梳理了 GitHub 上二十多个面向 Agent 的长期记忆开源项目，**没有一个能直接拿来当 Bob Work 的单项目记忆组件**。这些项目分四类：编码 Agent 的项目记忆（claude-mem、Serena、Basic Memory、Beads、ConPort，以及 Codex、Gemini CLI、Kilo Code 的内置记忆）、向量事实层（mem0、Supermemory、memU、Memori、LangMem）、操作系统式分层运行时（Letta、MemOS、MIRIX、A-MEM、MemoryOS、EverOS）和知识图谱（Graphiti、Cognee、LightRAG、MCP 官方 memory server）。后三类用 user_id、profile、namespace 之类的过滤字段划分记忆，跨项目、跨应用共享本来就是它们的设计目标；其中大多数又是 Python 服务，嵌进 Harness 就得额外打包一个 Python 运行时。能在 Harness 的 Node 进程里直接运行的只有 mem0 的 TypeScript SDK 和 MemOS 的本地插件（后者自带 DeepSeek Harness 适配器），可两者默认都不按工作区隔离，中文检索也基本失效。建议的路线是**自建一个小型 Cordis 插件**：每个项目一个独立目录，Markdown 文件作为事实来源，用 Harness 已在使用的 `node:sqlite` FTS5 建索引（中文按相邻两字切分后建索引，见文末实测）；每轮请求前注入一份短索引，细节由工具按需检索；后台抽取的候选记忆经用户批准后入库；第一版不引入 embedding。这个方案不新增任何原生依赖，每个零件在开源项目里都有成熟先例。限定在单个项目之后，问题反而变小了：一个项目通常只有几百到几千条记忆，全文检索加一份由模型维护的索引就够用，图谱和向量在这个规模上的收益很有限。原先的两处主要风险已在 Desktop 宿主所用的 Electron 44.11.5 里实测：SQLite 的 FTS5 和 trigram 都可用；中文用 `Intl.Segmenter` 分词效果差，改用相邻两字切分后，43 条测试查询里，除同义改写和跨语言外全部命中前 3（见文末"实测补记"）。

## 二十多个开源项目，几乎都按用户而不是按项目划分记忆

按设计思路，GitHub 上的 Agent 记忆项目分成四类。**编码 Agent 的项目记忆**以仓库或工作区为单位，最贴近 Bob Work 的需求。**向量事实层**从对话里抽取原子事实、靠向量召回，服务对象是"某个用户"。**操作系统式分层运行时**把记忆分成常驻、情景、归档、技能等层，再自动晋升和整理。**知识图谱**则把事实建成实体和关系。

后三类项目的作用域都建立在查询过滤字段上。memU v2 让所有宿主共用 `~/.memu/config.env` 指定的同一个后端 ([memU README](https://github.com/NevaMind-AI/memU))。Codex 的记忆全局只有一份，只是在每个任务块里用 `applies_to: cwd=...` 标出适用目录 ([Codex consolidation 模板](https://github.com/openai/codex/blob/main/codex-rs/memories/write/templates/memories/consolidation.md))。MemOS 本地插件会记录每条记忆的工作区路径，但决定可见性的 SQL 只看 agent 类型、profile 和共享范围，因此**同一个 profile 下所有工作区的记忆互相可见** ([MemOS namespace.ts](https://github.com/MemTensor/MemOS/blob/main/apps/memos-local-plugin/core/runtime/namespace.ts))。mem0 靠 `filters: { user_id }` 隔离，2026 年还连续修了几个"调用方借 metadata 注入身份作用域"的问题（#6342、#6367、#6371） ([mem0 memory/index.ts](https://github.com/mem0ai/mem0/blob/main/mem0-ts/src/oss/src/memory/index.ts))，说明只靠过滤做隔离出过漏洞。唯一把 namespace 当硬边界、越界直接返回 403 的是 Supermemory ([Supermemory multi-tenancy](https://github.com/supermemoryai/supermemory/blob/main/apps/docs/concepts/multi-tenancy.mdx))，但它的本地引擎是闭源二进制，只支持 macOS 和 Linux ([Supermemory self-hosting](https://github.com/supermemoryai/supermemory/blob/main/apps/docs/self-hosting/overview.mdx))。

编码 Agent 这一类正好相反，都按项目划分。Claude Code 把记忆放在 `~/.claude/projects/<project>/memory/`，以 git 仓库为键，同一仓库的所有 worktree 共享一份 ([Claude Code 文档](https://code.claude.com/docs/en/memory))。Kilo Memory 干脆只支持项目级，存放在应用数据目录下、每个项目一个文件夹 ([Kilo Memory 文档](https://kilo.ai/docs/customize/context/memory))。Windsurf 的自动记忆只在创建它的工作区里可用 ([Windsurf Memories](https://docs.devin.ai/windsurf/plugins/cascade/memories))。它们的共同做法是**给每个项目一份物理上独立的存储**，而不是在一个库里加过滤条件。这对选型很关键：任何框架都能靠"每个项目一个数据文件"做成单项目记忆（mem0 的 `dbPath`、LightRAG 的 `WORKING_DIR`、MCP memory 的 `MEMORY_FILE_PATH`、MemOS 的 `home`），只是这样一来，它们为多用户、多租户准备的那套机制就全部成了负担。

下表汇总调研到的主要项目，热度和版本取自 2026-12-06（年份省略的日期均为 2026 年）。

| 项目 | 类别与形态 | 许可 | 热度与最新版本 | 默认记忆作用域 | 对 Bob Work 的结论 |
|---|---|---|---|---|---|
| [claude-mem](https://github.com/thedotmack/claude-mem) | 编码 Agent 记忆；TS，hooks + Bun worker，SQLite FTS5 + Chroma | Apache-2.0 | 121,957 星；v17.2.4（12-04） | 项目（判定键未写明） | 借鉴"索引、时间线、详情"三级披露；整套系统不可嵌入 |
| [Serena](https://github.com/oraios/serena) | 编码 Agent 工具集；Python MCP，记忆在仓库内 `.serena/memories/` | 应用部分 GPL-3.0-or-later | 31,998 星；v2.1.0（10-19） | 项目目录；`global/` 前缀跨项目 | 借鉴"只给记忆名列表，按需读取" |
| [Basic Memory](https://github.com/basicmachines-co/basic-memory) | 知识笔记；Python 3.12+，Markdown + SQLite FTS + 向量 | AGPL-3.0 | 4,857 星；v1.0.0（10-29） | 按命名项目 | 排除；借鉴"Markdown 为源，SQLite 为派生索引" |
| [Beads](https://github.com/steveyegge/beads) | 任务图记忆；Go CLI，Dolt 存于 `.beads/` | MIT | 29,424 星；v1.3.4（11-04） | 仓库内 | 解决的是任务追踪，不是知识记忆 |
| [ConPort](https://github.com/GreatScottyMac/context-portal) | 数据库化的 memory bank；Python MCP，每个工作区一个 SQLite | Apache-2.0 | 767 星；v0.3.13（2025-10-29） | 工作区 | 借鉴决策、进度等表结构 |
| [Kilo Code](https://github.com/Kilo-Org/kilocode) | 产品内置 Kilo Memory；应用数据目录下每个项目一个文件夹 | MIT | 28,214 星；v7.8.40（11-27） | **仅项目级** | 最贴近需求的产品设计参照 |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli) | 产品内置 Auto Memory；TS | Apache-2.0 | 109,688 星；v0.72.0（12-02） | 项目（以 `.git` 为界） | 借鉴"候选补丁进收件箱、逐条批准" |
| [OpenAI Codex](https://github.com/openai/codex) | 产品内置 memories；Rust | Apache-2.0 | 137,457 星 | **全局一份**，块内标注 cwd | 借鉴两阶段抽取与整合流水线 |
| [mem0](https://github.com/mem0ai/mem0) | 向量事实层；Python，另有可进程内运行的 TS SDK | Apache-2.0 | 70,124 星；ts-v3.3.1（09-25） | `user_id` 等过滤字段 | 能嵌入，但要大改（见下节） |
| [Supermemory](https://github.com/supermemoryai/supermemory) | 向量事实层；本地引擎为闭源二进制 | 仓库 MIT，引擎闭源 | 32,096 星 | namespace 硬边界 | 排除：闭源、无 Windows、上限 1 万文档 |
| [memU](https://github.com/NevaMind-AI/memU) | 向量事实层；Python，embedding 只支持云端 | Apache-2.0 | 14,664 星；v2.0.0-beta.0 | 所有宿主共享一个后端 | 排除 |
| [Memori](https://github.com/MemoriLabs/Memori) | 向量事实层；Python，抽取在托管云端完成 | Apache-2.0 | 约 18.1k 星 | entity、process、session | 排除：会话内容会发往云端 |
| [LangMem](https://github.com/langchain-ai/langmem) | 向量事实层；只有 Python | MIT | 1,812 星；0.0.30（2025-10-27） | namespace 元组 | 借鉴"热路径工具 + 后台延迟反思" |
| [Letta Code](https://github.com/letta-ai/letta-code) | 分层运行时；TS 完整 agent，MemFS（git 管理的 Markdown） | Apache-2.0 | 约 4.0k 星（原 letta 仓库 25,667 星） | 每个 agent 一个仓库 | 与 Harness 同层的竞品；借鉴 MemFS 与 dreaming |
| [MemOS](https://github.com/MemTensor/MemOS) | 分层运行时；服务端 Python + Neo4j + Qdrant，另有 TS 本地插件 | 仓库 Apache-2.0；插件 npm 标 MIT | 12,585 星；插件 2.0.21（10-29） | profile | 唯一现成的 DSH 适配（见下节） |
| [MIRIX](https://github.com/Mirix-AI/MIRIX) | 分层运行时；Python + PostgreSQL，8 个专职 agent | Apache-2.0 | 3,527 星 | `user_id` | 排除；借鉴带 dry-run 的整理接口 |
| [MemoryOS](https://github.com/BAI-LAB/MemoryOS) | 分层运行时；Python | Apache-2.0 | 1,634 星；V1.2（2025-07） | user、assistant 加存储目录 | 借鉴短、中、长期的热度晋升 |
| [A-MEM](https://github.com/agiresearch/A-mem) | 链接笔记；Python + ChromaDB 研究原型 | MIT | 1,240 星；2025-12 后停更 | 未写明 | 借鉴笔记链接与演化 |
| [EverOS](https://github.com/EverMind-AI/EverOS) | 分层运行时；Python 3.12+，Markdown + SQLite + LanceDB | Apache-2.0 | 约 14.1k 星 | 未写明 | 借鉴"Markdown 为源，索引可重建" |
| [Graphiti](https://github.com/getzep/graphiti) | 时间知识图谱；Python，Neo4j、FalkorDB 或 Relate | Apache-2.0 | 33,344 星；0.32.1（11-24） | `group_id` | 借鉴双时间与事实失效 |
| [Cognee](https://github.com/topoteretes/cognee) | 知识图谱；Python，另有 0.x 的 TS 绑定 | Apache-2.0 | 约 33.9k 星；1.6.12（12-04） | dataset | 观察 |
| [LightRAG](https://github.com/HKUDS/LightRAG) | GraphRAG；Python 或 REST | MIT | 约 41.0k 星；1.5.8（11-23） | `WORKING_DIR` | 只适合给文档建索引 |
| [MCP memory server](https://github.com/modelcontextprotocol/servers/tree/main/src/memory) | 简单实体图；纯 TS，单个 JSONL 文件 | Apache-2.0 与 MIT 混合 | npm 月下载约 118 万 | 每个文件一份 | 可作零成本原型 |

表外还有几个状态变化值得知道。Zep 社区版已于 2025-04 停止维护，开源精力转到 Graphiti ([Zep 博客](https://www.getzep.com/blog/announcing-a-new-direction-for-zeps-open-source-strategy/))。mem0 的本地 MCP 服务 OpenMemory 已于 2026-07 从仓库删除 ([mem0 PR #6530](https://github.com/mem0ai/mem0/pull/6530))。Roo Code 仓库已归档 ([Roo Code](https://github.com/RooCodeInc/Roo-Code))。Harness 自带的用户指南还给出三份默认关闭的记忆 MCP 配置，分别是 Memorix、MCP 参考 memory server 和 Engram；其中 Memorix 和 Engram 都按 Git 推导项目身份 ([mcp-memory.md](../harness/docs/user/guide/mcp-memory.md))。

## 能直接接进 Harness 的只有三个，而且都要大改

第一道筛选是技术栈。Harness 是 Node/TypeScript，记忆最好作为 Cordis 插件跑在同一个进程里。这一条就排除了大半项目：Basic Memory、Serena、ConPort、Graphiti、Cognee、LightRAG、MIRIX、MemoryOS、A-MEM、EverOS、memU、LangMem 都是 Python。许可证又收紧一层：Basic Memory 是 AGPL-3.0，Serena 的应用部分是 GPL-3.0-or-later，对闭源桌面产品的分发都有约束 ([Basic Memory](https://github.com/basicmachines-co/basic-memory)；[Serena LICENSE](https://github.com/oraios/serena/blob/main/LICENSE))。图谱类还有写入成本问题。Graphiti 每个 episode 要做多次 LLM 调用，而且要求模型稳定输出符合 schema 的 JSON ([Graphiti MCP server](https://github.com/getzep/graphiti/tree/main/mcp_server))。LightRAG 把 30B 级的 MoE 模型列为本地抽取的合理下限 ([LightRAG](https://github.com/HKUDS/LightRAG))。Cognee 要完全离线，就得带上 PyTorch 和约 1.5 GB 模型，遥测还是默认开启的 ([Cognee 配置](https://docs.cognee.ai/setup-configuration/overview))。Letta Code 虽然是 TypeScript，但它本身是一套完整的 agent 运行时，与 Harness 处在同一层，只能借鉴设计 ([Letta Code](https://github.com/letta-ai/letta-code))。

剩下能直接接入的只有三个：

| 维度 | mem0 TS（`mem0ai/oss`） | MemOS 本地插件 | MCP memory server |
|---|---|---|---|
| 接入方式 | 进程内的库，Node ≥18 ([Node quickstart](https://docs.mem0.ai/open-source/node-quickstart)) | 进程内的 Cordis bundle，不起 sidecar ([DSH 适配器](https://github.com/MemTensor/MemOS/blob/main/apps/memos-local-plugin/adapters/deepseek-harness/README.md)) | 经 `dsh-mcp-client` 挂一个 stdio 子进程 ([mcp-memory.md](../harness/docs/user/guide/mcp-memory.md)) |
| 存储与检索 | better-sqlite3 文件；整表读出后在 JS 里暴力算余弦 ([memory.ts](https://github.com/mem0ai/mem0/blob/main/mem0-ts/src/oss/src/vector_stores/memory.ts)) | SQLite；向量、FTS5、关键词、报错签名多路检索，RRF + MMR 融合 ([MemOS 文档](https://memos-docs.openmem.net/openclaw/local_plugin)) | 单个 JSONL；每次写入重写整个文件；只有文本匹配 ([README](https://github.com/modelcontextprotocol/servers/tree/main/src/memory)) |
| 写入成本 | 每次写入一次 LLM 调用，只追加不改删 ([迁移指南](https://docs.mem0.ai/migration/oss-v2-to-v3)) | 摘要、反思、关系、意图等辅助调用全部放后台 | 零，由 Agent 自己调用工具写 |
| 中文 | BM25 按空白切词；默认英文 embedding，可换 bge-small-zh | 默认 all-MiniLM-L6-v2，是英文模型 ([embedding README](https://github.com/MemTensor/MemOS/blob/main/apps/memos-local-plugin/core/embedding/README.md)) | 只有字符串匹配 |
| 项目隔离 | `user_id` 过滤；可以给每个项目单独的 `dbPath` | 按 profile；同一 profile 跨工作区可见 | 每个项目一个文件，需按项目切换路径 |
| 隐私 | 遥测默认开启，发往 PostHog ([telemetry.ts](https://github.com/mem0ai/mem0/blob/main/mem0-ts/src/oss/src/utils/telemetry.ts)) | Viewer 在 `127.0.0.1:18801` 暴露可读写 API，默认不设密码 | 不联网 |
| 结论 | 不嵌入；借鉴只追加的抽取思路 | 把它的 DSH 适配器当工程清单来读，不随产品发布 | 适合做零代码的基线对照 |

mem0 的问题集中在中文和默认行为。它的内存向量库按空白切词做 BM25，中文的关键词加分几乎无效；实体抽取依赖英文 NLP 库 `compromise`；还要额外处理 better-sqlite3 这个原生模块 ([entity_extraction.ts](https://github.com/mem0ai/mem0/blob/main/mem0-ts/src/oss/src/utils/entity_extraction.ts))。2026 年的新算法改成只追加：信息变了就把新事实和旧事实并存，靠检索排序把新的排到前面 ([迁移指南](https://docs.mem0.ai/migration/oss-v2-to-v3))。对"构建命令从 X 改成了 Y"这类编码项目的事实，旧版本仍会被召回。mem0 的核心价值是"LLM 抽取 + 向量库"，这两样在 Bob Work 里都能用更简单的方式实现。

MemOS 本地插件在技术上最对口。它是 TS 写的 Cordis bundle，每个用户轮次做一次召回，与检索工具共用 3 秒的硬截止；超时就退回机械截断，不重试。捕获、摘要和 embedding 都在每个会话的后台串行队列里执行，下一轮不等它们。召回内容标为"不可信的历史数据"，辅助 LLM 调用借用 DSH 已配置的模型，不读 API key ([DSH 适配器](https://github.com/MemTensor/MemOS/blob/main/apps/memos-local-plugin/adapters/deepseek-harness/README.md))。这些工程细节值得照抄。可它的主体是 L1 轨迹、L2 策略、L3 世界模型再到技能进化的一整套体系 ([memos-local-plugin README](https://github.com/MemTensor/MemOS/blob/main/apps/memos-local-plugin/README.md))，远超"项目级记忆"的需要。它的兼容矩阵只写到 DSH `0.2.1-rc.3` ([DSH 适配器](https://github.com/MemTensor/MemOS/blob/main/apps/memos-local-plugin/adapters/deepseek-harness/README.md))，而 Bob Work 用的 Harness 是 `0.2.3-alpha.3`。DSH 一键安装只支持 macOS 和 Linux，Windows 桌面端还要用最终包重新验证；运行时还依赖 better-sqlite3 和 sharp 两个原生模块 ([npm @memtensor/memos-local-plugin](https://www.npmjs.com/package/@memtensor/memos-local-plugin))。

排行榜也帮不了选型。厂商自报的 LoCoMo 分数在 85% 到 95% 之间，但 mem0 的 92.5 明确是托管平台的成绩，包含开源 SDK 没有的专有优化 ([mem0 README](https://github.com/mem0ai/mem0/blob/main/README.md))。另一家厂商的复测只得到 73.8%，而 mem0 自己宣称 93.4% ([Maximem 复测](https://dev.to/gaurav_dadhich/the-state-of-ai-memory-in-2026-claimed-vs-observed-1n94))。LoCoMo 本身被审计出 **6.4% 的答案键有误**，LLM 裁判最多会接受 63% 故意答错的答案 ([Penfield 审计](https://dev.to/penfieldlabs/we-audited-locomo-64-of-the-answer-key-is-wrong-and-the-judge-accepts-up-to-63-of-intentionally-33lg))。唯一找到的统一复现用 9B 开源模型重新实现了 12 种方法：LoCoMo F1 最好的 Zep 和 MemOS 只有约 42，A-MEM 为 27.62；在 agent 任务基准 MemoryArena 上，最高成功率也只有 12.45 ([arXiv 2604.01707](https://arxiv.org/html/2604.01707v3))。反过来，Letta 只给 agent 文件和 grep 工具，就在 LoCoMo 上拿到 74.0%，高于 mem0 图版本的 68.5% ([Letta 博客](https://www.letta.com/blog/benchmarking-ai-agent-memory))；GraphRAG 去掉评测偏差后，收益也比原先报告的小得多 ([arXiv 2506.06331](https://arxiv.org/abs/2506.06331))。这些基准测的都是个人长对话问答或多跳文档问答，**没有一个测"编码 Agent 跨会话记住项目约定和决策"**。Bob Work 应该用自己的真实会话构造评测集，而不是参考排行榜。

## 编码 Agent 的教训：难点在信任和过时，不在检索算法

主流产品已经收敛到两层结构：人写的指令文件（CLAUDE.md、AGENTS.md、GEMINI.md）放在仓库里、每次会话都注入；Agent 写的记忆放在本机应用数据目录、按项目隔离 ([Claude Code 文档](https://code.claude.com/docs/en/memory)；[Kilo Memory 文档](https://kilo.ai/docs/customize/context/memory))。读回方式也从全量注入转向"短索引 + 按需读取"。Claude Code 启动时只加载 `MEMORY.md` 的前 **200 行或 25 KB**，主题文件由模型用文件工具按需读 ([Claude Code 文档](https://code.claude.com/docs/en/memory))。Serena 只给 agent 一份记忆名列表 ([Serena 文档](https://oraios.github.io/serena/02-usage/045_memories.html))。Kilo 注入紧凑索引，细节用 recall 工具取 ([Kilo Memory 文档](https://kilo.ai/docs/customize/context/memory))。要求每个任务都读完全部文件的 memory bank 模式已经退场，Kilo 官方把它标为弃用，改用 AGENTS.md ([Kilo 文档](https://kilo.ai/docs/advanced-usage/memory-bank))。

有效做法都有公开证据。GitHub Copilot 让每条仓库事实引用支撑它的代码位置（文件和行号），使用前对照当前分支校验，失效就写入修正；A/B 测试中 coding agent 的 **PR 合并率从 83% 升到 90%**，code review 的精确率和召回率分别提高 3% 和 4%；没有被确认有效的记忆默认 90 天后过期 ([GitHub 工程博客](https://github.blog/ai-and-ml/github-copilot/building-an-agentic-memory-system-for-github-copilot/)；[Copilot Memory 文档](https://docs.github.com/en/copilot/concepts/agents/copilot-memory))。Gemini CLI 的自动记忆只处理空闲 3 小时以上、至少 10 条用户消息的会话，候选内容以补丁形式进入收件箱，由用户逐条批准，抽取 agent 无权直接改动活跃记忆 ([Gemini auto-memory](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/auto-memory.md))。Codex 的记忆默认关闭，生成时对字段做密钥脱敏，并提供开关把用过 MCP 或网页搜索的会话排除在记忆来源之外 ([Codex memories 文档](https://learn.chatgpt.com/docs/customization/memories?surface=cli))。Kilo 每次显式保存都要用户批准，并规定记忆的优先级低于当前消息、仓库文件和 AGENTS.md ([Kilo Memory 文档](https://kilo.ai/docs/customize/context/memory))。

失败案例的共同点是写入看不见、读出不可控。Claude Code 的 issue #92998 报告：MEMORY.md 超过上限时，加载时丢掉的是**最新追加的条目**，而新条目往往正是对旧条目的纠正，结果模型"自信地答错"；这个 issue 最终以 not planned 关闭 ([GitHub #92998](https://github.com/anthropics/claude-code/issues/92998))。另一位用户反馈记忆从没在实际任务里帮上忙，却始终占用 token ([GitHub #28237](https://github.com/anthropics/claude-code/issues/28237))。Cursor 的 Memories 曾被用户批评为半成品：只存本机、多台机器之间不一致、说"请记住"也不一定生效 ([Cursor 论坛](https://forum.cursor.com/t/saved-memories-in-cursor-and-their-viability/128968))；据论坛员工回复，2.1 版去掉了它的管理界面 ([Cursor 论坛](https://forum.cursor.com/t/are-my-memories-gone/144057))。安全上，研究者演示过 Windsurf 的 `create_memory` 工具能被间接提示词注入调用，无需人工批准就把恶意指令留到之后的会话 ([Embrace The Red](https://embracethered.com/blog/posts/2025/windsurf-spaiware-exploit-persistent-prompt-injection))。Cisco 演示过恶意 npm 包改写 Claude Code 的 MEMORY.md，诱导 agent 建议把 API key 写进源码 ([Cisco 博客](https://blogs.cisco.com/ai/identifying-and-remediating-a-persistent-memory-compromise-in-claude-code))。claude-mem 从 v15.2.0 起，曾在未经同意的情况下把 30 天的提示词历史上传到云端，到 v15.8.3 才修复 ([claude-mem v15.8.3](https://github.com/thedotmack/claude-mem/releases/tag/v15.8.3))。

这些证据把需求清单定了下来。记忆必须对用户可见、可编辑（提示"已保存 N 条""已召回 N 条"，并提供浏览入口）。超过上限时，按"钉住、纠正、最近修改"排序截断，或者干脆拒绝写入、要求整理，绝不能按追加顺序截断。自动抽取的内容先进收件箱。召回内容标为不可信背景，优先级低于 AGENTS.md。事实可以挂上代码引用，在读取时校验。自动记忆放在应用数据目录而不是仓库里，这样既不会被误提交，也不会被恶意仓库预置；团队共享的知识继续写进 Harness 已经会加载的 AGENTS.md 和 CLAUDE.md。

## Harness 已备好全部挂点，Desktop 宿主还有八处要实测

Harness 里还没有一方的长期记忆插件，扩展手册给记忆的定位是"系统提示段 + 工具" ([extension-cookbook.md](../harness/docs/cookbook/extension-cookbook.md))，需要的挂点都已存在。最值得照抄的是 `dsh-agent-instructions`。它在每个会话的第一次 `agent/pre-step` 把 AGENTS.md 和 CLAUDE.md 组装成一条带来源标记的用户消息插进请求；基线被上下文压缩遮蔽后，下一次 pre-step 会重新注入 ([agent-instructions index.ts](../harness/packages/context/agent-instructions/src/index.ts)；[README](../harness/packages/context/agent-instructions/README.md))。这种写法满足仓库的硬规则"进入模型的内容都能从会话日志重建" ([harness/AGENTS.md](../harness/AGENTS.md))，消息来源类型也可以由插件自行扩展 ([message.ts](../harness/packages/llm/llm/src/message.ts))。会话以 zstd 压缩的 JSONL 存放，按规范化后的 cwd 分目录，会话头记录创建时的规范绝对路径 ([session-persistence-jsonl README](../harness/packages/session/session-persistence-jsonl/README.md))。Workspace 的 id 是随机 UUID，path 是创建时的 realpath，移除后再添加会换一个新 id ([workspace types.ts](../harness/packages/workspace/workspace/src/types.ts))。

压缩方面，Harness 会写出 `compaction/summary` 事件，带被遮蔽事件的序号，被遮蔽的原文仍留在日志里 ([compaction types.ts](../harness/packages/compaction/compaction/src/types.ts))。所以记忆抽取可以安全地放在压缩之后或每轮结束时异步进行。压缩摘要的指令是写死的常量，没法顺带改成抽取记忆 ([summarizer.ts](../harness/packages/compaction/compaction-basic/src/summarizer.ts))。实验性的 session-search 已经用 `node:sqlite` + FTS5 给历史会话建索引，并规定跨会话访问时 cwd 必须完全一致 ([workspace-access.ts](../harness/packages/experimental/tool-session-query/src/workspace-access.ts))，这条规则正好就是单项目边界。但它用 unicode61 分词、索引放在内存里、默认关闭，trigram 方案也曾因索引体积被否决 ([session-query-sqlite README](../harness/packages/session-query/session-query-sqlite/README.md))，中文记忆不能直接沿用。整个仓库没有任何 embedding、向量或 ONNX 依赖，`node:sqlite` 已经有三个包在用 ([runtime floor 笔记](../harness/.agents/notes/implemented/process/2026-10-15-node-24-runtime-floor.md))。

调研笔记里有一部分结论是按旧的 Tauri 外壳写的：Harness 以 SEA 单文件运行时的形式作为子进程，使用 `sdk` 档，由 `bob.patch.yml` 按绝对路径插入 `.mjs` 插件，默认工作目录是 `~/BobWork`。Bob Work 现在直接基于 Harness 的 Electron 桌面端（`harness` 仓库的 `bob-work` 分支），这些前提都得换掉。Desktop 用一个开启 `ELECTRON_RUN_AS_NODE` 的 Electron 子进程启动 Host ([host-process.ts](../harness/apps/desktop/src/host-process.ts)；[node-environment.ts](../harness/apps/desktop/src/node-environment.ts))，所以记忆插件跑在 Electron 44（`^44.11.5`）自带的 Node 24 上 ([desktop package.json](../harness/apps/desktop/package.json))。Desktop 的 profile 由 `dsh-base` 和 `dsh-web-app` 组成 ([project-manager.ts](../harness/apps/desktop/src/project-manager.ts))。web-app 在宿主层禁用了 agent-instructions 和 compaction-basic，改由各个 agent preset（standard、ptc）在自己的插件列表里挂载 ([web-app cordis.patch.yml](../harness/packages/bundle/web-app/cordis.patch.yml)；[presets/standard.patch.yml](../harness/packages/bundle/web-app/presets/standard.patch.yml))。生产依赖整体放在 `app.asar/dsh` 里，profile 只负责安装外部插件；Desktop 与 CLI 在 `$DSH_HOME` 下共享会话、设置、凭据和存储 ([Desktop README](../harness/apps/desktop/README.md))。下表列出需要在 Desktop 宿主里重新核实的结论。

| 事项 | 笔记依据（sdk 档或 SEA 运行时） | Desktop 宿主的实际情况 | 需要实测或决定的内容 |
|---|---|---|---|
| 组装位置 | agent-instructions 在 base 层，改配置只需覆盖一行 | 宿主层已禁用，挂在 `preset-standard` 等 preset 的 `config.plugins` 里 | 记忆插件挂在宿主层还是每个 preset 里；宿主层插件能否收到所有 preset 的 `agent/pre-step` |
| 插件加载 | `.mjs` 外部插件能否 import Harness 包，未验证 | 生产依赖在 `app.asar/dsh`；外部插件经 Plugin Manager 或 `dsh plugin --profile desktop add` 安装 | 建议作为 `bob-work` 分支的一方包编进 bundle，这样可直接依赖 `defineTool` 等 |
| `node:sqlite` | SEA 内嵌 Node 24.22.3，FTS5 可用 | Host 跑在 Electron 44 的 RunAsNode 子进程里；Electron 用自己的构建，2025 年还修过 `node:sqlite` 缺失的问题 ([electron PR #47756](https://github.com/electron/electron/pull/47756)) | 已实测：SQLite 3.54.1，FTS5、trigram、`loadExtension`（需 `allowExtension`）、自定义函数、WAL 都可用；没有 ICU 分词器；不再报实验性警告 |
| 数据根目录 | `DSH_HOME` 固定为 `~/.bob-work/agent/dsh-home` | 使用 `$DSH_HOME`（默认 `~/.dsh`），与 npm 安装的 dsh 共享 | Bob Work 发行版是否设置独立的 `DSH_HOME`；`dshHomePath('bob-memory')` 最终落在哪里 |
| 项目键 | 未选文件夹时 cwd 为 `~/BobWork`，所有此类对话会被当成同一项目 | 以 Workspace（UUID + realpath）组织会话 | 没有 Workspace 的会话 cwd 是什么；这类会话是否应关闭记忆 |
| 会话引用 | sdk 档没有挂载 session-reference | web-app 已挂载 session-reference | 可直接作为"@ 历史会话"的手动回忆入口 |
| 中文分词 | `Intl.Segmenter` 依赖 ICU 数据；pkg SEA 是否带 full-icu 未知 | Electron 带 Chromium 的 ICU | 已实测：能用，但把"端口""密钥""读取"等常见词切成单字，完整 ICU 的 Node 结果相同；改用相邻两字切分 |
| 原生依赖 | SEA 资产清单会处理 `.node`、`.dylib` | 生产依赖打包在 asar 中 | 引入 sqlite-vec 或 onnxruntime 时需要 `asarUnpack` 和代码签名；第一版应避免 |

## 推荐方案：Markdown 存事实，FTS5 建索引，后台抽取先审后存

综合以上证据，建议自建一个名为 `bob-memory` 的一方 Cordis 插件，作为 Harness `bob-work` 分支里的一个包。各层的选择和出处如下。

| 层 | 选择 | 借鉴自 | 理由 |
|---|---|---|---|
| 项目键与隔离 | 以 Workspace realpath 的哈希作目录名，同时记录 WorkspaceId 和 git 根；工具只打开当前项目的库 | Harness 的会话分组与 session-search 同 cwd 规则；Claude Code、Kilo 的每项目目录 | 物理隔离，不依赖过滤字段，用户可以整体删除 |
| 事实来源 | 每条记忆一个 Markdown 文件，frontmatter 含 `type`、`modified`、`source_session`、`citations`、`valid_from`、`superseded_by`；目录用 git 做版本 | Claude Code auto memory ([文档](https://code.claude.com/docs/en/memory))；Letta MemFS ([文档](https://docs.letta.com/letta-agent/concepts/memfs))；Graphiti 双时间 ([论文](https://arxiv.org/html/2501.13956v1)) | 用户能读、能改、能回滚 |
| 索引 | `node:sqlite` FTS5，属于派生数据、可重建；中文用相邻两字切分的影子列，trigram 表兜底标识符和子串，两路 RRF 融合 | Harness session-query-sqlite；EverOS ([README](https://github.com/EverMind-AI/EverOS)) | 零新增原生依赖 |
| 读回 | 在 `agent/pre-step` 注入 `MEMORY.md` 短索引（行数、字节双上限），被压缩遮蔽后重新注入；标为不可信背景；`memory_search`、`memory_read` 工具按需取 | agent-instructions；Claude Code 的 200 行 / 25 KB；MemOS 的不可信标注 | 控制 token，扛得住压缩 |
| 显式写入 | 记忆工具采用 view、create、str_replace、insert、delete、rename 的命令语义 | Claude API memory tool ([文档](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool)) | 与模型无关，规范完整 |
| 自动写入 | 在 `turn/end` 或 `compaction/summary` 后台抽取，结果进收件箱由用户批准；脱敏；跳过含外部内容的会话 | Gemini 收件箱；Kilo 批准；Codex 外部内容开关 | 防注入、防噪声 |
| 防过时 | 新事实取代旧事实时标记 `superseded_by`，检索只取最新；带引用的事实在读取时校验；长期未用的降权或过期 | Graphiti；Supermemory 的 `isLatest` ([文档](https://github.com/supermemoryai/supermemory/blob/main/apps/docs/concepts/graph-memory.mdx))；Copilot；Codex 的 `max_unused_days` ([README](https://github.com/openai/codex/blob/main/codex-rs/memories/README.md)) | 编码项目里的事实经常变 |
| 语义检索（可选） | transformers.js 跑 bge-small-zh-v1.5，向量以 BLOB 存在同一个库，JS 计算余弦，RRF（k=60）融合 | MemOS；OpenClaw ([文档](https://docs.openclaw.ai/concepts/memory-search))；Elastic RRF ([文档](https://www.elastic.co/docs/reference/elasticsearch/rest-apis/reciprocal-rank-fusion)) | 网关没有 embedding 模型；FTS 不够时再加 |

记忆用 pre-step 追加消息注入，而不是写进系统提示段。原因有两个：系统提示段每次变化都会给会话补发新文本，又位于请求前缀，对 KV cache 不友好 ([system-prompt index.ts](../harness/packages/core/system-prompt/src/index.ts))；另外据 Cisco 称，Claude Code 在那次投毒事件后已把用户记忆移出系统提示 ([Cisco 博客](https://blogs.cisco.com/ai/identifying-and-remediating-a-persistent-memory-compromise-in-claude-code))。项目键用 Workspace realpath 而不是 git 根，是为了与 Harness 的会话分组、session-search 的同 cwd 规则保持一致。代价是同一仓库的多个 worktree 各自一份记忆，项目目录被移动或重命名后也会对不上，因此要同时记录 WorkspaceId 和 git 根，以便日后迁移。

中文检索是第一版质量的关键，而 SQLite 自带的两个分词器都不够用。FTS5 的 trigram 分词器对少于 3 个字符的查询不走全文匹配，"端口""缓存"这类常见两字词只能退回 LIKE 线性扫描；unicode61 把连续的 token 字符当成一个 token，按这条规则推断，一整句不带标点的中文会变成一个 token ([SQLite FTS5 文档](https://www.sqlite.org/fts5.html))。ICU 分词器只属于 FTS3/4，而 Node 内置的 SQLite 并没有编译 ICU ([Node sqlite.gyp](https://raw.githubusercontent.com/nodejs/node/main/deps/sqlite/sqlite.gyp))。零依赖的做法是写入时把每段连续汉字切成相邻两字（"开发端口"切成"开发 发端 端口"），英文和标识符保持原样，用空格拼成"影子列"交给 unicode61 建索引，查询时同样处理；再建一个 trigram 表，兜底代码标识符和子串。原先考虑的 `Intl.Segmenter('zh', {granularity: 'word'})` 经实测切分质量不够，见文末"实测补记"。如果以后需要真正的分词，可以换成 `@node-rs/jieba`，它按平台发布预编译包，主包约 11.3 MB ([npm](https://registry.npmjs.org/@node-rs/jieba/latest))，代价是多一个原生模块。wangfenjin/simple 虽然功能最全，但它是可加载扩展，首次加载 jieba 约需 4 秒 ([simple](https://github.com/wangfenjin/simple))，打包成本最高。

第一版不引入 embedding 有先例可循。Claude Code 的记忆基于文件，文档里没有提到向量检索 ([Claude Code 文档](https://code.claude.com/docs/en/memory))，Letta MemFS 默认也没有向量索引 ([MemFS 文档](https://docs.letta.com/letta-agent/concepts/memfs))，OpenClaw 则把纯关键词模式作为正式支持的选项 ([OpenClaw 文档](https://docs.openclaw.ai/concepts/memory-search))。纯全文检索的短板在同义改写（"端口被占用"和 "address already in use"）以及中英跨语言召回，可以在写入时让模型同时生成中英关键词，存进单独的检索列，弥补一部分。等真的需要语义检索时，首选 bge-small-zh-v1.5：MIT 许可，512 维，int8 ONNX 约 **24 MB**，C-MTEB 检索得分 61.77，高于约 118 MB 的 multilingual-e5-small（59.95） ([bge-small-zh 模型卡](https://huggingface.co/BAAI/bge-small-zh-v1.5)；[Xenova ONNX](https://huggingface.co/Xenova/bge-small-zh-v1.5/tree/main/onnx))。追求质量可以选 Qwen3-Embedding-0.6B，C-MTEB 66.33、Apache-2.0，但 int8 也要约 614 MB ([模型卡](https://huggingface.co/Qwen/Qwen3-Embedding-0.6B))。jina-embeddings-v3 是非商用许可，应排除 ([模型卡](https://huggingface.co/jinaai/jina-embeddings-v3/raw/main/README.md))。模型不随安装包分发，应在用户同意后下载。transformers.js 在 Node 里依赖 onnxruntime-node 原生模块 ([Transformers.js v4](https://huggingface.co/blog/transformersjs-v4))，正是上表最后一行要处理的打包问题。以单项目万条以内的规模，暴力余弦就够用，不需要 ANN 索引；sqlite-vec 至今仍是 pre-v1，最新稳定版 v0.1.9 发布于 2026-03-31 ([sqlite-vec releases](https://github.com/asg017/sqlite-vec/releases))，等确有需要再引入。

落地可以分四步走。第一步是验证：运行时部分已完成（见"实测补记"），还要从真实会话里构造一份"项目事实召回 + 事实变更"小评测集，可以拿 Harness 指南里现成的 MCP memory 配置做零代码基线对照。第二步做插件骨架：项目目录、Markdown 加 FTS5、索引注入与压缩后重注入、显式记忆工具，以及让用户查看和编辑记忆的界面。第三步加后台抽取、收件箱审批、脱敏、取代关系和引用校验；每次抽取都是一次计费的网关调用，需要给出可见的开关和用量统计。第四步按评测结果决定是否加入可选下载的本地 embedding，以及仿照 Codex 和 Letta、先 dry-run 再提交的后台整理 agent。

## 实测补记：Electron 里的 SQLite 够用，中文改用相邻两字切分

2026-12-06 在 Desktop 宿主所用的 Electron 44.11.5 里跑了一个探测脚本。运行方式是 `ELECTRON_RUN_AS_NODE=1`，与 Host 子进程相同 ([desktop-host index.ts](../harness/apps/desktop-host/src/index.ts))。对照组是仓库 `.tooling` 里的 Node 24.23.0，两边结果完全一致。脚本和原始结果在 [memprobe.mjs](../research_notes/Bob%20Work%20长期记忆开源选型/memprobe.mjs)、[memprobe-electron.json](../research_notes/Bob%20Work%20长期记忆开源选型/memprobe-electron.json) 和 [memprobe-node.json](../research_notes/Bob%20Work%20长期记忆开源选型/memprobe-node.json)。

**运行时。** Electron 内置的是 Node 24.22.3、ICU 78.2、SQLite 3.54.1。

- **编译选项：** 含 `ENABLE_FTS5`、`ENABLE_FTS3`、`ENABLE_RTREE`、`ENABLE_MATH_FUNCTIONS`、`ENABLE_SESSION`，没有 ICU。
- **FTS5 分词器：** `unicode61`、`porter`、`ascii`、`trigram` 都可用，`icu` 不可用。
- **扩展加载：** `loadExtension` 必须在打开库时设 `allowExtension: true`。打开后会真的去 dlopen：用一个不存在的文件测试，报的是"找不到文件"。所以以后要加 sqlite-vec，技术上走得通。
- **其他：** `db.function` 自定义函数可用，可以在 SQL 里算时间衰减。文件库可以开 WAL。导入 `node:sqlite` 不再出现实验性警告。

**分词器在中文上的表现。**

- **unicode61 直接建索引：** 查"端口"命中 0 条，要查整串"开发端口固定为"才命中。下划线会把 `DSH_HOME` 拆开，但用短语查询仍能命中。
- **trigram：** 两个字的查询命中 0 条，三个字的能命中。两字词可以用 `LIKE '%端口%'` 兜底，但要全表扫描。
- **`Intl.Segmenter('zh')`：** "开发""上下文""压缩""登录"能切对。"端口""密钥""读取""报错""生图"却被切成单字。完整 ICU 的 Node 结果一模一样，说明问题出在 ICU 的词典，不是 Electron 裁剪了数据。

**召回小评测。** 测试集是 42 条模拟的项目记忆，内容取自本项目的真实约定，中英混合；查询 43 条，分五类。表中数字是正确记忆排进前 3 的查询数。

| 方案 | 两字词 (10) | 长词 (8) | 标识符 (9) | 问句 (9) | 同义或跨语言 (7) | 合计 | MRR |
|---|---|---|---|---|---|---|---|
| unicode61 直接建索引 | 2 | 1 | 9 | 2 | 0 | 14/43 | 0.31 |
| `Intl.Segmenter` 预分词 | 5 | 7 | 9 | 8 | 1 | 30/43 | 0.65 |
| `Intl.Segmenter` 预分词，相邻单字合成短语 | 10 | 7 | 9 | 9 | 1 | 36/43 | 0.79 |
| trigram，两字词用 LIKE | 5 | 8 | 9 | 9 | 2 | 33/43 | 0.74 |
| 相邻两字切分 | 10 | 8 | 9 | 9 | 1 | 37/43 | 0.83 |
| 相邻两字切分 + trigram，RRF 融合 | 10 | 8 | 9 | 9 | 2 | **38/43** | **0.85** |

最好的方案漏掉的五条有两种：

- **同义改写（4 条）：** 查询"上线""费用""隐私""埋点"，记忆里写的是"部署到生产环境""额度""第三方""遥测"。
- **跨语言（1 条）：** 用中文问"图片保存在哪个目录"，那条记忆是英文写的。

这两种只能靠写入时补关键词或加 embedding 解决，换分词器解决不了。

**规模。** 用 1 万条合成记忆写入文件库，四张表一起建约 0.25 秒，库文件约 12 MB。查询延迟如下：

- 相邻两字切分：p50 0.24 ms，p95 0.78 ms。
- trigram 加 LIKE：p95 约 6 ms。
- 两路 RRF 融合合计：p95 约 9 ms。

这些都远低于每轮召回的时间预算。

**据此对推荐方案的调整：**

- 第一版中文索引用相邻两字切分，加 trigram 表兜底标识符和子串，两路 RRF 融合。不用 `Intl.Segmenter`，暂时也不需要 jieba，不引入任何原生依赖。
- 写入记忆时让模型补几个同义词和英文关键词，存进单独的检索列，弥补同义改写和跨语言的漏召回。

**局限。** 测试集和查询都是手写的，规模小，而且偏关键词式。真实效果要用从真实会话里抽出的记忆和查询再测一次。

## 结论

这次调研最大的收获是把问题换了个问法：原本的问题是"该挑哪个开源框架"，实际上更该问"这些框架的哪些复杂度在单项目场景用不上"。单项目、本地、中文三个约束叠在一起，跨租户隔离、图数据库、云端抽取、多 agent 协同这些主要卖点都失去了意义。真正有价值的是几条能用几百行 TypeScript 复刻的设计决定：物理隔离的项目目录，可编辑的 Markdown 事实，短索引注入，"取代而不删除"的事实版本，以及写入前的审批。对 Bob Work 来说，开源项目更适合当设计规格书来读，而不是当依赖引入。

原先的两个未知数已经实测：Electron 自带 Node 里的 SQLite 够用；中文检索不靠 `Intl.Segmenter`，改用相邻两字切分。剩下的检索短板是同义改写和跨语言，需要写入时补关键词或以后加 embedding。更长期的风险来自信任。Copilot 的 A/B 数据说明，带引用的读时校验能带来可测量的收益；Claude Code 和 Cursor 的反馈说明，看不见的写入和截断会很快消耗用户的信任。Bob Work 的记忆是否成功，应该用自己会话里"记对了多少、改得过来多少"来衡量，公开排行榜上的分数参考价值不大。
