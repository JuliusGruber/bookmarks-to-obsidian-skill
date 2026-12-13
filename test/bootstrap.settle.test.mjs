import { describe, it, expect } from 'vitest';
import { treeSignature, waitForSettledTree } from '../bookmarks-to-obsidian/scripts/src/bootstrap/settle.mjs';

const tree = (...urls) => [
  { id: '0', children: urls.map((url, i) => ({ id: String(i + 1), parentId: '0', index: i, title: url, url })) },
];

describe('treeSignature', () => {
  it('is equal for equal trees', () => {
    expect(treeSignature(tree('a', 'b'))).toBe(treeSignature(tree('a', 'b')));
  });

  it('changes when a bookmark is added, renamed, re-pointed or moved', () => {
    const base = treeSignature(tree('a', 'b'));
    expect(treeSignature(tree('a', 'b', 'c'))).not.toBe(base);
    expect(treeSignature(tree('b', 'a'))).not.toBe(base);
    const renamed = tree('a', 'b');
    renamed[0].children[0].title = 'other';
    expect(treeSignature(renamed)).not.toBe(base);
    const repointed = tree('a', 'b');
    repointed[0].children[0].url = 'other';
    expect(treeSignature(repointed)).not.toBe(base);
  });

  it('ignores fields that say nothing about the collection', () => {
    const used = tree('a', 'b');
    used[0].children[0].dateLastUsed = 123;
    expect(treeSignature(used)).toBe(treeSignature(tree('a', 'b')));
  });
});

// A clock that only moves when the code under test sleeps, and a read() that
// returns `trees[n]` on the n-th call (the last one forever after).
function harness(trees) {
  let t = 0;
  let reads = 0;
  return {
    now: () => t,
    sleep: async (ms) => { t += ms; },
    read: async () => {
      const out = trees[Math.min(reads, trees.length - 1)];
      reads += 1;
      return out;
    },
    reads: () => reads,
    elapsed: () => t,
  };
}

describe('waitForSettledTree', () => {
  it('settles once the tree has been unchanged for the quiet period', async () => {
    const h = harness([tree('a')]);
    const res = await waitForSettledTree(h.read, { quietMs: 8000, capMs: 45000, intervalMs: 1000, now: h.now, sleep: h.sleep });
    expect(res.settled).toBe(true);
    expect(res.roots).toEqual(tree('a'));
    expect(h.elapsed()).toBe(8000);
  });

  it('restarts the quiet period when the tree changes', async () => {
    // Unchanged for 5 reads, then 12 bookmarks arrive: the case seen live.
    const early = tree('a');
    const late = tree('a', 'b');
    const h = harness([early, early, early, early, early, late]);
    const res = await waitForSettledTree(h.read, { quietMs: 8000, capMs: 45000, intervalMs: 1000, now: h.now, sleep: h.sleep });
    expect(res.settled).toBe(true);
    expect(res.roots).toEqual(late);
    expect(h.elapsed()).toBe(13000);
  });

  it('gives up at the cap and returns the last tree read', async () => {
    let n = 0;
    let t = 0;
    const read = async () => tree(...Array.from({ length: (n += 1) }, (_, i) => `u${i}`));
    const res = await waitForSettledTree(read, {
      quietMs: 8000,
      capMs: 45000,
      intervalMs: 1000,
      now: () => t,
      sleep: async (ms) => { t += ms; },
    });
    expect(res.settled).toBe(false);
    expect(t).toBe(45000);
    expect(res.roots[0].children).toHaveLength(n);
  });

  it('lets a failing read reject', async () => {
    const read = async () => { throw new Error('tab gone'); };
    await expect(waitForSettledTree(read)).rejects.toThrow('tab gone');
  });
});
