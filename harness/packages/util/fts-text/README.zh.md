---
description: "面向添加本地全文检索的维护者，说明中文及其他文字在 SQLite FTS5 中的索引文本和查询文本。"
kind: "package-library"
---

# dsh-util-fts-text

[English](README.md) | 中文

## 概述

在 SQLite FTS5 中对中文和其他文字做本地全文检索的文本工具。`unicode61` 分词器把一串连续的汉字当成一个词，所以索引把每串汉字存成两两相邻的二字片段，查询也按同样方式切分；旁边的 `trigram` 表负责找出长词里的子串；两种排名用倒数排名融合合并。Bob 记忆和抖音视频库都用它。

## 目录

- [使用此包](#use-this-package)
- [API](#api)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

它是**库，不是服务或插件**：没有 `ctx`，不注册任何东西。数据库和表归调用方所有。

```ts
import { DatabaseSync } from 'node:sqlite'
import { ftsString, fuseRankings, indexText, queryTokens, substringWords } from '@deepseek-ai/dsh-util-fts-text'

const db = new DatabaseSync(':memory:')
db.exec(`CREATE VIRTUAL TABLE tokens USING fts5(id UNINDEXED, body, tokenize = 'unicode61');
  CREATE VIRTUAL TABLE pieces USING fts5(id UNINDEXED, body, tokenize = 'trigram');`)
const body = '今天讲抖音运营的开头钩子'
db.prepare('INSERT INTO tokens (id, body) VALUES (?, ?)').run('w1', indexText(body))
db.prepare('INSERT INTO pieces (id, body) VALUES (?, ?)').run('w1', body)

const query = '抖音运营 hook'
const ids = (table: string, match: string): string[] =>
  db.prepare(`SELECT id FROM ${table} WHERE ${table} MATCH ? ORDER BY rank`).all(match).map(row => String(row.id))
const byTokens = ids('tokens', queryTokens(query).map(ftsString).join(' OR '))
const words = substringWords(query)
const byPieces = words.length === 0 ? [] : ids('pieces', words.map(ftsString).join(' OR '))
console.log(fuseRankings(byTokens, byPieces))
```

<a id="api"></a>
## API

| 导出 | 作用 |
|---|---|
| `indexTokens(text)` | 按原文顺序给出小写的词：每串汉字切成二字片段，单个汉字保持原样，其他词保持完整。 |
| `indexText(text)` | 用空格连接的词，用于 `unicode61` 列。 |
| `queryTokens(query)` | 去重后的查询词；单个汉字会被略去，除非只剩它们。 |
| `substringWords(query)` | 去重后、至少三个字符且不含汉字的小写词，用于 `trigram` 表。 |
| `ftsString(term)` | 把词加引号写成 FTS5 字符串，其中任何字符都不会被当成查询语法。 |
| `fuseRankings(...lists)` | 用常数 60 做倒数排名融合后的 id 顺序。 |

<a id="model-experience"></a>
## 模型体验

无。本包只为调用方的检索索引切分文本，不注册任何面向模型的内容。

#### KV Cache 影响

无；请求内容归使用方所有。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **不分词**：中文按二字片段匹配，查询可能匹配到来自不同词的片段；BM25 排序和融合会把这类结果排在后面。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

`tests/fts-text.spec.ts` 把片段、查询词、FTS5 引号和排名融合当作普通值检查；SQLite 检索本身由使用方 bob-memory 和 bob-douyin 的测试覆盖。

</details>
