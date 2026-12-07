---
description: "Bob Work 技能：内置技能与 Bob API 站点签名技能库的目录，按归属规则安装、更新、移除到技能目录，/save-skill 命令，以及用户自己技能的投稿。"
kind: "package-reference"
---

# @deepseek-ai/dsh-bob-skills

[English](README.md) | 中文

## 概述

让用户浏览、安装、更新和移除技能，把完成的任务保存为技能，并把自己的技能投稿到 Bob API 站点。目录合并 Bob Work 内置的技能和站点的技能库；站点技能库必须带可信的 Ed25519 签名才被接受，每个技能包必须和签名里的 SHA-256 摘要一致。安装写入技能加载器扫描的技能目录并为副本加标记；不是 Bob Work 安装的目录、安装后被改过的目录，一律不动。

## 目录

- [使用此包](#use-this-package)
- [技能目录](#the-catalog)
- [安装、更新与移除](#installs-updates-and-removal)
- [把任务保存为技能](#saving-a-task-as-a-skill)
- [投稿](#submissions)
- [技能面板](#the-skills-panel)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用此包

base bundle 以 `bob-skills` 挂载本服务；headless bundle 把它和 `bob-account` 一起禁用：

```yaml
- id: bob-skills
  name: '@deepseek-ai/dsh-bob-skills'
  config:
    skillsRoot: !!js dshPath('skills')
    root: !!js dshPath('data', 'bob-skills')
    bundledDir: !!js process.getBuiltinModule('node:path').join(process.getBuiltinModule('node:path').dirname(process.getBuiltinModule('node:module').createRequire(baseUrl).resolve('@deepseek-ai/dsh-bob-skills/package.json')), 'skills')
```

| 配置字段 | 默认值 | 含义 |
|---|---|---|
| `skillsRoot` | 必填 | 技能加载器扫描的绝对目录；技能安装到这里。 |
| `root` | 必填 | 暂存、备份和已见过的最高技能库版本所在的绝对目录，必须和 `skillsRoot` 在同一文件系统上。 |
| `bundledDir` | 必填 | 内置技能所在的绝对目录：`catalog.json` 和每个技能一个目录。 |
| `catalogKeys` | `{}` | 可以为站点技能库签名的公钥：密钥 id 到 base64 编码的 Ed25519 原始公钥。 |
| `catalogMaxAgeMs` | `600000` | 站点技能库读取结果复用的毫秒数。 |
| `maxPackageBytes` | `5242880` | 单个技能包 zip 的最大字节数。 |
| `maxEntries` | `200` | 单个技能的最多文件数。 |
| `maxUnpackedBytes` | `20971520` | 单个技能全部文件的最大字节数。 |

本服务需要 `bobAccount` 和 `skills`。目录不是绝对路径，或者密钥 id 不等于其原始字节 SHA-256 的前 16 位十六进制，都会在挂载时失败。服务是 `ctx.bobSkills`，Remote 命名空间是 `bobSkills`。每个 Remote 方法都以 `bobSkills/owner-only` 拒绝不是所有者的调用方，以 `bobSkills/invalid` 拒绝格式不对的 id、版本或投稿。随产品发布的 base bundle 中 `catalogKeys` 为空，所以在 profile 补丁加入站点公钥之前，只列出内置技能。

<a id="the-catalog"></a>
## 技能目录

`bundledDir` 收有 AI Helper 随附的四个技能：周报、会议纪要、代码审查和提交说明。`ctx.bobAccount.skillRequest()` 用登录会话读取站点的 `GET /api/skills/catalog`。返回的 `data` 带一段清单文本、对其 UTF-8 字节的 Ed25519 签名和签名密钥的 id。服务用 `catalogKeys` 里对应 id 的公钥验签，再读取清单：版本号、签发时间，以及每个技能的 id、标题、简介、分类、标签、语义化版本、SHA-256 摘要、大小和包路径。版本号低于此前验证过的最高版本的清单会被拒绝；这个版本号保存在 `root/catalog-version.json`。

`catalog({ refresh })` 把每个技能列出一次，按分类和标题排序，并给出它在 `skillsRoot` 中的状态：未安装、已安装、有更新、已改动或冲突。两边都有的技能取版本较高的一方，版本相同时取内置的。返回值还说明站点技能库的读取情况：已列出、未登录、连不上、不存在（HTTP 404）、没有配置公钥、被拒绝（附站点的消息）或未通过验证（附原因）。除非设置 `refresh`，一次读取结果在 `catalogMaxAgeMs` 内复用。

<a id="installs-updates-and-removal"></a>
## 安装、更新与移除

`preview(id, version)` 列出技能会写入的每个文件及大小，并标出可能被执行的文件：扩展名是脚本，或第一行是 `#!`。站点的技能包通过 `skillRequest()` 下载，最多 `maxPackageBytes` 字节，并且必须和签名的摘要一致。它解压后必须在 `maxEntries` 和 `maxUnpackedBytes` 之内，路径都是相对路径，不含 `..`、反斜杠、冒号或控制字符。顶层还必须有 `SKILL.md`，带短横线命名的 `name` 和 `description`。最近四次预览验证过的文件会保留，供随后的安装使用。

`installSkill(id, version)` 写入 `skillsRoot/<id>`，并写入标记文件 `.bobwork-skill.json`，记录版本和每个文件的摘要。文件先在 `root/staging` 下暂存，再改名移入。更新时先把旧副本改名移开，新副本移不进去时再放回原处。没有 Bob Work 标记的目录归用户所有，状态为冲突。有标记但文件和标记不一致的目录为已改动。这两种都不会被写入。AI Helper 的 `.aihelper-skill.json` 也算标记，其整数版本读作 `N.0.0`，摘要覆盖 `SKILL.md`。`removeSkill(id)` 把有标记的目录（无论是否改过）移到 `root/backups/<id>-<本地时间>`，并返回这个路径。安装和移除逐个执行。

<a id="saving-a-task-as-a-skill"></a>
## 把任务保存为技能

服务注册运行时技能 `save-skill`，只有用户能以 `/save-skill` 调用。它的指引让智能体把对话中完成的任务写成 `skillsRoot/<name>/SKILL.md`，起一个新的短横线名称，不改动已有的技能。还没有完成任务时，智能体不写文件并说明原因。写出的技能没有标记，归用户所有。技能加载器监视 `skillsRoot`，所以新技能从下一个模型步骤起可用。

<a id="submissions"></a>
## 投稿

`userSkills()` 列出用户自己的技能：`skillsRoot` 中没有标记、`SKILL.md` 有效且不含链接的目录。`submit(input)` 按技能包的限制检查其中一个，打包成 zip，以表单 POST 到 `POST /api/skills/submissions`。表单包含 zip 和用户填写的说明：标题、简介、分类和最多八个标签。含链接或超出限制的技能不会发送。`submissions()` 列出用户的投稿，最新的在前，附审核状态和驳回原因。

<a id="the-skills-panel"></a>
## 技能面板

客户端 bundle 挂载 `bobSkills` Remote 命名空间，并在侧边栏 order 30 处（用量面板之后）加入技能面板。技能库页签可以按标题、id、标签和简介搜索，按分类筛选，并按状态提供安装、更新或移除。安装和更新先显示 `preview` 给出的文件列表，脚本带标签，并提示智能体运行脚本前仍会请求同意；移除先确认，完成后给出备份位置。面板说明已打开会话的 `/` 菜单要重新打开会话后才显示变化。我的技能页签列出用户的技能和投稿表单，以及投稿和它们的状态。会话打开后，会话顶部在 order -6 处显示「保存为技能」按钮；点击后向会话发送 `/save-skill`。

<a id="model-experience"></a>
## 模型体验

间接影响：`dsh-skill-filesystem` 和 `dsh-tool-skill` 把每个已安装技能的名称和描述渲染进技能目录，用户调用 `/save-skill` 时 `dsh-tool-skill` 渲染 `save-skill` 的指引；`save-skill` 不可由模型调用，因此不在模型的技能目录中。

#### KV Cache 影响

安装、更新或移除技能会改变技能目录，下一次请求在已有历史之后附加替换后的目录。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 随产品发布的 base bundle 不信任任何技能库公钥；Bob Work 发布前必须把站点公钥加入 `catalogKeys`，在线技能库才会出现。
- 已打开会话的 `/` 菜单缓存技能列表，新安装的技能要重新打开会话后才出现在菜单里；智能体从下一步起就能使用。
- `/save-skill` 写入工作区之外的目录，智能体的写入可能按用户的权限设置请求同意。
- `root` 必须和 `skillsRoot` 在同一文件系统上，因为安装要把暂存目录改名移入。
- 用户投稿后再修改的技能不会自动重新投稿，需要用户再次投稿。

<a id="dev-note"></a>
### 开发备注

`tests/package.host.spec.ts`、`tests/catalog.host.spec.ts`、`tests/store.host.spec.ts` 和 `tests/store-errors.host.spec.ts` 覆盖技能包检查、技能库验证、技能目录及其文件系统故障。`tests/service.host.spec.ts` 用桩账号和测试签名密钥运行 Remote 方法。`tests/skills-page.client.spec.tsx` 和 `tests/mount.client.spec.tsx` 覆盖技能面板、「保存为技能」按钮和 Remote 挂载。`tests/bob-skills.e2e.ts` 通过 Loader 启动 headless profile，`bob-account` 登录 `@deepseek-ai/dsh-bob-account` 的模拟 Bob API 站点。它安装一个签名技能并确认技能加载器列出它，更新 AI Helper 的副本，投稿用户的技能，再把一个技能移除到备份。
