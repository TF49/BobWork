---
description: "Bob Work skills: the catalog of the shipped skills and of the Bob API site's signed catalog, installed into, updated in and removed from the skills directory with ownership rules, the /save-skill command, and submissions of the user's own skills."
kind: "package-reference"
---

# @deepseek-ai/dsh-bob-skills

English | [中文](README.zh.md)

## Summary

Let the user browse, install, update and remove skills, save a finished task as a skill, and submit their own skills to the Bob API site. The catalog merges the skills shipped with Bob Work with the site's catalog, which the service accepts only with a trusted Ed25519 signature; each package must match its signed SHA-256 digest. Installs write into the skills directory the skill loader scans, mark their copies, and leave every directory Bob Work did not install, or that changed since, untouched.

## Table of Contents

- [Use this package](#use-this-package)
- [The catalog](#the-catalog)
- [Installs, updates and removal](#installs-updates-and-removal)
- [Saving a task as a skill](#saving-a-task-as-a-skill)
- [Submissions](#submissions)
- [The Skills panel](#the-skills-panel)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

The base bundle mounts the service as `bob-skills`; the headless bundle disables it together with `bob-account`:

```yaml
- id: bob-skills
  name: '@deepseek-ai/dsh-bob-skills'
  config:
    skillsRoot: !!js dshPath('skills')
    root: !!js dshPath('data', 'bob-skills')
    bundledDir: !!js process.getBuiltinModule('node:path').join(process.getBuiltinModule('node:path').dirname(process.getBuiltinModule('node:module').createRequire(baseUrl).resolve('@deepseek-ai/dsh-bob-skills/package.json')), 'skills')
```

| Config field | Default | Meaning |
|---|---|---|
| `skillsRoot` | required | Absolute directory the skill loader scans; skills are installed into it. |
| `root` | required | Absolute directory of staging, backups and the highest catalog version seen, on the file system of `skillsRoot`. |
| `bundledDir` | required | Absolute directory of the shipped skills: `catalog.json` and one directory per skill. |
| `catalogKeys` | `{}` | Public keys that may sign the site's catalog: key id to base64 raw Ed25519 public key. |
| `catalogMaxAgeMs` | `600000` | Milliseconds a read of the site's catalog is reused. |
| `maxPackageBytes` | `5242880` | Most bytes of one package zip. |
| `maxEntries` | `200` | Most files of one skill. |
| `maxUnpackedBytes` | `20971520` | Most bytes of all files of one skill. |

The service needs `bobAccount` and `skills`. A relative directory, or a key whose id is not the first 16 hex digits of the SHA-256 of its raw bytes, fails at mount. The service is `ctx.bobSkills`, and its Remote namespace is `bobSkills`. Every Remote method refuses a caller that is not the owner with `bobSkills/owner-only` and a malformed id, version or submission with `bobSkills/invalid`. The shipped base bundle leaves `catalogKeys` empty, so it lists only the shipped skills until a profile patch adds the site's key.

<a id="the-catalog"></a>
## The catalog

`bundledDir` holds the four skills AI Helper shipped: weekly reports, meeting minutes, code review and commit messages. `ctx.bobAccount.skillRequest()` reads the site's `GET /api/skills/catalog` with the sign-in session. Its `data` carries a manifest text, an Ed25519 signature over its UTF-8 bytes, and the signing key's id. The service verifies the signature with the key of that id in `catalogKeys`, then reads the manifest: a version, an issue time, and per skill an id, title, summary, category, tags, semantic version, SHA-256 digest, size and package path. A manifest with a lower version than the highest one verified before is refused; that version is kept in `root/catalog-version.json`.

`catalog({ refresh })` lists every skill once, sorted by category and title, with its state in `skillsRoot`: not installed, installed, outdated, modified, or conflict. A skill both catalogs list comes from the one with the higher version, and from the shipped one at equal versions. The answer also says how the site's catalog was read: listed, signed out, unavailable, missing (HTTP 404), no key configured, refused with the site's message, or unverified with the reason. A read is reused for `catalogMaxAgeMs` unless `refresh` is set.

<a id="installs-updates-and-removal"></a>
## Installs, updates and removal

`preview(id, version)` lists every file the skill would write with its size, and marks a file that could run: one with a script extension or a `#!` first line. A package from the site is downloaded through `skillRequest()` up to `maxPackageBytes`, and must match the signed digest. It must unzip within `maxEntries` and `maxUnpackedBytes` into relative paths without `..`, backslashes, colons or control characters. It must also have a top-level `SKILL.md` with a kebab-case `name` and a `description`. The verified files of the four most recent previews are kept for the install that follows.

`installSkill(id, version)` writes into `skillsRoot/<id>` with a marker `.bobwork-skill.json` that records the version and each file's digest. The files are staged under `root/staging` and renamed into place. An update renames the old copy aside first and puts it back when the new one cannot take its place. A directory without Bob Work's marker belongs to the user and is a conflict. A marked directory whose files differ from the marker is modified. Neither is ever written. AI Helper's `.aihelper-skill.json` counts as a marker, with its integer version read as `N.0.0` and its digest covering `SKILL.md`. `removeSkill(id)` moves a marked directory, changed or not, to `root/backups/<id>-<local time>` and returns that path. Installs and removals run one at a time.

<a id="saving-a-task-as-a-skill"></a>
## Saving a task as a skill

The service registers the runtime skill `save-skill`, which only the user can invoke as `/save-skill`. Its instructions tell the agent to turn the conversation's finished task into `skillsRoot/<name>/SKILL.md`, choosing a new kebab-case name and leaving existing skills alone. Without a finished task, the agent writes nothing and says why. The skill it writes has no marker, so it belongs to the user. The skill loader watches `skillsRoot`, so a new skill is available from the next model step.

<a id="submissions"></a>
## Submissions

`userSkills()` lists the user's skills: directories in `skillsRoot` without a marker, with a valid `SKILL.md`, and without links. `submit(input)` checks one of them against the package limits, zips it, and posts it to `POST /api/skills/submissions` as a form. The form holds the zip and what the user says about the skill: a title, summary, category and up to eight tags. A skill that holds a link or breaks a limit is not sent. `submissions()` lists the user's submissions, newest first, with their review status and the reason for a rejection.

<a id="the-skills-panel"></a>
## The Skills panel

The client bundle mounts the `bobSkills` Remote namespace and adds the Skills panel to the sidebar at order 30, after the Usage panel. Its Catalog tab searches titles, ids, tags and summaries, filters by category, and offers Install, Update or Remove per state. Install and Update first show the file list from `preview`, with scripts tagged and a warning that the agent still asks before running one; Remove confirms first and names the backup afterwards. The panel notes that an open conversation's `/` menu shows a change only after the conversation is opened again. Its My skills tab lists the user's skills with a Submit form and the submissions with their status. The Session header shows a Save as skill button at order -6 once the Session is open; it sends `/save-skill` into the Session.

<a id="model-experience"></a>
## Model Experience

Indirectly, through `dsh-skill-filesystem` and `dsh-tool-skill`, which render each installed skill's name and description into the skill catalog, and through `dsh-tool-skill`, which renders the `save-skill` instructions when the user invokes `/save-skill`; `save-skill` is not model-invocable, so it stays out of the model's catalog.

#### KV Cache effect

Installing, updating or removing a skill changes the skill catalog, so the next request carries a replacement catalog after the existing history.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The shipped base bundle trusts no catalog key; Bob Work's release must add the site's public key to `catalogKeys` before the online catalog appears.
- An open conversation's `/` menu caches its skill list, so an installed skill appears there only after the conversation is opened again; the agent can use it from the next step.
- `/save-skill` writes outside the workspace, so the agent's write may ask for approval under the user's permission settings.
- `root` must be on the file system of `skillsRoot`, since installs rename staged directories into place.
- A skill the user changes after submitting it is not resubmitted; the user submits it again.

<a id="dev-note"></a>
### Dev Note

`tests/package.host.spec.ts`, `tests/catalog.host.spec.ts`, `tests/store.host.spec.ts`, and `tests/store-errors.host.spec.ts` cover package checks, catalog verification, the skills directory, and its file system failures. `tests/service.host.spec.ts` runs the Remote methods with a stubbed account and a test signing key. `tests/skills-page.client.spec.tsx` and `tests/mount.client.spec.tsx` cover the Skills panel, the Save as skill button, and the Remote mount. `tests/bob-skills.e2e.ts` boots the headless profile through the Loader with `bob-account` signed in to the mock Bob API site of `@deepseek-ai/dsh-bob-account`. It installs a signed skill that the skill loader then lists, updates AI Helper's copy, submits the user's skill, and removes one into the backups.
