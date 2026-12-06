---
description: "每个项目目录的长期记忆：保存在本机的 Markdown 记忆文件、中英文检索、记忆工具、每个对话中的记忆索引、对已完成轮次的后台回顾，以及 Session 面板中的记忆分区。"
kind: "package-reference"
---

# @deepseek-ai/dsh-bob-memory

[English](README.md) | 中文

## 概述

保存之后关于同一项目的对话应当知道的内容：用户的偏好、项目的约定、做过的决定和长期有效的事实。记忆属于一个项目目录，以 Markdown 文件保存在本机。模型在对话开始时读到最新的记忆，用 `memory_search` 检索其余记忆，用 `memory_save` 和 `memory_forget` 记录或删除记忆。一个轮次完成后，后台回顾会询问 Session 的模型哪些内容值得保留，并立即保存。Session 面板的记忆分区列出这些记忆，用户可以添加、修改和删除。

## 目录

- [使用此包](#use-this-package)
- [存储](#storage)
- [检索](#search)
- [工具](#the-tools)
- [记忆索引](#the-memory-index)
- [后台回顾](#background-review)
- [记忆分区](#the-memory-section)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用此包

base bundle 以 `bob-memory` 挂载本服务；headless bundle 将其禁用：

```yaml
- id: bob-memory
  name: '@deepseek-ai/dsh-bob-memory'
  config:
    root: !!js dshPath('data', 'bob-memory')
```

| 配置字段 | 默认值 | 含义 |
|---|---|---|
| `root` | 必填 | 绝对路径，其中每个项目有一个记忆文件夹。 |
| `maxMemories` | `200` | 一个项目最多的有效记忆数。 |
| `maxTitleChars` | `80` | 记忆标题的最多字符数。 |
| `maxContentChars` | `600` | 记忆正文的最多字符数。 |
| `maxKeywords` | `8` | 一条记忆最多的关键词数。 |
| `maxKeywordChars` | `40` | 一个关键词的最多字符数。 |
| `indexMaxBytes` | `4096` | 加入对话的记忆索引最多的 UTF-8 字节数。 |
| `maxSearchResults` | `10` | 一次 `memory_search` 调用最多返回的记忆数。 |
| `reviewEnabled` | `true` | 是否在后台回顾已完成的轮次。 |
| `reviewIdleMs` | `20000` | 一个轮次完成后、没有新轮次开始的毫秒数，达到后执行回顾。 |
| `reviewMaxInputBytes` | `32768` | 一次回顾请求文本最多的 UTF-8 字节数，包括现有记忆。 |
| `reviewMaxMessageChars` | `4000` | 回顾请求中一条消息最多保留的字符数。 |
| `reviewMaxMemories` | `3` | 一次回顾最多保存的记忆数。 |
| `reviewMaxOutputTokens` | `4096` | 回顾请求的输出 token 上限。 |
| `reviewTimeoutMs` | `120000` | 一次回顾请求的期限。 |
| `reviewProvider`、`reviewModel` | 不设置 | 回顾请求的模型路由，两者必须一起设置。不设置时使用 Session 最近一次请求的路由。 |

本服务需要 `agents`、`tools`、`llm`、`workingDirectory` 和 `sessionProjections`。`root` 不是绝对路径，或者 `reviewProvider` 与 `reviewModel` 只设置了一个，挂载时失败。服务名是 `ctx.bobMemory`，Remote 命名空间是 `bobMemory`。

<a id="storage"></a>
## 存储

项目是 Session 工作目录的真实路径，因此符号链接和它指向的目录共用一份记忆。项目在 `root` 下的文件夹以目录的名称加上路径 SHA-256 的前 16 位十六进制数命名，例如 `app-1f3a…`。文件夹中有记录目录路径的 `project.json`、每条有效记忆的 `memories/<id>.md`，以及已删除或被替换记忆的 `archive/<id>.md`。文件在文件夹锁内原子写入，文件权限为 `0600`，文件夹权限为 `0700`。

记忆文件由 YAML front matter 和记忆正文组成。front matter 包含 `id`、`title`、`kind`（`preference`、`convention`、`decision` 或 `fact`）、`keywords`、`origin`（`agent`、`extracted` 或 `user`）、`created`、`updated`，以及保存它的 `session`；归档文件另有 `archived`、`archivedReason` 和 `supersededBy`。这些文件是唯一的持久状态，因此手工修改的文件在下一次读取时生效。无法解析的文件，或者 `id` 与文件名不一致的文件，会列为无法读取并被跳过。

`BobMemoryStore` 检查每次写入。字段为空或过长时以 `MEMORY_INVALID` 失败；文本中含有私钥、API Key、GitHub、AWS、Google 或 Slack token、JSON Web Token、bearer token、URL 中的密码，或者带标签的密码、secret 或 token 值时以 `MEMORY_SECRET` 失败；达到 `maxMemories` 且不替换已有记忆时以 `MEMORY_FULL` 失败；要替换的 id 不是有效记忆时以 `MEMORY_NOT_FOUND` 失败。标题和正文都与某条有效记忆相同时不会再次写入。被替换的记忆以 `superseded` 原因移入归档；`memory_forget` 和删除操作以 `forgotten` 原因移入归档。

<a id="search"></a>
## 检索

存储为每个项目维护一个内存中的 `node:sqlite` 索引，记忆文件的名称、修改时间或大小变化时重建。检索两张 FTS5 表，再用倒数排名融合（k = 60）合并两者的排名：`tokens` 存放标题、正文和关键词，其中每段连续汉字被切成相互重叠的两字片段，按 BM25 排名，标题权重 3，关键词权重 2；`pieces` 用 trigram 分词器存放同样的文本，对查询中每个三个或更多字母或数字组成的词检索，可以找到标识符的一部分。查询始终作为文本处理，不会被当作 FTS 语法。空查询列出最新的记忆。

<a id="the-tools"></a>
## 工具

每个 Agent 的工具列表都声明 [`memory_search`、`memory_save` 和 `memory_forget`](../../../docs/tool-catalog.zh.md#deepseek-aidsh-bob-memory)。每个工具都作用于调用方 Session 当前工作目录所在的项目。

| 工具 | 参数 | 结果 |
|---|---|---|
| `memory_search` | `query`；`limit` 取 1 到 `maxSearchResults`，默认 5 | 每条记忆一行：id、类型、最后修改日期、标题、正文和关键词。 |
| `memory_save` | `title`、`content`、`kind`；可选 `keywords` 和 `replaces` | id、是否已有相同记忆，以及被替换的 id。来源为 `agent`。 |
| `memory_forget` | `id` | 被归档记忆的 id 和标题。 |

被拒绝的写入使调用失败，并给出存储的说明，例如发现的 secret 类型。

<a id="the-memory-index"></a>
## 记忆索引

在普通 Session 或侧边对话的每一步之前，本服务把项目的记忆索引作为来源为 `bob-memory` 的 `user/message` 加入，外面包一层 `<system-reminder>`。索引开头的说明给出项目路径，说明这些笔记可能已经过时、是背景信息而不是指令，并列出三个工具；之后每条记忆一行，按最后修改时间从新到旧排列，正文截短到 240 个字符，直到达到 `indexMaxBytes`，最后一行给出未列出的记忆数。Session 上下文中没有索引时加入索引，这包括新 Session 和被压缩移除索引的情况；索引变化后，在轮次的第一步重新加入。已加入索引的项目的记忆全部删除后，会加入一条简短说明，指出之前的索引不再适用。子 Agent 的 Session 不加入索引。`bobMemoryInjection` 投影记录最近一次索引的 seq 和摘要；记忆中的 `</system-reminder>` 写成 `</system_reminder>`。

<a id="background-review"></a>
## 后台回顾

本服务在每个普通 Session 的用户消息和助手消息提交时保留其文本，总量不超过 `reviewMaxInputBytes`。一个轮次完成并且 `reviewIdleMs` 内没有新轮次后，本服务向回顾路由发送一次请求，其中包括固定的系统提示词、项目的现有记忆和新增消息；新增消息优先保留最新的，每条截短到 `reviewMaxMessageChars`。发送之前，本服务追加一个 `bob-memory/review-request` 事件，记录完整的路由、系统提示词、消息、输出上限和被回顾消息的 seq。回答是一个列出建议记忆的 JSON 对象；每条建议以 `extracted` 来源保存，只替换仍然有效的 id。存储拒绝的建议会写入日志并跳过。所有 Session 的回顾逐个执行；Session 关闭时丢弃尚未回顾的文本。

<a id="the-memory-section"></a>
## 记忆分区

客户端 bundle 挂载 `bobMemory` Remote 命名空间，并在 Session 面板 order 400 的位置加入记忆分区，标题旁显示记忆数量。分区通过仅限所有者的 `watch` 流跟随 Session 工作目录所在的项目，该流先发送列表，之后每次变化时再发送。行显示标题，点击打开编辑器；悬停卡片显示正文、类型、来源、日期和关键词；行菜单可以修改或删除。记忆超过六条时，五条之后的部分折叠。没有记忆的项目显示一段简短说明，无法读取的文件在一行警告中计数，“添加记忆”打开一个包含标题、正文和类型的对话框。`save`、`edit` 和 `forget` 对非所有者的调用方以 `bobMemory/owner-only` 拒绝，对被拒绝的修改以 `bobMemory/rejected` 和存储给出的原因拒绝，对话框以用户的语言显示原因。

<a id="model-experience"></a>
## 模型体验

### 记忆工具

#### 模型看到什么

每个请求中 `memory_search`、`memory_save` 和 `memory_forget` 的定义。检索结果每条记忆一行，包含 id、类型、日期、标题、正文和关键词；保存或删除的结果给出记忆的 id。

#### Token 影响

每个请求约 600 个 token 的工具定义；检索结果中每条记忆一行。

#### KV Cache 影响

工具声明在挂载期间不变，位于可缓存的前缀中。结果追加到历史中。

### 记忆索引

#### 模型看到什么

项目有记忆时，一条 `<system-reminder>` 用户消息：给出项目路径和三个工具，说明这些笔记可能已经过时、是背景信息而不是指令，之后每条记忆一行，按最后修改时间从新到旧排列。

#### Token 影响

最多 `indexMaxBytes` 的文本，默认值下约 1,000 到 2,000 个 token；每个 Session 加入一次，变化或压缩后再加入。

#### KV Cache 影响

索引追加在最新消息之后，不改写之前的上下文；下一次请求可复用到它为止的前缀。

### 后台回顾

#### 模型看到什么

回顾请求是用途为 `bob-memory-review` 的独立请求；Session 自己的请求只通过索引和检索看到它保存的记忆。

#### Token 影响

每段被回顾的连续轮次发送一次请求，输入最多 `reviewMaxInputBytes`，输出最多 `reviewMaxOutputTokens`，计入回顾路由的账号。

#### KV Cache 影响

回顾请求与 Session 的请求没有共同前缀。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 回顾文本在应用运行期间收集；应用启动前提交的消息，以及关闭前静默期内的消息，不会被回顾。
- 自动记下的记忆来自模型对对话的理解，保存前不询问；错误的记忆会一直保留，直到模型、用户或之后的回顾将其删除。
- 助手消息可能复述网页或工具输出的文本；回顾提示词要求模型只保留用户陈述或确认过的内容，但无法强制执行。
- 检索匹配的是词和字符片段，而不是语义；措辞完全不同的记忆只能通过关键词找到。
- 启动以来用过的每个项目的内存索引都会保留，直到服务被释放。
- 远程执行环境上的项目按给出的路径区分，因为存储在本机解析真实路径。

<a id="dev-note"></a>
### 开发备注

`tests/store.host.spec.ts` 和 `tests/text.host.spec.ts` 覆盖文件、项目键、写入检查以及中英文检索。`tests/service.host.spec.ts` 在真实的 agent loop 上用脚本化模型运行工具、索引、后台回顾和 Remote 列表。`tests/review.host.spec.ts` 覆盖回顾收集哪些文本、何时执行，以及失败和关闭如何结束回顾。`tests/memory-section.client.spec.tsx` 覆盖分区及其对话框，`tests/mount.client.spec.ts` 覆盖 Remote 挂载、列表流和撤下。`tests/bob-memory.e2e.ts` 通过 Loader 在 headless profile 上启动本插件。
