---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-07-bob-memory-sources

English | [中文](2026-12-07-bob-memory-sources.zh.md)

## Summary

Adds the bob-memory and bob-memory-review message producer kinds and the bob-memory/review-request event of the project memory plugin.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

This remains Session format V4. Current readers retain every existing source kind and event field. Released V4 readers accept nonempty unknown producer kinds in user and developer messages, preserve their snapshot metadata and text, and derive model history normally; the same source objects may occur in queued inbox or title-request messages without altering event discriminators, headers, or existing source meanings. The bob-memory/review-request event records a background request that never enters the Session's model-visible surface; a build that does not know the event type refuses the Session as it does for any other unknown required event, and every build containing this record knows the type.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/account/bob-memory/tests/ packages/session/session-format-v3-to-v4/tests/attribution.spec.ts packages/session/session-format-v3-to-v4/tests/message-sources.spec.ts (6 files, 75 tests passed).

<a id="dev-note"></a>
## Dev Note

None.
