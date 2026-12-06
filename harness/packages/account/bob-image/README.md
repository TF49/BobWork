---
description: "Create and edit images under the Bob API model key: the generate_images tool every Agent sees, batches, reference images, the bundled image-generation skill, model choice, and retries."
kind: "package-reference"
---

# @deepseek-ai/dsh-bob-image

English | [中文](README.zh.md)

## Summary

Create and edit images through the signed-in Bob API account. The package registers the `generate_images` tool, which every Agent sees, so the model can answer any request for a picture without loading a skill first. One call creates several images at the same time, from text or from reference images, retries each failed request, and saves the images in the Session's working directory. The bundled `image-generation` skill holds guidance for planning larger image work.

## Table of Contents

- [Use this package](#use-this-package)
- [The tool](#the-tool)
- [The skill](#the-skill)
- [Model choice and retries](#model-choice-and-retries)
- [Testing against a local site](#testing-against-a-local-site)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

The base bundle mounts the plugin as `bob-image`, beside [`bob-account`](../bob-account/README.md), which owns the key and sends the requests:

```yaml
- id: bob-image
  name: '@deepseek-ai/dsh-bob-image'
```

| Config field | Default | Meaning |
|---|---|---|
| `modelPatterns` | `^gpt-image-2\.5(?:-|$)`, `^gpt-image-2(?:-|$)` | Model ID patterns in order of preference, as regular expression sources. A request uses the models the key lists that a pattern matches. |
| `retries` | `3` | Requests sent for one image after the first one fails. |
| `retryDelayMs` | `2000` | Wait before the first retry; each later retry waits one more multiple, and a longer `Retry-After` from the site wins, up to 30 seconds. |
| `requestTimeoutMs` | `300000` | Deadline of one request. |
| `maxImageBytes` | `33554432` | Largest image accepted. |
| `maxImages` | `8` | Images one call may create, from 1 to 16. |
| `concurrency` | `4` | Images of one call whose requests are in flight at the same time, from 1 to 8. |
| `maxReferences` | `4` | Reference images one image may name, from 1 to 16. |
| `maxUploadBytes` | `26214400` | Largest total size of the reference images one request uploads. |
| `outputDirectory` | `generated-images` | Directory the images are written to, relative to the Session's working directory. |

The plugin needs `tools`, `skills`, `fs`, `workingDirectory`, and `bobAccount`. A model pattern that is not a regular expression fails at mount.

<a id="the-tool"></a>
## The tool

`generate_images` takes one argument, `images`, with one item per image to create:

| Item field | Meaning |
|---|---|
| `prompt` | Required description of the new image, or of the change and what must stay as it is. |
| `references` | Paths of PNG, JPEG, or WebP files to edit or combine, the one to change first. Relative paths use the Session's working directory. |
| `size` | `auto` or `WIDTHxHEIGHT`, such as `1024x1024`; sent only when given. |
| `quality` | `auto`, `low`, `medium`, or `high`; sent only when given. |
| `file_name` | Suggested file name of at most 64 characters, with or without an extension; the part before its first dot is reduced to lowercase letters, digits, and hyphens, and the saved file gets the extension of the image format. |

Every item is checked before any file is read or request sent: a call with no item, more than `maxImages` items, an empty prompt, a malformed size, a file name longer than 64 characters, or more than `maxReferences` references fails at once. The items then run with at most `concurrency` requests in flight, and each one fails or succeeds alone. An item without references is sent as a generation from text. An item with references reads them through `ctx.fs` within `maxUploadBytes` and is sent as an edit. A user's attached image reaches the model with the path of its read-only copy in the attachment store, so the model can pass that path as a reference.

Each image is written through `ctx.fs` to `<outputDirectory>/<file_name>-<YYYYMMDD-HHMMSS>-<4 hex digits>.<png|jpg|webp>` and is never written over an existing file. A filesystem that confines writes receives the Session's sandbox policy. The result lists the outcome of each item in order: the absolute path, the model, the number of requests sent, the byte size, the media type, and the provider's revised prompt when it reports one, or the reason the image was not created. The call fails only when no image was created. A single image keeps its own failure; a batch reports every failure under the code they share, or `IMAGE_FAILED` when they differ.

<a id="the-skill"></a>
## The skill

The skill catalog lists `image-generation` as a bundled skill that the model and the user can both invoke. Its instructions, in `assets/image-generation/SKILL.md`, cover the planning a single call does not need: series that must look alike, built from a first image passed as a reference; rounds of edits that each start from the previous result; the same edit applied to several images; prompts for edits and for text in images; and how to report partial failures. Its description tells the model to call the tool directly for one or two images.

<a id="model-choice-and-retries"></a>
## Model choice and retries

`imageModelOrder()` in `src/models.ts` orders the candidates from `ctx.bobAccount.listedModelIds()`: the matches of an earlier pattern first, and among the matches of one pattern the shortest ID first. With the default patterns, a key that lists `gpt-image-2.5`, `gpt-image-2.5-flare`, and `gpt-image-2` yields that order.

`generateImage()` in `src/generate.ts` sends each request through `ctx.bobAccount.requestModelApi()`, so the key never leaves the account service. A generation from text is `POST /v1/images/generations` with a JSON body. An edit is `POST /v1/images/edits` with a `multipart/form-data` body whose `image[]` parts carry the references in order. Both ask for one image. Each attempt uses the next candidate in turn.

| Answer | Handling |
|---|---|
| An image as `b64_json`, or as an HTTPS `url` | Accepted when the bytes are a PNG, JPEG, or WebP image within `maxImageBytes`; a URL is downloaded without credentials. |
| No answer, HTTP 408, 409, 425, 429, or 5xx, an answer without an image, a failed download | Retried after the wait, up to `retries` times. |
| Another HTTP 4xx | That model is not asked again; the next candidate is used without waiting. When no candidate is left the image fails with `IMAGE_REFUSED`. |
| HTTP 401 or 403, no signed-in account, no stored key | The image fails at once with `IMAGE_KEY_REFUSED`, `IMAGE_SIGNED_OUT`, or `IMAGE_KEY_NOT_READY`. |

An image fails with `IMAGE_NO_MODEL` before any request when the key lists no candidate, with `IMAGE_BAD_REFERENCE` when a reference cannot be read, is no PNG, JPEG, or WebP image, or the references exceed `maxUploadBytes`, with `IMAGE_FAILED` and the last failure when every attempt failed, and with `IMAGE_TOO_LARGE` when the image exceeds `maxImageBytes`. Every failure is a `BobImageError` whose message tells the model what to report.

The local log records each request that produced no image as a warning with the image's place in the call, the request number, the model, and the reason, and each saved image as an information line with its path, media type, size, model, request number, and number of references. The log holds neither the prompt nor the key.

<a id="testing-against-a-local-site"></a>
## Testing against a local site

The [mock site](../bob-account/README.md#testing-against-a-local-site) of `bob-account` lists `gpt-image-2` and `gpt-image-2.5-flare` for the `auto` group, answers `POST /v1/images/generations` with a PNG, and answers `POST /v1/images/edits` with a PNG of other colors after it checks the `image[]` parts. `MOCK_IMAGE_FAILS=<n>` makes its first `n` image requests answer HTTP 503, which exercises the retries.

<a id="model-experience"></a>
## Model Experience

### generate_images

#### What the model sees

Every Agent's tool list declares the [generate_images schema](../../../docs/tool-catalog.md#generate_images). A result has one line per image: “Image saved to {path} ({media type}, {bytes} bytes; model {model}, attempt {n}).”, followed by “Revised prompt: {text}” when the provider reports one, or “Not created: {reason}”. A call with several images numbers the lines. A failed call returns the `BobImageError` message, which names each failure in the site's own words, shortened to 300 characters.

#### Token effect

One tool schema of about 500 tokens in every request, and one or two result lines per image. Image bytes do not enter model messages.

#### KV Cache effect

The declaration is static for the mount lifetime and sits in the cached prefix. Result text appends to history without rewriting the prompt prefix.

### image-generation skill

#### What the model sees

The skill catalog of `dsh-tool-skill` lists `image-generation` with the one-line description from the skill file, and `skill(image-generation)` returns the instructions in that file.

#### Token effect

One catalog line per request while the skill is listed, and the instructions once per load, about 1,800 characters.

#### KV Cache effect

The catalog line is static for the mount lifetime. A skill result appends to history without rewriting the prompt prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- An attached image is read from the attachment store's normalized copy, which may be scaled down from the original upload.
- Edits send whole images; a mask that limits the change to one area is not offered.
- A request whose answer was lost is sent again, so the site may charge for an image that never arrived.
- An image is saved after the provider is paid. A working directory that the sandbox makes read-only fails the image after the generation.
- The tool reports no progress while a batch runs; the result arrives when every image has finished.
- The Web client shows the call as a generic tool row; the images appear through the Markdown links in the assistant message or a `present` delivery.
- Candidates come from the model list of the key in use, so a key whose group lacks the configured series cannot create images.

<a id="dev-note"></a>
### Dev Note

`tests/tool.spec.ts` runs the skill and the tool over the real skill registry, tool pipeline, and local filesystem with a controlled account service, including batches, concurrency, and edits of reference files. The request path through the real account service was exercised in the desktop app against the mock site and the real site.
