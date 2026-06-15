#!/usr/bin/env node
// Self-contained, cross-platform shutdown for the chrome-bookmarks-gateway stack —
// the mirror of bootstrap.mjs. Tears down in reverse of startup order:
//   1. gateway container          (docker rm -f cbg)
//   2. bundled CDP proxy :9223    (find the listening PID, kill it, verify)
//   3. dedicated Chrome :9222     (close over CDP — only that instance, verify)
// Each step is idempotent: a piece already gone is reported `absent`, never an
// error. No consent gate — teardown only touches the skill's own isolated stack,
// never user data or the everyday browser. Final state is VERIFIED by re-probing
// :9222/:9223, treated as the authority over spawn exit codes. Prints ONE JSON
// object on stdout for Claude to parse. Decision logic lives in
// src/bootstrap/teardown.mjs (pure, unit-tested); this file only spawns + verifies.
import { spawnSync } from 'node:child_process';
import puppeteer from 'puppeteer-core';
import { isDaemonUp } from './src/bootstrap/docker.mjs';
import { probeUrl } from './src/bootstrap/probe.mjs';
import {
  dockerRmArgs,
  listenerPidCommand,
  parseListenerPids,
  killPidCommand,
  classifyTeardown,
} from './src/bootstrap/teardown.mjs';

const PROXY_PORT = 9223;
const CHROME_URL = 'http://127.0.0.1:9222';
const CHROME_PROBE = 'http://127.0.0.1:9222/json/version';
const PROXY_PROBE = 'http://127.0.0.1:9223/json/version';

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

// 1. Container. Inspect first so an absent container is `absent`, not an error.
//    Daemon unreachable -> nothing can be running -> docker-unavailable.
function teardownContainer() {
  if (!isDaemonUp()) return 'docker-unavailable';
  const exists = spawnSync('docker', ['container', 'inspect', 'cbg'], { stdio: 'ignore' }).status === 0;
  if (!exists) return 'absent';
  const r = spawnSync('docker', dockerRmArgs(), { stdio: 'ignore' });
  return r.status === 0 ? 'removed' : 'error';
}

// 2. Proxy. Nothing on :9223 -> absent. Else find the listener PID(s), kill, verify.
async function teardownProxy() {
  if (!(await probeUrl(PROXY_PROBE))) return 'absent';
  const list = listenerPidCommand(process.platform, PROXY_PORT);
  const out = spawnSync(list.cmd, list.args, { encoding: 'utf8' });
  const pids = parseListenerPids(process.platform, out.stdout || '', PROXY_PORT);
  for (const pid of pids) {
    const k = killPidCommand(process.platform, pid);
    spawnSync(k.cmd, k.args, { stdio: 'ignore' });
  }
  return (await waitGone(PROXY_PROBE)) ? 'killed' : 'error';
}

// 3. Chrome. Nothing on :9222 -> absent. Else connect over CDP and close ONLY that
//    instance (never the user's everyday Chrome). Re-probe to confirm it went down.
async function teardownChrome() {
  if (!(await probeUrl(CHROME_PROBE))) return 'absent';
  try {
    const browser = await puppeteer.connect({ browserURL: CHROME_URL, protocolTimeout: 60000 });
    await browser.close();
  } catch {
    // Connect/close raced or failed; the re-probe below is the authority.
  }
  return (await waitGone(CHROME_PROBE)) ? 'closed' : 'error';
}

async function main() {
  const container = teardownContainer();
  const proxy = await teardownProxy();
  const chrome = await teardownChrome();
  emit({ status: classifyTeardown({ container, proxy, chrome }), container, proxy, chrome });
}

main().catch((e) => {
  emit({ status: 'partial', error: e.message || String(e) });
  process.exit(1);
});
