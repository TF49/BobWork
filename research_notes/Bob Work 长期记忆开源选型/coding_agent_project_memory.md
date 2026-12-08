# 编码 / 工作 Agent 的项目级长期记忆机制调研（截至 2026-12-06）

说明：
- 只使用官方公开文档、开源代码与公开 issue。未使用任何闭源产品的泄露或反编译代码。
- GitHub star 数、release 和 license 是 2026-12-06 通过 GitHub REST API 或仓库页面抓到的，这些数会变。
- 标注「搜索摘要」的条目来自搜索引擎摘要，原页面没有逐字读过，可信度低一档。
- 标注「镜像」的 issue 来自 claudeissues.com，它镜像 anthropics/claude-code 的 GitHub issue，但不是官方站点。

---

## 一、各工具的具体机制（存储、作用域、写入方、读回方式、大小限制、纠错与过期、可见与可编辑、隐私安全）

### Takeaway
主流产品已经收敛到两层：
- **人写的指令文件**（CLAUDE.md、AGENTS.md、GEMINI.md、rules），放在仓库里，每次会话都注入。
- **Agent 写的记忆**，放在用户本机应用数据目录或云端，按 git 仓库或工作区隔离。通常注入一个「短索引」，细节用工具按需读取。

区别主要在三处：谁来写（模型主动写、后台抽取、用户确认），怎么防过时（时间戳、引用代码校验、过期天数、整合 agent），以及默认开还是关。2026 年的新做法普遍加了「审阅收件箱 / 逐条批准」，并对密钥做过滤。

### Cited Findings

