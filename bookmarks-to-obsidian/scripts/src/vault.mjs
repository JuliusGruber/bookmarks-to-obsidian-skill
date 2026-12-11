// File-system access to the notes of a vault: list them, and move one without
// ever overwriting another. No `obsidian` CLI; works while Obsidian is closed.
import { readdir, rename, mkdir, access } from 'node:fs/promises';
import { join, dirname, isAbsolute, resolve } from 'node:path';
import { SKIP_DIRS } from './dedup.mjs';
import { readProperty } from './note-frontmatter.mjs';

/** The Inbox and the folder for filed notes, unless the configuration names others. */
export const DEFAULT_INBOX = 'Clippings';
export const DEFAULT_FILED = 'Articles';

export const absPath = (p) => (isAbsolute(p) ? p : resolve(p));
export const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** True for the file name or path of a note. */
export const isNoteName = (name) => typeof name === 'string' && /\.md$/i.test(name);

/** A note's title: its `title` property, else its file name. */
export const titleOf = (text, name) => readProperty(text, 'title') || name.replace(/\.md$/i, '');

/** Vault-relative path with forward slashes, as Obsidian writes paths. */
export function vaultPath(...parts) {
  return parts.join('/').replace(/\\/g, '/').replace(/\/+/g, '/');
}

/**
 * The key under which a note's name or vault-relative path is compared: Windows
 * and macOS do not tell `Note.md` from `note.md`, so neither does the skill.
 */
export const noteKey = (path) => vaultPath(path).toLowerCase();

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
      } else if (e.isFile() && isNoteName(e.name)) {
        out.push({ name: e.name, path: join(abs, e.name), rel: childRel });
      }
    }
  }
  await walk(dir, '');
  return out.sort((a, b) => byText(a.rel, b.rel));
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
