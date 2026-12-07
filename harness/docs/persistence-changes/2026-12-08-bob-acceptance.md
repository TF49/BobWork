---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-08-bob-acceptance

English | [中文](2026-12-08-bob-acceptance.zh.md)

## Summary

Adds the bob-acceptance message producer kind and the bob-acceptance/request and bob-acceptance/result events of the delivery check plugin.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

This remains Session format V4. Current readers retain every existing source kind and event field. Released V4 readers accept nonempty unknown producer kinds in user and developer messages, preserve their snapshot metadata and text, and derive model history normally; the same source objects may occur in queued inbox, title-request, or memory-review messages without altering event discriminators, headers, or existing source meanings. The bob-acceptance source is written only inside the bob-acceptance/request record and never in a message of the Session's model-visible surface. The two new events record a separate check request and its outcome; a build that does not know the event types refuses the Session as it does for any other unknown required event, and every build containing this record knows the types.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/account/bob-acceptance/tests/ packages/session/session-format-v3-to-v4/tests/attribution.spec.ts packages/session/session-format-v3-to-v4/tests/message-sources.spec.ts (10 files, 57 tests passed); pnpm exec vitest run --config vitest.e2e.config.ts packages/account/bob-acceptance/tests/bob-acceptance.e2e.ts (1 test passed).

<a id="dev-note"></a>
## Dev Note

None.
