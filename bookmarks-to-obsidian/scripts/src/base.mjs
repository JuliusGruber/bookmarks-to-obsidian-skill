// The Base for filed notes: an Obsidian Base at the vault root that lists all
// filed notes, newest first, and the notes still in the Inbox.
//
// It is created once and never overwritten: after that the file is the
// maintainer's to edit.
import { writeFile } from 'node:fs/promises';
import { join, isAbsolute, resolve } from 'node:path';
import { pathExists, vaultPath } from './vault.mjs';
import { DEFAULT_INBOX, DEFAULT_FILED } from './filing.mjs';

/** Vault-relative folder as Obsidian writes it: forward slashes, no outer ones. */
const folderPath = (folder) => vaultPath(String(folder ?? '')).replace(/^\/+|\/+$/g, '');

// A Bases filter as a single-quoted YAML scalar. The folder goes in as a
// double-quoted string of the filter language (JSON escaping), and a single
// quote is doubled for YAML.
const inFolder = (folder) => `'${`file.inFolder(${JSON.stringify(folder)})`.replace(/'/g, "''")}'`;

function view(name, folder) {
  return [
    '  - type: table',
    `    name: ${JSON.stringify(name)}`,
    '    filters:',
    '      and:',
    `        - ${inFolder(folder)}`,
    '    order:',
    '      - file.name',
    '      - tags',
    '      - author',
    '      - source',
    '      - created',
    '    sort:',
    '      - property: created',
    '        direction: DESC',
    '      - property: file.name',
    '        direction: ASC',
  ];
}

/**
 * The content of the Base: only notes (an Inbox also holds images), and two
 * table views that filter by folder. The Topics column is the `tags` property.
 */
export function baseContent({ inbox = DEFAULT_INBOX, filed = DEFAULT_FILED } = {}) {
  return [
    'filters:',
    '  and:',
    `    - 'file.ext == "md"'`,
    'properties:',
    '  file.name:',
    '    displayName: "Title"',
    '  note.tags:',
    '    displayName: "Topics"',
    '  note.author:',
    '    displayName: "Author"',
    '  note.source:',
    '    displayName: "Source"',
    '  note.created:',
    '    displayName: "Created"',
    'views:',
    ...view('Filed notes', folderPath(filed)),
    ...view('Inbox', folderPath(inbox)),
    '',
  ].join('\n');
}

/**
 * Create the Base at the vault root, named after the folder for filed notes
 * (`Articles.base`), unless a file of that name exists. An existing Base is
 * never touched, whatever it contains.
 *
 * Returns { ok: true, dryRun, base, created }: `base` is the file name and
 * `created` says whether this call wrote it. With { dryRun: true } the result
 * is the same and nothing is written.
 */
export async function createBase(vault, {
  inbox = DEFAULT_INBOX,
  filed = DEFAULT_FILED,
  dryRun = false,
} = {}) {
  const vaultAbs = isAbsolute(vault) ? vault : resolve(vault);
  const name = folderPath(filed).split('/').pop();
  if (!name) return { ok: false, error: 'no-filed-folder', dryRun };

  const base = `${name}.base`;
  const target = join(vaultAbs, base);
  if (await pathExists(target)) return { ok: true, dryRun, base, created: false };
  if (!dryRun) {
    try {
      // 'wx' fails when the file appeared in the meantime, so it cannot overwrite.
      await writeFile(target, baseContent({ inbox, filed }), { encoding: 'utf8', flag: 'wx' });
    } catch (e) {
      if (e.code === 'EEXIST') return { ok: true, dryRun, base, created: false };
      throw e;
    }
  }
  return { ok: true, dryRun, base, created: true };
}
