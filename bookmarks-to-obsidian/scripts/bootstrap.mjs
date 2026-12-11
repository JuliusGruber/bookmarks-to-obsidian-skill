#!/usr/bin/env node
// Self-contained, cross-platform startup for the chrome-bookmarks-gateway stack:
//   1. consent gate (refuse without recorded consent — safety belt)
//   2. preflight: gateway build located? chrome located?
//   3. dedicated debugging Chrome on :9222 (idempotent by probe)
//   4. native gateway process on 127.0.0.1:3222 (idempotent by probe)
//   5. poll GET /syncz and classify
// Prints ONE JSON object on stdout for Claude to parse. Decision logic lives in
// src/bootstrap/* (pure, unit-tested); this file only spawns and assembles.
import { spawn } from 'node:child_process';
import { findChromePath, chromeArgs } from './src/bootstrap/chrome.mjs';
import {
  CDP_URL,
  GATEWAY_URL,
  gatewayEnv,
  resolveGatewayEntry,
  resolveProfileDir,
} from './src/bootstrap/gateway-process.mjs';
import { probeUrl } from './src/bootstrap/probe.mjs';
import { interpretSyncz } from './src/bootstrap/syncz.mjs';
import { resolveConfigDir, configPath, readConfig } from './src/bootstrap/config.mjs';

const CHROME_PROBE = `${CDP_URL}/json/version`;
const GATEWAY_PROBE = `${GATEWAY_URL}/healthz`;
const SYNCZ_URL = `${GATEWAY_URL}/syncz`;

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

function emit(obj) {
  process.stdout.write(`${JSON.stringify(obj, null, 2)}\n`);
}

function spawnDetached(cmd, args, env = process.env) {
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true, env });
  child.unref();
}

async function waitUntil(fn, timeoutMs, intervalMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await fn()) return true;
    if (Date.now() >= deadline) return false;
    await delay(intervalMs);
  }
}

async function getSyncz() {
  try {
    const res = await fetch(SYNCZ_URL);
    let body = null;
    try { body = await res.json(); } catch { /* non-JSON */ }
    return { status: res.status, body };
  } catch {
    return { status: 0, body: null };
  }
}

async function pollSyncz(timeoutMs = 30000, intervalMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { status, body } = await getSyncz();
    const verdict = interpretSyncz(status, body);
    if (verdict === 'ready' || verdict === 'not-synced') return { verdict, status, body };
    if (Date.now() >= deadline) return { verdict: 'down', status, body };
    await delay(intervalMs);
  }
}

async function main() {
  // 1. Consent gate (safety belt). bootstrap never runs without recorded consent.
  const cfg = await readConfig(configPath());
  if (!cfg.consentedAt) {
    emit({ status: 'needs-consent', detail: 'No consent recorded. Ask the user, then `node src/bootstrap/config.mjs --consent`.' });
    process.exit(3);
  }

  // 2a. Preflight: a built gateway to run (skipped when one already answers).
  const gatewayUp = await probeUrl(GATEWAY_PROBE);
  const gatewayEntry = resolveGatewayEntry(cfg, process.env);
  if (!gatewayUp && !gatewayEntry) {
    emit({
      status: 'gateway-not-found',
      chrome: 'unknown',
      gateway: 'not-found',
      syncz: null,
      detail: 'Set `gatewayEntry` in config to the built dist/index.js of chrome-bookmarks-gateway.',
    });
    return;
  }

  // 2b. Preflight: locate Chrome.
  const chromePath = findChromePath(process.platform, process.env);
  if (!chromePath) {
    emit({ status: 'chrome-not-found', chrome: 'not-found', gateway: 'unknown', syncz: null });
    return;
  }

  // 3. Dedicated Chrome (persistent profile — keeps the one-time Google sign-in
  //    across runs). Idempotent by probing :9222.
  let chrome = 'running';
  if (!(await probeUrl(CHROME_PROBE))) {
    const profileDir = resolveProfileDir(cfg, resolveConfigDir());
    spawnDetached(chromePath, chromeArgs(profileDir));
    const up = await waitUntil(() => probeUrl(CHROME_PROBE), 20000, 500);
    chrome = up ? 'launched' : 'not-found';
    if (!up) {
      emit({ status: 'down', chrome, gateway: 'unknown', syncz: null });
      return;
    }
  }

  // 4. Native gateway, bound to loopback. Idempotent by probing /healthz.
  let gateway = 'running';
  if (!gatewayUp) {
    spawnDetached(process.execPath, [gatewayEntry], gatewayEnv(process.env));
    const up = await waitUntil(() => probeUrl(GATEWAY_PROBE), 15000, 400);
    gateway = up ? 'started' : 'failed';
    if (!up) {
      emit({ status: 'down', chrome, gateway, syncz: null });
      return;
    }
  }

  // 5. Poll /syncz and classify.
  const { verdict, status } = await pollSyncz();
  emit({
    status: verdict, // ready | not-synced | down
    chrome,
    gateway,
    syncz: { status, ok: status === 200 },
  });
}

main().catch((e) => {
  emit({ status: 'down', error: e.message || String(e) });
  process.exit(1);
});
