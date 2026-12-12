# Bob Work 技能库

这里是 Bob Work 在线技能库的源文件。Bob Work 的「技能」页从这里读取技能列表，用户点「安装」后，在本机装好技能需要的全部组件（插件、语音模型、辅助程序等），装完自动逐项检查。

## 目录

```
skills-library/
  catalog.json               发布脚本生成并签名的技能清单，不要手改
  skills/<id>/skill.json     技能定义：名称、简介、版本、支持的平台、最低 Bob Work 版本、组件
  skills/<id>/SKILL.md       给 AI 看的使用说明，和其他文件一起打包成技能压缩包
```

组件的安装包（插件 tgz、辅助程序 zip、技能压缩包）不提交进仓库，发布在本仓库标签为 `skills-YYYYMMDD-N` 的 GitHub Releases 里。`catalog.json` 记录每个文件的下载地址、sha256 和大小，Bob Work 下载后逐一校验。

## 技能定义

`skill.json` 的字段：

| 字段 | 说明 |
|---|---|
| `id` | 和目录名、`SKILL.md` 里的 `name` 一致，小写字母、数字和连字符 |
| `title` / `summary` / `category` / `tags` | 技能页上显示的名称、简介、分类和标签 |
| `version` | 语义化版本；改了技能文件或组件就要升版本，已安装的用户会看到「更新」 |
| `platforms` | 可选，支持的平台，如 `darwin-arm64`；不写表示所有平台 |
| `min_app_version` | 可选，最低 Bob Work 版本 |
| `components` | 可选，安装时按顺序处理的组件 |

组件类型：

| `kind` | 作用 | 写法 |
|---|---|---|
| `official-bundle` | 从 npm 安装一个 Bob Work 官方插件包 | `{ "kind": "official-bundle", "name": "@deepseek-ai/dsh-…" }` |
| `plugin-tgz` | 安装本仓库里的插件包 | `{ "kind": "plugin-tgz", "package": "harness/packages/…" }`，发布脚本构建、打包并填好地址和校验值 |
| `helper-zip` | 解压一个辅助程序 | `{ "kind": "helper-zip", "id": "…", "version": "…", "url": "…", "sha256": "…", "size": … }` |
| `model` | 下载语音模型等本地模型 | `{ "kind": "model", "provider": "sensevoice-local" }` |
| `enable-bundle` | 打开 Bob Work 里已有但默认关闭的插件 | `{ "kind": "enable-bundle", "name": "@deepseek-ai/dsh-…" }` |

## 提交技能

1. Fork 本仓库，在 `skills-library/skills/` 下新建目录，放 `skill.json` 和 `SKILL.md`。也可以在 Bob Work 的「技能」页「我的技能」里导出压缩包，解压后放进来，再补一个 `skill.json`。
2. `SKILL.md` 开头要有 `name` 和 `description`，`name` 和目录名一致。技能里不要放可执行脚本和密钥。
3. 提 Pull Request，说明技能做什么、在什么场景下用。只含 `SKILL.md` 的纯说明技能最容易通过；带插件组件的技能需要维护者审核代码。

合并后由维护者发布，下一次清单更新后所有用户都能在技能页看到。

## 发布（维护者）

```bash
node scripts/publish-skills.mjs
```

脚本会构建插件、打包技能、上传到新的 `skills-*` Release，并更新签名后的 `catalog.json`；之后提交并推送 `skills-library/catalog.json`。签名私钥在维护者本机 `~/.bob-work-keys/skills-signing.pem`，不进仓库，公钥写在 `harness/packages/bundle/base/cordis.patch.yml` 的 `catalogKeys` 里。

每次只发布新增的技能和升了版本的技能。`catalog.json` 里已有、版本号没变的技能沿用上一次发布的文件和地址，不重新上传，它的插件也不重新构建。版本号没变而技能文件或 `skill.json` 变了，脚本会停下来，先升版本再发布。删掉一个技能目录后再运行，它会从清单里去掉。

本地测试可以不碰 GitHub：

```bash
node scripts/publish-skills.mjs --base-url http://127.0.0.1:8765 --out /tmp/bob-skills --catalog /tmp/bob-skills/catalog.json
```

再用一个保持连接的 HTTP/1.1 静态文件服务器在 8765 端口提供 `/tmp/bob-skills`，把 Bob Work 的 `catalogUrls` 指向它并打开 `allowLoopbackHttp`。不要用 Python 自带的 `http.server`：它按 HTTP/1.0 应答、发完就断开，Node 的 `fetch` 在这种情况下会让 Bob Work 进程退出（见 `harness/packages/account/bob-skills/README.zh.md` 的已知限制）。

## 说明

抖音内容监控、抖音视频获取等技能只用于个人学习和分析，使用者自己的账号自己负责，不要用于搬运他人作品。
