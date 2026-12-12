---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-10-bob-douyin-source

English | [中文](2026-12-10-bob-douyin-source.zh.md)

## Summary

Adds the bob-douyin-analysis message producer kind of the Douyin monitor plugin.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

This remains Session format V4. Current readers retain every existing source kind and event field. The Douyin monitor builds its analysis requests outside any Session, so no Session this build writes carries the kind. A Session that did would still read under released V4 readers, which accept nonempty unknown producer kinds in user and developer messages, preserve their snapshot metadata and text, and derive model history normally; the same source objects may occur in queued inbox or title-request messages without altering event discriminators, headers, or existing source meanings.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/account/bob-douyin (15 files, 343 tests passed); pnpm exec vitest run packages/session/session-format-v3-to-v4/tests/attribution.spec.ts packages/session/session-format-v3-to-v4/tests/message-sources.spec.ts (2 files, 12 tests passed).

<a id="dev-note"></a>
## Dev Note

None.
