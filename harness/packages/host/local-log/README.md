---
description: "Write the Host's log records to a size-limited local file, so the key operations of the application on this machine can be read afterwards."
kind: "package-reference"
---

# @deepseek-ai/dsh-local-log

English | [中文](README.zh.md)

## Summary

Record what the application did on this machine. Every plugin already reports through `ctx.logger`; product profiles mount no console exporter, so those records were lost. This plugin appends them to `state/local-log/host.log` under the Harness home. The desktop shell writes its own `desktop.log` beside it with the same file class.

## Table of Contents

- [Use this package](#use-this-package)
- [What is recorded](#what-is-recorded)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

The base bundle mounts the plugin as `local-log`; the headless bundle turns it off.

```yaml
- id: local-log
  name: '@deepseek-ai/dsh-local-log'
```

| Config field | Default | Meaning |
|---|---|---|
| `directory` | `$DSH_HOME/state/local-log` | Directory of the log files. It is created for the owner only. |
| `maxBytes` | `5242880` | Size at which `host.log` becomes `host.log.1` and a new file starts. One predecessor is kept. |
| `level` | `info` | Least severe level recorded: `error`, `warn`, `info`, or `debug`. |

A line has the local time with its UTC offset, the level, the reporting plugin, and the message:

```text
2026-12-05T11:31:07.412+07:00 INFO  [bob-account] sign-in: puzzle answer accepted (pointer mouse, 128 samples over 1830 ms, answered in 412 ms)
```

A plugin records a key operation with its own named logger: `ctx.logger('my-plugin').info('…')`. `LocalLogFile` from the `/file` entry writes the same line format from a process that has no Host context, as the desktop shell does.

<a id="what-is-recorded"></a>
## What is recorded

`host.log` holds every `ctx.logger` record at or above `level`: warnings and errors of all plugins, and the operations plugins report at `info`. [`bob-account`](../../account/bob-account/README.md) reports each sign-in step, session renewal, sign-out, and model-access preparation there; with `level: debug` it also reports every site request with its path, status and duration.

`desktop.log` holds the desktop shell's start, Host state changes, sign-in window and workspace transitions, account sign-out and expiry, quit requests, and fatal errors.

The files are written with owner-only permissions. Writers must keep passwords, cookies, tokens and model keys out of their messages; this plugin does not filter them.

<a id="model-experience"></a>
## Model Experience

None, as the plugin writes log records to a file and registers nothing model-facing.

#### KV Cache effect

No model request prefix changes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Records logged before the plugin mounts are not written.
- A write failure stops recording until the next start; the reason is printed to standard error once.
- The application has no page that shows or exports the files.

<a id="dev-note"></a>
### Dev Note

The line format and the rotation live in `LocalLogFile` (`src/file.ts`) so the Host plugin and the desktop shell write the same files without sharing a process.
