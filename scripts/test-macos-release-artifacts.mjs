#!/usr/bin/env node
// Real DMG mounting and updater signing on a disposable macOS CI runner.
// This does not install/launch AI Helper or test Apple signing/notarization.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

assert.equal(process.platform, "darwin", "this regression requires real macOS tools");
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixture = mkdtempSync(path.join(tmpdir(), "ai-helper-macos-release-test-"));
const temporary = path.join(fixture, "tmp");
const bin = path.join(fixture, "bin");
const keyPath = path.join(fixture, "fixture-only.key");
const publicKeyPath = `${keyPath}.pub`;
const cli = path.join(repo, "node_modules/@tauri-apps/cli/tauri.js");
const packageJson = JSON.parse(readFileSync(path.join(repo, "package.json"), "utf8"));
const config = JSON.parse(readFileSync(path.join(repo, "src-tauri/tauri.conf.json"), "utf8"));
const tag = `v${packageJson.version}`;
const assetRoot = path.join(fixture, "release", tag);
const baseEnv = { ...process.env };
// pnpm/Node can enable the compile cache automatically. Keep that unrelated
// cache out of TMPDIR, whose emptiness proves the DMG mount was cleaned up.
baseEnv.NODE_COMPILE_CACHE = path.join(fixture, "node-compile-cache");
baseEnv.NODE_DISABLE_COMPILE_CACHE = "1";
for (const name of [
  "TAURI_SIGNING_PRIVATE_KEY",
  "TAURI_SIGNING_PRIVATE_KEY_PASSWORD",
  "TAURI_PRIVATE_KEY",
  "TAURI_PRIVATE_KEY_PATH",
  "TAURI_PRIVATE_KEY_PASSWORD",
  "AI_HELPER_MACOS_DISTRIBUTION",
  "AI_HELPER_MACOS_SIGNING_IDENTITY",
  "AI_HELPER_MACOS_TEAM_ID",
  "AI_HELPER_MACOS_NOTARY_PROFILE",
  "AI_HELPER_MACOS_NOTARY_KEYCHAIN",
]) {
  delete baseEnv[name];
}

function run(command, args, { env = baseEnv, reject = false, quietError = false } = {}) {
  const result = spawnSync(command, args, {
    cwd: repo,
    env,
    encoding: "utf8",
    input: "",
    timeout: 120_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (reject) {
    assert.notEqual(result.status, 0, `unexpected success: ${path.basename(command)}`);
  } else if (result.status !== 0) {
    throw new Error(
      `${path.basename(command)} failed (${result.status})${quietError ? "" : `:\n${result.stdout}${result.stderr}`}`,
    );
  }
  return result;
}

function xml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;",
  })[character]);
}

function sourceDmg(target, architecture) {
  return path.join(
    fixture, "src-tauri/target", target, "release/bundle/dmg",
    `${config.productName}_${packageJson.version}_${architecture}.dmg`,
  );
}

function publishedDmg(architecture) {
  return path.join(assetRoot, `Bob-Work-${tag}-macOS-${architecture}.dmg`);
}

