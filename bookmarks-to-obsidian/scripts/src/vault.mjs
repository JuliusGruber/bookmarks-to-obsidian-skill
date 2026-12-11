// File-system access to the notes of a vault: list them, and move one without
// ever overwriting another. No `obsidian` CLI; works while Obsidian is closed.
import { readdir, rename, mkdir, access } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { SKIP_DIRS } from './dedup.mjs';

const isNote = (e) => e.isFile() && e.name.toLowerCase().endsWith('.md');

/** Vault-relative path with forward slashes, as Obsidian writes paths. */
export function vaultPath(...parts) {
  return parts.join('/').replace(/\\/g, '/').replace(/\/+/g, '/');
}

export async function pathExists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Every note under `dir`, sorted by path: [{ name, path, rel }] where `rel` is
 * relative to `dir` with forward slashes. With { recursive: false } only the
 * notes directly in `dir`. Skips the folders the vault scan ignores. A missing
 * folder has no notes.
 */
export async function listNotes(dir, { recursive = true } = {}) {
  const out = [];
  async function walk(abs, rel) {
    let entries;
    try {
      entries = await readdir(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (recursive && !SKIP_DIRS.has(e.name)) await walk(join(abs, e.name), childRel);
      } else if (isNote(e)) {
        out.push({ name: e.name, path: join(abs, e.name), rel: childRel });
      }
    }
  }
  await walk(dir, '');
  return out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
}

/**
 * Move a note to `to`, creating the folder. Never overwrites: when `to` is
 * taken the note stays where it is and the result is { moved: false }.
 */
export async function moveNote(from, to) {
  if (await pathExists(to)) return { moved: false, reason: 'name-taken' };
  await mkdir(dirname(to), { recursive: true });
  await rename(from, to);
  return { moved: true };
}
