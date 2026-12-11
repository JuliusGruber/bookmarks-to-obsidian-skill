// Migration: bring a vault that was filed by hand into subject folders into the
// Topic scheme, once. The folder report states the facts; applyMigration carries
// out a mapping from folder to treatment that Claude proposed and the maintainer
// approved. Nothing here decides anything or reads a note's body.
import { readFile, writeFile, readdir, rmdir, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { isTopicTag, isUnderTopic, topicProblem } from './topics.mjs';
import { readTags, editTags, tagsProblem } from './note-frontmatter.mjs';
import {
  DEFAULT_INBOX, DEFAULT_FILED, absPath, byText, isNoteName, noteKey, titleOf, listNotes, moveNote, vaultPath,
} from './vault.mjs';
import { SKIP_DIRS } from './dedup.mjs';

const SAMPLE_TITLES = 3;
/** Remembers the folders a migration removed; it sits next to the import manifest. */
export const MIGRATION_STATE = '.migration-state.json';

/**
 * Every folder below `root`, parents before children, sorted by path:
 * [{ folder, path, notes: [name], others: [name] }]. `folder` is relative to
 * `root` with forward slashes; `others` are the entries that are neither notes
 * nor listed folders. Folders the vault scan ignores, and `skip` (the Inbox,
 * should it lie below `root`), are not listed and count as `others`.
 */
async function scanFolders(root, skip) {
  const out = [];
  async function walk(dir, rel) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return null;
    }
    const here = { folder: rel, path: dir, notes: [], others: [] };
    if (rel) out.push(here);
    for (const e of entries.sort((a, b) => byText(a.name, b.name))) {
      const child = join(dir, e.name);
      if (e.isDirectory() && !SKIP_DIRS.has(e.name) && resolve(child) !== skip) {
        await walk(child, rel ? `${rel}/${e.name}` : e.name);
      } else if (e.isFile() && isNoteName(e.name)) here.notes.push(e.name);
      else if (!e.isDirectory() || rel) here.others.push(e.name);
    }
    return here;
  }
  const top = await walk(root, '');
  return { folders: out.sort((a, b) => byText(a.folder, b.folder)), flat: top ? top.notes : [] };
}

/**
 * Folder report: every folder below the folder for filed notes with the number
 * of notes directly in it, the number of other files, and a few sample titles.
 * `flatNotes` counts the notes that already sit in the flat folder itself.
 */
export async function folderReport(vault, {
  inbox = DEFAULT_INBOX,
  filed = DEFAULT_FILED,
  samples = SAMPLE_TITLES,
} = {}) {
  const vaultAbs = absPath(vault);
  const { folders, flat } = await scanFolders(join(vaultAbs, filed), resolve(vaultAbs, inbox));
  const out = [];
  for (const f of folders) {
    const titles = [];
    for (const name of f.notes) titles.push(titleOf(await readFile(join(f.path, name), 'utf8'), name));
    out.push({
      folder: f.folder,
      notes: f.notes.length,
      otherFiles: f.others.length,
      sampleTitles: titles.sort(byText).slice(0, samples),
    });
  }
  return { filed, flatNotes: flat.length, folders: out };
}