function createApp(label, binaryArchitecture, version, buildIdentity = "") {
  const contents = path.join(fixture, "sources", label, `${config.productName}.app/Contents`);
  const executable = "ai-helper-fixture";
  mkdirSync(path.join(contents, "MacOS"), { recursive: true });
  mkdirSync(path.join(contents, "Resources"));
  const source = path.join(fixture, "fixture-main.c");
  writeFileSync(source, `#include <stdio.h>\nint main(void) { puts(${JSON.stringify(buildIdentity)}); return 0; }\n`);
  run("xcrun", [
    "--sdk", "macosx", "clang", "-arch", binaryArchitecture,
    "-mmacosx-version-min=11.0", source, "-o", path.join(contents, "MacOS", executable),
  ]);
  assert.equal(run("lipo", ["-archs", path.join(contents, "MacOS", executable)]).stdout.trim(), binaryArchitecture);
  writeFileSync(path.join(contents, "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleDisplayName</key><string>${xml(config.productName)}</string>
<key>CFBundleIdentifier</key><string>${xml(config.identifier)}</string>
<key>CFBundleShortVersionString</key><string>${xml(version)}</string>
<key>CFBundleVersion</key><string>${xml(version)}</string>
<key>CFBundleExecutable</key><string>${executable}</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>\n`);
  copyFileSync(path.join(repo, "LICENSE"), path.join(contents, "Resources/LICENSE.txt"));
  copyFileSync(path.join(repo, "THIRD_PARTY_NOTICES.md"), path.join(contents, "Resources/THIRD_PARTY_NOTICES.md"));
  return path.dirname(contents);
}

function createDmg(label, binaryArchitecture, version = packageJson.version) {
  const app = createApp(label, binaryArchitecture, version);
  const dmg = path.join(fixture, `${label}.dmg`);
  run("hdiutil", [
    "create", "-quiet", "-fs", "HFS+", "-format", "UDZO", "-volname", "AI Helper regression",
    "-srcfolder", path.dirname(app), dmg,
  ]);
  return dmg;
}

function placeDmg(dmg, target, architecture) {
  const destination = sourceDmg(target, architecture);
  mkdirSync(path.dirname(destination), { recursive: true });
  copyFileSync(dmg, destination);
}

function packageDmg(target, env, reject = false) {
  const result = run("bash", [path.join(fixture, "scripts/package-macos.sh"), tag, target], { env, reject });
  assert.deepEqual(readdirSync(temporary), [], "packaging left a validation mount or temporary directory");
  return result;
}

function verifyArtifact(file, signature = `${file}.sig`, reject = false) {
  const result = run("cargo", [
    "run", "--quiet", "--locked", "--manifest-path", path.join(repo, "src-tauri/Cargo.toml"),
    "--example", "verify-update-artifact", "--", file, signature, publicKeyPath,
  ], { reject });
  if (reject) assert.ok(result.stderr.includes("更新签名验证失败"), "the production verifier must reject the signature");
}

try {
  mkdirSync(temporary);
  mkdirSync(bin);
  mkdirSync(path.join(fixture, "scripts"));
  mkdirSync(path.join(fixture, "src-tauri"));
  for (const name of ["package.json", "LICENSE", "THIRD_PARTY_NOTICES.md"]) {
    copyFileSync(path.join(repo, name), path.join(fixture, name));
  }
  copyFileSync(path.join(repo, "src-tauri/tauri.conf.json"), path.join(fixture, "src-tauri/tauri.conf.json"));
  copyFileSync(path.join(repo, "scripts/package-macos.sh"), path.join(fixture, "scripts/package-macos.sh"));
  // The fixture deliberately has no node_modules. Forward the *real* package
  // manager to this checkout's locked CLI; no signer or macOS tool is mocked.
  const actualPnpm = run("/bin/sh", ["-c", "command -v pnpm"]).stdout.trim();
  assert.ok(path.isAbsolute(actualPnpm), "pnpm must resolve to an executable path");
  const wrapper = path.join(bin, "pnpm");
  writeFileSync(wrapper, '#!/usr/bin/env bash\nset -euo pipefail\nexec "$AI_HELPER_TEST_PNPM" --dir "$AI_HELPER_TEST_SOURCE_ROOT" "$@"\n');
  chmodSync(wrapper, 0o755);
  const cliPackage = JSON.parse(readFileSync(path.join(repo, "node_modules/@tauri-apps/cli/package.json"), "utf8"));
  assert.equal(cliPackage.version, "2.8.1", "update this regression when the locked Tauri CLI changes");
  const password = randomBytes(16).toString("hex");
  run(process.execPath, [cli, "signer", "generate", "--write-keys", keyPath, "--password", password, "--ci"], { quietError: true });
  chmodSync(keyPath, 0o600);
  assert.ok(statSync(publicKeyPath).size > 0);
  const packageEnv = {
    ...baseEnv,
    PATH: `${bin}${path.delimiter}${baseEnv.PATH}`,
    TMPDIR: `${temporary}/`,
    GITHUB_REF_TYPE: "branch",
    GITHUB_REF_NAME: "isolated-artifact-regression",
    AI_HELPER_TEST_PNPM: actualPnpm,
    AI_HELPER_TEST_SOURCE_ROOT: repo,
  };
  const signingEnv = {
    ...packageEnv,
    TAURI_SIGNING_PRIVATE_KEY: keyPath,
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: password,
  };
  const arm = createDmg("correct-arm64", "arm64");
  const intel = createDmg("correct-x86_64", "x86_64");
  for (const [target, architecture, dmg] of [
    ["aarch64-apple-darwin", "aarch64", arm],
    ["x86_64-apple-darwin", "x64", intel],
  ]) {
    placeDmg(dmg, target, architecture);
    packageDmg(target, signingEnv);
    const published = publishedDmg(architecture);
    assert.deepEqual(readFileSync(published), readFileSync(dmg));
    assert.ok(statSync(`${published}.sig`).size > 0);
    verifyArtifact(published);
  }
  const tampered = path.join(fixture, "tampered.dmg");
  writeFileSync(tampered, Buffer.concat([readFileSync(publishedDmg("aarch64")), Buffer.from("tampered")]));
  verifyArtifact(tampered, `${publishedDmg("aarch64")}.sig`, true);
  verifyArtifact(publishedDmg("aarch64"), `${publishedDmg("x64")}.sig`, true);

  const wrongVersion = createDmg("wrong-version", "arm64", "0.0.0");
  const armSignature = `${publishedDmg("aarch64")}.sig`;
  const intelSignature = readFileSync(`${publishedDmg("x64")}.sig`);
  for (const [dmg, env, expectedMessage] of [
    [wrongVersion, signingEnv, "version/product identity"],
    [intel, signingEnv, "target architecture"],
  ]) {
    placeDmg(dmg, "aarch64-apple-darwin", "aarch64");
    writeFileSync(armSignature, "obsolete-signature-must-not-survive");
    const result = packageDmg("aarch64-apple-darwin", env, true);
    if (expectedMessage) assert.ok(`${result.stdout}${result.stderr}`.includes(expectedMessage));
    assert.ok(!existsSync(armSignature), "failed packaging retained an old updater signature");
    assert.deepEqual(readFileSync(`${publishedDmg("x64")}.sig`), intelSignature, "a failed arm64 retry must preserve the x64 signature");
  }
  // Unsigned packaging (no signing key) must succeed and remove any stale signature.
  placeDmg(arm, "aarch64-apple-darwin", "aarch64");
  writeFileSync(armSignature, "obsolete-signature-must-not-survive");
  packageDmg("aarch64-apple-darwin", packageEnv, false);
  assert.ok(!existsSync(armSignature), "unsigned packaging retained an old updater signature");
  assert.deepEqual(readFileSync(publishedDmg("aarch64")), readFileSync(arm));
  assert.deepEqual(readFileSync(`${publishedDmg("x64")}.sig`), intelSignature, "unsigned arm64 packaging must preserve the x64 signature");
  console.log("Real macOS DMG regressions passed: arm64/x86_64, application identity, real Tauri signing, optional unsigned mode and Rust verification, tampering and failed packaging.");

  // Use the production verifier in the real checkout while the fixture owns
  // all release outputs, application bundles and signing keys.
  const cargo = run("/bin/sh", ["-c", "command -v cargo"]).stdout.trim();
  const cargoWrapper = path.join(bin, "cargo");
  writeFileSync(cargoWrapper, `#!/usr/bin/env node
import { spawnSync } from "node:child_process";
const args = process.argv.slice(2).map(arg => arg === process.env.AI_HELPER_TEST_MANIFEST
  ? process.env.AI_HELPER_TEST_SOURCE_ROOT + "/src-tauri/Cargo.toml" : arg);
const result = spawnSync(process.env.AI_HELPER_TEST_CARGO, args, {
  cwd: process.env.AI_HELPER_TEST_SOURCE_ROOT, stdio: "inherit",
});
process.exit(result.status ?? 1);
`);
  chmodSync(cargoWrapper, 0o755);
  const forkTag = `${tag}-macos.23`;
  const forkEnv = {
    ...packageEnv,
    SKIP_BUILD: "1",
    AI_HELPER_TEST_MANIFEST: path.join(fixture, "src-tauri/Cargo.toml"),
    AI_HELPER_TEST_CARGO: cargo,
    AI_HELPER_MACOS_SIGNING_KEY_PATH: keyPath,
    AI_HELPER_MACOS_SIGNING_KEY_PASSWORD: password,
  };
  copyFileSync(publicKeyPath, path.join(fixture, "src-tauri/macos-updater.pub"));
  const keyText = readFileSync(publicKeyPath, "utf8").trim();
  const forkApp = createApp("fork", "arm64", packageJson.version, `AI_HELPER_FORK_BUILD[${forkTag}]\n${keyText}`);
  const app = `${config.productName}.app`;
  const appDest = path.join(fixture, "src-tauri/target/aarch64-apple-darwin/release/bundle/macos", app);
  mkdirSync(path.dirname(appDest), { recursive: true });
  run("ditto", [forkApp, appDest]);
  const forkPackage = (env = forkEnv, reject = false) => run("bash", [
    path.join(fixture, "scripts/package-macos.sh"), forkTag, "aarch64-apple-darwin",
  ], { env, reject });
  forkPackage();
  const forkOut = path.join(fixture, "release", forkTag);
  const archiveName = `AI-Helper-${forkTag}-macOS-aarch64.app.tar.gz`;
  const manifestPath = path.join(forkOut, "latest.json");
  const archivePath = path.join(forkOut, archiveName);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  assert.equal(manifest.version, forkTag.slice(1));
  assert.deepEqual(Object.keys(manifest.platforms), ["darwin-aarch64"]);
  const artifact = manifest.platforms["darwin-aarch64"];
  assert.equal(artifact.url, `https://github.com/d100000/AI-Helper/releases/download/${forkTag}/${archiveName}`);
  verifyArtifact(manifestPath);
  const archiveSig = path.join(fixture, "archive.sig");
  writeFileSync(archiveSig, artifact.signature);
  verifyArtifact(archivePath, archiveSig);
  const extracted = path.join(fixture, "extracted");
  mkdirSync(extracted);
  run("tar", ["-xzf", archivePath, "-C", extracted]);
  assert.deepEqual(readdirSync(extracted), [app]);
  run("codesign", ["--verify", "--deep", "--strict", path.join(extracted, app)]);
  const badKey = path.join(fixture, "wrong.key");
  run(process.execPath, [cli, "signer", "generate", "--write-keys", badKey, "--password", password, "--ci"], { quietError: true });
  const previousManifest = readFileSync(manifestPath);
  const missingCredential = forkPackage({ ...forkEnv, AI_HELPER_MACOS_DISTRIBUTION: "developer-id" }, true);
  assert.ok(missingCredential.stderr.includes("Developer ID Application signing identity required"));
  const unavailableIdentity = forkPackage({
    ...forkEnv,
    AI_HELPER_MACOS_DISTRIBUTION: "developer-id",
    AI_HELPER_MACOS_SIGNING_IDENTITY: "fixture-only nonexistent signing identity",
    AI_HELPER_MACOS_TEAM_ID: "1234567890",
    AI_HELPER_MACOS_NOTARY_PROFILE: "fixture-only",
  }, true);
  assert.ok(unavailableIdentity.stderr.includes("identity"), "missing Developer ID must fail before notarization");
  assert.deepEqual(readFileSync(manifestPath), previousManifest, "missing Developer ID damaged existing release");
  const rejected = forkPackage({ ...forkEnv, AI_HELPER_MACOS_SIGNING_KEY_PATH: badKey }, true);
  assert.ok(rejected.stderr.includes("更新签名验证失败"), "wrong signing identity must fail in the production verifier");
  assert.deepEqual(readFileSync(manifestPath), previousManifest, "failed rebuild damaged existing release");
  writeFileSync(path.join(forkOut, "release-notes.md"), "local notes");
  forkPackage();
  assert.equal(readFileSync(path.join(forkOut, "release-notes.md"), "utf8"), "local notes");
  verifyArtifact(manifestPath);
  assert.deepEqual(readdirSync(temporary), [], "fork packaging leaked a mount or temporary directory");
  console.log("Fork update release passed: signed manifest and archive, verified extracted app, wrong-key rejection and complete replacement on retry.");
} finally {
  // Never recursively traverse a validation directory if hdiutil failed to
  // detach it. The package script normally empties this directory via its trap.
  rmSync(keyPath, { force: true });
  if (existsSync(temporary) && readdirSync(temporary).length !== 0) {
    console.error(`Validation directory remains; preserving isolated fixture: ${fixture}`);
  } else {
    rmSync(fixture, { recursive: true, force: true });
  }
}
