---
description: "Bob Work 技能：内置技能与 GitHub 上签名技能库的目录，连同组件按归属规则安装、更新、移除到技能目录，已安装技能库技能的检查，/save-skill 命令，以及把用户自己的技能导出后以 PR 提交到技能库。"
kind: "package-reference"
---

# @deepseek-ai/dsh-bob-skills

[English](README.md) | 中文

## 概述

让用户浏览、安装、更新、检查和移除技能，把完成的任务保存为技能，并导出自己的技能，提交到 GitHub 上的技能库。目录合并内置技能和技能库的目录；技能库目录必须带可信的 Ed25519 签名才算数，每个下载都必须和签名里的大小与 SHA-256 摘要一致。技能库的技能可以先装好组件，例如插件或辅助程序，安装失败时会撤回这些组件。不是 Bob Work 安装的目录、安装后被改过的目录，一律不动。

## 目录

- [使用此包](#use-this-package)
- [技能目录](#the-catalog)
- [安装、更新与移除](#installs-updates-and-removal)
- [组件](#components)
- [检查](#checks)
- [把任务保存为技能](#saving-a-task-as-a-skill)
- [导出技能](#exporting-a-skill)
- [技能面板](#the-skills-panel)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用此包

base bundle 以 `bob-skills` 挂载本服务，从 `d100000/BobWork` 仓库读取技能库；headless bundle 禁用它：

```yaml
- id: bob-skills
  name: '@deepseek-ai/dsh-bob-skills'
  config:
    skillsRoot: !!js dshPath('skills')
    root: !!js dshPath('data', 'bob-skills')
    componentsRoot: !!js dshPath('components')
    bundledDir: !!js process.getBuiltinModule('node:path').join(process.getBuiltinModule('node:path').dirname(process.getBuiltinModule('node:module').createRequire(baseUrl).resolve('@deepseek-ai/dsh-bob-skills/package.json')), 'skills')
    catalogUrls:
      - https://raw.githubusercontent.com/d100000/BobWork/main/skills-library/catalog.json
    catalogKeys:
      f5dbf90842ea2a35: QNJWtT855VnoJfAlrV3CGNcjJvT/B35ypTK525cernA=
    exportDir: !!js process.getBuiltinModule('node:path').join(process.getBuiltinModule('node:os').homedir(), 'Downloads')
    contributeUrl: https://github.com/d100000/BobWork/tree/main/skills-library#提交技能
```

| 配置字段 | 默认值 | 含义 |
|---|---|---|
| `skillsRoot` | 必填 | 技能加载器扫描的绝对目录；技能安装到这里。 |
| `root` | 必填 | 暂存、备份、下载、组件记录和已见过的最高技能库版本所在的绝对目录，必须和 `skillsRoot` 在同一文件系统上。 |
| `bundledDir` | 必填 | 内置技能所在的绝对目录：`catalog.json` 和每个技能一个目录。 |
| `componentsRoot` | 必填 | 技能库技能的辅助程序解压到的绝对目录。 |
| `catalogUrls` | `[]` | 技能库目录文件的地址，按顺序尝试；为空时只列出内置技能。 |
| `mirrors` | `[]` | 放在技能库完整地址前、经镜像读取的前缀，在原地址之后依次尝试。 |
| `catalogKeys` | `{}` | 可以为技能库目录签名的公钥：密钥 id 到 base64 编码的 Ed25519 原始公钥。 |
| `catalogMaxAgeMs` | `600000` | 技能库目录读取结果复用的毫秒数。 |
| `downloadTimeoutMs` | `300000` | 一次技能库读取或下载最多用的毫秒数。 |
| `serviceWaitMs` | `60000` | 安装等待刚装好的 bundle 提供服务的毫秒数。 |
| `allowLoopbackHttp` | `false` | 是否接受本机的 `http:` 地址，供测试连接本地服务器。 |
| `exportDir` | `''` | 导出技能写入的绝对目录；为空时关闭导出。 |
| `contributeUrl` | `''` | 说明如何向技能库提交技能的页面。 |
| `maxPackageBytes` | `5242880` | 单个技能包 zip 的最大字节数。 |
| `maxCatalogBytes` | `4194304` | 目录文件的最大字节数。 |
| `maxEntries` | `200` | 单个技能的最多文件数。 |
| `maxUnpackedBytes` | `20971520` | 单个技能全部文件的最大字节数。 |

本服务需要 `skills`；组件运行时会用到 `pluginManager` 和 `speechToText`。目录不是绝对路径，或者密钥 id 不等于其原始字节 SHA-256 的前 16 位十六进制，都会在挂载时失败。服务是 `ctx.bobSkills`，Remote 命名空间是 `bobSkills`。每个 Remote 方法都以 `bobSkills/owner-only` 拒绝不是所有者的调用方，以 `bobSkills/invalid` 拒绝格式不对的 id 或版本。

<a id="the-catalog"></a>
## 技能目录

`bundledDir` 收有 AI Helper 随附的四个技能：周报、会议纪要、代码审查和提交说明。技能库是一个 GitHub 仓库，`catalogUrls` 的每一项指向它的目录文件。读取时先试原地址，再依次试每个镜像前缀加完整地址。只接受不带凭据的 HTTPS，或在 `allowLoopbackHttp` 下的本机 HTTP，每次重定向也一样；读取受 `maxCatalogBytes` 和 `downloadTimeoutMs` 限制。镜像不受信任：完整性来自签名和摘要。

目录文件是 JSON，带一段清单文本、对其 UTF-8 字节的 Ed25519 签名和签名密钥的 id。过大或不是 JSON 的文件会换下一个地址；用 `catalogKeys` 里对应 id 的公钥验证不通过的文件会被拒绝。清单包含版本号、签发时间，以及每个技能的 id、标题、简介、分类、标签、语义化版本、SHA-256 摘要、大小和包地址。技能还可以列出 `platforms`（格式为 `<process.platform>-<process.arch>`）、`min_app_version` 和它的组件。版本号低于此前验证过的最高版本的清单会被拒绝；这个版本号保存在 `root/catalog-version.json`。

`catalog({ refresh })` 把每个技能列出一次，按分类和标题排序，并给出它在 `skillsRoot` 中的状态：未安装、已安装、有更新、已改动或冲突。两边都有的技能取版本较高的一方，版本相同时取内置的。每一项列出适用于这台电脑的组件；技能不能装在这里时，`unsupported` 说明它需要的平台或 Bob Work 版本。返回值还说明技能库的读取情况：已列出、没有配置地址、没有配置公钥、连不上或未通过验证，并附原因。除非设置 `refresh`，一次读取结果在 `catalogMaxAgeMs` 内复用；被取消的读取不保留。

<a id="installs-updates-and-removal"></a>
## 安装、更新与移除

`preview(id, version)` 列出技能会写入的每个文件及大小，标出可能被执行的文件，并列出安装前要装好的组件。扩展名是脚本或第一行是 `#!` 的文件可能被执行。技能库的技能包最多下载到签名中的大小和 `maxPackageBytes`，并且必须和签名的摘要一致。它解压后必须在 `maxEntries` 和 `maxUnpackedBytes` 之内，路径都是相对路径，不含 `..`、反斜杠、冒号或控制字符。顶层还必须有 `SKILL.md`，带短横线命名的 `name` 和 `description`。最近四次预览验证过的文件会保留，供随后的安装使用。

`installSkill(id, version)` 以流的形式返回进度。每次进度列出适用于这里的每个组件一步，最后是技能文件一步；每一步处于等待、进行中（附已收到的字节）、完成、已就绪而跳过、或失败（附消息），最后一次进度带结果。组件按目录中的顺序先装。某个组件失败或被取消时，之前的改动从最近的开始逐一撤回，技能文件不会写入。技能文件写不进去时，组件会被撤回，错误交给调用方。组件做了哪些改动记录在 `root/components.json`。当前版本的副本只有在它的组件也有记录时才算 `current`。

技能文件写入 `skillsRoot/<id>`，并写入标记文件 `.bobwork-skill.json`，记录版本和每个文件的摘要。文件先在 `root/staging` 下暂存，再改名移入。更新时先把旧副本改名移开，新副本移不进去时再放回原处。没有 Bob Work 标记的目录归用户所有，状态为冲突。有标记但文件和标记不一致的目录为已改动。这两种都不会被写入。AI Helper 的 `.aihelper-skill.json` 也算标记，其整数版本读作 `N.0.0`，摘要覆盖 `SKILL.md`。

`removeSkill(id)` 把有标记的目录（无论是否改过）移到 `root/backups/<id>-<本地时间>`，并返回这个路径。然后撤回这个技能的组件做过的改动，其他已记录技能也列出的 bundle 除外，并说明哪些改动没能撤回。已下载的语音模型和技能插件的数据会保留。安装和移除逐个执行。

<a id="components"></a>
## 组件

组件只通过插件管理器安装或开启 `@deepseek-ai/dsh-*` 包：

| 类型 | 安装 | 何时跳过 |
|---|---|---|
| `official-bundle` | 按列出的版本安装这个 Bob Work 提供的官方 bundle，或把它开启。 | 已安装且已开启。 |
| `plugin-tgz` | 把 tarball 下载到 `root/downloads` 并校验后安装；已装有其他版本时先移除。大小和 sha256 都与清单一致的缓存文件会被复用。 | 已安装该版本且已开启。 |
| `helper-zip` | 下载 zip 并校验，拒绝不安全的路径，解压到 `componentsRoot/<id>/<version>`，并写入记录版本和路径的 `componentsRoot/<id>/current.json`。macOS 上用 `ditto` 解压。 | 从不。 |
| `model` | 最多等待 `serviceWaitMs` 让语音服务启动，然后准备语音提供方的模型，并报告下载进度。取消安装会取消它发起的准备。 | 前面某一步要重启后才生效时跳过，重启后由技能的检查提供下载；模型已就绪时这一步立即完成。 |
| `enable-bundle` | 开启一个已安装的 bundle；没有安装时这一步失败。 | 已开启。 |

插件管理器要重启后才生效的改动会被记录，检查时会说明。移除时，技能安装的 bundle 会被移除，它开启的会被关闭，辅助程序的版本目录和指向它的记录文件会被删除。

<a id="checks"></a>
## 检查

`checkSkill(id)` 先检查已记录且适用于这里的每个组件，再运行插件为这个技能注册的每个检查，每项返回一行：正常、注意或有问题，并附所见情况。bundle 必须已安装、已开启，`plugin-tgz` 还要是对应版本；辅助程序的记录文件必须指向存在的目录且版本一致；模型必须已就绪。既没有记录也没有注册检查的技能返回 `not-installed`。抛出异常的检查算作有问题。

插件在 `ctx.effect()` 中用 `ctx.bobSkills.registerCheck({ skill, id, title, run, repair })` 注册检查；返回的销毁函数撤下它，同一技能下重复的 id 会抛错。`repair` 可选：一个标签和一个操作，例如打开登录窗口。`repairCheck(id, checkId)` 执行它并返回 `repaired`，没有修复操作的检查返回 `unknown`。

<a id="saving-a-task-as-a-skill"></a>
## 把任务保存为技能

服务注册运行时技能 `save-skill`，只有用户能以 `/save-skill` 调用。它的指引让智能体把对话中完成的任务写成 `skillsRoot/<name>/SKILL.md`，起一个新的短横线名称，不改动已有的技能。还没有完成任务时，智能体不写文件并说明原因。写出的技能没有标记，归用户所有。技能加载器监视 `skillsRoot`，所以新技能从下一个模型步骤起可用。

<a id="exporting-a-skill"></a>
## 导出技能

`userSkills()` 列出用户自己的技能：`skillsRoot` 中没有标记、`SKILL.md` 有效且不含链接的目录。`exportSkill(id)` 按技能包的限制检查其中一个，写成 `exportDir/<id>.zip`，覆盖之前的导出。它返回路径和 `contributeUrl`，后者说明如何以 PR 把技能提交到技能库。含链接、有不安全路径或超出限制的技能不会写出；`exportDir` 为空时关闭导出。

<a id="the-skills-panel"></a>
## 技能面板

客户端 bundle 挂载 `bobSkills` Remote 命名空间，并在侧边栏 order 30 处（用量面板之后）加入技能面板。技能库页签可以按标题、id、标签和简介搜索，按分类筛选，并按状态提供安装、更新、移除或检查；这台电脑不能安装的技能显示标签。安装和更新先显示 `preview` 给出的组件和文件列表，脚本带标签，并提示智能体运行脚本前仍会请求同意。安装过程中对话框列出每一步及进度，安装结束前不能关闭；带组件的技能装好后立即检查。检查对话框列出每一行及其修复操作，失败的组件提供重新安装。移除先确认，完成后给出备份位置和没能撤回的组件。面板说明已打开会话的 `/` 菜单要重新打开会话后才显示变化。我的技能页签列出用户的技能并提供导出，导出后给出 zip 的位置和 `contributeUrl` 链接。会话打开后，会话顶部在 order -6 处显示「保存为技能」按钮；点击后向会话发送 `/save-skill`。

<a id="model-experience"></a>
## 模型体验

间接影响：`dsh-skill-filesystem` 和 `dsh-tool-skill` 把每个已安装技能的名称和描述渲染进技能目录，用户调用 `/save-skill` 时 `dsh-tool-skill` 渲染 `save-skill` 的指引；`save-skill` 不可由模型调用，因此不在模型的技能目录中。

#### KV Cache 影响

安装、更新或移除技能会改变技能目录，下一次请求在已有历史之后附加替换后的目录。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 已打开会话的 `/` 菜单缓存技能列表，新安装的技能要重新打开会话后才出现在菜单里；智能体从下一步起就能使用。
- `/save-skill` 写入工作区之外的目录，智能体的写入可能按用户的权限设置请求同意。
- `root` 必须和 `skillsRoot` 在同一文件系统上，因为安装要把暂存目录改名移入。
- 在 macOS 以外，辅助程序的文件解压时不保留权限位，辅助程序会失去可执行权限。
- 下载使用 Node 的 `fetch`。在 Node 24 上，如果服务器在响应后关闭连接、而正文还在读取，它的 HTTP 客户端会在调用方之外触发内部断言，进程随即退出。GitHub 和 npm 的服务器会保持连接；`mirrors` 或 `catalogUrls` 里的服务器不能用 `Connection: close` 或 HTTP/1.0 应答。
- 导出的技能只能由用户自己发起 PR 才会进入技能库；Bob Work 不会代为发送。

<a id="dev-note"></a>
### 开发备注

`tests/package.host.spec.ts`、`tests/catalog.host.spec.ts`、`tests/store.host.spec.ts` 和 `tests/store-errors.host.spec.ts` 覆盖技能包检查、技能库验证、技能目录及其文件系统故障。`tests/library.host.spec.ts` 用本地服务器覆盖读取和下载；`tests/installer.host.spec.ts` 用替身插件管理器和真实语音服务覆盖每种组件、回滚、撤回和检查。`tests/service.host.spec.ts` 用测试密钥签名的本地技能库运行 Remote 方法。`tests/skills-page.client.spec.tsx` 和 `tests/mount.client.spec.tsx` 覆盖技能面板、「保存为技能」按钮和 Remote 挂载。`tests/bob-skills.e2e.ts` 通过 Loader 启动 headless profile，连接本地签名技能库。它安装一个技能并确认技能加载器列出它，更新 AI Helper 的副本，拒绝缺组件的技能和其他平台的技能，导出用户的技能，再把一个技能移除到备份。
