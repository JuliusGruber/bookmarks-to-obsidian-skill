#!/usr/bin/env node
// Self-contained, cross-platform startup of the Dedicated Chrome:
//   1. consent gate (refuse without recorded consent — safety belt)
//   2. preflight: chrome located?
//   3. Dedicated Chrome on :9222 (idempotent by probe)
//   4. read the bookmark tree: is bookmark sync on?
//   5. after a fresh launch, wait for the tree to stop changing
// Prints ONE JSON object on stdout for Claude to parse. Decision logic lives in
// src/bootstrap/* (pure, unit-tested); this file only spawns and assembles.
import { spawn } from 'node:child_process';
import { CDP_URL, findChromePath, chromeArgs, resolveProfileDir } from './src/bootstrap/chrome.mjs';
import { probeUrl } from './src/bootstrap/probe.mjs';
import { waitForSettledTree } from './src/bootstrap/settle.mjs';
import { resolveConfigDir, configPath, readConfig } from './src/bootstrap/config.mjs';
import { withBookmarkTree, isSynced } from './src/bookmarks.mjs';
import { connectBrowser } from './src/render.mjs';

const CHROME_PROBE = `${CDP_URL}/json/version`;
// A Chrome that has just started may need a moment before it reports sync.
const SYNC_GRACE_MS = 10000;

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

function emit(obj) {
  process.stdout.write(`${JSON.stringify(obj, null, 2)}\n`);
}

function spawnDetached(cmd, args) {
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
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

// Is bookmark sync on, and (after a fresh launch) has the tree caught up?
// Returns { synced, settled }; settled is null when the wait was skipped.
async function checkBookmarks(launched) {
  const browser = await connectBrowser(CDP_URL);
  try {
    return await withBookmarkTree(browser, async (read) => {
      const syncedNow = async () => isSynced(await read());
      const synced = launched
        ? await waitUntil(syncedNow, SYNC_GRACE_MS, 1000)
        : await syncedNow();
      if (!synced || !launched) return { synced, settled: null };
      const { settled } = await waitForSettledTree(read);
      return { synced, settled };
    });
  } finally {
    try { await browser.disconnect(); } catch { /* ignore */ }
  }
}

async function main() {
  // 1. Consent gate (safety belt). bootstrap never runs without recorded consent.
  const cfg = await readConfig(configPath());
  if (!cfg.consentedAt) {
    emit({ status: 'needs-consent', detail: 'No consent recorded. Ask the user, then `node src/bootstrap/config.mjs --consent`.' });
    process.exit(3);
  }

  // 2 + 3. Dedicated Chrome (persistent profile — keeps the one-time Google
  //        sign-in across runs). Idempotent by probing :9222.
  let chrome = 'running';
  if (!(await probeUrl(CHROME_PROBE))) {
    const chromePath = findChromePath(process.platform, process.env);
    if (!chromePath) {
      emit({ status: 'chrome-not-found', chrome: 'not-found', synced: null, settled: null });
      return;
    }
    const profileDir = resolveProfileDir(cfg, resolveConfigDir());
    spawnDetached(chromePath, chromeArgs(profileDir));
    const up = await waitUntil(() => probeUrl(CHROME_PROBE), 20000, 500);
    chrome = up ? 'launched' : 'failed';
    if (!up) {
      emit({ status: 'down', chrome, synced: null, settled: null });
      return;
    }
  }

  // 4 + 5. Read the bookmarks.
  let result;
  try {
    result = await checkBookmarks(chrome === 'launched');
  } catch (e) {
    emit({ status: 'down', chrome, synced: null, settled: null, error: e.message || String(e) });
    return;
  }
  emit({ status: result.synced ? 'ready' : 'not-synced', chrome, ...result });
}

main().catch((e) => {
  emit({ status: 'down', error: e.message || String(e) });
  process.exit(1);
});
