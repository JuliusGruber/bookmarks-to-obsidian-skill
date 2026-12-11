#!/usr/bin/env node
// Self-contained, cross-platform shutdown for the chrome-bookmarks-gateway stack —
// the mirror of bootstrap.mjs. Tears down in reverse of startup order:
//   1. native gateway :3222      (find the listening PID, kill it, verify)
//   2. dedicated Chrome :9222    (close over CDP — only that instance, verify)
// Each step is idempotent: a piece already gone is reported `absent`, never an
// error. No consent gate — teardown only touches the skill's own isolated stack,
// never user data or the everyday browser. Final state is VERIFIED by re-probing
// :3222/:9222, treated as the authority over spawn exit codes. Prints ONE JSON
// object on stdout for Claude to parse. Decision logic lives in
// src/bootstrap/teardown.mjs (pure, unit-tested); this file only spawns + verifies.
import { spawnSync } from 'node:child_process';
import puppeteer from 'puppeteer-core';
import { CDP_URL, GATEWAY_PORT, GATEWAY_URL } from './src/bootstrap/gateway-process.mjs';
import { probeUrl } from './src/bootstrap/probe.mjs';
import {
  listenerPidCommand,
  parseListenerPids,
  killPidCommand,
  classifyTeardown,
} from './src/bootstrap/teardown.mjs';

const CHROME_PROBE = `${CDP_URL}/json/version`;
const GATEWAY_PROBE = `${GATEWAY_URL}/healthz`;

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

function emit(obj) {
  process.stdout.write(`${JSON.stringify(obj, null, 2)}\n`);
}

// Re-probe `url` until nothing answers (true), or the deadline passes (false).
async function waitGone(url, timeoutMs = 6000, intervalMs = 400) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (!(await probeUrl(url))) return true;
    if (Date.now() >= deadline) return false;
    await delay(intervalMs);
  }
}

// 1. Gateway. No /healthz on :3222 -> absent. Else find the listener PID(s), kill, verify.
async function teardownGateway() {
  if (!(await probeUrl(GATEWAY_PROBE))) return 'absent';
  const list = listenerPidCommand(process.platform, GATEWAY_PORT);
  const out = spawnSync(list.cmd, list.args, { encoding: 'utf8' });
  const pids = parseListenerPids(process.platform, out.stdout || '', GATEWAY_PORT);
  for (const pid of pids) {
    const k = killPidCommand(process.platform, pid);
    spawnSync(k.cmd, k.args, { stdio: 'ignore' });
  }
  return (await waitGone(GATEWAY_PROBE)) ? 'killed' : 'error';
}

// 2. Chrome. Nothing on :9222 -> absent. Else connect over CDP and close ONLY that
//    instance (never the user's everyday Chrome). Re-probe to confirm it went down.
async function teardownChrome() {
  if (!(await probeUrl(CHROME_PROBE))) return 'absent';
  try {
    const browser = await puppeteer.connect({ browserURL: CDP_URL, protocolTimeout: 60000 });
    await browser.close();
  } catch {
    // Connect/close raced or failed; the re-probe below is the authority.
  }
  return (await waitGone(CHROME_PROBE)) ? 'closed' : 'error';
}

async function main() {
  const gateway = await teardownGateway();
  const chrome = await teardownChrome();
  emit({ status: classifyTeardown({ gateway, chrome }), gateway, chrome });
}

main().catch((e) => {
  emit({ status: 'partial', error: e.message || String(e) });
  process.exit(1);
});
