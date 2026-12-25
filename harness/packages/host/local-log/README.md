---
description: "Write the Host's log records to a detailed and a key-event local log kept for 14 days, so what the application did on this machine can be read afterwards."
kind: "package-reference"
---

# @deepseek-ai/dsh-local-log

English | [中文](README.zh.md)

## Summary

Record what the application did on this machine. Every plugin already reports through `ctx.logger`; product profiles mount no console exporter, so those records were lost. This plugin appends them to daily files in `state/local-log` under the Harness home, in two categories: a detailed log with every record, and a key-event log with only events such as signing in, signing out, and losing the session. Both are kept for 14 days and never leave this machine. The desktop shell writes to the same files.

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
| `retentionDays` | `14` | Days of files kept, today included. The first line of each day deletes older files. |
| `maxBytes` | `20971520` | Size at which one day's file of one category stops growing; its last line says so, and the next day starts a new file. |
| `level` | `info` | Least severe level recorded in the detailed log: `error`, `warn`, `info`, or `debug`. Key events are recorded at every setting. |

A line has the local time with its UTC offset, the level, the reporting plugin, and the message:

```text
2026-12-05T11:31:07.412+07:00 INFO  [bob-account] sign-in: puzzle answer accepted (pointer mouse, 128 samples over 1830 ms, answered in 412 ms)
```

A plugin records an operation with its own named logger: `ctx.logger('my-plugin').info('…')`. A record of the logger that `keyEventLogger(ctx, 'my-plugin')` from the `/key-event` entry returns is a key event: it goes to both logs. `LocalLog` from the `/file` entry writes the same files from a process that has no Host context, as the desktop shell does.

<a id="what-is-recorded"></a>
## What is recorded

| File | Category | Content |
|---|---|---|
| `detail-<date>.log` | Detailed log | Every `ctx.logger` record at or above `level`: warnings and errors of all plugins, and the operations plugins report at `info`; also every line of the desktop shell. |
| `key-<date>.log` | Key-event log | Key events, and the errors of all plugins. Each line is also in the detailed log. |

The date is the local date of the record. [`bob-account`](../../account/bob-account/README.md#local-log) reports sign-ins, failed sign-ins, sign-outs, and lost sessions as key events, and each sign-in step, session renewal, and model-access preparation to the detailed log; with `level: debug` it also reports every site request with its path, status and duration.

The desktop shell reports its start, the opening of the sign-in window and the workspace, quit requests, an unreadable credential key, and fatal errors as key events, and Host state changes and account state changes to the detailed log.

Earlier versions wrote `host.log` and `desktop.log`, each with a `.1` predecessor. These files are no longer written and are deleted 14 days after their last line.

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
- Expired files are deleted only while the application runs; after a longer pause the next start deletes them.
- The desktop shell always uses the default directory, retention, and size limit. A Host with a longer `retentionDays` in that directory loses the older files to it.
- The application has no page that shows or exports the files.

<a id="dev-note"></a>
### Dev Note

The line format, the daily files, and the retention live in `LocalLog` (`src/file.ts`) so the Host plugin and the desktop shell write the same files without sharing a process. Files are appended to and never renamed, because another process may be writing them.
