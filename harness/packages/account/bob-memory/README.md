---
description: "Long-term memory of each project directory: Markdown memory files on this computer, Chinese and English search, the memory tools, the memory index in each conversation, background review of finished turns, and the Memory section of the Session panel."
kind: "package-reference"
---

# @deepseek-ai/dsh-bob-memory

English | [中文](README.zh.md)

## Summary

Keep what later conversations about a project should know: the user's preferences, the project's conventions, decisions, and lasting facts. Memories belong to one project directory and stay on this computer as Markdown files. The model reads the newest at the start of a conversation, searches the rest with `memory_search`, and records or removes them with `memory_save` and `memory_forget`. After a finished turn, a background review asks the Session's model what is worth keeping and saves it at once. The Session panel's Memory section lists the memories and lets the user add, edit, and delete them.

## Table of Contents

- [Use this package](#use-this-package)
- [Storage](#storage)
- [Search](#search)
- [The tools](#the-tools)
- [The memory index](#the-memory-index)
- [Background review](#background-review)
- [The Memory section](#the-memory-section)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

The base bundle mounts the service as `bob-memory`; the headless bundle disables it:

```yaml
- id: bob-memory
  name: '@deepseek-ai/dsh-bob-memory'
  config:
    root: !!js dshPath('data', 'bob-memory')
```

| Config field | Default | Meaning |
|---|---|---|
| `root` | required | Absolute directory that holds one memory folder per project. |
| `maxMemories` | `200` | Most active memories of one project. |
| `maxTitleChars` | `80` | Most characters of a memory title. |
| `maxContentChars` | `600` | Most characters of a memory's text. |
| `maxKeywords` | `8` | Most keywords of a memory. |
| `maxKeywordChars` | `40` | Most characters of one keyword. |
| `indexMaxBytes` | `4096` | Most UTF-8 bytes of the memory index added to the conversation. |
| `maxSearchResults` | `10` | Most memories one `memory_search` call returns. |
| `reviewEnabled` | `true` | Whether finished turns are reviewed in the background. |
| `reviewIdleMs` | `20000` | Milliseconds without a new turn after a completed turn before the review runs. |
| `reviewMaxInputBytes` | `32768` | Most UTF-8 bytes of one review request's text, existing memories included. |
| `reviewMaxMessageChars` | `4000` | Most characters kept of one message in a review request. |
| `reviewMaxMemories` | `3` | Most memories one review saves. |
| `reviewMaxOutputTokens` | `4096` | Output-token cap of a review request. |
| `reviewTimeoutMs` | `120000` | Time limit of one review request. |
| `reviewProvider`, `reviewModel` | absent | Model route of review requests, set together. Absent: the route of the Session's latest request. |

The service needs `agents`, `tools`, `llm`, `workingDirectory`, and `sessionProjections`. A relative `root`, or only one of `reviewProvider` and `reviewModel`, fails at mount. The service is `ctx.bobMemory`, and its Remote namespace is `bobMemory`.

<a id="storage"></a>
## Storage

A project is the real path of a Session's working directory, so a symbolic link and its target share one memory. Its folder under `root` is named after the directory's base name and the first 16 hexadecimal digits of the SHA-256 of its path, such as `app-1f3a…`. The folder holds `project.json`, which names the directory, `memories/<id>.md` for each active memory, and `archive/<id>.md` for memories that were forgotten or replaced. Files are written atomically under a lock on the folder, with mode `0600` in folders of mode `0700`.

A memory file is YAML front matter followed by the memory's text. The front matter holds `id`, `title`, `kind` (`preference`, `convention`, `decision`, or `fact`), `keywords`, `origin` (`agent`, `extracted`, or `user`), `created`, `updated`, and the `session` that saved it; an archived file adds `archived`, `archivedReason`, and `supersededBy`. The files are the only durable state, so a file edited by hand takes effect at the next read. A file that does not parse, or whose `id` differs from its file name, is listed as unreadable and skipped.

`BobMemoryStore` checks every write. A save fails with `MEMORY_INVALID` for an empty or too long field, with `MEMORY_SECRET` when the text holds a private key, an API key, a GitHub, AWS, Google, or Slack token, a JSON Web Token, a bearer token, a password in a URL, or a labelled password, secret, or token value, with `MEMORY_FULL` at `maxMemories` unless it replaces a memory, and with `MEMORY_NOT_FOUND` for a replaced id that is not active. A memory with the same title and text as an active one is not written again. Replaced memories move to the archive with reason `superseded`; `memory_forget` and Delete move a memory there with reason `forgotten`.

<a id="search"></a>
## Search

The store keeps one in-memory `node:sqlite` index per project and rebuilds it when the names, times, or sizes of the memory files change. Two FTS5 tables are searched and their rankings joined by reciprocal rank fusion (k = 60): `tokens` holds title, text, and keywords with every run of Chinese characters cut into overlapping two-character pieces, ranked by BM25 with the title weighted 3 and keywords 2; `pieces` holds the same text under the trigram tokenizer and is searched for each word of three or more Latin letters or digits, which finds parts of identifiers. A query is treated as text, never as FTS syntax. An empty query lists the newest memories.

<a id="the-tools"></a>
## The tools

Every Agent's tool list declares [`memory_search`, `memory_save`, and `memory_forget`](../../../docs/tool-catalog.md#deepseek-aidsh-bob-memory). Each works on the project of the calling Session's current working directory.

| Tool | Arguments | Result |
|---|---|---|
| `memory_search` | `query`; `limit` from 1 to `maxSearchResults`, default 5 | One line per memory: id, kind, date of the last change, title, text, and keywords. |
| `memory_save` | `title`, `content`, `kind`; optional `keywords` and `replaces` | The id, whether an equal memory existed, and the ids it replaced. Origin `agent`. |
| `memory_forget` | `id` | The id and title of the archived memory. |

A refused write fails the call with the store's message, such as the kind of secret it found.

<a id="the-memory-index"></a>
## The memory index

Before a step of an ordinary Session or side conversation, the service adds the project's memory index as a `user/message` with source `bob-memory`, framed as a `<system-reminder>`. The index starts with a preamble that names the project, says the notes may be out of date and are background information rather than instructions, and names the three tools; one line per memory follows, newest change first, with the text shortened to 240 characters, until `indexMaxBytes` is reached, and a last line counts the memories left out. The index is added when no index is in the Session's context, which covers a new Session and an index removed by compaction, and at the first step of a turn when the index changed. When every memory of an indexed project was removed, a short note says the earlier index no longer applies. Subagent Sessions receive no index. The `bobMemoryInjection` projection records the seq and a digest of the latest index; `</system-reminder>` in a memory is written as `</system_reminder>`.

<a id="background-review"></a>
## Background review

The service keeps the text of user messages and assistant messages of each ordinary Session as they are committed, within `reviewMaxInputBytes`. After a completed turn and `reviewIdleMs` without a new turn, it sends one request to the review route with a fixed system prompt and the project's current memories followed by the new messages, newest kept first, each shortened to `reviewMaxMessageChars`. Before sending it appends a `bob-memory/review-request` event with the exact route, system prompt, messages, output cap, and the seqs of the reviewed messages. The answer is a JSON object of proposed memories; each is saved with origin `extracted` and replaces only ids that are still active. A proposal the store refuses is logged and skipped. Reviews run one at a time across Sessions, and a Session that closes drops its unreviewed text.

<a id="the-memory-section"></a>
## The Memory section

The client bundle mounts the `bobMemory` Remote namespace and adds the Memory section to the Session panel at order 400, with the number of memories beside its title. The section follows the project of the Session's working directory through the owner-only `watch` stream, which sends the list first and after each change. Rows show the title and open the editor; the hover card shows the text, kind, origin, date, and keywords; the row menu edits or deletes. More than six memories fold after five. An empty project shows a short explanation, files that cannot be read are counted on a warning row, and Add memory opens a dialog with title, text, and kind. `save`, `edit`, and `forget` refuse a caller that is not the owner with `bobMemory/owner-only` and a refused change with `bobMemory/rejected` and the store's reason, which the dialog shows in the user's language.

<a id="model-experience"></a>
## Model Experience

### Memory tools

#### What the model sees

The schemas of `memory_search`, `memory_save`, and `memory_forget` in every request. A search result lists one memory per line with its id, kind, date, title, text, and keywords; a save or forget result names the memory's id.

#### Token effect

About 600 tokens of tool schemas in every request, and one line per memory in a search result.

#### KV Cache effect

The declarations are static for the mount lifetime and sit in the cached prefix. Results append to history.

### Memory index

#### What the model sees

When the project has memories, a `<system-reminder>` user message that names the project and the three tools and says the notes may be out of date and are background rather than instructions, followed by one line per memory, newest change first.

#### Token effect

At most `indexMaxBytes` of text, about 1,000 to 2,000 tokens at the default, once per Session and again after a change or a compaction.

#### KV Cache effect

The index is appended after the latest message and never rewrites earlier context; the next request reuses the prefix up to it.

### Background review

#### What the model sees

The review request is a separate request with purpose `bob-memory-review`; the Session's own requests see only the memories it saved, through the index and search.

#### Token effect

One request per reviewed burst of turns, with at most `reviewMaxInputBytes` of input and `reviewMaxOutputTokens` of output, billed to the account of the review route.

#### KV Cache effect

The review request shares no prefix with the Session's requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Review text is collected while the app runs; messages committed before it started, or in the quiet period before it closed, are not reviewed.
- An extracted memory comes from the model's reading of the conversation and is saved without asking; a wrong one stays until the model, the user, or a later review removes it.
- Assistant messages can repeat text from web pages or tools; the review prompt asks the model to keep only what the user stated or confirmed, but cannot enforce it.
- Search matches words and character pieces, not meaning; a memory phrased with entirely different words is found only through its keywords.
- The in-memory index of every project used since start stays loaded until the service is disposed.
- A project on a remote execution world is keyed by its path as given, since the store resolves real paths on this computer.

<a id="dev-note"></a>
### Dev Note

`tests/store.host.spec.ts` and `tests/text.host.spec.ts` cover the files, project keys, write checks, and Chinese and English retrieval. `tests/service.host.spec.ts` runs the tools, the index, the background review, and the Remote list over the real agent loop with a scripted model. `tests/review.host.spec.ts` covers which text a review collects, when it runs, and how failures and shutdown end it. `tests/memory-section.client.spec.tsx` covers the section and its dialog, and `tests/mount.client.spec.ts` covers the Remote mount, the list streams, and withdrawal. `tests/bob-memory.e2e.ts` boots the plugin through the Loader on the headless profile.
