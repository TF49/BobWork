// Parse checked-in GitHub Actions workflows and exercise check-release.mjs
// against isolated HTTP fixtures.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { checkReleaseAvailability, releaseIdentity } from "./check-release.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const yaml = require(path.join(root, "harness/node_modules/js-yaml"));

const workflowDir = path.join(root, ".github/workflows");
const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const array = (value) => Array.isArray(value) ? value : value === undefined ? [] : [value];
const steps = (job) => Array.isArray(job?.steps) ? job.steps : [];
const code = (step) => String(step?.run ?? "").replace(/^\s*#.*$/gm, "").replace(/(?:\\|`)\r?\n/g, " ");
const runs = (job, pattern) => steps(job).some((step) => pattern.test(code(step)));
const owns = (value, key) => object(value) && Object.hasOwn(value, key);

function parseWorkflow(source, name) {
  const value = yaml.load(source, { filename: name, json: false });
  assert.ok(object(value) && object(value.jobs), `${name}: workflow jobs must be a mapping`);
  return value;
}

function validate(snapshot) {
  const issues = [];
  let checks = 0;
  const requireCheck = (condition, rule, detail) => {
    checks += 1;
    if (!condition) issues.push(`${rule}: ${detail}`);
  };
  const workflows = snapshot.workflows;
  for (const [name, workflow] of Object.entries(workflows)) {
    for (const [jobName, job] of Object.entries(workflow.jobs ?? {})) {
      for (const [label, node] of [[jobName, job], ...steps(job).map((step, index) => [`${jobName}.steps[${index}]`, step])]) {
        if (!owns(node, "uses")) continue;
        const use = node.uses;
        const local = typeof use === "string" && use.startsWith("./") && !use.split("/").includes("..") && !use.includes("@");
        requireCheck(local || (typeof use === "string" && /^[^@\s]+@[0-9a-f]{40}$/i.test(use)),
          "action-pin", `${name}:${label} must pin external uses to a full 40-character commit SHA`);
      }
      for (const step of steps(job)) {
        requireCheck(!/\bgh\s+release\s+(?:delete(?:-asset)?|upload\b[^\n]*--clobber)\b|(?:^|\s)--clobber\b/m.test(code(step)),
          "immutable-release", `${name}:${jobName} must preserve existing releases and assets`);
      }
    }
  }

  const ci = workflows["ci.yml"] ?? {};
  requireCheck(array(ci.on?.push?.branches).includes("main") && array(ci.on?.pull_request?.branches).includes("main"),
    "ci-triggers", "CI must trigger on push and pull_request to main");
  requireCheck(Object.values(ci.jobs ?? {}).some((job) => runs(job, /\bscripts[\\/]test-release-artifacts\.ps1\b/)),
    "ci-release-artifacts", "CI must run release artifact regressions");
  requireCheck(Object.values(ci.jobs ?? {}).some((job) => runs(job, /\bpnpm\s+(?:run\s+)?test:workflows\b/)),
    "ci-workflows", "CI must run workflow contract regressions");
  requireCheck(Object.values(ci.jobs ?? {}).some((job) => runs(job, /\bvitest\s+run\b/)),
    "ci-desktop-tests", "CI must run desktop updater and packaging unit tests");

  const release = workflows["release.yml"] ?? {};
  const jobs = release.jobs ?? {};
  requireCheck(owns(release.on, "workflow_call") && owns(release.on, "workflow_dispatch"),
    "release-entry", "release must support reusable and manual invocation");
  requireCheck(array(release.on?.push?.tags).some((tag) => tag === "v*.*.*"),
    "release-entry", "version tag pushes must retain the complete release pipeline");
  requireCheck(release.concurrency?.["cancel-in-progress"] === false,
    "release-concurrency", "an in-progress release must not be canceled");
  requireCheck(
    release.permissions?.contents === "write"
      && jobs["check-version"]?.permissions?.contents === "read"
      && jobs.windows?.permissions?.contents === "read"
      && jobs.macos?.permissions?.contents === "read"
      && jobs.publish?.permissions?.contents === "write",
    "release-permissions",
    "only the publish job may write repository contents while keeping workflow_call write scope",
  );

  const preflight = jobs["check-version"];
  requireCheck(Boolean(preflight) && runs(preflight, /\bnode\s+scripts\/check-release\.mjs\b/)
    && typeof preflight.outputs?.should_release === "string" && typeof preflight.outputs?.tag === "string",
    "release-preflight", "release identity and availability must be checked before builds");

  for (const name of ["windows", "macos", "publish"]) {
    const job = jobs[name];
    requireCheck(Boolean(job), "release-platforms", `release ${name} job is required`);
    const condition = String(job?.if).replace(/\$\{\{|\}\}/g, "").trim();
    requireCheck(array(job?.needs).includes("check-version") && /^needs\.check-version\.outputs\.should_release\s*==\s*'true'$/.test(condition),
      "release-gate", `${name} must skip work when the version already exists`);
  }
  requireCheck(/windows/.test(String(jobs.windows?.["runs-on"])), "release-platforms", "Windows release requires a Windows runner");
  const macTargets = array(jobs.macos?.strategy?.matrix?.target);
  requireCheck(macTargets.includes("mac-arm64") && macTargets.includes("mac-x64"),
    "release-platforms", "both macOS architectures (mac-arm64, mac-x64) must build");
  requireCheck(runs(jobs.windows, /\bpackage:win:x64:unsigned\b/) && runs(jobs.windows, /\bpackage-release\.ps1\b/),
    "release-packaging", "Windows must build and stage its installer and standalone zip");
  requireCheck(runs(jobs.macos, /\bpackage:mac:/) && runs(jobs.macos, /\bpackage-macos\.sh\b/),
    "release-packaging", "each macOS architecture must build and validate its DMG");

  requireCheck(["windows", "macos"].every((name) => array(jobs.publish?.needs).includes(name)),
    "release-join", "publishing must wait for Windows and both macOS artifacts");
  const publishSteps = steps(jobs.publish);
  const download = publishSteps.findIndex((step) => String(step.uses).startsWith("actions/download-artifact@"));
  const finalize = publishSteps.findIndex((step) => /\bfinalize-update-manifest\.ps1\b/.test(code(step)));
  const publish = publishSteps.findIndex((step) => /\bgh\s+release\s+create\b/.test(code(step)));
  requireCheck(download >= 0 && finalize > download && publish > finalize,
    "release-finalize", "downloaded platform assets must be finalized before release creation");
  const finalCheck = publishSteps.findIndex((step) => step.id === "final-check" && /\bnode\s+scripts\/check-release\.mjs\b/.test(code(step)));
  const publishCondition = String(publishSteps[publish]?.if).replace(/\$\{\{|\}\}/g, "").trim();
  requireCheck(finalCheck > finalize && finalCheck < publish && /^steps\.final-check\.outputs\.should_release\s*==\s*'true'$/.test(publishCondition),
    "release-final-check", "release availability and tag commit must be checked again immediately before creating a release");
  requireCheck(publishSteps.every((step) => !/\bgh\s+release\s+upload\b/.test(code(step))),
    "immutable-release", "release creation must not upload into an existing release");

  const wrapper = workflows["update-release.yml"] ?? {};
  const wrapperPaths = array(wrapper.on?.push?.paths);
  requireCheck(array(wrapper.on?.push?.branches).includes("main")
    && wrapperPaths.includes("package.json")
    && wrapperPaths.includes("harness/apps/desktop/package.json")
    && !owns(wrapper.on?.push, "tags") && !owns(wrapper.on?.push, "tags-ignore") && owns(wrapper.on, "workflow_dispatch")
    && Object.keys(wrapper.on ?? {}).every((event) => ["push", "workflow_dispatch"].includes(event)),
    "wrapper-trigger", "version changes on main (including desktop manifest within GitHub's 300-file paths cap) and manual runs must delegate without a second tag trigger");
  const wrapperJobs = Object.values(wrapper.jobs ?? {});
  requireCheck(wrapperJobs.length === 1 && wrapperJobs[0].uses === "./.github/workflows/release.yml"
    && wrapperJobs[0].secrets === "inherit" && !owns(wrapperJobs[0], "steps") && !owns(wrapperJobs[0], "runs-on"),
    "wrapper-delegation", "update-release must be a thin local reusable-workflow caller with inherited signing secrets");

  return { issues, checks };
}

const snapshot = {
  workflows: Object.fromEntries(fs.readdirSync(workflowDir).filter((name) => /\.ya?ml$/.test(name))
    .map((name) => [name, parseWorkflow(fs.readFileSync(path.join(workflowDir, name), "utf8"), name)])),
};
const actual = validate(snapshot);
assert.deepEqual(actual.issues, [], `Workflow security contracts failed:\n${actual.issues.join("\n")}`);

let mutations = 0;
function rejectsMutation(name, mutate, rule) {
  const changed = structuredClone(snapshot);
  mutate(changed);
  for (const [file, workflow] of Object.entries(changed.workflows)) changed.workflows[file] = parseWorkflow(yaml.dump(workflow), file);
  const result = validate(changed);
  assert.ok(result.issues.some((issue) => issue.startsWith(`${rule}:`)), `${name}: mutation escaped ${rule}\n${result.issues.join("\n")}`);
  mutations += 1;
}

rejectsMutation("mutable action tag", (copy) => { copy.workflows["ci.yml"].jobs["release-artifacts"].steps.find((s) => s.uses).uses = "actions/checkout@v7"; }, "action-pin");
rejectsMutation("missing macOS build", (copy) => { delete copy.workflows["release.yml"].jobs.macos; }, "release-platforms");
rejectsMutation("asset overwrite", (copy) => { copy.workflows["release.yml"].jobs.publish.steps.push({ run: "gh release upload v1.0.0 file.exe --clobber" }); }, "immutable-release");
rejectsMutation("publish before macOS", (copy) => {
  const job = copy.workflows["release.yml"].jobs.publish;
  job.needs = array(job.needs).filter((name) => name !== "macos");
}, "release-join");
rejectsMutation("bypass release gate", (copy) => { copy.workflows["release.yml"].jobs.windows.if = "true"; }, "release-gate");
rejectsMutation("missing final tag check", (copy) => {
  const job = copy.workflows["release.yml"].jobs.publish;
  job.steps = job.steps.filter((step) => step.id !== "final-check");
}, "release-final-check");
rejectsMutation("second tag publisher", (copy) => { copy.workflows["update-release.yml"].on.push.tags = ["v*"]; }, "wrapper-trigger");
rejectsMutation("missing desktop manifest trigger", (copy) => {
  copy.workflows["update-release.yml"].on.push.paths = array(copy.workflows["update-release.yml"].on.push.paths)
    .filter((entry) => entry !== "harness/apps/desktop/package.json");
}, "wrapper-trigger");
assert.throws(() => yaml.load("jobs: {}\njobs: {}\n", { json: false }), /duplicated mapping key/);

const identity = { version: "0.0.5", desktopVersion: "0.0.5", refType: "tag", refName: "v0.0.5" };
const checkoutCommit = "a".repeat(40);
const options = { ...identity, repository: "TF49/BobWork", token: "synthetic-test-token", commit: checkoutCommit };
assert.equal(releaseIdentity(identity), "v0.0.5");
assert.equal(releaseIdentity({ ...identity, refType: "branch", refName: "main" }), "v0.0.5");
for (const invalid of [{ version: "0.0.6" }, { desktopVersion: "0.0.6" }, { refName: "v9.9.9" }]) {
  assert.throws(() => releaseIdentity({ ...identity, ...invalid }));
}

let httpChecks = 0;
let availabilityChecks = 0;
const releasePath = "/releases/tags/v0.0.5";
const refPath = "/git/ref/tags/v0.0.5";
const missingRelease = { path: releasePath, status: 404 };
const target = (type, sha) => ({ type, sha });
const refResponse = (object) => ({ path: refPath, status: 200, payload: { ref: "refs/tags/v0.0.5", object } });

async function availability(responses, overrides = {}) {
  const remaining = [...responses];
  availabilityChecks += 1;
  try {
    return await checkReleaseAvailability({ ...options, ...overrides }, async (url, init) => {
      httpChecks += 1;
      const next = remaining.shift();
      assert.ok(next, `unexpected HTTP request: ${url}`);
      assert.equal(url, `https://api.github.com/repos/TF49/BobWork${next.path}`);
      assert.equal(init.redirect, "error");
      return { status: next.status, json: async () => next.payload };
    });
  } finally {
    assert.equal(remaining.length, 0, "expected HTTP fixtures were not consumed");
  }
}

assert.deepEqual(await availability([missingRelease, { path: refPath, status: 404 }]), { tag: "v0.0.5", shouldRelease: true });
assert.deepEqual(await availability([{ path: releasePath, status: 200, payload: { tag_name: "v0.0.5" } }]), { tag: "v0.0.5", shouldRelease: false });
assert.deepEqual(await availability([missingRelease, refResponse(target("commit", checkoutCommit))]), { tag: "v0.0.5", shouldRelease: true });
await assert.rejects(availability([missingRelease, refResponse(target("commit", "b".repeat(40)))]), /commit does not match/);

console.log(`Workflow security: ${actual.checks} structural checks passed; ${mutations} unsafe mutations rejected; ${availabilityChecks} release preflight cases verified with ${httpChecks} HTTP fixtures.`);
