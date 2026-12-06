---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-07-bob-memory-sources

[English](2026-12-07-bob-memory-sources.md) | 中文

## 概述

新增项目记忆插件的 bob-memory 与 bob-memory-review 消息来源类型，以及 bob-memory/review-request 事件。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-07-bob-memory-sources
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-24-todo-reminder-source"
    after: "6d73bf0fd5487f082de7c5adeef88b73e8b3e34e6c699162681daa1eaff9f585"
    decision: same-version
  - root: "event:bob-memory/review-request"
    previous: null
    after: "f27c74f45875d09bcaff3485d9935db86eb3f2ac09e00617e7a6b5c3e535825c"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-24-todo-reminder-source"
    after: "e7194a522e430f6b8fbd553bfc73545722bf9e022ca5c194434babe313c1239c"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-24-todo-reminder-source"
    after: "ddf850cefd1b8a04d56bd066802ffa57d92cc4f9f63f324eb59cd939bab7b1be"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-24-todo-reminder-source"
    after: "e77a2725606eae37c40fe9e464bda4f1a4f51f8be7bbfdb9dfb6418632cb1447"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

仍为 Session 格式 V4。当前读取方保留所有已有的来源类型和事件字段。已发布的 V4 读取方接受用户消息和开发者消息中非空的未知来源类型，保留其 snapshot 元数据和文本，并正常推导模型历史；同样的来源对象可以出现在排队的 inbox 消息或标题请求消息中，不改变事件判别字段、header 或已有来源的含义。bob-memory/review-request 事件记录一次不会进入 Session 模型可见内容的后台请求；不认识该事件类型的构建会像对待其他未知必需事件一样拒绝该 Session，而写入此记录的每个构建都认识该类型。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/account/bob-memory/tests/ packages/session/session-format-v3-to-v4/tests/attribution.spec.ts packages/session/session-format-v3-to-v4/tests/message-sources.spec.ts（6 个文件，75 个测试通过）。

<a id="dev-note"></a>
## 开发备注

无。