/** The folders earlier runs removed. Only a missing state file reads as none. */
async function readState(path) {
  let raw;
  try {
    raw = await readFile(path, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
  const state = JSON.parse(raw);
  return Array.isArray(state.removedFolders) ? state.removedFolders : [];
}

/** Check the mapping against the folders that exist; returns { problems, treatments }. */
function checkMapping(mapping, folders, removedBefore) {
  const problems = [];
  const treatments = new Map(); // folder -> { topic } | { fileIndividually: true }
  const existing = new Set(folders.map((f) => f.folder));
  for (const item of mapping.folders) {
    const folder = item && item.folder;
    if (typeof folder !== 'string' || !folder) {
      problems.push({ folder, problem: 'not-a-folder-name' });
      continue;
    }
    if (treatments.has(folder)) {
      problems.push({ folder, problem: 'listed-twice' });
      continue;
    }
    treatments.set(folder, null);
    const hasTopic = item.topic !== undefined;
    const individually = item.fileIndividually === true;
    if (hasTopic && individually) problems.push({ folder, problem: 'two-treatments' });
    else if (!hasTopic && !individually) problems.push({ folder, problem: 'no-treatment' });
    else if (hasTopic && topicProblem(item.topic)) {
      problems.push({ folder, topic: item.topic, problem: topicProblem(item.topic) });
    } else if (!existing.has(folder) && !removedBefore.has(folder)) {
      problems.push({ folder, problem: 'no-such-folder' });
    } else treatments.set(folder, hasTopic ? { topic: item.topic } : { fileIndividually: true });
  }
  for (const f of folders) {
    if (!treatments.has(f.folder)) problems.push({ folder: f.folder, problem: 'not-mapped' });
  }
  return { problems, treatments };
}

/**
 * Apply a migration mapping:
 *   { folders: [ { folder, topic: 'topic/x' } | { folder, fileIndividually: true } ] }
 * where `folder` is a path from the folder report. With `topic` every note in
 * the folder inherits that Topic, unless it already carries it or one of its
 * Subtopics, and moves to the flat folder for filed notes. With
 * `fileIndividually` the notes move to the Inbox without a Topic, for the
 * ordinary Filing: Topic tags they carry are removed. No note is re-read beyond
 * its frontmatter. Folders left
 * empty are removed; a folder that still holds anything stays.
 *
 * The whole mapping is checked first. When it omits a folder of the report,
 * names a folder that does not exist, or has a malformed Topic, the result is
 * { ok: false, error: 'mapping-refused', problems } and nothing changes.
 * Otherwise { ok: true, inherited, toInbox, collisions, notEdited,
 * removedFolders, alreadyRemoved, keptFolders }:
 *   - collisions: notes left in place because their name is taken in the flat
 *     folder or the Inbox (also by an earlier note of this run; case is
 *     ignored), or because the move failed. `existing` is the note that holds
 *     the name;
 *   - notEdited: notes left in place, untouched, because their tags would have
 *     to change and cannot be edited safely (see tagsProblem);
 *   - alreadyRemoved: mapped folders that an earlier run of the migration
 *     removed. They are remembered in MIGRATION_STATE in the Inbox, which is
 *     what lets an interrupted run be repeated with the same mapping;
 *   - keptFolders: folders that are not empty afterwards, with what they hold.
 * With { dryRun: true } the result is the same and nothing changes.
 */
export async function applyMigration(vault, mapping, {
  inbox = DEFAULT_INBOX,
  filed = DEFAULT_FILED,
  dryRun = false,
} = {}) {
  const vaultAbs = absPath(vault);
  const filedAbs = join(vaultAbs, filed);
  const inboxAbs = resolve(vaultAbs, inbox);
  const refuse = (problems) => ({ ok: false, error: 'mapping-refused', dryRun, problems });
  if (!mapping || !Array.isArray(mapping.folders)) return refuse([{ problem: 'not-a-mapping' }]);

  // 1. Check the whole mapping against the vault before touching anything.
  const statePath = join(inboxAbs, MIGRATION_STATE);
  const removedPaths = await readState(statePath);
  const prefix = vaultPath(filed, '');
  const removedBefore = new Set(
    removedPaths.filter((p) => p.startsWith(prefix)).map((p) => p.slice(prefix.length)),
  );
  const { folders, flat } = await scanFolders(filedAbs, inboxAbs);
  const { problems, treatments } = checkMapping(mapping, folders, removedBefore);
  if (problems.length) return refuse(problems);

  // 2. Move the notes. A name is taken once, wherever in the two folders it is.
  const result = {
    ok: true, dryRun, inherited: [], toInbox: [], collisions: [], notEdited: [],
    removedFolders: [], alreadyRemoved: [], keptFolders: [],
  };
  const taken = new Map(); // name key -> the note that holds the name
  for (const name of flat) taken.set(noteKey(name), vaultPath(filed, name));
  for (const n of await listNotes(inboxAbs, { recursive: false })) taken.set(noteKey(n.name), vaultPath(inbox, n.name));
  const left = new Map(); // folder -> notes that stayed
  for (const f of folders) {
    const { topic } = treatments.get(f.folder);
    const targetDir = topic ? filed : inbox;
    left.set(f.folder, []);
    for (const file of f.notes) {
      const from = join(f.path, file);
      const fromRel = vaultPath(filed, f.folder, file);
      const toRel = vaultPath(targetDir, file);
      const stays = (extra) => {
        left.get(f.folder).push(file);
        result.collisions.push({ file, folder: f.folder, from: fromRel, ...extra });
      };
      if (taken.has(noteKey(file))) {
        stays({ problem: 'name-taken', existing: taken.get(noteKey(file)) });
        continue;
      }
      const text = await readFile(from, 'utf8');
      const tags = readTags(text);
      const added = topic && !tags.some((tag) => isUnderTopic(tag, topic)) ? [topic] : [];
      const removed = topic ? [] : tags.filter(isTopicTag);
      const tagsFault = added.length || removed.length ? tagsProblem(text) : null;
      if (tagsFault) {
        left.get(f.folder).push(file);
        result.notEdited.push({ file, folder: f.folder, from: fromRel, problem: tagsFault });
        continue;
      }
      if (!dryRun) {
        try {
          const next = editTags(text, (current) => [...current.filter((tag) => !removed.includes(tag)), ...added]);
          if (next !== text) await writeFile(from, next, 'utf8');
          const moved = await moveNote(from, join(vaultAbs, targetDir, file));
          if (!moved.moved) {
            stays({ problem: moved.reason, existing: toRel });
            continue;
          }
        } catch (e) {
          stays({ problem: 'move-failed', detail: e.message });
          continue;
        }
      }
      taken.set(noteKey(file), toRel);
      const entry = { file, title: titleOf(text, file), folder: f.folder };
      if (topic) result.inherited.push({ ...entry, topic, added, from: fromRel, to: toRel });
      else result.toInbox.push({ ...entry, removed, from: fromRel, to: toRel });
    }
  }

  // 3. Remove the folders left empty, children before their parents.
  const depth = (folder) => folder.split('/').length;
  const kept = new Map(); // folder -> what it still holds
  const removed = [];
  for (const f of [...folders].sort((a, b) => depth(b.folder) - depth(a.folder))) {
    const children = [...kept.keys()]
      .filter((k) => k.startsWith(`${f.folder}/`) && depth(k) === depth(f.folder) + 1)
      .map((k) => `${k.slice(f.folder.length + 1)}/`);
    const remaining = [...left.get(f.folder), ...f.others, ...children].sort(byText);
    if (!remaining.length && !dryRun) {
      try {
        // Remember the folder first: without this a repeated run would refuse
        // the mapping for naming a folder that no longer exists.
        removedPaths.push(vaultPath(filed, f.folder));
        await mkdir(inboxAbs, { recursive: true });
        await writeFile(statePath, `${JSON.stringify({ removedFolders: removedPaths }, null, 2)}\n`, 'utf8');
        await rmdir(f.path);
      } catch (e) {
        remaining.push(`(not removed: ${e.code || e.message})`);
      }
    }
    if (remaining.length) kept.set(f.folder, remaining);
    else removed.push(f.folder);
  }
  result.removedFolders = removed.sort(byText);
  result.keptFolders = [...kept.entries()]
    .sort((a, b) => byText(a[0], b[0]))
    .map(([folder, remaining]) => ({ folder, remaining }));
  result.alreadyRemoved = [...treatments.keys()].filter((f) => !left.has(f)).sort(byText);
  return result;
}
