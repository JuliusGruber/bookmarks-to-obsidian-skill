// Wait for bookmark sync to catch up after the Dedicated Chrome starts. Chrome
// reports that sync is on long before it has pulled the latest bookmarks, and it
// offers no "caught up" signal, so the only evidence is that the tree has stopped
// changing. Pure apart from the injected `read`, clock and sleep.

/** A string that changes whenever a bookmark or folder is added, removed, moved, renamed or re-pointed. */
export function treeSignature(roots) {
  const parts = [];
  (function walk(nodes) {
    for (const n of nodes || []) {
      parts.push(JSON.stringify([n.id, n.parentId, n.index, n.title, n.url]));
      walk(n.children);
    }
  })(roots);
  return parts.join('\n');
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Call `read()` every `intervalMs` until the tree has stayed the same for
 * `quietMs` (settled) or `capMs` has passed since the first read (not settled).
 * Returns { settled, roots } with the last tree read.
 */
export async function waitForSettledTree(
  read,
  { quietMs = 8000, capMs = 45000, intervalMs = 1000, now = Date.now, sleep = delay } = {},
) {
  const startedAt = now();
  let roots = await read();
  let signature = treeSignature(roots);
  let unchangedSince = startedAt;
  for (;;) {
    if (now() - unchangedSince >= quietMs) return { settled: true, roots };
    if (now() - startedAt >= capMs) return { settled: false, roots };
    await sleep(intervalMs);
    roots = await read();
    const next = treeSignature(roots);
    if (next !== signature) {
      signature = next;
      unchangedSince = now();
    }
  }
}
