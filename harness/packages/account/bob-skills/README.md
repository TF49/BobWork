---
description: "Bob Work skills: the catalog of the shipped skills and of the signed skill library on GitHub, installed with their components into, updated in and removed from the skills directory with ownership rules, checks of installed library skills, the /save-skill command, and export of the user's own skills for a pull request to the library."
kind: "package-reference"
---

# @deepseek-ai/dsh-bob-skills

English | [中文](README.zh.md)

## Summary

Let the user browse, install, update, check and remove skills, save a finished task as a skill, and export their own skills to propose them to the skill library on GitHub. The catalog merges the shipped skills with the library's catalog, which counts only with a trusted Ed25519 signature; every download must match its signed size and SHA-256 digest. A library skill may first set up components, such as plugins or a helper program, and a failed install undoes them. Directories Bob Work did not install, or that changed since, stay untouched.

## Table of Contents

- [Use this package](#use-this-package)
- [The catalog](#the-catalog)
- [Installs, updates and removal](#installs-updates-and-removal)
- [Components](#components)
- [Checks](#checks)
- [Saving a task as a skill](#saving-a-task-as-a-skill)
- [Exporting a skill](#exporting-a-skill)
- [The Skills panel](#the-skills-panel)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

The base bundle mounts the service as `bob-skills`, reading the library from the `d100000/BobWork` repository; the headless bundle disables it:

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

| Config field | Default | Meaning |
|---|---|---|
| `skillsRoot` | required | Absolute directory the skill loader scans; skills are installed into it. |
| `root` | required | Absolute directory of staging, backups, downloads, the component record and the highest catalog version seen, on the file system of `skillsRoot`. |
| `bundledDir` | required | Absolute directory of the shipped skills: `catalog.json` and one directory per skill. |
| `componentsRoot` | required | Absolute directory helper programs of library skills are unpacked into. |
| `catalogUrls` | `[]` | Addresses of the library's catalog file, tried in order; empty lists only the shipped skills. |
| `mirrors` | `[]` | Prefixes put before a full library address to read it through a mirror, tried after the address itself. |
| `catalogKeys` | `{}` | Public keys that may sign the library's catalog: key id to base64 raw Ed25519 public key. |
| `catalogMaxAgeMs` | `600000` | Milliseconds a read of the library's catalog is reused. |
| `downloadTimeoutMs` | `300000` | Milliseconds one library read or download may take. |
| `serviceWaitMs` | `60000` | Milliseconds an install waits for a service that a bundle it just installed provides. |
| `allowLoopbackHttp` | `false` | Whether `http:` addresses of this computer are accepted, for tests against a local server. |
| `exportDir` | `''` | Absolute directory exported skills are written to; empty turns export off. |
| `contributeUrl` | `''` | Page that explains how to propose a skill to the library. |
| `maxPackageBytes` | `5242880` | Most bytes of one package zip. |
| `maxCatalogBytes` | `4194304` | Most bytes of the catalog file. |
| `maxEntries` | `200` | Most files of one skill. |
| `maxUnpackedBytes` | `20971520` | Most bytes of all files of one skill. |

The service needs `skills`; components use `pluginManager` and `speechToText` when they run. A relative directory, or a key whose id is not the first 16 hex digits of the SHA-256 of its raw bytes, fails at mount. The service is `ctx.bobSkills`, and its Remote namespace is `bobSkills`. Every Remote method refuses a caller that is not the owner with `bobSkills/owner-only` and a malformed id or version with `bobSkills/invalid`.

<a id="the-catalog"></a>
## The catalog

`bundledDir` holds the four skills AI Helper shipped: weekly reports, meeting minutes, code review and commit messages. The library is a GitHub repository whose catalog file each of `catalogUrls` names. A read tries the address, then each mirror prefix followed by the full address. It accepts only HTTPS without credentials, or loopback HTTP under `allowLoopbackHttp`, also for each redirect, and is bounded by `maxCatalogBytes` and `downloadTimeoutMs`. Mirrors are untrusted: integrity comes from the signature and digests.

The catalog file is JSON with a manifest text, an Ed25519 signature over its UTF-8 bytes, and the signing key's id. A file that is too large or not JSON moves on to the next address; one that fails verification with the key of that id in `catalogKeys` is refused. The manifest holds a version, an issue time, and per skill an id, title, summary, category, tags, semantic version, SHA-256 digest, size and package address. A skill may also list `platforms` as `<process.platform>-<process.arch>`, a `min_app_version`, and its components. A manifest with a lower version than the highest one verified before is refused; that version is kept in `root/catalog-version.json`.

`catalog({ refresh })` lists every skill once, sorted by category and title, with its state in `skillsRoot`: not installed, installed, outdated, modified, or conflict. A skill both catalogs list comes from the one with the higher version, and from the shipped one at equal versions. Each entry lists the components that apply on this computer, and `unsupported` names the platforms or the Bob Work version a skill needs when it cannot be installed here. The answer also says how the library was read: listed, no address configured, no key configured, unavailable, or unverified, with the reason. A read is reused for `catalogMaxAgeMs` unless `refresh` is set; a cancelled read is not kept.

<a id="installs-updates-and-removal"></a>
## Installs, updates and removal

`preview(id, version)` lists every file the skill would write with its size, marks a file that could run, and lists the components the install sets up first. A file could run when it has a script extension or a `#!` first line. A library package is downloaded up to its signed size and `maxPackageBytes`, and must match the signed digest. It must unzip within `maxEntries` and `maxUnpackedBytes` into relative paths without `..`, backslashes, colons or control characters. It must also have a top-level `SKILL.md` with a kebab-case `name` and a `description`. The verified files of the four most recent previews are kept for the install that follows.

`installSkill(id, version)` is a stream of progress updates. Each update lists one step per component that applies here, then the files step, each pending, running with the bytes received, done, skipped because it was already in place, or failed with a message; the last update carries the result. Components install first, in catalog order. A failed or cancelled component undoes every earlier change, latest first, and the files are not written. When the files cannot be written, the components are undone and the error reaches the caller. What the components changed is recorded in `root/components.json`. A copy at the current version is `current` only when its components were recorded too.

The files go into `skillsRoot/<id>` with a marker `.bobwork-skill.json` that records the version and each file's digest. They are staged under `root/staging` and renamed into place. An update renames the old copy aside first and puts it back when the new one cannot take its place. A directory without Bob Work's marker belongs to the user and is a conflict. A marked directory whose files differ from the marker is modified. Neither is ever written. AI Helper's `.aihelper-skill.json` counts as a marker, with its integer version read as `N.0.0` and its digest covering `SKILL.md`.

`removeSkill(id)` moves a marked directory, changed or not, to `root/backups/<id>-<local time>` and returns that path. It then undoes what the skill's components changed, except bundles another recorded skill lists, and names any change it could not undo. Downloaded speech models and the data of the skill's plugins stay. Installs and removals run one at a time.

<a id="components"></a>
## Components

A component installs or switches on only `@deepseek-ai/dsh-*` packages, through the plugin manager:

| Kind | Install | Skipped when |
|---|---|---|
| `official-bundle` | Installs an official bundle this Bob Work offers at its listed version, or switches it on. | Installed and on. |
| `plugin-tgz` | Downloads the tarball to `root/downloads`, verified, and installs it, removing another installed version first. A cached file whose size and sha256 match the catalog is reused. | Installed at the version and on. |
| `helper-zip` | Downloads the zip, verified, refuses unsafe paths, unpacks it into `componentsRoot/<id>/<version>`, and writes `componentsRoot/<id>/current.json` with the version and path. macOS unpacks with `ditto`. | Never. |
| `model` | Waits up to `serviceWaitMs` for the speech service, then prepares the speech provider's model, reporting the download. Cancelling the install cancels a preparation it started. | An earlier step applies only after a restart; the skill's checks then offer the download. A ready model completes the step at once. |
| `enable-bundle` | Switches on an installed bundle; a bundle that is not installed fails the step. | Already on. |

A change the plugin manager applies only after a restart is recorded, and the checks say so. Removal undoes a bundle the skill installed by removing it, one it switched on by switching it off, and a helper by deleting its version directory and the pointer that names it.

<a id="checks"></a>
## Checks

`checkSkill(id)` checks each recorded component that applies here, then each check plugins registered for the skill, and returns a row per check: ok, warn or fail, with what was found. A bundle must be installed, switched on, and for `plugin-tgz` at its version; a helper's pointer must name an existing directory at its version; a model must be ready. A skill with neither a record nor a registered check is `not-installed`. A check that throws reads as failed.

A plugin registers a check with `ctx.bobSkills.registerCheck({ skill, id, title, run, repair })` inside `ctx.effect()`; the disposer withdraws it, and a second check with the same skill and id throws. `repair` is optional: a label and an action, such as opening a sign-in window. `repairCheck(id, checkId)` starts it and returns `repaired`, or `unknown` for a check without one.

<a id="saving-a-task-as-a-skill"></a>
## Saving a task as a skill

The service registers the runtime skill `save-skill`, which only the user can invoke as `/save-skill`. Its instructions tell the agent to turn the conversation's finished task into `skillsRoot/<name>/SKILL.md`, choosing a new kebab-case name and leaving existing skills alone. Without a finished task, the agent writes nothing and says why. The skill it writes has no marker, so it belongs to the user. The skill loader watches `skillsRoot`, so a new skill is available from the next model step.

<a id="exporting-a-skill"></a>
## Exporting a skill

`userSkills()` lists the user's skills: directories in `skillsRoot` without a marker, with a valid `SKILL.md`, and without links. `exportSkill(id)` checks one of them against the package limits and writes it as `exportDir/<id>.zip`, replacing an earlier export. It returns the path and `contributeUrl`, which explains how to propose the skill to the library in a pull request. A skill that holds a link, has an unsafe path, or breaks a limit is not written, and an empty `exportDir` turns export off.

<a id="the-skills-panel"></a>
## The Skills panel

The client bundle mounts the `bobSkills` Remote namespace and adds the Skills panel to the sidebar at order 30, after the Usage panel. Its Catalog tab searches titles, ids, tags and summaries, filters by category, and offers Install, Update, Remove or Check per state; a skill this computer cannot install shows a tag instead. Install and Update first show the components and the file list from `preview`, with scripts tagged and a warning that the agent still asks before running one. During an install the dialog lists each step with its progress and stays open until the install ends; a skill with components is checked right after. The check dialog lists each row with its repair, or Reinstall for a failed component. Remove confirms first and names the backup and any component it could not undo. The panel notes that an open conversation's `/` menu shows a change only after the conversation is opened again. Its My skills tab lists the user's skills with Export, then names the zip and links `contributeUrl`. The Session header shows a Save as skill button at order -6 once the Session is open; it sends `/save-skill` into the Session.

<a id="model-experience"></a>
## Model Experience

Indirectly, through `dsh-skill-filesystem` and `dsh-tool-skill`, which render each installed skill's name and description into the skill catalog, and through `dsh-tool-skill`, which renders the `save-skill` instructions when the user invokes `/save-skill`; `save-skill` is not model-invocable, so it stays out of the model's catalog.

#### KV Cache effect

Installing, updating or removing a skill changes the skill catalog, so the next request carries a replacement catalog after the existing history.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- An open conversation's `/` menu caches its skill list, so an installed skill appears there only after the conversation is opened again; the agent can use it from the next step.
- `/save-skill` writes outside the workspace, so the agent's write may ask for approval under the user's permission settings.
- `root` must be on the file system of `skillsRoot`, since installs rename staged directories into place.
- Off macOS, a helper's files are unpacked without their modes, so a helper program loses its executable bit.
- Downloads use Node's `fetch`. On Node 24 its HTTP client fails an internal assertion, outside any caller, when a server closes the connection after a response while the body is still being read; the process then exits. GitHub and npm hosts keep connections open; a `mirrors` or `catalogUrls` host must not answer with `Connection: close` or HTTP/1.0.
- An exported skill reaches the library only through a pull request the user opens; Bob Work does not send it.

<a id="dev-note"></a>
### Dev Note

`tests/package.host.spec.ts`, `tests/catalog.host.spec.ts`, `tests/store.host.spec.ts`, and `tests/store-errors.host.spec.ts` cover package checks, catalog verification, the skills directory, and its file system failures. `tests/library.host.spec.ts` covers reads and downloads against a local server; `tests/installer.host.spec.ts` covers each component kind, rollback, undo and checks with a stand-in plugin manager and the real speech service. `tests/service.host.spec.ts` runs the Remote methods against a local library signed with a test key. `tests/skills-page.client.spec.tsx` and `tests/mount.client.spec.tsx` cover the Skills panel, the Save as skill button, and the Remote mount. `tests/bob-skills.e2e.ts` boots the headless profile through the Loader against a local signed library. It installs a skill that the skill loader then lists, updates AI Helper's copy, refuses a skill with a missing component and one for another platform, exports the user's skill, and removes one into the backups.
