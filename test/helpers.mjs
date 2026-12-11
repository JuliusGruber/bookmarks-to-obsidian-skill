// Shared helpers for the tests that work on a vault in a temporary folder.
import { beforeEach, afterEach } from 'vitest';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFrontmatter } from '../bookmarks-to-obsidian/scripts/src/frontmatter.mjs';

export const CLI = fileURLToPath(new URL('../bookmarks-to-obsidian/scripts/organize.mjs', import.meta.url));

/** Run organize.mjs with `args`, and `input` on stdin; `json` is its parsed output. */
export function run(args, input) {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', input });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* not JSON */ }
  return { code: r.status, json, stdout: r.stdout, stderr: r.stderr };
}

/** A note as the importer writes it, plus optional extra tags. */
export function note({
  title,
  source = `https://example.com/${encodeURIComponent(title)}`,
  description = '',
  tags = [],
  body = `Body of ${title}.`,
}) {
  return buildFrontmatter({
    title,
    source,
    description,
    created: '2026-06-14',
    tags: ['clippings', 'bookmark-import', ...tags],
  }) + `\n${body}\n`;
}

async function snapshotOf(dir, prefix, folders) {
  const out = {};
  for (const e of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (folders) out[`${rel}/`] = 'dir';
      Object.assign(out, await snapshotOf(join(dir, e.name), rel, folders));
    } else out[rel] = await readFile(join(dir, e.name), 'utf8');
  }
  return out;
}

/**
 * A fresh temporary vault for every test of the calling file. Returns
 * { path, put, read, exists, snapshot }; `path` is set while a test runs and the
 * other paths are relative to it.
 */
export function useTempVault(prefix) {
  const vault = {
    path: null,
    async put(rel, text) {
      const full = join(vault.path, rel);
      await mkdir(join(full, '..'), { recursive: true });
      await writeFile(full, text, 'utf8');
      return full;
    },
    read: (rel) => readFile(join(vault.path, rel), 'utf8'),
    exists: (rel) => existsSync(join(vault.path, rel)),
    /** Every file with its content, to prove that nothing changed; with { folders: true } the folders too. */
    snapshot: ({ folders = false } = {}) => snapshotOf(vault.path, '', folders),
  };
  beforeEach(async () => {
    vault.path = await mkdtemp(join(tmpdir(), prefix));
  });
  afterEach(async () => {
    await rm(vault.path, { recursive: true, force: true });
  });
  return vault;
}