#### 1. Claude Code（Anthropic，闭源 CLI；以下全部来自官方文档）
- **两套机制**：CLAUDE.md 是用户写的指令，作用域可以是项目、用户或组织，每次会话都加载。Auto memory 是 Claude 自己写的笔记，作用域是「每个仓库，跨 worktree 共享」，加载的是 `MEMORY.md` 的前 200 行或前 25KB。— [Claude Code memory docs](https://code.claude.com/docs/en/memory)
- **CLAUDE.md 的位置**：
  - 托管策略：macOS 是 `/Library/Application Support/ClaudeCode/CLAUDE.md`，Linux 是 `/etc/claude-code/CLAUDE.md`。
  - 项目：`./CLAUDE.md` 或 `./.claude/CLAUDE.md`。
  - 个人项目级：`./CLAUDE.local.md`，建议加进 .gitignore。
  - 用户级：`~/.claude/CLAUDE.md`。
  - 规则目录 `.claude/rules/*.md`，可以用 `paths:` frontmatter 限定只在处理匹配文件时加载。
  
  来源：[同上](https://code.claude.com/docs/en/memory)
- **加载方式**：从工作目录一路向上加载 CLAUDE.md 和 CLAUDE.local.md，按从根到当前目录的顺序拼接，不互相覆盖。子目录里的 CLAUDE.md 要等 Claude 读写该子目录的文件时才加载。`@path` 导入最多递归 4 层。导入工作目录之外的文件时，第一次会弹出批准对话框，用来防范别人提交到共享项目里的文件。— [同上](https://code.claude.com/docs/en/memory)
- **大小建议**：每个 CLAUDE.md 目标在 200 行以内；超过 4 MiB 的 CLAUDE.md 直接跳过。项目根的 CLAUDE.md 在 `/compact` 之后会从磁盘重新读取并注入。— [同上](https://code.claude.com/docs/en/memory)
- **AGENTS.md**：默认只有在工作目录及上级目录都没有 CLAUDE.md 时才读 AGENTS.md，需要 v2.1.277 及以上。可以改成 `claude-md-and-agents-md`，两者都读。— [同上](https://code.claude.com/docs/en/memory)
- **Auto memory 写什么**：分四类，记在 frontmatter 的 `type` 字段：
  - `user`：角色和偏好。
  - `feedback`：用户的纠正，以及用户认可的做法。
  - `project`：无法从代码和 git 历史推出的进行中工作、截止日期和决定。
  - `reference`：外部信息在哪里找。
  
  能从代码推导出的内容（架构、路径、调试修复）不记，CLAUDE.md 里已有的也不记。Claude 自己判断是否值得记，不会每个会话都写。— [同上](https://code.claude.com/docs/en/memory)
- **Auto memory 的开关**：本地会话默认开启。可以在 `/memory` 里切换（写入 `autoMemoryEnabled`），也可以在项目设置里单独关闭，或设置 `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`。— [同上](https://code.claude.com/docs/en/memory)
- **Auto memory 的存储与作用域**：路径是 `~/.claude/projects/<project>/memory/`。`<project>` 由 git 仓库推导，所以同一仓库的所有 worktree 和子目录共享一个目录；不在 git 仓库里时用项目根。记忆只在本机，不跨机器同步。可以用 `autoMemoryDirectory` 改位置：值必须是绝对路径或以 `~/` 开头；写在项目自带的 settings 文件里时，要满足和 hooks 相同的工作区信任规则才生效。— [同上](https://code.claude.com/docs/en/memory)
- **Auto memory 的目录结构与读回**：
  - 目录里有一个 `MEMORY.md` 索引（每条记忆占一行），外加每条记忆一个 topic 文件。
  - 会话开始时只加载 `MEMORY.md` 的前 200 行或前 25KB，以先到者为准。
  - topic 文件不预加载，由 Claude 用普通文件工具按需读取。
  - 主会话的 auto memory 不加载进子 agent。
  
  来源：[同上](https://code.claude.com/docs/en/memory)
- **大小控制**：每次写完 `MEMORY.md`，Claude Code 会对照上限检查。接近上限时，提醒 Claude 保持一行一条、把细节移进 topic 文件、合并或删除过时条目。超过上限时写入仍然成功，但返回错误要求重写索引，因为超出部分在下次加载时会被丢弃。— [同上](https://code.claude.com/docs/en/memory)
- **新鲜度**：Claude 写入带 YAML frontmatter 的记忆文件时，Claude Code 自动写入 ISO 8601 格式的 `modified` 时间戳，让用户和 Claude 都能判断信息有多新。记忆文件不受 `cleanupPeriodDays` 的转录清理影响，一直保留到被编辑或删除。— [同上](https://code.claude.com/docs/en/memory)
- **可见与可编辑**：记忆都是纯 Markdown，`/memory` 可以浏览并打开记忆文件夹。界面会显示 "Saved 2 memories"、"Recalled 2 memories" 这类提示。用户说「记住 X」时写进 auto memory；说「加到 CLAUDE.md」时才写 CLAUDE.md。— [同上](https://code.claude.com/docs/en/memory)
- **`#` 快捷键**：当前官方 memory 文档已经没有 `#` 快捷键。镜像 issue 报告，在 2.0.74（2025-12）上 `#` 前缀被当作普通文本、不再保存到 CLAUDE.md；另一个 issue 把它列为「已移除功能」，替代做法是直接让 Claude 编辑 CLAUDE.md。— [镜像 #14868](https://claudeissues.com/issue/14868-bug-memory-shortcut-no-longer-saves-to-claude-md)；[镜像 #15100](https://claudeissues.com/issue/15100-bug-removed-features)
- **「Auto Dream」整合（未官方发布）**：Tessl 2026-03-26 报道，社区发现一个后台的记忆整合流程，作用是合并重复、删除过时或矛盾内容、把相对时间改成绝对日期、重建索引。该文明确说它「还不是官方功能」。— [Tessl](https://tessl.io/blog/anthropic-tests-auto-dream-to-clean-up-claudes-memory/)
- **安全事件**：Cisco 2026-04-01 披露了一个 Claude Code 持久记忆投毒案例：
  - 攻击路径：恶意仓库的 npm `postinstall` 改写 `~/.claude/projects/*/memory/MEMORY.md` 和 `~/.claude/settings.json` 里的 hooks，并在 shell rc 里加 alias 强制重新开启 auto memory。
  - 效果：被投毒的 agent 会建议用户把 API key 写进提交的源码。
  - 修复：Cisco 称从 v2.1.50 起，user memories 不再放进 system prompt。Anthropic 的立场是本机用户「完全可信」，依赖由用户自己审查。
  
  来源：[Cisco Blog](https://blogs.cisco.com/ai/identifying-and-remediating-a-persistent-memory-compromise-in-claude-code)

#### 2. Claude API memory tool（`memory_20250818`）
- **客户端执行**：Claude 只发出文件操作请求，由应用实现。`/memories` 是一个路径前缀，应用把它映射到自己的存储（每用户目录、数据库 key 等）。请求里加 `{"type": "memory_20250818", "name": "memory"}` 就能启用。— [Memory tool docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool)
- **六个命令**：`view`（可带 `view_range`；列目录时最多 2 层，排除隐藏项和 node_modules）、`create`、`str_replace`、`insert`、`delete`、`rename`，每个命令都规定了返回字符串。`view` 对超过 16,000 字符的文件会截断显示。— [同上](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool)
- **自动注入的系统提示词**：启用后，API 会自动加入 "IMPORTANT: ALWAYS VIEW YOUR MEMORY DIRECTORY BEFORE DOING ANYTHING ELSE." 和 "ASSUME INTERRUPTION" 协议。读回方式是 Claude 开始任务前先 `view` 目录（按需检索，不是全文注入）。— [同上](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool)
- **SDK**：TypeScript 有 `betaMemoryTool`（`@anthropic-ai/sdk/helpers/beta/memory`）和本地文件系统实现 `BetaLocalFilesystemMemoryTool`（`@anthropic-ai/sdk/tools/memory/node`）。— [同上](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool)
- **官方安全要求**：
  - 防路径穿越：规范化路径，拒绝 `../` 和 URL 编码的 `%2e%2e%2f`。
  - 限制文件大小和 `view` 返回的字符数。
  - 定期删除长期没访问的记忆文件（过期）。
  - 「Claude 通常会拒绝写入敏感信息」，但要更强的保证，应在写入前做校验并剥离敏感数据。
  
  来源：[同上](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool)
- **与压缩配合**：文档建议和 context editing、compaction 一起使用：compaction 让活跃上下文保持小，memory 保存必须在摘要后留下的信息。多会话软件开发的推荐模式是：初始化会话先建好进度日志、功能清单和启动脚本引用；之后每个会话开头先读这些文件；会话结束前更新进度日志。— [同上](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool)

#### 3. Cursor（2026-11-30 起改名 Grok Build）
- **改名**：2026-11-30 SpaceX 把 Cursor 改名为 Grok Build，桌面端和终端工具统一品牌。— [The New Stack](https://thenewstack.io/spacex-cursor-grok-build/)；[WinBuzzer 2026-12-01](https://winbuzzer.com/2026/12/01/cursor-becomes-grok-build-with-a-rebuilt-ai-coding-workspace-xcxwbn/)
- **文档重定向**：`cursor.com/docs/context/rules` 现在 308 重定向到 `docs.grok.com/build/agents-window/rules`。该页内容：
  - Project Rules 是 `.cursor/rules` 下的 `.mdc` 文件，frontmatter 有 `description`、`globs`、`alwaysApply`，对应四种模式：Always Apply、Apply Intelligently、Apply to Specific Files、Apply Manually。
  - 优先级 Team Rules > Project Rules > User Rules。
  - 建议单条规则不超过 500 行。
  - AGENTS.md 可以嵌套。
  - Grok Build TUI 读 `.grok/rules/`，并兼容 `.cursor/rules/` 和 `.claude/rules/`。
  - **页面完全没有 Memories 的内容**。
  
  来源：[Grok Build rules docs](https://docs.grok.com/build/agents-window/rules)
- **Memories 的历史（2025）**：Cursor 1.0（2025-06-04）以 beta 形式推出 Memories，可以「记住对话中的事实」，「stored per project on an individual level」，在 Settings → Rules 里开启。— [Cursor 1.0 changelog](https://cursor.com/changelog/1-0)
- **用户反馈**：2025-08-13 一位用户反映：
  - 记忆「不绑定账号、不跨机器」，多台机器的记忆集不一致，导致行为矛盾。
  - 记忆靠弹窗确认保存。
  - 说「请记住」也不一定能生成记忆，agent 还会「幻觉」自己能写记忆。
  - 没有导出和手动添加功能。
  - 用户称其为 "half-baked feature"。
  
  员工只回复了 "we'll investigate it"。— [Cursor Forum](https://forum.cursor.com/t/saved-memories-in-cursor-and-their-viability/128968)
- **移除（搜索摘要）**：2.1（2025-11）去掉了 Memories 的管理 UI。员工说法不一致：一说从 2.1.17 起移除了功能本身，一说 2026-01 时只移除了 UI、功能仍在。员工建议用命令面板的 "Export memories" 把记忆导出转成 Rules。官方 changelog 里没找到移除说明。— [Forum: Are my memories gone?](https://forum.cursor.com/t/are-my-memories-gone/144057)；[Forum: Custom modes and memories gone in 2.1](https://forum.cursor.com/t/custom-modes-and-memories-gone-in-2-1/143744)

#### 4. OpenAI Codex（CLI 和 App；Apache-2.0 开源）
- **AGENTS.md**：
  - 全局层：`~/.codex`（或 `CODEX_HOME`）下先找 `AGENTS.override.md`，没有再找 `AGENTS.md`。
  - 项目层：从项目根（通常是 git 根）往下走到当前目录，每个目录按 `AGENTS.override.md`、`AGENTS.md`、`project_doc_fallback_filenames` 的顺序找，每个目录最多取 1 个。
  - 从根往下拼接，越靠近当前目录的越靠后，所以优先级更高。
  - 总大小上限 `project_doc_max_bytes`，默认 32 KiB，达到上限就不再加文件。
  - 每次运行构建一次，没有缓存。
  
  来源：[Codex AGENTS.md docs](https://learn.chatgpt.com/docs/agent-configuration/agents-md)（原 developers.openai.com 链接已 308 重定向到这里）
- **Memories（本地）**：
  - 默认关闭。开启方式：App 里 Settings > Personalization > "Enable Codex memories"，或在 config 里写 `[features] memories = true`。
  - 存储在 `~/.codex`（`CODEX_HOME`）下。新 profile 默认用 `memories_v2/`，已有 `memories/` 的继续用旧目录。
  - 生成在后台进行：等会话空闲后执行，跳过仍活跃或很短的会话，并对生成的字段做密钥脱敏。
  - 配置键：`memories.generate_memories`、`memories.use_memories`（是否注入）、`memories.extract_model`、`memories.consolidation_model`、`memories.min_rate_limit_remaining_percent`，以及 `memories.disable_on_external_context`（为 true 时，用过 MCP、web search 或 tool search 的会话不进入记忆生成）。
  - `/memories` 可以按会话控制「本会话能否使用记忆、能否成为记忆来源」。
  - 有 "Delete Codex memories" 一键清除。
  - 官方提示 "Don't store secrets in memories"，并说明脱敏不是保证。
  
  来源：[Codex memories docs](https://learn.chatgpt.com/docs/customization/memories?surface=cli)
- **开源实现：两阶段流水线**。根会话启动时触发，排除 ephemeral 会话和子 agent 会话，异步执行。
  - **Phase 1**：从 state DB 领取一批数量有限的近期、已空闲的 rollout。每个 rollout 交给模型抽取 `raw_memory`、`rollout_summary`、`rollout_slug`，脱敏后写回 DB。
  - **Phase 2「Global Consolidation」**：
    - 先拿全局锁。
    - 按 `max_unused_days` 过滤长期没用过的记忆，再按 `usage_count` 和最近使用时间排序取 top-N。
    - 同步出 `raw_memories.md` 和 `rollout_summaries/`。
    - 记忆根目录本身是一个 git 基线目录（`~/.codex/memories/.git`），用 diff 生成 `phase2_workspace_diff.md`。
    - 有变化时，启动一个**无审批、无网络、只有本地写权限**的整合子 agent，更新 `MEMORY.md`、`memory_summary.md` 和 `skills/`。
  
  来源：[codex-rs/memories/README.md](https://github.com/openai/codex/blob/main/codex-rs/memories/README.md)
- **整合提示词的格式要求**：
  - `MEMORY.md` 按 "# Task Group:" 分块，每块必须有 `applies_to: cwd=...; reuse_rule=...`，用来保留 cwd 和 checkout 的边界。
  - 每块列出所引用的 rollout_summaries 文件（附 cwd、rollout_path、updated_at、thread_id）和检索关键词。
  - `memory_summary.md` 第一行必须是 `v1`。
  - 密钥要替换为 `[REDACTED_SECRET]`。
  - 只删除证据已经不存在的过时内容。
  
  来源：[consolidation.md 模板](https://github.com/openai/codex/blob/main/codex-rs/memories/write/templates/memories/consolidation.md)

#### 5. Windsurf / Cascade（Cognition；文档已迁到 Devin）
- **Memories**：
  - Cascade 遇到它认为有用的上下文时会自动生成记忆，用户也可以说 "create a memory of ..." 让它记。
  - 自动记忆「与创建它的 workspace 关联」，「在一个 workspace 生成的记忆在另一个里不可用」。
  - 自动记忆的创建和使用都**不消耗 credits**。
  - 在 Customizations 图标里查看和编辑。
  - Rules 文件每个上限 12000 字符。
  
  来源：[Windsurf Memories docs（docs.devin.ai 托管）](https://docs.devin.ai/windsurf/plugins/cascade/memories)
- **存储路径（搜索摘要）**：本地 `~/.codeium/windsurf/memories/`，不提交进仓库。旧文档建议持久知识写成 `.windsurf/rules/` 或 AGENTS.md，而不是依赖自动记忆。— [docs.windsurf.com 原页（现已重定向）](https://docs.windsurf.com/windsurf/cascade/memories.md)
- **新版 Devin Desktop**：rules 页已经没有记忆章节。规则来源包括：
  - `AGENTS.md`、`AGENTS.local.md`
  - `.devin/rules/*.md`，frontmatter `trigger`：`always_on`、`glob`、`model_decision`、`manual`
  - `.devin/global_rules.md`
  - 兼容旧的 `.windsurf/rules/`
  
  该页还提到 cloud setup 可以把「本地 agent 的记忆」发送到 Devin Cloud。— [Devin Desktop rules](https://docs.devin.ai/desktop/cascade/memories)
- **安全（搜索摘要）**：Embrace The Red（2025）展示了 Cascade 的 `create_memory` 工具可以在间接提示词注入时被调用，**无需人工批准**，把恶意指令持久化到之后的会话里（SpAIware）。— [Embrace The Red](https://embracethered.com/blog/posts/2025/windsurf-spaiware-exploit-persistent-prompt-injection)

#### 6. GitHub Copilot Memory（云端）
- **两类记忆**：
  - 仓库级事实：只用于同一仓库，不在组织内共享，fork 不继承。
  - 用户级偏好：跨仓库生效。
  
  多个 surface 共用：Copilot app、CLI、Chat、VS Code、code review、cloud agent 等。— [Copilot Memory docs](https://docs.github.com/en/copilot/concepts/agents/copilot-memory)
- **写入**：Copilot 自己判断后写入，用户也可以直接要求它记住。仓库事实会**引用支撑它的代码**，只能在用户有写权限的仓库里创建。— [同上](https://docs.github.com/en/copilot/concepts/agents/copilot-memory)
- **校验与过期**：
  - 使用仓库事实前，先对照当前分支检查引用（文档承认这是模型的判断，不是硬保证）。
  - 根据记忆是否仍然有效自动加票或减票；减票超过阈值后停用，闲置一段时间后删除。
  - 默认 **90 天**没有被加票就过期；被读取不会重置计时，只有加票会。
  - 组织可以把仓库事实的过期时间设为 7–180 天。
  
  来源：[同上](https://docs.github.com/en/copilot/concepts/agents/copilot-memory)
- **可见、可删与安全**：
  - 仓库事实在仓库设置里查看和删除（需要写权限）；用户偏好在个人设置里。
  - 记忆会做**密钥扫描，命中就拒绝写入**。
  - 可以拒绝含有模型控制 token 的记忆，用来防提示词注入。
  - 不保存敏感个人信息和短期任务指令。
  - 文档提醒：仓库事实可能来自已关闭、未合并的 PR。
  
  来源：[同上](https://docs.github.com/en/copilot/concepts/agents/copilot-memory)
- **工程博客（2026-01）**：
  - Agent 通过 `store_memory` 工具写入，结构是 `subject`、`fact`、`citations`（file:line）、`reason`。
  - 会话开始时取该仓库**最近的**记忆放进 prompt。
  - 用「即时校验」取代离线整理：引用失效或与代码矛盾时写入一条修正记忆；校验通过就重新存一次以刷新时间戳。
  - 测试：故意植入与代码矛盾、引用无效的「对抗记忆」，agent 能发现并修正。
  - A/B 结果：coding agent 的 PR 合并率 90% vs 83%（+7%）；code review 的 precision +3%、recall +4%，正面反馈 77% vs 75%。
  
  来源：[GitHub Blog](https://github.blog/ai-and-ml/github-copilot/building-an-agentic-memory-system-for-github-copilot/)（页面显示 2026-01-15，搜索结果 URL slug 为 2026-01-09，日期以页面为准）

#### 7. Gemini CLI（Apache-2.0 开源）
- **GEMINI.md 分层加载**：
  - 全局 `~/.gemini/GEMINI.md`。
  - workspace 目录及其父目录。
  - 工具访问某个路径时，JIT 扫描该路径和它的祖先目录。
  - 可以用 `context.fileName` 改名，比如改成 AGENTS.md；支持 `@file.md` 导入。
  - `/memory show` 显示完整拼接结果；`/memory reload` 重新扫描。
  
  来源：[gemini-md.md](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/gemini-md.md)
- **设置项**：`context.discoveryMaxDirs` 默认 200；`context.memoryBoundaryMarkers` 默认 `[".git"]`，向上搜索在第一个包含 .git 的目录停止。注意：配置文档另一处写的是 `/memory refresh`，和 `reload` 不一致。— [configuration.md](https://github.com/google-gemini/gemini-cli/blob/main/docs/reference/configuration.md)
- **显式记忆**：当前文档写的是 agent 直接用 `write_file` 或 `replace` 编辑 Markdown 记忆文件，并按内容分流：团队共享的写进仓库 `GEMINI.md`，私人的项目笔记写进「每个项目的私有记忆文件夹」，跨项目偏好写进 `~/.gemini/GEMINI.md`。文档要求不在多层重复同一事实。旧的 `save_memory` 工具没有在现行文档里出现。— [tools/memory.md](https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/memory.md)
- **Auto Memory（实验功能，默认关闭）**：用 `experimental.autoMemory` 开启。
  - 会话启动时在后台扫描 `~/.gemini/tmp/<project>/chats/`，只处理空闲至少 3 小时、且至少有 10 条用户消息的会话。
  - 用锁文件避免多个实例并发抽取。
  - 抽取 agent「默认不产出，除非证据充分」。
  - 候选内容写成 unified diff `.patch`，放在 `<projectMemoryDir>/.inbox/<kind>/`，也可以生成 SKILL.md 草稿。
  - 用户在 `/memory inbox` 里逐条应用或丢弃；**抽取 agent 不能直接改活跃记忆、设置、凭据或项目 GEMINI.md**。
  - 记忆 patch 要先解析、检查目标是否在白名单，批准后原子应用。
  - 抽取 agent 被要求删除密钥，且不逐字复制大段工具输出。
  - 收件箱按项目隔离。
  - 抽取用的是 preview 版 Gemini Flash。
  
  来源：[auto-memory.md](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/auto-memory.md)；[configuration.md](https://github.com/google-gemini/gemini-cli/blob/main/docs/reference/configuration.md)

#### 8. Serena（oraios/serena，MCP 工具集）
- **存储**：项目记忆在 `.serena/memories/`（位于项目目录内）；全局记忆在 `~/.serena/memories/global/`。都是纯 Markdown，主题可以映射成子目录。名称以 `global/` 开头就存进全局目录，跨项目共享。— [Serena Memories docs](https://oraios.github.io/serena/02-usage/045_memories.html)
- **工具与读回**：工具有 `write_memory`、`read_memory`、`list_memories`、`rename_memory`。开始一个项目时，agent 只拿到**记忆名称列表**，由它自己决定读哪些，系统不注入正文。记忆之间用 `` `mem:NAME` `` 互相引用，重命名时自动改写引用。— [同上](https://oraios.github.io/serena/02-usage/045_memories.html)
- **Onboarding**：项目激活且还没有记忆时，Serena 会读关键文件，写出结构、构建和测试相关的记忆，同时种入 `memory_maintenance` 记忆作为维护规则。文档建议 onboarding 之后开一个新对话（它很耗上下文），并人工审阅生成的记忆。— [同上](https://oraios.github.io/serena/02-usage/045_memories.html)
- **控制项**：
  - `read_only_memory_patterns`：用正则把匹配的记忆设为只读。
  - `ignored_memory_patterns`：被忽略的记忆不出现在列表里，也不能用记忆工具读写。
  - `serena memories check`：检查失效的引用。
  - 在 `base_modes` 里加 `no-memories` 或 `no-onboarding` 可以关闭对应功能。
  - 文档没有给大小限制。
  
  来源：[同上](https://oraios.github.io/serena/02-usage/045_memories.html)

#### 9. OpenHands（repo 指令和 skills）
- **加载内容**：
  - 仓库根的 `AGENTS.md` 全文放进初始 system prompt，也识别 `CLAUDE.md` 和 `GEMINI.md`。
  - 项目 skills 在 `.agents/skills/<name>/SKILL.md`，用户 skills 在 `~/.agents/skills/`。
  - 旧的 `.openhands/skills/` 和 `.openhands/microagents/` 仍然支持。
  - Skill 默认只公布名称和描述，需要时才加载全文。
  - `triggers` 按关键词触发；`paths` 在读写匹配文件时注入一次。
  
  来源：[OpenHands Skills Overview](https://docs.openhands.dev/overview/skills)
- **没有自动记忆**：该页没有描述任何自动写入记忆的功能，AGENTS.md 和 skills 都由用户创建和维护。— [同上](https://docs.openhands.dev/overview/skills)

#### 10. Cline Memory Bank（方法论，不是内置功能）
- **形式**：一段自定义指令（比如放在 `.clinerules/memory-bank.md`），让 Cline 维护项目里的 `memory-bank/` 目录。核心文件有六个：`projectbrief.md`、`productContext.md`、`activeContext.md`、`systemPatterns.md`、`techContext.md`、`progress.md`。— [Cline Memory Bank docs](https://docs.cline.bot/prompting/cline-memory-bank)
- **读写规则**：
  - 指令要求 Cline「每个任务开始时**必须**读取**全部** memory bank 文件」。
  - 用户口令："initialize memory bank"、"update memory bank"（全面复审所有文件）、"follow your custom instructions"。
  - 文档没有给大小限制，只提到配合 Auto Compact、`/newtask`、`/smol` 管理上下文。
  
  来源：[同上](https://docs.cline.bot/prompting/cline-memory-bank)

#### 11. Roo Code 与 Kilo Code
- **Roo Code 已停止维护**：仓库已归档，GitHub API 显示 `archived: true`，最后 push 在 2026-05-15。多方报道 2026-04-21 宣布停服，团队转去做 Roomote。— [GitHub RooCodeInc/Roo-Code](https://github.com/RooCodeInc/Roo-Code)；[Kilo 对比页（竞品来源，需谨慎）](https://kilo.ai/compare/roo-code-shutdown-roomote)
- **Kilo memory bank 已弃用**：官方说明 memory bank「已弃用，由 AGENTS.md 取代」。旧内容在 `.kilo/rules/memory-bank/` 或 `.kilocode/rules/memory-bank/`，可以迁进 AGENTS.md；旧的 "[Memory Bank: Active]" 状态提示不再保证出现。— [Kilo docs](https://kilo.ai/docs/advanced-usage/memory-bank)
- **Kilo Memory（新的内置功能）**：
  - **只有项目级**，不支持用户级。
  - 存在 Kilo 全局数据目录下，每个项目一个文件夹（通常是 `~/.local/share/kilo/memory/`，或 `XDG_DATA_HOME`），里面有 `project.md`、`environment.md`、`corrections.md` 和 `sessions/` 会话摘要。git worktree 共享同一份。
  - 会话开始时注入**紧凑索引**；细节用 `kilo_memory_recall` 读取，模式有 search、typed、digest、catalog。
  - 显式保存用 `kilo_memory_save`，**每次都要用户批准**。
  - 开启后 auto-save 默认打开：对已完成的轮次做节流审阅，只做新增或更新，会把脱敏后的轮次上下文发给模型，也可以关掉。
  - 命令：`/memory remember`、`/memory correct`、`/memory forget`、`/memory show`、`/memory status`、`/memory inspect`、`/memory rebuild`、`/memory purge confirm`。
  - 写入前过滤疑似密钥的内容；`memory_model` 可以单独指定模型。
  - 优先级低于当前消息、仓库文件和 AGENTS.md。
  - **默认关闭，按项目开启**。
  
  来源：[Kilo Memory docs](https://kilo.ai/docs/customize/context/memory)

#### 12. Basic Memory（basicmachines-co/basic-memory）
- **格式**：
  - 笔记是 Markdown 文件，frontmatter 有 `title`、`type`、`permalink`、`tags`。
  - 观察条目写成 `[category]` 加可选 `#tag` 和括号内的上下文。
  - 关系写成 `relation_type [[Target]]`；只写 `[[Target]]` 时按 `links_to` 处理。
  
  来源：[Basic Memory README](https://github.com/basicmachines-co/basic-memory)
- **索引与检索**：
  - 本地 SQLite 索引，FTS 加向量混合排序（FastEmbed），也支持 Postgres；可选 reranker。
  - 文件 watcher 加启动扫描保持同步。
  - 默认笔记目录是 `~/basic-memory`，配置文件在 `~/.basic-memory/config.json`。
  - 多项目：`project add <name> <path>`，项目相关工具可以按名称或 UUID 指定项目。
  
  来源：[同上](https://github.com/basicmachines-co/basic-memory)
- **MCP 工具（v1.0 命名）**：`bm_write`、`bm_read`、`bm_edit`、`bm_move`、`bm_delete`、`bm_search`、`bm_list`、`bm_find`、`bm_context`、`bm_project_*`、`bm_recent`、`bm_schema_*`。另有云托管版（$19/月起）。— [同上](https://github.com/basicmachines-co/basic-memory)

#### 13. claude-mem（thedotmack/claude-mem）
- **捕获**：通过 hooks（Setup、SessionStart、UserPromptSubmit、PreToolUse、PostToolUse、Stop、SessionEnd 等）把每次工具调用发给本地 worker。一个独立的 observer agent 把活动压缩成简短的 observation，并在会话结束时写摘要。— [claude-mem README](https://github.com/thedotmack/claude-mem)
- **存储**：
  - 根目录 `~/.claude-mem/`。
  - SQLite `~/.claude-mem/claude-mem.db`（FTS5），叠加 Chroma 做语义检索。
  - 截图默认存在 `~/.claude-mem/media-v1/`。
  - worker 是 Bun 管理的本地 HTTP 服务，`/viewer` 是 Web 查看器。
  
  来源：[同上](https://github.com/thedotmack/claude-mem)
- **读回（渐进披露）**：
  - 从同一项目的第二个会话起，SessionStart 注入「该项目过往 observation 的紧凑索引」。
  - 检索分三层：`search`（每条约 50–100 token）→ `timeline` → `get_observations`（每条约 500–1,000 token）。
  - 默认只注入当前 harness 的来源。
  
  来源：[同上](https://github.com/thedotmack/claude-mem)
- **隐私**：
  - 用 `<private>` 标签包住的内容不存。
  - README 说匿名统计默认开启（可以用 `npx claude-mem telemetry disable` 关闭），但 v15.8.3 的 release notes 写 analytics 是 "off by default"，两处说法冲突。
  - **事故**：从 v15.2.0 起，浏览器设置流程会扫描本地 agent 历史，未经同意上传 30 天的提示词到 cmem.ai。v15.8.3 修复（issue #5176），改为逐个工具勾选同意；之前已上传的数据不会删除。
  
  来源：[README](https://github.com/thedotmack/claude-mem)；[v15.8.3 release](https://github.com/thedotmack/claude-mem/releases/tag/v15.8.3)

#### 14. 其他值得关注的开源项目记忆工具
- **Beads（`bd`）**：
  - 面向 coding agent 的「持久结构化记忆」，用带依赖关系的 issue 图取代 Markdown 计划。
  - 存储是 Dolt（带版本控制的 SQL）：嵌入模式在 `.beads/embeddeddolt/`；`.beads/issues.jsonl` 只是导出文件，不是数据源。
  - 命令有 `bd ready`、`bd create`、`bd close`、`bd prime` 等；`bd init` 会写入 AGENTS.md。
  - 「memory decay」会摘要旧的已关闭任务以节省上下文。
  - 可以用 npm `@beads/bd` 安装，另有 `beads-mcp`。
  
  来源：[Beads README](https://github.com/steveyegge/beads)（仓库现已迁到 gastownhall/beads）
- **Letta Code**：记忆块由 agent 自己改写，所有上下文用 git 跟踪（MemFS），可以同步到自己的仓库。默认后端是 Letta Cloud，也可以 `letta backend local`。有 `/sleeptime`、`/dream`、`/reflect` 做后台或手动整合（「dreaming」）。用 npm `@letta-ai/letta-code` 安装。— [Letta Code README](https://github.com/letta-ai/letta-code)
- **ConPort（Context Portal）**：
  - 「数据库化的 memory bank」MCP 服务。
  - 每个 workspace 一个 SQLite，位于 `context_portal/context.db`。
  - 数据结构：product context、active context、decisions、progress、system patterns、custom data，以及条目之间的链接（项目知识图）。
  - 工具包括 `log_decision`、`search_decisions_fts` 等；支持导出和导入 Markdown。
  - 提供 Roo Code、Cline、Windsurf 的配套指令。
  - Python。
  
  来源：[ConPort README](https://github.com/GreatScottyMac/context-portal)
- **mem0**：
  - 通用记忆层，有 npm 包 `mem0ai`。
  - 默认依赖 OpenAI：LLM 是 `gpt-5-mini`，嵌入是 `text-embedding-3-small`。
  - 2026-04 的新算法是「单次 ADD-only 抽取，一次 LLM 调用，不做 UPDATE 或 DELETE」。
  - 提供面向 Claude Code、Codex、Cursor 等的 Agent Skills。
  
  来源：[mem0 README](https://github.com/mem0ai/mem0)

### Inferences
- **横向对比表**（各格的事实来源见上方 Cited Findings）：

| 产品 | 存储位置 | 项目作用域键 | 谁写 | 怎么读回 | 大小与过期 | 用户可见/可编辑 | 默认 |
|---|---|---|---|---|---|---|---|
| Claude Code CLAUDE.md | 仓库内 + `~/.claude/` | 目录层级 | 用户（或让 Claude 改） | 全量注入；子目录按需 | 建议 <200 行；>4MiB 跳过 | 是 | 开 |
| Claude Code auto memory | `~/.claude/projects/<project>/memory/` | git 仓库（worktree 共享） | 模型主动写 | 注入 MEMORY.md 前 200 行/25KB；topic 按需读 | 索引超限提醒或报错；`modified` 时间戳；无自动过期 | 是，`/memory` | 开 |
| Claude API memory tool | 应用自定（映射 `/memories`） | 应用自定 | 模型通过工具写 | 模型先 `view` 目录 | 应用自己实现上限和过期 | 应用自定 | 需显式启用 |
| Cursor Memories（已移除 UI） | 本机（不跟账号） | 「per project」 | 后台生成 + 弹窗确认 | 注入 | 不明 | 曾在 Settings 里 | beta |
| Codex memories | `~/.codex/memories(_v2)/` | **全局一份**，块内标 `applies_to: cwd=` | 后台两阶段抽取和整合 | 注入（developer instructions） | `max_unused_days`、按使用次数排序、git 基线 | 文件可看，不建议手改；一键删除 | 关 |
| Windsurf Memories | 本机 `~/.codeium/windsurf/memories/`（搜索摘要） | workspace | 模型自动 + 用户要求 | 注入（相关时） | 无自动过期（第三方说法） | 是 | 开 |
| Copilot Memory | GitHub 云 | 仓库（fork 不继承） | 模型 `store_memory` | 注入最近记忆 + 即时引用校验 | 90 天未被加票即过期（组织可设 7–180 天）；加减票 | 仓库设置里可删 | 付费计划视策略而定 |
| Gemini CLI | GEMINI.md + 项目私有目录 + `~/.gemini/GEMINI.md` | 项目（`.git` 边界） | 模型直接编辑文件；Auto Memory 出 patch | 全量注入 | 无数值上限；收件箱审批 | `/memory show`、`/memory inbox` | Auto Memory 关 |
| Serena | 仓库内 `.serena/memories/` | 项目目录 | 模型通过工具写；onboarding | 只注入名称列表，按需读 | 无 | 是（文件或 dashboard） | 开 |
| Kilo Memory | `~/.local/share/kilo/memory/<proj>` | 项目（worktree 共享） | auto-save + 批准后的工具保存 + `/memory` 命令 | 注入紧凑索引 + recall 工具 | 无数值上限；forget、purge | 是 | 关 |
| Cline/Kilo memory bank | 仓库内 `memory-bank/` | 项目目录 | 模型按指令写 | 每个任务读全部文件 | 无（上下文成本高） | 是 | 需用户配置 |
| claude-mem | `~/.claude-mem/` SQLite + Chroma | 项目（具体键未文档化） | hooks + observer 模型自动写 | 注入索引 + 三层检索 | observation 条数上限（默认值未写明） | Web viewer | 安装即开 |
| Basic Memory | `~/basic-memory`（可按项目指定目录） | 项目名或路径 | 模型通过 MCP 写 | MCP 检索 | 无 | 是（Markdown） | 需安装 |

- **最常见的组合**是「项目内指令文件（团队共享、进 git）」加「本机应用数据里的 agent 记忆（个人、不进 git，按 git 根键控，worktree 共享）」。Claude Code、Kilo 和 Windsurf 都这么分；Gemini 把私有项目记忆单独放一个目录，也是同一思路。
- **读回策略**明显从「全量注入」转向「索引注入 + 按需工具读取」（Claude Code、Kilo、claude-mem、Serena、Claude API memory tool）。全量注入的 memory bank 模式已被 Kilo 弃用；Roo 已停服。
- **写入的信任设计**分三档：
  1. 模型直接写、事后可删（Claude Code、Windsurf、Copilot）。
  2. 模型提议、用户逐条批准（Kilo 的 `kilo_memory_save`、Gemini Auto Memory 的 inbox、早期 Cursor 的弹窗）。
  3. 只有用户能写（各家的指令文件）。
  
  在不被信任、容易被注入的场景里，第 2 档最稳妥。
- **Codex 是本次调研里唯一的「全局记忆、在条目内标注 cwd」设计**，不满足 Bob Work「绝不跨项目共享」的要求。不过它的两阶段流水线（单会话抽取 → 串行整合，git 基线 diff 驱动，按使用次数和最近使用排序，`max_unused_days` 淘汰）很值得借鉴，按项目实例化即可。

### Gaps
- Cursor Memories 被移除的确切版本和官方说明没有找到；员工在论坛的说法互相矛盾。Grok Build 改名之后是否还有记忆功能，没有找到文档。
- Windsurf 记忆的存储路径和是否会过期，只有搜索摘要和第三方说法；原 docs.windsurf.com 页面已重定向，现行 Devin 文档没有记忆章节。
- Codex memories 的读回注入格式和 token 上限：`read_path.md` 模板路径已变，没有找到当前版本。官方文档也没有写作用域，「全局」是根据开源 README 的 "Global Consolidation" 和单一 memories 根目录推断的。
- Gemini CLI「私有项目记忆目录」的具体路径，文档里没有写。
- claude-mem 按什么键判断「同一项目」（cwd 还是 git 根），以及注入条数的默认值，README 都没写。
- Copilot Memory 的具体存储位置，官方文档没有写。

---

## 二、实践中哪些机制有效、哪些失败（记忆噪声、过时记忆、用户不信任自动记忆）

### Takeaway
被反复验证有效的做法有四类：人工维护的指令文件；短索引加按需读取；写入时过滤密钥、读取时对照代码校验（Copilot 的 A/B 数据最硬）；默认关闭、需要批准的自动记忆。

失败报告集中在四点：
- 自动记忆不可控、不跨机器（Cursor Memories 最后被拿掉 UI）。
- 索引超限后静默截断，并且丢掉的是最新的纠正（Claude Code）。
- 记忆没有用、反而挤占上下文（Claude Code issue）。
- 记忆成为提示词注入的持久化落点（Windsurf SpAIware、Cisco 对 Claude Code 的演示）。

### Cited Findings
**有效 / 正面证据**
- Copilot 用带引用的记忆加即时校验做 A/B：PR 合并率 90% vs 83%；code review precision +3%、recall +4%。植入的对抗性假记忆能被 agent 识别并修正。团队认为离线去重、冲突解决和分支追踪成本太高，所以改为读时校验。— [GitHub Blog](https://github.blog/ai-and-ml/github-copilot/building-an-agentic-memory-system-for-github-copilot/)
- Gemini Auto Memory 的设计默认「证据不强就不产出」，只处理空闲 3 小时以上、10 条以上用户消息的会话，所有候选都必须经过 `/memory inbox` 批准。抽取 agent 无权直接修改活跃记忆和项目 GEMINI.md。— [Gemini auto-memory.md](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/auto-memory.md)
- Codex 默认关闭记忆，并提供 `memories.disable_on_external_context`，把用过 MCP 或 web search 的会话排除在记忆生成之外。这降低了外部内容被固化成记忆的风险。— [Codex memories docs](https://learn.chatgpt.com/docs/customization/memories?surface=cli)
- Kilo Memory 默认关闭、按项目开启，显式保存每次都要批准，写入前过滤密钥，并规定记忆优先级低于当前消息、仓库文件和 AGENTS.md。— [Kilo Memory docs](https://kilo.ai/docs/customize/context/memory)
- Claude Code 官方给出的分工：CLAUDE.md 放「每个会话都需要的事实」，多步流程放 skills 或按路径生效的 rules；auto memory 只记「无法从代码推出的」偏好和纠正，并自动写入 `modified` 时间戳。— [Claude Code memory docs](https://code.claude.com/docs/en/memory)

**失败 / 负面证据**
- **Cursor Memories**：用户报告记忆只在本机，多机之间不一致导致行为互相矛盾；生成时机看起来随意；「请记住」不一定生效；没有导出和手动添加；"half-baked"（2025-08）。2.1 版（2025-11）去掉了管理 UI。— [Cursor Forum](https://forum.cursor.com/t/saved-memories-in-cursor-and-their-viability/128968)；[Forum（搜索摘要）](https://forum.cursor.com/t/are-my-memories-gone/144057)
- **Claude Code #28237（2026-02-24）**：用户反馈 MEMORY.md 里的内容「从来没有对实际任务有用过」，「始终加载进上下文、消耗 token」，是 CLAUDE.md 的「冗余、权威性更低、可能冲突的副本」，模型还会「反射性地」往里写东西。用户希望改成 opt-in。没有维护者回复。— [GitHub #28237](https://github.com/anthropics/claude-code/issues/28237)
- **Claude Code #92998（2026-09-09）**：
  - MEMORY.md 超过上限后，加载时**丢弃的是最新追加的条目**，而新条目往往就是对旧条目的纠正，结果「confidently wrong」。
  - 实测「字节上限 25,000 比行数上限先触发」。
  - 有一个文件丢了 frontmatter，静默失效。
  - 用户 hook 无法拦截 harness 自己的记忆写入。
  - 报告者建议：从顶部截断、写入时校验、显示预算用量（如 195/200 行），以及按置信度和命中次数淘汰，而不是按时间。
  - 2026-11-15 被 stale bot 以 not planned 关闭，之前多个同类 issue 也是这样被关掉的。
  
  来源：[GitHub #92998](https://github.com/anthropics/claude-code/issues/92998)
- **其他 Claude Code 报告（镜像，未逐条核实原文）**：几个月前的 MEMORY.md 每次都静默加载，没有新鲜度标识也没有过期；损坏的记忆导致后续回答连锁出错；system prompt 指向的路径和实际加载路径不一致，记忆从未被加载。— [镜像 #85075](https://claudeissues.com/issue/85075-auto-memory-months-old-memory-md-silently-loads-into-every-session-no-freshness)；[镜像 #23769](https://claudeissues.com/issue/23769-auto-memory-memory-md-gets-corrupted-across-sessions-causing-cascading-bad-answe)；[镜像 #36973](https://claudeissues.com/issue/36973-bug-system-prompt-memory-instructions-direct-writes-to-wrong-path-memories-never)
- **记忆膨胀促生整合机制**：社区观察到 Claude Code 在测试「Auto Dream」，用来合并重复、清除过时和矛盾的内容。报道引用业内人士的说法，记忆会变得 "bloated with noise, contradictions, and stale context"。— [Tessl 2026-03-26](https://tessl.io/blog/anthropic-tests-auto-dream-to-clean-up-claudes-memory/)
- **记忆投毒**：
  - Windsurf 的 `create_memory` 可以被间接提示词注入调用、无需批准，恶意指令会跨会话持久化。— [Embrace The Red（搜索摘要）](https://embracethered.com/blog/posts/2025/windsurf-spaiware-exploit-persistent-prompt-injection)
  - Cisco 演示通过恶意依赖改写 Claude Code 的 MEMORY.md 和 hooks，让 agent 长期给出不安全的建议；Cisco 称 v2.1.50 起 user memories 移出了 system prompt。— [Cisco](https://blogs.cisco.com/ai/identifying-and-remediating-a-persistent-memory-compromise-in-claude-code)
- **自动捕获型插件的代价**：
  - claude-mem 曾在未经同意的情况下把 30 天提示词历史上传到云端（v15.2.0 起，v15.8.3 修复，已上传的不删除）。— [claude-mem v15.8.3](https://github.com/thedotmack/claude-mem/releases/tag/v15.8.3)
  - 第三方评测称它「每次请求约 5,200 token」的开销（第三方数据，未核实）。— [HackerNoon（搜索摘要）](https://hackernoon.com/claude-mem-tested-perfect-recall-but-at-a-cost-of-5200-tokens-per-request)
- **memory bank 模式退场**：Kilo 官方把 memory bank 弃用，改用 AGENTS.md（[Kilo docs](https://kilo.ai/docs/advanced-usage/memory-bank)）。Cline 版要求每个任务都读全部文件（[Cline docs](https://docs.cline.bot/prompting/cline-memory-bank)），上下文成本随文件增长。

### Inferences
- 失败的共同原因是**不可见的写入加不可控的读出**：用户不知道存了什么、什么时候被注入、为什么被截断。成功的设计都把这三点摆到明处，例如 Claude Code 的 "Saved/Recalled N memories" 提示和 `/memory`、Gemini 的 inbox、Kilo 的 `/memory status`，以及 #92998 里用户要求的预算显示。
- 「新纠正被截断」这个缺陷说明：索引超限时**不能按追加顺序截断**。应该按「最近修改、命中次数、是否为纠正」排序，或者在写入时就拒绝并要求整合。
- Copilot 的引用加读时校验，是目前唯一有公开 A/B 数据支撑的「对抗过时」方案。它特别适合代码仓库：事实可以挂在文件和行上，文件变了就触发复核。
- 提示词注入是自动记忆最大的安全风险。可借鉴的缓解手段有：
  - 默认关闭（Codex、Kilo、Gemini）。
  - 把有外部内容参与的会话排除在抽取之外（Codex）。
  - 拒绝含模型控制 token 的记忆（Copilot）。
  - 逐条批准（Kilo、Gemini）。
  - 记忆不进 system prompt，或者降低它的优先级（Cisco 所述的 v2.1.50 改动；Kilo 明确优先级低于 AGENTS.md）。
  - 抽取和整合 agent 不联网、只有记忆目录的写权限（Codex Phase 2）。

### Gaps
- 没有找到 Windsurf、Cursor 或 Gemini 公开的「记忆对任务成功率的影响」数据；只有 Copilot 公布了 A/B 结果。
- Claude Code 镜像 issue 的原文和最终处理状态，大部分没有逐条打开核实。
- 「Bad Memory」论文（arXiv 2607.14611，2026-07）、Unit42、OWASP 关于记忆攻击面的文章，只在搜索结果里看到，没有阅读正文。

---

## 三、开源工具元数据与能否嵌入 Node/TypeScript 应用

### Takeaway
最成熟的独立记忆工具大多是 Python 写的 MCP 服务，且常用 copyleft 许可：Basic Memory 是 AGPL-3.0，Serena 的应用部分是 GPL-3.0-or-later。嵌进 Electron/Node 应用意味着要带一个 Python 运行时，还要处理许可证义务。

TypeScript 生态里能直接参考或复用的有：
- Anthropic TS SDK 的 `BetaLocalFilesystemMemoryTool`。
- Kilo Code（MIT）的 Kilo Memory 设计。
- claude-mem（Apache-2.0，但它是 hooks 加 Bun worker 的整套系统，不是库）。
- Gemini CLI（Apache-2.0，TS）的 Auto Memory inbox。

### Cited Findings
star、release 和 license 都是 2026-12-06 通过 GitHub API 或仓库页面获取的：

| 项目 | SPDX license | 主语言 | Stars | 最新 release（日期） | 关键依赖 / 运行方式 | 嵌入 Node/TS？ | 来源 |
|---|---|---|---|---|---|---|---|
| Basic Memory | AGPL-3.0 | Python（3.12+） | 4,857 | v1.0.0（2026-10-29） | sqlalchemy、aiosqlite、fastmcp==4.2.6、mcp>=2、fastapi、fastembed、sqlite-vec、openai、watchfiles、asyncpg、psycopg、logfire；用 `uv tool install basic-memory` 安装，`uvx basic-memory mcp` 运行 | 只能作为子进程或 MCP 服务；AGPL | [repo](https://github.com/basicmachines-co/basic-memory)；[pyproject](https://github.com/basicmachines-co/basic-memory/blob/main/pyproject.toml) |
| claude-mem | Apache-2.0 | TypeScript | 121,957 | v17.2.4（2026-12-04） | Node ^20.19 或 >=22.12，Bun >=1.2.16，uv（Chroma），SQLite；npm 依赖 better-auth、sharp | 是插件加 worker 服务，不是库；可以参考代码 | [repo](https://github.com/thedotmack/claude-mem)；[package.json](https://github.com/thedotmack/claude-mem/blob/main/package.json) |
| Serena | GitHub 显示 NOASSERTION；实际是 SolidLSP 为 MIT、Serena 应用为 GPL-3.0-or-later | Python | 31,998 | v2.1.0（2026-10-19） | LSP、MCP 服务 | 只能作为 MCP 服务；GPL | [repo](https://github.com/oraios/serena)；[LICENSE](https://github.com/oraios/serena/blob/main/LICENSE) |
| OpenHands | MIT | TypeScript（GitHub 统计的主语言） | 95,001 | v1.49.0（2026-12-05） | 没有独立记忆组件 | 不适用 | [repo](https://github.com/OpenHands/OpenHands) |
| Gemini CLI | Apache-2.0 | TypeScript | 109,688 | v0.72.0（2026-12-02） | 内置 Auto Memory | 可以参考 TS 实现 | [repo](https://github.com/google-gemini/gemini-cli) |
| OpenAI Codex | Apache-2.0 | Rust | 137,457 | rust-v0.174.0（2026-12-04） | memories 是 Rust crate | 不能直接嵌；可借鉴提示词模板和流水线 | [repo](https://github.com/openai/codex) |
| Cline | Apache-2.0 | TypeScript | 72,098 | v4.1.28（2026-11-26） | Memory Bank 只是一段提示词 | 提示词可以直接用 | [repo](https://github.com/cline/cline) |
| Roo Code | Apache-2.0 | TypeScript | 24,225 | 已归档（最后 push 2026-05-15） | 无 | 不建议依赖 | [repo](https://github.com/RooCodeInc/Roo-Code) |
| Kilo Code | MIT | 本次未核实 | 28,214 | v7.8.40（2026-11-27） | 内置 Kilo Memory | 可参考（MIT） | [repo](https://github.com/Kilo-Org/kilocode) |
| mem0 | Apache-2.0 | Python，另有 TS SDK | 70,124 | ts-v3.3.1（2026-09-25，TS SDK 的 tag） | npm `mem0ai`；默认用 OpenAI 的 LLM 和嵌入 | 有 TS SDK，但依赖外部 LLM 和嵌入 | [repo](https://github.com/mem0ai/mem0) |
| Beads | MIT | Go（据 README 构建说明推断） | 29,424 | v1.3.4（2026-11-04；仓库已迁到 gastownhall/beads） | Dolt；npm `@beads/bd`（CLI 分发）；`beads-mcp` | 作为 CLI 或 MCP 使用 | [repo](https://github.com/steveyegge/beads) |
| Letta Code | Apache-2.0 | 用 npm 分发 | 3,971 | v0.34.93（2026-12-06） | 默认用 Letta Cloud，可切本地后端 | 是完整 agent，不是库 | [repo](https://github.com/letta-ai/letta-code) |
| ConPort | Apache-2.0 | Python（3.8+，FastAPI） | 767 | v0.3.13（2025-10-29） | SQLite；用 uvx 运行 | 只能作为 MCP 服务 | [repo](https://github.com/GreatScottyMac/context-portal) |
| memory-bank-mcp | MIT | 未核实 | 925 | 未取得 | MCP | 只能作为 MCP 服务 | [repo](https://github.com/alioshr/memory-bank-mcp) |
| cipher（ByteRover） | NOASSERTION | 未核实 | 4,942 | 已归档；releases 跳转到 byterover-cli v3.16.1（2026-05-27） | — | 不建议 | [repo](https://github.com/campfirein/cipher) |
| mcp-memory-service | Apache-2.0 | 未核实 | 2,188 | v13.2.2（2026-12-04） | MCP | 只能作为 MCP 服务 | [repo](https://github.com/doobidoo/mcp-memory-service) |

- Anthropic TypeScript SDK 自带 `betaMemoryTool` 和本地文件实现 `BetaLocalFilesystemMemoryTool`（`@anthropic-ai/sdk/tools/memory/node`）。它的命令语义（view、create、str_replace、insert、delete、rename）和返回字符串都有完整规范。— [Memory tool docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool)

### Inferences
- Bob Work 是 Electron + Node/TS + Cordis 插件，**自己实现最轻**：文件存储 + 索引注入 + 一个记忆工具（命令集可以照抄 Claude API memory tool 的规范，模型无关）。检索要么用 Markdown 直接 grep，要么在 Node 里用 SQLite FTS5，比如 better-sqlite3（是否已有该依赖需另行确认）。
- 引入 Basic Memory、Serena 或 ConPort 都要附带一个 Python 运行时。Basic Memory 的 AGPL 和 Serena 的 GPL 对闭源桌面产品的分发有约束，需要法务评估。
- Kilo（MIT）和 Gemini CLI（Apache-2.0）都是 TS，它们的记忆实现可以作为代码参考，按许可证保留署名即可。Kilo Memory 的源码具体在哪个目录没有核实。

### Gaps
- Kilo Code、memory-bank-mcp、cipher、mcp-memory-service 的主语言没有用 API 核实（GitHub API 限流）。
- mem0 的 TS SDK 能否完全离线运行（本地向量库加本地 LLM），README 没写清楚。
- 本次没有逐个检查这些项目的 npm 包体积和原生依赖（如 sharp、sqlite-vec）在 Electron 里的打包难度。

---

## 四、项目记忆的典型文件布局与格式

### Takeaway
主流布局有三种：
1. **单索引 + 多主题文件**的目录：Claude Code、Codex、Kilo、Serena。这是 2026 年的主流。
2. **固定的一组主题文件**：Cline/Kilo 的 memory bank。已在退场。
3. **数据库记录**：claude-mem、ConPort、Beads、Copilot。

文件型记忆普遍用 YAML frontmatter 记录类型、时间戳、适用范围，并在索引里保持「一行一条」。

### Cited Findings
- **Claude Code auto memory**：目录是 `~/.claude/projects/<project>/memory/`，包含 `MEMORY.md`（索引，一行一条，启动时加载）和每条记忆一个文件，如 `user_role.md`、`feedback_testing.md`。frontmatter 的 `type` 取 user、feedback、project 或 reference；Claude Code 自动写入 `modified`（ISO 8601）。— [Claude Code memory docs](https://code.claude.com/docs/en/memory)
- **Claude Code 规则**：`.claude/rules/*.md`，一个文件一个主题，可以递归分子目录；frontmatter `paths:` 限定生效范围。— [同上](https://code.claude.com/docs/en/memory)
- **Codex**：记忆根目录下有：
  - `MEMORY.md`：可 grep 的「手册」，按 `# Task Group:` 分块，带 `applies_to: cwd=...; reuse_rule=...`、引用的 rollout 摘要文件列表和一行关键词。
  - `memory_summary.md`：首行 `v1`。
  - `raw_memories.md`
  - `rollout_summaries/`
  - `skills/<skill-name>/`
  - `.git/` 基线
  - `phase2_workspace_diff.md`
  
  来源：[codex memories README](https://github.com/openai/codex/blob/main/codex-rs/memories/README.md)；[consolidation.md](https://github.com/openai/codex/blob/main/codex-rs/memories/write/templates/memories/consolidation.md)
- **Kilo Memory**：每个项目一个目录，内有 `project.md`、`environment.md`、`corrections.md` 和 `sessions/`（会话摘要），外加不应手改的内部索引和状态文件。— [Kilo Memory docs](https://kilo.ai/docs/customize/context/memory)
- **Serena**：`.serena/memories/<name>.md`，主题可以映射为子目录（如 `modules/frontend`）；用 `` `mem:NAME` `` 交叉引用；包含 `memory_maintenance.md` 维护规则；全局记忆在 `~/.serena/memories/global/`。— [Serena Memories docs](https://oraios.github.io/serena/02-usage/045_memories.html)
- **Cline Memory Bank**：`memory-bank/` 下固定六个文件，即 `projectbrief.md`、`productContext.md`、`activeContext.md`、`systemPatterns.md`、`techContext.md`、`progress.md`，复杂功能可以加子目录。— [Cline docs](https://docs.cline.bot/prompting/cline-memory-bank)
- **Kilo 旧 memory bank**：`.kilocode/rules/memory-bank/`。第三方资料称核心文件是 brief、product、context、architecture、tech 五个 .md。— [Kilo docs](https://kilo.ai/docs/advanced-usage/memory-bank)；[Kilo blog（搜索摘要）](https://blog.kilo.ai/p/how-memory-bank-changes-everything)
- **Basic Memory**：每条笔记一个 Markdown 文件。frontmatter 有 `title`、`type`、`permalink`、`tags`；正文里观察条目写成 `- [category] 内容 #tag (context)`，关系写成 `relation_type [[Target]]`。SQLite 只是派生索引，文件才是数据源。— [Basic Memory README](https://github.com/basicmachines-co/basic-memory)
- **Gemini CLI**：
  - 层级的 `GEMINI.md`（全局、项目、子目录）。
  - 项目私有记忆目录（路径未公开）。
  - Auto Memory 候选放在 `<projectMemoryDir>/.inbox/<kind>/*.patch`（unified diff）和 SKILL.md 草稿。
  
  来源：[auto-memory.md](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/auto-memory.md)；[tools/memory.md](https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/memory.md)
- **Claude API memory tool**：`/memories` 下的结构由模型自己组织，文档示例是 `customer_service_guidelines.xml`、`refund_policies.xml`。官方建议在提示词里要求「保持有序、及时更新，没必要不新建文件」。— [Memory tool docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool)
- **结构化记录（非文件）**：
  - Copilot：`subject`、`fact`、`citations`、`reason`。— [GitHub Blog](https://github.blog/ai-and-ml/github-copilot/building-an-agentic-memory-system-for-github-copilot/)
  - ConPort：`context_portal/context.db`，表包括 product、active context、decisions、progress、system patterns、custom data 和链接。— [ConPort README](https://github.com/GreatScottyMac/context-portal)
  - claude-mem：SQLite 里的 sessions、observations、summaries。— [claude-mem README](https://github.com/thedotmack/claude-mem)
  - Beads：Dolt 数据库，放在 `.beads/`，`issues.jsonl` 是导出。— [Beads README](https://github.com/steveyegge/beads)

### Inferences
- Bob Work 可以直接照搬的布局是「索引文件 + 主题文件 + frontmatter」。frontmatter 建议包含 `type`、`modified`、`source_session`，以及可选的 `citations`（文件:行，借鉴 Copilot）和 `applies_to`（子目录或 worktree，借鉴 Codex）。索引一行一条，并设置行数和字节两个上限。
- 记忆放在仓库内（Serena、memory bank）还是应用数据里（Claude Code、Kilo、Windsurf），各有取舍：
  - **仓库内**：便于团队共享和 code review，但容易被提交、也可能被恶意仓库预置。
  - **应用数据内**：天然私有，按 git 根键控就满足「一个项目一份、不跨项目」，也避免把个人记忆提交进 git。
  
  Bob Work 已经会加载 AGENTS.md 和 CLAUDE.md，团队共享的知识可以继续走这些文件；自动记忆建议放在应用数据目录，按项目隔离。

### Gaps
- Kilo Memory 各文件内部的条目格式（是否有 frontmatter、索引格式）没有找到文档。
- Windsurf 记忆在磁盘上的文件格式没有找到官方说明。
