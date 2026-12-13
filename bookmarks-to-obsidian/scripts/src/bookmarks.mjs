// Read the bookmark tree from the Dedicated Chrome and resolve folders within
// it. Chrome's own bookmarks page is the only place that exposes the
// chrome.bookmarks API without an extension, so the read opens that page in a
// tab. See docs/adr/0002 in the repo for why no separate service is involved.

const BOOKMARKS_PAGE = 'chrome://bookmarks/';

/**
 * Open the bookmarks page in a fresh tab of a connected puppeteer `browser`,
 * hand `fn` a `read()` that returns the current array of root nodes, and close
 * the tab afterwards. `read()` may be called repeatedly; each call asks Chrome
 * again.
 */
export async function withBookmarkTree(browser, fn) {
  const page = await browser.newPage();
  try {
    await page.goto(BOOKMARKS_PAGE);
    return await fn(() => page.evaluate('chrome.bookmarks.getTree()'));
  } finally {
    try { await page.close(); } catch { /* ignore */ }
  }
}

/** Read the bookmark tree once and return the array of root nodes. */
export function readTree(browser) {
  return withBookmarkTree(browser, (read) => read());
}

/**
 * True when Chrome syncs these bookmarks to a Google account: some node carries
 * `syncing: true`. False means the Dedicated Chrome is not signed in, or
 * bookmark sync is off.
 */
export function isSynced(nodes) {
  if (!Array.isArray(nodes)) return false;
  return nodes.some((n) => n && (n.syncing === true || isSynced(n.children)));
}

const isFolder = (n) => n && Array.isArray(n.children);
const titleEq = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();

// Every titled folder in the tree, paired with its slash path from the top.
function allFolders(roots) {
  const out = [];
  function walk(nodes, path) {
    for (const n of nodes) {
      if (!isFolder(n)) continue;
      const here = n.title ? [...path, n.title] : path;
      if (n.title) out.push({ node: n, path: here });
      walk(n.children, here);
    }
  }
  walk(roots, []);
  return out;
}

/**
 * Resolve a folder by name or slash-path (e.g. "Mobile Lesezeichen/AI").
 * A bare name that matches multiple folders throws an ambiguity error listing
 * the full paths; an unknown folder throws "not found".
 */
export function findFolder(roots, spec) {
  const segments = String(spec ?? '').split('/').map((s) => s.trim()).filter(Boolean);
  if (segments.length === 0) throw new Error('findFolder: empty folder spec');

  if (segments.length === 1) {
    const matches = allFolders(roots).filter((f) => titleEq(f.node.title, segments[0]));
    if (matches.length === 0) throw new Error(`Folder not found: "${spec}"`);
    if (matches.length > 1) {
      const paths = matches.map((m) => m.path.join('/')).join(', ');
      throw new Error(
        `Ambiguous folder "${spec}" — matches multiple paths: ${paths}. Pass a full path to disambiguate.`,
      );
    }
    return matches[0].node;
  }

  const firstMatches = allFolders(roots).filter((f) => titleEq(f.node.title, segments[0]));
  if (firstMatches.length === 0) {
    throw new Error(`Folder not found: "${segments[0]}" (in path "${spec}")`);
  }
  if (firstMatches.length > 1) {
    const paths = firstMatches.map((m) => m.path.join('/')).join(', ');
    throw new Error(`Ambiguous path root "${segments[0]}" — matches: ${paths}.`);
  }

  let node = firstMatches[0].node;
  const pathSoFar = [...firstMatches[0].path];
  for (let i = 1; i < segments.length; i += 1) {
    const child = node.children.find((c) => isFolder(c) && titleEq(c.title, segments[i]));
    if (!child) {
      throw new Error(
        `Folder not found: "${segments[i]}" under "${pathSoFar.join('/')}" (in path "${spec}")`,
      );
    }
    node = child;
    pathSoFar.push(child.title);
  }
  return node;
}

/** Flatten every bookmark (url node) in a folder's subtree, including nested folders. */
export function collectBookmarks(folder) {
  const out = [];
  function walk(node) {
    for (const c of node.children || []) {
      if (c.url) out.push({ id: c.id, title: c.title, url: c.url });
      else if (Array.isArray(c.children)) walk(c);
    }
  }
  walk(folder);
  return out;
}
