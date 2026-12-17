#!/usr/bin/env node
// Self-contained, cross-platform shutdown of the Dedicated Chrome — the mirror
// of bootstrap.mjs. Closes it over CDP, so only that instance goes down, never
// the user's everyday Chrome. Idempotent: a Chrome already gone is reported
// `absent`, never an error. No consent gate — teardown only touches the skill's
// own isolated Chrome, never user data. The final state is VERIFIED by
// re-probing :9222. Prints ONE JSON object on stdout for Claude to parse:
//   { status: 'down' | 'error', chrome: 'closed' | 'absent' | 'error' }
import puppeteer from './vendor/puppeteer-core.mjs';
import { CDP_URL } from './src/bootstrap/chrome.mjs';
import { probeUrl } from './src/bootstrap/probe.mjs';

const CHROME_PROBE = `${CDP_URL}/json/version`;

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
  const chrome = await teardownChrome();
  emit({ status: chrome === 'error' ? 'error' : 'down', chrome });
}

main().catch((e) => {
  emit({ status: 'error', error: e.message || String(e) });
  process.exit(1);
});
