import { describe, it, expect } from 'vitest';
import { settleBodies } from '../bookmarks-to-obsidian/scripts/src/render.mjs';

describe('settleBodies', () => {
  // Regression guard: an image response that never finishes loading left its
  // body promise pending for ever, and the import hung on the first batch.
  it('returns after the cap when a body never resolves', async () => {
    const never = new Promise(() => {});
    const startedAt = Date.now();
    await settleBodies([Promise.resolve(), never], 50);
    expect(Date.now() - startedAt).toBeLessThan(1000);
  });

  it('returns as soon as every body has settled, without waiting for the cap', async () => {
    const startedAt = Date.now();
    await settleBodies([Promise.resolve(), Promise.reject(new Error('gone')).catch(() => {})], 5000);
    expect(Date.now() - startedAt).toBeLessThan(1000);
  });

  it('waits for a body that is still being read', async () => {
    let done = false;
    const slow = new Promise((resolve) => setTimeout(() => { done = true; resolve(); }, 60));
    await settleBodies([slow], 5000);
    expect(done).toBe(true);
  });

  it('returns at once when no image was captured', async () => {
    await settleBodies([], 5000);
  });
});
