---
description: "Delivery checks of Bob Work: after a turn delivers files, a separate model request checks them against the user's request, lists evidence and sources, logs both in the Session, and shows a card under the turn."
kind: "package-reference"
---

# @deepseek-ai/dsh-bob-acceptance

English | [中文](README.zh.md)

## Summary

Check whether a finished turn delivered what the user asked for. After a completed top-level turn that wrote, edited, or presented files, one separate request asks a model, which sees only the request, the agent's closing report, and the delivered files, to list the requirements and judge each from the files with evidence and sources. The request and the verdict are Session log records, and the card under the turn shows them. The request counts toward the task's cost and is skipped once a spending cap is reached. A general Settings switch turns checks off.

## Table of Contents

- [Use this package](#use-this-package)
- [What is checked](#what-is-checked)
- [The check request](#the-check-request)
- [Session records](#session-records)
- [The card and the switch](#the-card-and-the-switch)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

The base bundle mounts the plugin as `bob-acceptance`; the headless bundle disables it:

```yaml
- id: bob-acceptance
  name: '@deepseek-ai/dsh-bob-acceptance'
```

| Config field | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Whether completed turns with delivered files are checked. The general Settings switch edits it, and it is read when a check starts. |
| `delayMs` | `3000` | Milliseconds after a completed turn before it is checked, so the turn's changed-file record is written first. |
| `maxFiles` | `20` | Most delivered files one check lists. |
| `maxFileBytes` | `16384` | Most bytes read of one delivered file. |
| `maxTotalBytes` | `98304` | Most bytes read of all delivered files of one check. |
| `maxMessageChars` | `8000` | Most characters kept of the request, of each earlier request, and of the closing report. |
| `maxEarlierRequests` | `3` | Most earlier user messages shown as context. |
| `maxChecks` | `12` | Most requirements one answer lists. |
| `maxTextChars` | `1000` | Most characters kept of the summary and of each text of a requirement. |
| `maxOutputTokens` | `4096` | Output-token cap of a check request. |
| `timeoutMs` | `180000` | Time limit of one check request. |
| `provider`, `model` | absent | Model route of check requests, set together. Absent: the route of the Session's latest request. |

The plugin needs `llm` and `workingDirectory`. It reads `workspaceChanges` for the changed files of a turn and `bobUsage` for the spending caps when they are mounted. Only one of `provider` and `model` fails at mount.

<a id="what-is-checked"></a>
## What is checked

The plugin follows the committed events of each top-level Session; subagent Sessions are not checked. A turn is checked when it ends with reason `completed`, it or an earlier turn has a user message, and it delivered at least one file. Delivered files, in this order and without repeats, are the files of `deliverables/presented` events, the files that successful `write`, `edit`, and `str_replace_editor` calls named (the path in the result's metadata when it is absolute), and the files of the turn's `workspace/changes` record. Relative paths resolve against the Session's working directory. A turn that answered no new user message, such as a continuation, is checked against the latest earlier one.

Checks run one at a time across Sessions. A turn that starts before the delay ends cancels the pending check of the turn before it, and a Session that closes records nothing more.

<a id="the-check-request"></a>
## The check request

The request goes to the configured route, or to the route of the Session's latest request, with purpose `bob-acceptance` and the Session's id, so that request accounting such as `bob-usage` counts it for the task. Before it is sent, `bobUsage.allowsSpending` is asked whether the route may spend; when a cap is reached, the turn is recorded as skipped without a request and without asking the user.

The request has a fixed system prompt and one user message with source `bob-acceptance`. The message holds the turn's user messages in `<request>`, earlier user messages in `<earlier_requests>`, the agent's last text in `<agent_report>`, and each delivered file in `<deliverables>` as a `<file>` with numbered lines. A file is read up to `maxFileBytes`, and all files together up to `maxTotalBytes`; a cut file ends at its last whole line and says that lines were left out. A binary, missing, unreadable file, a directory, or a file beyond the total is listed without content with the reason. Text that would close one of these tags early is escaped.

The answer must hold one JSON object with `verdict` (`pass`, `partial`, or `fail`), `summary`, and `checks`, each with `requirement`, `result` (`met`, `partial`, `unmet`, or `unknown`), `evidence`, and `sources`. Text around the object, such as a code fence, is ignored. Blank requirements are dropped, at most `maxChecks` checks and eight sources each are kept, and each text is cut to `maxTextChars`.

<a id="session-records"></a>
## Session records

| Event | When | Data |
|---|---|---|
| `bob-acceptance/request` | Right before the request is sent | `turn`, `files`, `route`, `system`, `messages`, `maxTokens`, `timeoutMs`: everything the model is sent. |
| `bob-acceptance/result` | When the check ends | `turn` and `outcome`: `checked` with the verdict, `failed` with `invalid-answer`, `request-failed`, or `timeout`, or `skipped` with `spending-cap`. |

Both records are logged only and never enter the Session's own model context. A check stopped by shutdown records no result.

<a id="the-card-and-the-switch"></a>
## The card and the switch

The client half reads both records through a turn Definition and adds a card to `conversation.chat.turnTail` at order 30, after the changed-files card. The card shows the verdict and summary; Show findings lists each requirement with its result, evidence, and sources, and a source that names an absolute or home-relative path opens that file. While a request has no result the card says the check is running; once `timeoutMs` and five more seconds have passed without a result, as after a restart, it says the check was interrupted. A failed or skipped check says why. A note says a separate model gave the verdict and can be wrong.

While the Host serves the `bob-acceptance` configuration, the general Settings page shows a switch at order 80 that writes `enabled`. The switch shows the value the Host accepted and says so when a save does not land.

<a id="model-experience"></a>
## Model Experience

### Delivery check

#### What the model sees

The check request is a separate request with purpose `bob-acceptance`: the fixed system prompt and one user message with the request, earlier requests, the closing report, and the delivered files. The Session's own requests see nothing of it.

#### Token effect

One request per checked turn, with the files' text up to `maxTotalBytes` (about 25,000 to 35,000 tokens at the default) plus the messages, and at most `maxOutputTokens` of output, billed to the account of the check route.

#### KV Cache effect

The check request shares no prefix with the Session's requests, and the Session's context is unchanged.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Turns are followed while the app runs; a turn that completed before it started, or whose delay was still running when it closed, is not checked.
- A file the agent changed through a shell command counts only when the turn's changed-file record includes it, which needs `workspace-changes` and a Git working tree.
- The checking model sees at most `maxTotalBytes` of the files and nothing else of the project; a requirement that depends on other files or on running the result is judged unknown or from the text alone.
- The verdict comes from a model and can be wrong; it is shown for the user to weigh, not acted on.
- A check runs after the turn ends and the agent does not see its result; fixing what it found takes a new message.

<a id="dev-note"></a>
### Dev Note

`tests/prompt.host.spec.ts` pins the system prompt and covers the request text and the parsing of answers. `tests/files.host.spec.ts` covers the byte limits and the files listed without content. `tests/checker.host.spec.ts` covers which turns are checked, the delivered files, failures, timeouts, spending caps, and shutdown, and `tests/plugin.host.spec.ts` covers the configuration and the optional services. The client specs cover the Definition, the card, the switch, and disposal. `tests/bob-acceptance.e2e.ts` boots the plugin through the Loader on the headless profile and checks a turn that writes a file.
