import { describe, it, expect } from 'vitest';
import {
  findFolder,
  collectBookmarks,
  isSynced,
  readTree,
  withBookmarkTree,
} from '../bookmarks-to-obsidian/scripts/src/bookmarks.mjs';

// A stand-in for a connected puppeteer browser: one page that records what was
// asked of it and answers evaluate() with the next tree in `trees`.
function fakeBrowser(trees) {
  const log = [];
  let reads = 0;
  const page = {
    goto: async (url) => { log.push(`goto ${url}`); },
    evaluate: async (expr) => {
      log.push(`evaluate ${expr}`);
      const tree = trees[Math.min(reads, trees.length - 1)];
      reads += 1;
      if (tree instanceof Error) throw tree;
      return tree;
    },
    close: async () => { log.push('close'); },
  };
  return { log, newPage: async () => page };
}

describe('readTree', () => {
  it('asks the bookmarks page for the tree and closes its tab', async () => {
    const tree = [{ id: '0', children: [] }];
    const browser = fakeBrowser([tree]);
    expect(await readTree(browser)).toBe(tree);
    expect(browser.log).toEqual([
      'goto chrome://bookmarks/',
      'evaluate chrome.bookmarks.getTree()',
      'close',
    ]);
  });

  it('closes the tab when the read fails', async () => {
    const browser = fakeBrowser([new Error('no bookmarks API')]);
    await expect(readTree(browser)).rejects.toThrow('no bookmarks API');
    expect(browser.log.at(-1)).toBe('close');
  });
});

describe('withBookmarkTree', () => {
  it('reads again on every call, in one tab', async () => {
    const first = [{ id: '0', children: [] }];
    const second = [{ id: '0', children: [{ id: '1', title: 'New' }] }];
    const browser = fakeBrowser([first, second]);
    const seen = await withBookmarkTree(browser, async (read) => [await read(), await read()]);
    expect(seen).toEqual([first, second]);
    expect(browser.log.filter((l) => l.startsWith('goto'))).toHaveLength(1);
  });
});

describe('isSynced', () => {
  it('is true when any node, however deep, is syncing', () => {
    expect(isSynced([{ id: '0', children: [{ id: '1', children: [{ id: '2', syncing: true }] }] }])).toBe(true);
  });

  it('is false when no node is syncing', () => {
    expect(isSynced([{ id: '0', children: [{ id: '1', syncing: false, children: [] }] }])).toBe(false);
  });

  it('is false for an empty or malformed tree', () => {
    expect(isSynced([])).toBe(false);
    expect(isSynced(undefined)).toBe(false);
    expect(isSynced([null])).toBe(false);
  });
});

// Mirrors the real getTree shape: a single root whose children are the
// top-level folders. Two "AI" folders exist (one on the bar, one under
// Mobile bookmarks) to exercise ambiguity handling.
const roots = [
  {
    id: '0',
    children: [
      {
        id: '1',
        title: 'Lesezeichenleiste',
        children: [{ id: '11', title: 'AI', children: [{ id: '111', title: 'Bar link', url: 'https://bar.example/x' }] }],
      },
      {
        id: '3',
        title: 'Mobile Lesezeichen',
        children: [
          {
            id: '1268',
            title: 'AI',
            children: [
              { id: 'a', title: 'Article One', url: 'https://one.example/a' },
              { id: 'sub', title: 'Nested', children: [{ id: 'b', title: 'Article Two', url: 'https://two.example/b' }] },
            ],
          },
        ],
      },
    ],
  },
];

describe('findFolder', () => {
  it('resolves an explicit path', () => {
    const node = findFolder(roots, 'Mobile Lesezeichen/AI');
    expect(node.id).toBe('1268');
  });

  it('is case-insensitive on path segments', () => {
    const node = findFolder(roots, 'mobile lesezeichen/ai');
    expect(node.id).toBe('1268');
  });

  it('throws an ambiguity error listing both paths for a bare duplicated name', () => {
    expect(() => findFolder(roots, 'AI')).toThrow(/ambiguous/i);
    try {
      findFolder(roots, 'AI');
    } catch (e) {
      expect(e.message).toContain('Mobile Lesezeichen/AI');
      expect(e.message).toContain('Lesezeichenleiste/AI');
    }
  });

  it('resolves a unique bare name', () => {
    const node = findFolder(roots, 'Mobile Lesezeichen');
    expect(node.id).toBe('3');
  });

  it('throws when the folder does not exist', () => {
    expect(() => findFolder(roots, 'Does Not Exist')).toThrow(/not found/i);
  });
});

describe('collectBookmarks', () => {
  it('flattens every bookmark in the subtree, including nested folders', () => {
    const folder = findFolder(roots, 'Mobile Lesezeichen/AI');
    const marks = collectBookmarks(folder);
    expect(marks).toEqual([
      { id: 'a', title: 'Article One', url: 'https://one.example/a' },
      { id: 'b', title: 'Article Two', url: 'https://two.example/b' },
    ]);
  });
});
