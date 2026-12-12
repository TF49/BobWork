---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-10-bob-douyin-source

[English](2026-12-10-bob-douyin-source.md) | 中文

## 概述

新增抖音监控插件的 bob-douyin-analysis 消息来源类型。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-10-bob-douyin-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-08-bob-acceptance"
    after: "4415d41e04d8d5e949f50c3fc942e9fd8e91bed171f8074498051b6937d945dd"
    decision: same-version
  - root: "event:bob-acceptance/request"
    previous: "2026-12-08-bob-acceptance"
    after: "59c89b63d5a823a30a4cacd9d53694f7211bcdc7548c2790acc5891d83b624f1"
    decision: same-version
  - root: "event:bob-memory/review-request"
    previous: "2026-12-08-bob-acceptance"
    after: "6e261977cff99a9dfba32e7bc1577a5446fa91c4711a86db5dc9364f558b965a"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-08-bob-acceptance"
    after: "b3f625808a816a0c9c47822bfc43ae73e6b3a45c45089a1c7d17130c5091b0c1"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-08-bob-acceptance"
    after: "d8ee6e5ea49ee50d4bab09f6c2e2efb1fe1fa57de1f9fd5bd3c88ac38022ef41"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-08-bob-acceptance"
    after: "745e22c59014c083d49bbe5b267b19dec49ec48ed8af8ca12a1345057376ecd3"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

仍为 Session 格式 V4。当前读取方保留所有已有来源类型和事件字段。抖音监控在任何 Session 之外构建分析请求，因此本版本写入的 Session 都不带这个类型。即使某个 Session 带有它，已发布的 V4 读取方也能读取：它们接受用户消息和开发者消息中非空的未知来源类型，保留其快照元数据和文本，并正常推导模型历史；同样的来源对象也可能出现在排队的收件箱消息或标题请求消息中，不改变事件判别字段、头部或已有来源的含义。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/account/bob-douyin（15 个文件，343 个测试通过）；pnpm exec vitest run packages/session/session-format-v3-to-v4/tests/attribution.spec.ts packages/session/session-format-v3-to-v4/tests/message-sources.spec.ts（2 个文件，12 个测试通过）。

<a id="dev-note"></a>
## 开发备注

无。
