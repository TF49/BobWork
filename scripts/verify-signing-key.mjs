#!/usr/bin/env node
// Preflight validation for Tauri updater signing credentials.
// Signs a disposable probe file with the locked Tauri CLI and verifies the
// signature against src-tauri/tauri.conf.json's plugins.updater.pubkey so
// password/key mismatches fail in seconds instead of after 30+ minute builds.
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DEFAULT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export function stripTrailingLineEndings(value) {
  return String(value ?? "").replace(/[\r\n]+$/, "");
}

export function parseMinisignPublicKey(pubkeyB64) {
  const decoded = Buffer.from(String(pubkeyB64 ?? "").trim(), "base64").toString("utf8").trim();
  const lines = decoded.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length < 2) {
    throw new Error("Invalid plugins.updater.pubkey format in tauri.conf.json.");
  }
  const binary = Buffer.from(lines[1], "base64");
  if (binary.length !== 42 || binary.subarray(0, 2).toString("ascii") !== "Ed") {
    throw new Error("Unsupported minisign public key payload in tauri.conf.json.");
  }
  const keyId = Buffer.from(binary.subarray(2, 10)).reverse().toString("hex").toUpperCase();
  const rawPublicKey = binary.subarray(10, 42);
  const publicKey = crypto.createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, rawPublicKey]),
    format: "der",
    type: "spki",
  });
  return { keyId, publicKey };
}

export function parseMinisignSignature(signatureB64) {
  const decoded = Buffer.from(String(signatureB64 ?? "").trim(), "base64").toString("utf8").trim();
  const lines = decoded.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length < 2) {
    throw new Error("Generated minisign signature is malformed.");
  }
  const binary = Buffer.from(lines[1], "base64");
  if (binary.length !== 74) {
    throw new Error("Generated minisign signature has unexpected length.");
  }
  const algorithm = binary.subarray(0, 2).toString("ascii");
  if (algorithm !== "Ed" && algorithm !== "ED") {
    throw new Error(`Unsupported minisign signature algorithm: ${algorithm}`);
  }
  const keyId = Buffer.from(binary.subarray(2, 10)).reverse().toString("hex").toUpperCase();
  const signatureBytes = binary.subarray(10, 74);
  return { algorithm, keyId, signatureBytes };
}

export function verifySigningKey({
  repoRoot = DEFAULT_REPO_ROOT,
  env = process.env,
  pubkeyB64,
} = {}) {
  const rawKey = (env.TAURI_SIGNING_PRIVATE_KEY ?? env.TAURI_PRIVATE_KEY ?? "").trim();
  if (!rawKey) {
    return { skipped: true };
  }

  let signingKey = rawKey;
  if (!/[\r\n]/.test(signingKey) && fs.existsSync(signingKey) && fs.statSync(signingKey).isFile()) {
    signingKey = fs.readFileSync(signingKey, "utf8").trim();
  }

  const rawPassword = env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD !== undefined
    ? env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD
    : (env.TAURI_PRIVATE_KEY_PASSWORD ?? "");
  const password = stripTrailingLineEndings(rawPassword);

  const expectedPubkeyB64 = pubkeyB64 ?? JSON.parse(
    fs.readFileSync(path.join(repoRoot, "src-tauri/tauri.conf.json"), "utf8"),
  )?.plugins?.updater?.pubkey;
  if (!expectedPubkeyB64) {
    throw new Error("Missing plugins.updater.pubkey in src-tauri/tauri.conf.json.");
  }
  const expected = parseMinisignPublicKey(expectedPubkeyB64);

  const tauriCli = path.join(repoRoot, "node_modules/@tauri-apps/cli/tauri.js");
  if (!fs.existsSync(tauriCli)) {
    throw new Error(`Tauri CLI not found at ${tauriCli}. Run pnpm install --frozen-lockfile first.`);
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "bob-work-signing-check-"));
  try {
    const probePath = path.join(tempDir, "probe.txt");
    const probeData = Buffer.from("bob-work-signing-preflight\n", "utf8");
    fs.writeFileSync(probePath, probeData);

    const childEnv = { ...process.env };
    delete childEnv.TAURI_SIGNING_PRIVATE_KEY;
    delete childEnv.TAURI_SIGNING_PRIVATE_KEY_PASSWORD;
    delete childEnv.TAURI_PRIVATE_KEY_PATH;
    childEnv.TAURI_PRIVATE_KEY = signingKey;
    const args = [tauriCli, "signer", "sign", probePath];
    if (password.length > 0) {
      childEnv.TAURI_PRIVATE_KEY_PASSWORD = password;
    } else {
      delete childEnv.TAURI_PRIVATE_KEY_PASSWORD;
      args.push("--password=");
    }

    const result = spawnSync(process.execPath, args, {
      cwd: repoRoot,
      env: childEnv,
      input: "",
      encoding: "utf8",
      timeout: 30_000,
    });
    if (result.error) {
      throw result.error;
    }
    if (result.status !== 0) {
      const detail = `${result.stderr ?? ""}\n${result.stdout ?? ""}`.trim();
      if (/Wrong password for that key/i.test(detail)) {
        const hint = password.length > 0
          ? "TAURI_SIGNING_PRIVATE_KEY_PASSWORD does not unlock TAURI_SIGNING_PRIVATE_KEY. Verify both GitHub Secrets match (or delete TAURI_SIGNING_PRIVATE_KEY_PASSWORD if the key has no password)."
          : "TAURI_SIGNING_PRIVATE_KEY is password-protected, but TAURI_SIGNING_PRIVATE_KEY_PASSWORD is empty or not set in GitHub Secrets.";
        throw new Error(`Updater signing key preflight failed: ${hint}`);
      }
      throw new Error(`Updater signing key preflight failed (exit ${result.status}): ${detail}`);
    }

    const sigPath = `${probePath}.sig`;
    if (!fs.existsSync(sigPath)) {
      throw new Error("Updater signing key preflight failed: signer exited 0 without writing a .sig file.");
    }
    const parsedSig = parseMinisignSignature(fs.readFileSync(sigPath, "utf8"));
    if (parsedSig.keyId !== expected.keyId) {
      throw new Error(
        `Updater signing key mismatch: TAURI_SIGNING_PRIVATE_KEY has key ID ${parsedSig.keyId}, `
        + `but src-tauri/tauri.conf.json plugins.updater.pubkey expects ${expected.keyId}.`,
      );
    }
    const payload = parsedSig.algorithm === "ED"
      ? crypto.createHash("blake2b512").update(probeData).digest()
      : probeData;
    const verified = crypto.verify(null, payload, expected.publicKey, parsedSig.signatureBytes);
    if (!verified) {
      throw new Error(
        `Updater signing key mismatch: signature from TAURI_SIGNING_PRIVATE_KEY (key ID ${parsedSig.keyId}) `
        + "failed Ed25519 verification against src-tauri/tauri.conf.json plugins.updater.pubkey.",
      );
    }
    return { skipped: false, keyId: parsedSig.keyId };
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const outcome = verifySigningKey();
    if (outcome.skipped) {
      console.log("TAURI_SIGNING_PRIVATE_KEY not set; release will proceed in unsigned mode.");
    } else {
      console.log(`Verified updater signing key (key ID ${outcome.keyId}) matches src-tauri/tauri.conf.json.`);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
