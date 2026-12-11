---
description: "SQLite FTS5 index and query text for Chinese and other text, for maintainers adding a local full-text search."
kind: "package-library"
---

# dsh-util-fts-text

English | [中文](README.zh.md)

## Summary

Text helpers for local full-text search in SQLite FTS5 over Chinese and other text. The `unicode61` tokenizer keeps a run of Chinese characters as one token, so an index stores each run as its overlapping two-character pieces and a query is cut the same way; a `trigram` table beside it finds words inside longer words; reciprocal rank fusion joins the two rankings. Bob memory and the Douyin video library use it.

## Table of Contents

- [Use this package](#use-this-package)
- [API](#api)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

It is a **library, not a service or plugin**: no `ctx` and registers nothing. The caller owns its database and tables.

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

| Export | Role |
|---|---|
| `indexTokens(text)` | Lower-cased tokens in text order: two-character pieces of each Chinese run, a lone Chinese character as itself, every other word whole. |
| `indexText(text)` | The tokens joined by spaces, for a `unicode61` column. |
| `queryTokens(query)` | Distinct query tokens; lone Chinese characters are left out unless nothing else is left. |
| `substringWords(query)` | Distinct lower-case words of three or more characters without Chinese, for a `trigram` table. |
| `ftsString(term)` | The term quoted as an FTS5 string, so none of its characters is query syntax. |
| `fuseRankings(...lists)` | Ids of ranked lists ordered by reciprocal rank fusion with the constant 60. |

<a id="model-experience"></a>
## Model Experience

None, as the package cuts text for caller-owned search indexes and registers nothing model-facing.

#### KV Cache effect

None; consumers own any request content.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No word segmentation** — Chinese is matched by two-character pieces, so a query can match pieces that come from different words; ranking by BM25 and fusion keeps such matches low.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

`tests/fts-text.spec.ts` checks the pieces, the query words, the FTS5 quoting, and the rank fusion as plain values; the SQLite search itself is tested by its consumers, bob-memory and bob-douyin.

</details>
