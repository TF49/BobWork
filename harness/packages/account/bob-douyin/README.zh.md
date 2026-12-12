---
description: "Bob Work 的抖音内容监控：本机上可搜索的抖音视频库，用用户自己的抖音登录定时检查博主，在后台下载、本地转写并分析每个新作品或分享链接。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-bob-douyin

[English](README.md) | 中文

## 概述

Bob Work 技能库里「抖音内容监控」和「抖音视频获取」两个技能的插件，和语音输入包、SenseVoice 模型一起安装。插件下载每个新作品或分享的作品，在本机转写音频，除非作品只是获取，否则请模型分析，全部存进抖音视频库，抖音页面和 `douyin_*` 工具都从这里检索。博主主页在内置浏览器里用用户自己的抖音登录打开；登录和安全验证都由用户自己完成。

## 目录

- [使用本包](#use-this-package)
- [视频库](#the-library)
- [处理一个作品](#processing-a-work)
- [监控博主](#monitoring-creators)
- [工具](#the-tools)
- [安装检查](#install-checks)
- [抖音页面](#the-douyin-page)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发说明](#dev-note)

<a id="use-this-package"></a>
## 使用本包

技能从 GitHub Release 的 tgz 安装本包，用包里自带的补丁挂载：

```yaml
- id: bob-douyin
  name: '@deepseek-ai/dsh-bob-douyin'
  config:
    root: !!js dshPath('data', 'bob-douyin')
```

| 配置项 | 默认值 | 含义 |
|---|---|---|
| `root` | 必填 | 视频库数据库所在的绝对目录；没设 `mediaDir` 时视频也放这里。 |
| `mediaDir` | `''` | 下载视频的绝对目录；空表示 `<root>/media`。 |
| `maxMediaBytes` | 10 GiB | 最多保留的视频字节数；超过后删除最旧作品的视频，文字和分析保留。 |
| `maxVideoBytes` | 1 GiB | 单个视频的最大字节数。 |
| `downloadTimeoutMs`、`mediaFreshMs` | `600000`、`240000` | 一次下载的时限；视频地址超过这个时长就重新解析。 |
| `detailUrl`、`feedUrls`、`mobileUserAgent`、`appUserAgent` | 抖音公开接口 | 单条作品解析用的接口和 User-Agent。 |
| `detailTimeoutMs`、`feedTimeoutMs`、`feedDelayMs`、`resolveBudgetMs` | `6000`、`4000`、`750`、`20000` | detail 和 feed 竞速的时间设置。 |
| `shareHosts`、`mediaHosts`、`maxRedirects`、`referer` | 抖音域名、`6` | 分享链接和视频允许的域名、跟随的跳转次数、下载用的 Referer。 |
| `postPatterns`、`detailPatterns` | `/aweme/v1/web/aweme/post/`、`/aweme/v1/web/aweme/detail/` | 在内置浏览器里读取的页面请求地址片段。 |
| `pageTimeoutMs`、`pageScrolls`、`maxCaptureBytes` | `45000`、`1`、8 MiB | 浏览器读一个页面的限制。 |
| `intervals`、`defaultIntervalHours` | `[1, 3, 6, 12, 24]`、`6` | 可选的检查间隔（小时）和默认值。 |
| `defaultMaxPerCheck`、`maxPerCheckLimit` | `5`、`30` | 一次检查最多加入队列的新作品数，以及它的上限；也是 `douyin_fetch` 的 `limit` 的默认值和上限。 |
| `jitter`、`minCheckGapMs`、`verifyCooldownMs` | `0.1`、`60000`、3 小时 | 检查时间的随机偏移、两次检查的最小间隔、遇到验证页后的等待时间。 |
| `retryDelaysMs` | `[60000, 300000, 1800000]` | 作品处理失败后每次重试前的等待时间。 |
| `maxChunkMs`、`speechProvider`、`speechLanguage` | `30000`、`sensevoice-local`、不设 | 转写时每段音频的长度、识别提供方、语言提示。 |
| `afconvert`、`avconvert` | macOS 上为 `/usr/bin/…`，其他平台为 `''` | 音频转换程序。 |
| `revealCommand` | macOS 上为 `/usr/bin/open`，其他平台为 `''` | 用 `-R` 在文件管理器中显示视频的程序；为空时不提供这个操作。 |
| `analysisProvider`、`analysisModel` | 不设 | 分析用的模型线路，要一起设置；不设时用新对话的默认模型。 |
| `analysisMaxTokens`、`analysisTimeoutMs`、`maxTranscriptChars` | `4096`、`240000`、`12000` | 一次分析请求的限制。 |
| `toolWaitMs`、`maxSearchResults` | `900000`、`20` | `douyin_analyze` 和 `douyin_fetch` 的最长等待时间；一次搜索最多返回的作品数。 |
| `notify` | `true` | 监控作品分析完成、需要登录时是否发系统通知。 |

服务需要 `tools` 和 `llm`；`siteBrowser`、`speechToText`、`agentDefaultModel`、`systemNotifier`、`bobSkills` 存在时才使用。`root` 是相对路径、`analysisProvider` 和 `analysisModel` 只设了一个、域名列表为空、`intervals` 里没有 `defaultIntervalHours` 时，挂载失败。服务是 `ctx.bobDouyin`，Remote 命名空间是 `bobDouyin`；所有 Remote 方法只允许本人调用。

<a id="the-library"></a>
## 视频库

`<root>/douyin.sqlite`（WAL，只有本人可读写，`SCHEMA_VERSION` 为 1）有 `works`、`analyses`（每次分析一行，最新一行是作品的分析）、`creators`、`queue` 和 `monitor_runs`（最近 1000 次检查）几张表。每个作品保存分享文案和链接、douyin.com 上的页面、解析到的视频地址、下载后的视频路径、带分段时间的文案、状态，以及处理时是否要做分析（`wants_analysis`）。检索通过 `@deepseek-ai/dsh-util-fts-text` 合并两张 FTS5 表的结果：一张 `unicode61`（中文先切成二字），一张 `trigram`，覆盖标题、作者、文案、分析和标签。视频放在 `<媒体目录>/<aweme_id>/video.mp4`，超过 `maxMediaBytes` 时删除最旧作品的视频。

<a id="processing-a-work"></a>
## 处理一个作品

同一时间只处理一个作品，用户给的链接排在监控发现的作品前面。再次粘贴库里已有作品的链接不会重新分析：已分析的作品原样返回，失败的重新排队，排队中的移到监控发现的作品前面；要重新分析请用 `retry`。只获取的作品拿到文案就结束，状态为 `done`，没有分析；之后用 `douyin_analyze`，或者带重新分析的 `retry`，就会分析它，不再重新转写。视频地址超过 `mediaFreshMs` 就重新解析：按用户的解析规则让公开的 detail 和 feed 接口竞速；都拒绝时，在已登录的浏览器里读作品页。下载支持 Range 续传，带 Referer，跳转后仍检查视频域名白名单和大小上限。`afconvert` 输出 16 kHz 单声道 PCM（容器不支持时先经过 `avconvert`）；音频在每个 `maxChunkMs` 之前最安静的位置切开，逐段交给 `speechProvider` 转写。没有音轨的视频只根据标题分析。分析请求把标题和文案标明为资料，要求返回 JSON：摘要、开头钩子和评分、带时间的内容结构、金句、情绪、人群、选题和标签；不符合格式的回答会再请求修正一次。失败的步骤按 `retryDelaysMs` 重试；重启后继续处理被打断的作品。

<a id="monitoring-creators"></a>
## 监控博主

博主可以用 douyin.com/user 主页链接或主页的分享链接添加。同一时间只检查一个博主，两次检查至少隔 `minCheckGapMs`，每个博主按自己的间隔加 `jitter` 检查。每次检查先看抖音浏览器配置里有没有 `sessionid` cookie：没有时把博主标为需要登录，并发一次通知请用户在抖音页面登录。已登录时在隐藏窗口加载博主主页，记录页面自己发出的作品列表请求的返回，请求由抖音自己签名；拿不到时逐个解析页面里的视频链接。遇到验证页时标记博主，等待 `verifyCooldownMs`。新作品最多取博主设置的 `maxPerCheck` 条最新的加入队列，所以第一次检查只取最近几条。只在 Bob Work 运行时检查；启动后会补查超期的博主。

<a id="the-tools"></a>
## 工具

| 工具 | 作用 |
|---|---|
| `douyin_analyze` | 从分享文案添加作品，最多等 `toolWaitMs` 拿到文案和分析。 |
| `douyin_fetch` | 只获取、不分析，最多等 `toolWaitMs`：`share` 给一个作品，或者 `creator` 给博主主页，读一次主页，取最新的 `limit` 个作品。读博主主页需要内置浏览器，并通过 `tools/pre-execute` 请用户确认；不会因此监控这位博主；定时检查正在运行时会被拒绝。博主主页的结果把 `maxTranscriptChars` 平分给各个作品。 |
| `douyin_search` | 检索视频库；查询为空时列出最新的作品。 |
| `douyin_get` | 返回一个作品的链接、文案（截到 `maxTranscriptChars`）和分析。 |
| `douyin_monitor_list` | 列出监控中的博主、状态和下次检查时间。 |
| `douyin_monitor_add` | 添加博主；`tools/pre-execute` 监听器每次都请用户确认。 |

<a id="install-checks"></a>
## 安装检查

有 `ctx.bobSkills` 时，插件为安装它的每个技能（`douyin-monitor` 和 `douyin-fetch`）注册同样的检查项：本地语音识别（模型就绪后转写一秒静音；修复按钮下载模型）、`afconvert`、内置浏览器、连接 douyin.com、抖音登录（只算警告；修复按钮打开登录窗口）。

<a id="the-douyin-page"></a>
## 抖音页面

侧栏的「抖音监控」页面包括：视频库（粘贴框、搜索和筛选）、博主监控（含登录状态横幅）、任务队列，以及作品详情（文案、分析、复制和导出 Markdown、在访达中显示视频、分析只获取的作品或重新分析、删除）。添加博主的表单只提供服务接受的检查间隔和数量；只有设置了 `revealCommand` 时才显示「在访达中显示」。

<a id="model-experience"></a>
## 模型体验

### 抖音工具

#### 模型看到什么

每次请求里都有六个 `douyin_*` 工具的定义。结果是纯文本：作品 id、链接、作者、标题、发布时间、互动数、状态，`<transcript>` 标签里的文案，以及 Markdown 格式的分析；搜索结果每行一个作品。

#### Token 影响

每次请求约 950 个 token 的工具定义。`douyin_analyze` 或 `douyin_get` 的结果最多带 `maxTranscriptChars` 字的文案，加上约 500 个 token 的分析；`douyin_fetch` 的结果合计最多带 `maxTranscriptChars` 字的文案。

#### KV Cache 影响

工具定义在挂载期间不变，位于缓存前缀里。结果追加到历史中。

### 分析请求

#### 模型看到什么

不属于任何 Session 的后台请求，用途为 `bob-douyin-analysis`：固定的中文系统提示词，加一条用户消息，`<video>` 标签里是标题、作者和带时间的文案。

#### Token 影响

每个作品输入最多 `maxTranscriptChars` 字文案，输出最多 `analysisMaxTokens`；需要修正时翻倍。

#### KV Cache 影响

系统提示词在各作品之间是相同的前缀；其余部分每次都是新的。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 只支持 macOS：提取音频用的是 `afconvert`，Windows 需要另一个转换程序。
- 图文作品只根据标题分析，不下载图片。
- 抖音页面和接口改版可能让抓取的地址片段和公开接口失效；两者都在配置里，页面链接是备用方案。
- 分析请求不在 Session 日志里；保存的分析和文案就是记录。
- 文案时间按每段（最长 `maxChunkMs`）记录，不是逐句。
- 抖音页面不播放视频，只能在访达中显示视频文件。

<a id="dev-note"></a>
### 开发备注

`tests/*.host.spec.ts` 覆盖解析、存储与检索、视频下载与音频、分析提示词与回答、博主检查、工具，以及用假浏览器、假语音、假模型服务跑的服务本身；`tests/*.client.spec.tsx` 覆盖页面。
