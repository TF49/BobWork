---
description: "Douyin content monitoring for Bob Work: a searchable Douyin video library on this computer, scheduled checks of creators through the user's own Douyin sign-in, and background download, local transcription, and analysis of each new or shared work."
kind: "package-bundle"
---

# @deepseek-ai/dsh-bob-douyin

English | [中文](README.zh.md)

## Summary

The plugin of the 抖音内容监控 (Douyin content monitoring) and 抖音视频获取 (Douyin video fetch) skills in Bob Work's skill library, installed with the voice input bundle and the SenseVoice model. It downloads each new or shared work, transcribes its audio on this computer, asks a model for an analysis unless the work was only fetched, and keeps everything in a Douyin library that the Douyin page and the `douyin_*` tools search. Creator pages open in the built-in browser with the user's own Douyin sign-in; the user signs in and passes verifications themself.

## Table of Contents

- [Use this package](#use-this-package)
- [The library](#the-library)
- [Processing a work](#processing-a-work)
- [Monitoring creators](#monitoring-creators)
- [The tools](#the-tools)
- [Install checks](#install-checks)
- [The Douyin page](#the-douyin-page)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

The skill installs the package from its GitHub release tgz and mounts it with its own patch:

```yaml
- id: bob-douyin
  name: '@deepseek-ai/dsh-bob-douyin'
  config:
    root: !!js dshPath('data', 'bob-douyin')
```

| Config field | Default | Meaning |
|---|---|---|
| `root` | required | Absolute directory of the library database and, unless `mediaDir` is set, the videos. |
| `mediaDir` | `''` | Absolute directory of downloaded videos; empty means `<root>/media`. |
| `maxMediaBytes` | 10 GiB | Most bytes of videos kept; the oldest works' videos are deleted beyond it, their text and analyses stay. |
| `maxVideoBytes` | 1 GiB | Most bytes of one video. |
| `downloadTimeoutMs`, `mediaFreshMs` | `600000`, `240000` | Time limit of a download; age after which a media address is resolved again. |
| `detailUrl`, `feedUrls`, `mobileUserAgent`, `appUserAgent` | Douyin's public endpoints | Endpoints and User-Agents of single-work resolution. |
| `detailTimeoutMs`, `feedTimeoutMs`, `feedDelayMs`, `resolveBudgetMs` | `6000`, `4000`, `750`, `20000` | Timing of the detail/feed race. |
| `shareHosts`, `mediaHosts`, `maxRedirects`, `referer` | Douyin hosts, `6` | Hosts a share link and media may use, redirects followed, download Referer. |
| `postPatterns`, `detailPatterns` | `/aweme/v1/web/aweme/post/`, `/aweme/v1/web/aweme/detail/` | URL substrings of the page answers read in the built-in browser. |
| `pageTimeoutMs`, `pageScrolls`, `maxCaptureBytes` | `45000`, `1`, 8 MiB | Limits of one browser page read. |
| `intervals`, `defaultIntervalHours` | `[1, 3, 6, 12, 24]`, `6` | Check intervals offered, in hours, and the default. |
| `defaultMaxPerCheck`, `maxPerCheckLimit` | `5`, `30` | New works one check queues, and its ceiling; also the default and ceiling of `douyin_fetch`'s `limit`. |
| `jitter`, `minCheckGapMs`, `verifyCooldownMs` | `0.1`, `60000`, 3 h | Random spread of check times, least gap between checks, wait after a verification page. |
| `retryDelaysMs` | `[60000, 300000, 1800000]` | Delays before the retries of a failed work. |
| `maxChunkMs`, `speechProvider`, `speechLanguage` | `30000`, `sensevoice-local`, absent | Audio stretch length, provider, and language hint of transcription. |
| `afconvert`, `avconvert` | `/usr/bin/…` on macOS, else `''` | Audio converters. |
| `revealCommand` | `/usr/bin/open` on macOS, else `''` | Program that shows a video in the file manager with `-R`; empty turns the action off. |
| `analysisProvider`, `analysisModel` | absent | Model route of analyses, set together; absent: the default model of new conversations. |
| `analysisMaxTokens`, `analysisTimeoutMs`, `maxTranscriptChars` | `4096`, `240000`, `12000` | Limits of one analysis request. |
| `toolWaitMs`, `maxSearchResults` | `900000`, `20` | How long `douyin_analyze` and `douyin_fetch` wait; most works one search returns. |
| `notify` | `true` | Whether finished monitor works and sign-in problems show a system notification. |

The service needs `tools` and `llm`; it reads `siteBrowser`, `speechToText`, `agentDefaultModel`, `systemNotifier`, and `bobSkills` when they exist. A relative `root`, only one of `analysisProvider` and `analysisModel`, empty host lists, or a `defaultIntervalHours` missing from `intervals` fails at mount. The service is `ctx.bobDouyin`, and its Remote namespace is `bobDouyin`; every Remote method is owner-only.

<a id="the-library"></a>
## The library

`<root>/douyin.sqlite` (WAL, owner-only, `SCHEMA_VERSION` 1) holds `works`, `analyses` (one row per analysis; the latest is the work's), `creators`, `queue`, and `monitor_runs` (the last 1,000 checks). A work keeps its share text and link, its douyin.com page, the media addresses it was resolved with, the downloaded video's path, the transcript with per-stretch times, its status, and whether its processing ends with an analysis (`wants_analysis`). Search fuses an FTS5 `unicode61` table over two-character Chinese pieces and a `trigram` table, through `@deepseek-ai/dsh-util-fts-text`, over captions, authors, transcripts, analyses, and tags. Videos live under `<media>/<aweme_id>/video.mp4`; beyond `maxMediaBytes` the oldest works' videos are deleted.

<a id="processing-a-work"></a>
## Processing a work

One work runs at a time; links run before monitor finds. A link to a work already in the library does not analyze it again: an analyzed work is returned as it is, a failed one is queued again, and a queued one moves ahead of monitor finds; `retry` re-analyzes on request. A work only fetched stops after its transcript and is `done` without an analysis; `douyin_analyze`, or `retry` with re-analysis, analyzes it later, without transcribing it again. A work whose media address is older than `mediaFreshMs` is resolved again: the public detail and feed endpoints race as in the user's resolution rules, and when they refuse, the work's page is read in the signed-in browser. The video downloads with Range resumption, a Referer, the media host allowlist checked after redirects, and the size cap. `afconvert` writes 16 kHz mono PCM (through `avconvert` when the container needs it); the audio is cut at the quietest frame before each `maxChunkMs` and each stretch is transcribed by `speechProvider`. A video without audio is analyzed from its caption. The analysis request marks the caption and transcript as data and asks for JSON with a summary, the opening hook and its score, the structure with times, quotes, emotion, audience, topics, and tags; an answer that fails the schema gets one repair request. A failed step retries after `retryDelaysMs`; a restart continues interrupted works.

<a id="monitoring-creators"></a>
## Monitoring creators

A creator is added from a douyin.com/user page or a share link of one. One creator is checked at a time, at least `minCheckGapMs` apart, each at its interval with `jitter`. A check first reads the Douyin profile's `sessionid` cookie: without it the creator is marked as needing sign-in and one notification asks the user to sign in on the Douyin page. Otherwise the creator's page loads in the hidden window and the work list answers the page requests itself are recorded, so Douyin signs its own requests; without them the page's video links are resolved one by one. A verification page marks the creator and waits `verifyCooldownMs`. New works, at most the creator's `maxPerCheck` newest, are queued; a first check therefore takes only the latest works. Checks run only while Bob Work runs; an overdue creator is checked after start.

<a id="the-tools"></a>
## The tools

| Tool | Does |
|---|---|
| `douyin_analyze` | Adds a work from a share text and waits up to `toolWaitMs` for its transcript and analysis. |
| `douyin_fetch` | Fetches without analysis, waiting up to `toolWaitMs`: one work from `share`, or the `limit` newest works of a creator page read once from `creator`. Reading a creator page needs the built-in browser and the user's approval through `tools/pre-execute`, does not monitor the creator, and is refused while a scheduled check runs. A result from a creator page splits `maxTranscriptChars` among its works. |
| `douyin_search` | Searches the library; an empty query lists the newest works. |
| `douyin_get` | Returns one work's link, transcript (cut at `maxTranscriptChars`), and analysis. |
| `douyin_monitor_list` | Lists monitored creators with their state and next check. |
| `douyin_monitor_add` | Adds a creator; a `tools/pre-execute` listener asks the user to approve every call. |

<a id="install-checks"></a>
## Install checks

With `ctx.bobSkills`, the plugin registers the same checks for each skill that installs it, `douyin-monitor` and `douyin-fetch`: local speech recognition (a ready model transcribes one second of silence; repair downloads the model), `afconvert`, the built-in browser, a connection to douyin.com, and the Douyin sign-in (a warning; repair opens the sign-in window).

<a id="the-douyin-page"></a>
## The Douyin page

The sidebar's 抖音监控 page has the library with a paste box, search, and filters; the creators with the sign-in banner; the queue; and a work's detail with the transcript, the analysis, Markdown copy and export, showing the video in Finder, analysis of a work only fetched or re-analysis, and deletion. The add-creator form offers the intervals and counts the service accepts, and the Finder action appears only when `revealCommand` is set.

<a id="model-experience"></a>
## Model Experience

### Douyin tools

#### What the model sees

The schemas of the six `douyin_*` tools in every request. Results are plain text: a work's id, link, author, caption, publish time, counts, status, transcript inside `<transcript>` tags, and its analysis as Markdown; a search lists one work per line.

#### Token effect

About 950 tokens of tool schemas in every request. A `douyin_analyze` or `douyin_get` result carries up to `maxTranscriptChars` of transcript plus about 500 tokens of analysis; a `douyin_fetch` result carries up to `maxTranscriptChars` of transcript in all.

#### KV Cache effect

The declarations are static for the mount lifetime and sit in the cached prefix. Results append to history.

### Analysis requests

#### What the model sees

Background requests outside any Session, purpose `bob-douyin-analysis`: a fixed Chinese system prompt and one user message with the caption, author, and timed transcript inside `<video>` tags.

#### Token effect

Up to `maxTranscriptChars` of transcript in, `analysisMaxTokens` out, per work; a repair doubles it.

#### KV Cache effect

The system prompt is a stable prefix across works; each request is otherwise new.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- macOS only: audio extraction uses `afconvert`; Windows needs another converter.
- Image posts are analyzed from their caption; their images are not downloaded.
- Douyin page and API changes can break the captured URL patterns and the public endpoints; both are configuration, and the page links are a fallback.
- Analysis requests are not in a Session log; the stored analysis and transcript are their record.
- Transcript times are per stretch of up to `maxChunkMs`, not per sentence.
- The Douyin page plays no video; the video is shown in Finder.

<a id="dev-note"></a>
### Dev Note

`tests/*.host.spec.ts` cover resolution, the store and search, media download and audio, the analysis prompt and answer, creator checks, the tools, and the service with fake browser, speech, and model services; `tests/*.client.spec.tsx` cover the page.
