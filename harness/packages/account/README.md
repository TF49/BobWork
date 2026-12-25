---
description: "Package map for the DeepSeek account family: browser sign-in, the stored account grant, the request authentication that chooses between the account sign-in and the API key for every DeepSeek API request, and the import of DeepSeek website chats."
kind: "package-group"
---

# account/ — DeepSeek account

English | [中文](README.zh.md)

## Summary

The `account/` group signs the user in to DeepSeek through the system browser and keeps the account grant in the local credential store that [`credentials/`](../credentials/README.md) owns. Host consumers never read the token: `ctx.deepseekAuth` asks `ctx.deepseekAccount` for the credential of one request destination and hands the DeepSeek model routes and web providers its request headers, an invalidation for an HTTP 401, and a signal that aborts at sign-out. The same service releases the API key for consumers the key bills. Clients receive account state through the `account` Remote namespace without credentials.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

Two packages provide the account feature and DeepSeek request authentication, and a third imports the chats a user exported from the DeepSeek website. The `bob-*` packages are Bob Work's own account features over Bob API. Their READMEs cover day-to-day use, and the subsystem reference owns the exhaustive contracts.

| Package | Role | ctx key |
|---|---|---|
| [`deepseek-account/`](deepseek-account/README.md) | Browser sign-in, the stored grant, Platform profile, balance, and notification reads, and Host-only request credentials for allowed destinations | `ctx.deepseekAccount` |
| [`deepseek-auth/`](deepseek-auth/README.md) | Request authentication for every DeepSeek API consumer: orders the API key and the account sign-in by billing, binds each to its deployment, and releases request headers | `ctx.deepseekAuth` |
| [`deepseek-chat-import/`](deepseek-chat-import/README.md) | Import of DeepSeek website chats from General settings, from the signed-in account or an uploaded export, stored as Sessions in a chosen Workspace | `ctx.deepseekChatImport` |
| [`bob-account/`](bob-account/README.md) | Bob API sign-in with a username and password, the kept session, the bound model key, and the account's model routes | `ctx.bobAccount` |
| [`bob-usage/`](bob-usage/README.md) | Usage of the signed-in Bob API account: the request log, daily usage, CSV export, the cost of each task, and spending caps | `ctx.bobUsage` |
| [`bob-image/`](bob-image/README.md) | Image creation and editing under the Bob API model key: the `generate_images` tool and the image-generation skill | registers on `ctx.tools` |
| [`bob-memory/`](bob-memory/README.md) | Long-term memory of each project directory: memory files, memory tools, and the memory index in each conversation | `ctx.bobMemory` |
| [`bob-notify/`](bob-notify/README.md) | System notifications, results sent to WeCom, Feishu, and DingTalk group robots, and a DingTalk robot that stops running tasks | `ctx.bobNotify` |
| [`bob-skills/`](bob-skills/README.md) | Shipped skills and the signed GitHub skill library: install, update, removal, checks, and export | `ctx.bobSkills` |
| [`bob-acceptance/`](bob-acceptance/README.md) | Checks of delivered files by a separate model request, shown on a card under the turn | consumes `ctx.llm` |
| [`bob-douyin/`](bob-douyin/README.md) | Douyin content monitoring: a searchable video library, scheduled creator checks, transcription, and analysis | `ctx.bobDouyin` |

-----

<a id="related-documentation"></a>
## Related documentation

Start with the subsystem reference for the account contracts, then the credential store the grant lives in.

- [Account subsystem reference](../../docs/subsystems/account.md) — sign-in state, request credentials, the Platform session projection, and the generated Cordis surface.
- [Credentials subsystem reference](../../docs/subsystems/credentials.md) — the credential records the grant is stored in.
- [Capability seams](../../docs/capability-seams.md) — the Service Definition / Service Provider / Consumer split this family follows.
- [Generated configuration catalog](../../docs/config-catalog.md#deepseek-aidsh-deepseek-account) — every accepted field of the account service.

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
