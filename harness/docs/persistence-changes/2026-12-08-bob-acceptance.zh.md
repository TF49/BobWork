---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-08-bob-acceptance

[English](2026-12-08-bob-acceptance.md) | 中文

## 概述

新增交付验收插件的 bob-acceptance 消息来源类型，以及 bob-acceptance/request 和 bob-acceptance/result 事件。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-08-bob-acceptance
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-07-bob-memory-sources"
    after: "531d694d8f7dbe6d88e57e48e7e323c921c02fc441bb62fa75a44557dfa4d44b"
    decision: same-version
  - root: "event:bob-acceptance/request"
    previous: null
    after: "fe303b589f3f79a2d40bbd47aa222b29b598e2a913aa3ebd06c38c37de13837b"
    decision: same-version
  - root: "event:bob-acceptance/result"
    previous: null
    after: "e66fc36d73db67a49285408385aeb0a1054e6b21004e4f5d32a06ac417d0560e"
    decision: same-version
  - root: "event:bob-memory/review-request"
    previous: "2026-12-07-bob-memory-sources"
    after: "ce4e7b09d6963ea8c27e020e3e8b2d7260cacd0b02b016659662f37ef159e4ee"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-07-bob-memory-sources"
    after: "220cc8fe84678518278371947bfd7b39577cf1fa6df8e58ab5684015ecebaf12"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-07-bob-memory-sources"
    after: "15577e6d3d78cb00c8d8a913f867edd8e6a69017c3d71a36acb9ff2d6f3da853"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-07-bob-memory-sources"
    after: "dbf053f087838ae90b7ca72318638cc9accf4aedcc19caac9492e698854b25a0"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

仍为 Session 格式 V4。当前读取方保留所有已有的来源类型和事件字段。已发布的 V4 读取方接受用户消息和开发者消息中非空的未知来源类型，保留其快照元数据和文本，并正常推导模型历史；同样的来源对象可能出现在排队的 inbox、标题请求或记忆回顾消息中，不改变事件判别字段、头部或已有来源的含义。bob-acceptance 来源只写在 bob-acceptance/request 记录中，从不出现在 Session 模型可见内容的消息里。两个新事件记录一次独立的验收请求及其结果；不认识这些事件类型的版本会像对待其他未知必需事件一样拒绝该 Session，而包含本记录的每个版本都认识这些类型。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/account/bob-acceptance/tests/ packages/session/session-format-v3-to-v4/tests/attribution.spec.ts packages/session/session-format-v3-to-v4/tests/message-sources.spec.ts（10 个文件，57 个测试通过）；pnpm exec vitest run --config vitest.e2e.config.ts packages/account/bob-acceptance/tests/bob-acceptance.e2e.ts（1 个测试通过）。

<a id="dev-note"></a>
## 开发备注

无。
