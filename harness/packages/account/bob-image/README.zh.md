---
description: "用 Bob API 的模型 Key 创建和修改图片：每个 Agent 都能看到的 generate_images 工具、批量、参考图、内置的 image-generation Skill、模型选择与重试。"
kind: "package-reference"
---

# @deepseek-ai/dsh-bob-image

[English](README.md) | 中文

## 概述

通过已登录的 Bob API 账号创建和修改图片。本包注册 `generate_images` 工具，每个 Agent 都能看到它，因此模型不必先加载 Skill 就能处理任何作图请求。一次调用可以同时创建多张图片，既可以按文字生成，也可以基于参考图修改；每个失败的请求都会重试，图片保存在 Session 的工作目录。内置的 `image-generation` Skill 提供规划较大图片任务的方法。

## 目录

- [使用此包](#use-this-package)
- [工具](#the-tool)
- [Skill](#the-skill)
- [模型选择与重试](#model-choice-and-retries)
- [对接本地站点测试](#testing-against-a-local-site)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用此包

base bundle 以 `bob-image` 挂载本插件，与持有 Key 并发送请求的 [`bob-account`](../bob-account/README.zh.md) 并列：

```yaml
- id: bob-image
  name: '@deepseek-ai/dsh-bob-image'
```

| 配置字段 | 默认值 | 含义 |
|---|---|---|
| `modelPatterns` | `^gpt-image-2\.5(?:-|$)`、`^gpt-image-2(?:-|$)` | 按优先顺序排列的模型 ID 模式，写成正则表达式源码。请求使用 Key 列出的、被某个模式匹配的模型。 |
| `retries` | `3` | 一张图片的第一次请求失败后再发送的请求数。 |
| `retryDelayMs` | `2000` | 第一次重试前的等待时间；之后每次重试多等一倍，站点给出更长的 `Retry-After` 时以它为准，最长 30 秒。 |
| `requestTimeoutMs` | `300000` | 一次请求的期限。 |
| `maxImageBytes` | `33554432` | 接受的最大图片大小。 |
| `maxImages` | `8` | 一次调用最多创建的图片数，取值 1 到 16。 |
| `concurrency` | `4` | 一次调用中同时在途请求的图片数，取值 1 到 8。 |
| `maxReferences` | `4` | 一张图片最多引用的参考图数，取值 1 到 16。 |
| `maxUploadBytes` | `26214400` | 一次请求上传的参考图总大小上限。 |
| `outputDirectory` | `generated-images` | 写入图片的目录，相对于 Session 的工作目录。 |

插件需要 `tools`、`skills`、`fs`、`workingDirectory` 和 `bobAccount`。不是正则表达式的模型模式会在挂载时失败。

<a id="the-tool"></a>
## 工具

`generate_images` 只有一个参数 `images`，每张要创建的图片对应一项：

| 字段 | 含义 |
|---|---|
| `prompt` | 必填：新图片的描述，或者要做的修改以及必须保持不变的部分。 |
| `references` | 要修改或组合的 PNG、JPEG 或 WebP 文件路径，要修改的那张放在第一位。相对路径以 Session 的工作目录为基准。 |
| `size` | `auto` 或 `WIDTHxHEIGHT`，例如 `1024x1024`；只有给出时才发送。 |
| `quality` | `auto`、`low`、`medium` 或 `high`；只有给出时才发送。 |
| `file_name` | 建议的文件名，最多 64 个字符，可以带扩展名；第一个点之前的部分会被简化为小写字母、数字和连字符，保存的文件使用图片格式的扩展名。 |

在读取任何文件或发送任何请求之前，所有项都会先经过检查：没有任何项、超过 `maxImages` 项、提示词为空、尺寸格式错误、文件名超过 64 个字符或参考图超过 `maxReferences` 张的调用会立即失败。之后各项以最多 `concurrency` 个在途请求的方式运行，每一项单独成功或失败。没有参考图的项作为文生图请求发送。带参考图的项在 `maxUploadBytes` 之内通过 `ctx.fs` 读取参考图，并作为改图请求发送。用户附上的图片会连同它在附件存储中只读副本的路径一起交给模型，因此模型可以把这个路径作为参考图传入。

每张图片通过 `ctx.fs` 写入 `<outputDirectory>/<file_name>-<YYYYMMDD-HHMMSS>-<4 位十六进制>.<png|jpg|webp>`，不会覆盖已有文件。限制写入的文件系统会收到 Session 的沙箱策略。结果按顺序列出每一项的结果：绝对路径、模型、发送的请求数、字节大小、媒体类型，以及提供方报告时改写后的提示词；或者图片没有生成的原因。只有一张图片都没有生成时调用才会失败。单张图片保留它自己的失败；批量调用在所有失败共享同一个代码时以该代码报告每一项失败，代码不同时以 `IMAGE_FAILED` 报告。

<a id="the-skill"></a>
## Skill

Skill 目录把 `image-generation` 列为模型和用户都可以调用的内置 Skill。它的说明在 `assets/image-generation/SKILL.md`，涵盖单次调用用不到的规划：以第一张图作为参考图来保持一致的系列；每一轮都从上一轮结果开始的连续修改；对多张图做同一种修改；改图和图中文字的提示词写法；以及如何报告部分失败。它的描述告诉模型，只生成一两张图时直接调用工具。

<a id="model-choice-and-retries"></a>
## 模型选择与重试

`src/models.ts` 中的 `imageModelOrder()` 对 `ctx.bobAccount.listedModelIds()` 给出的候选排序：靠前的模式匹配到的模型在前，同一个模式的匹配中 ID 最短的在前。使用默认模式时，列出 `gpt-image-2.5`、`gpt-image-2.5-flare` 和 `gpt-image-2` 的 Key 得到的就是这个顺序。

`src/generate.ts` 中的 `generateImage()` 通过 `ctx.bobAccount.requestModelApi()` 发送每个请求，因此 Key 不会离开账号服务。文生图是带 JSON 请求体的 `POST /v1/images/generations`。改图是 `multipart/form-data` 请求体的 `POST /v1/images/edits`，其中的 `image[]` 部分按顺序携带参考图。两者都只请求一张图片。每次尝试依次使用下一个候选模型。

| 响应 | 处理 |
|---|---|
| 以 `b64_json` 或 HTTPS `url` 给出的图片 | 字节是 PNG、JPEG 或 WebP 图片且不超过 `maxImageBytes` 时接受；URL 在不带凭证的情况下下载。 |
| 没有响应，HTTP 408、409、425、429 或 5xx，响应中没有图片，下载失败 | 等待后重试，最多 `retries` 次。 |
| 其他 HTTP 4xx | 不再请求该模型；不等待，直接使用下一个候选。没有候选时这张图片以 `IMAGE_REFUSED` 失败。 |
| HTTP 401 或 403，没有登录的账号，没有保存的 Key | 这张图片立即以 `IMAGE_KEY_REFUSED`、`IMAGE_SIGNED_OUT` 或 `IMAGE_KEY_NOT_READY` 失败。 |

Key 没有列出任何候选时，图片在发送请求之前以 `IMAGE_NO_MODEL` 失败；参考图无法读取、不是 PNG、JPEG 或 WebP 图片，或参考图超过 `maxUploadBytes` 时以 `IMAGE_BAD_REFERENCE` 失败；所有尝试都失败时以 `IMAGE_FAILED` 和最后一次失败报告；图片超过 `maxImageBytes` 时以 `IMAGE_TOO_LARGE` 失败。每种失败都是 `BobImageError`，其消息告诉模型应当报告什么。

本地日志把每次没有得到图片的请求记为一条警告，包含图片在调用中的序号、请求序号、模型和原因；把每张保存的图片记为一条信息，包含路径、媒体类型、大小、模型、请求序号和参考图数量。日志既不包含提示词，也不包含 Key。

<a id="testing-against-a-local-site"></a>
## 对接本地站点测试

`bob-account` 的[模拟站点](../bob-account/README.zh.md#testing-against-a-local-site)为 `auto` 分组列出 `gpt-image-2` 和 `gpt-image-2.5-flare`，用一张 PNG 响应 `POST /v1/images/generations`，并在检查 `image[]` 部分之后用另一种颜色的 PNG 响应 `POST /v1/images/edits`。`MOCK_IMAGE_FAILS=<n>` 让前 `n` 个图片请求返回 HTTP 503，用来检验重试。

<a id="model-experience"></a>
## 模型体验

### generate_images

#### What the model sees

每个 Agent 的工具列表都声明 [generate_images schema](../../../docs/tool-catalog.zh.md#generate_images)。结果中每张图片一行：“Image saved to {path} ({media type}, {bytes} bytes; model {model}, attempt {n}).”，提供方报告改写后的提示词时后接 “Revised prompt: {text}”；或者 “Not created: {reason}”。包含多张图片的调用会给各行编号。失败的调用返回 `BobImageError` 消息，用站点自己的说法列出每一项失败，截断到 300 个字符。

#### Token effect

每个请求包含一份约 500 token 的工具 schema，每张图片产生一到两行结果。图片字节不会进入模型消息。

#### KV Cache effect

工具声明在挂载期间保持不变，位于缓存的前缀中。结果文本追加到历史，不会改写提示词前缀。

### image-generation skill

#### What the model sees

`dsh-tool-skill` 的 Skill 目录用 Skill 文件中的一行描述列出 `image-generation`，`skill(image-generation)` 返回该文件中的说明。

#### Token effect

Skill 被列出时每个请求一行目录，每次加载时一次说明，约 1,800 个字符。

#### KV Cache effect

目录行在挂载期间保持不变。Skill 结果追加到历史，不会改写提示词前缀。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 附上的图片从附件存储的规范化副本读取，它可能比原始上传的图片小。
- 改图发送整张图片；不支持用遮罩把修改限制在某个区域。
- 响应丢失的请求会再次发送，因此站点可能为一张从未收到的图片扣费。
- 图片在向提供方付费之后才保存。沙箱把工作目录设为只读时，这张图片会在生成之后失败。
- 批量运行期间工具不报告进度；所有图片都完成后结果才返回。
- Web 客户端把这次调用显示为普通的工具行；图片通过助手消息中的 Markdown 链接或 `present` 交付显示。
- 候选来自当前使用的 Key 的模型列表，因此所在分组没有配置的系列的 Key 无法创建图片。

<a id="dev-note"></a>
### 开发备注

`tests/tool.spec.ts` 在真实的 Skill 注册表、工具流水线和本地文件系统上运行 Skill 与工具，账号服务由测试控制，涵盖批量、并发和参考文件的改图。经过真实账号服务的请求路径已在桌面应用中对接模拟站点和真实站点验证。
