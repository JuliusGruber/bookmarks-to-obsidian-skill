import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanVault } from '../bookmarks-to-obsidian/scripts/src/dedup.mjs';
import { reconcile } from '../bookmarks-to-obsidian/scripts/src/reconcile.mjs';

let vault;

const NOTE = (source, title, body) =>
  `---\ntitle: ${JSON.stringify(title)}\nsource: ${JSON.stringify(source)}\ncreated: 2026-06-14\n---\n\n${body}\n`;

beforeEach(async () => {
  vault = await mkdtemp(join(tmpdir(), 'b2o-names-'));
});
afterEach(async () => {
  await rm(vault, { recursive: true, force: true });
});

async function addNote(folder, name, source = `https://example.com/${encodeURIComponent(name)}`) {
  await mkdir(join(vault, folder), { recursive: true });
  await writeFile(join(vault, folder, name), NOTE(source, name.replace(/\.md$/, ''), `Body of ${name}.`));
}

/** The name the importer gives a new bookmark titled `title`, the way import.mjs wires it. */
async function importedName(title) {
  const { names, content } = await scanVault(vault, { content: false });
  const candidate = { slot: 0, title, bm: { id: 'b0', url: 'https://example.com/new' }, norm: 'n0', fingerprint: null };
  const [decision] = reconcile([candidate], content, { existingNames: names, dedup: false });
  return decision.filename;
}

describe('note names are unique across the whole vault', () => {
  it('gives a distinct name when the name exists in another vault folder', async () => {
    await addNote('Articles', 'Loop Engineering.md');
    expect(await importedName('Loop Engineering')).toBe('Loop Engineering (2).md');
  });

  it('behaves as before when the name exists only in the Inbox', async () => {
    await addNote('Clippings', 'Loop Engineering.md');
    expect(await importedName('Loop Engineering')).toBe('Loop Engineering (2).md');
    expect(await importedName('Something Else')).toBe('Something Else.md');
  });

  it('ignores case when it looks for a taken name', async () => {
    await addNote('Articles', 'Foo.md');
    await addNote('Clippings', 'foo (2).md');
    expect(await importedName('foo')).toBe('foo (3).md');
  });

  it('skips past names taken in different folders', async () => {
    await addNote('Clippings', 'Loop Engineering.md');
    await addNote('Articles', 'Loop Engineering (2).md');
    expect(await importedName('Loop Engineering')).toBe('Loop Engineering (3).md');
  });

  it('ignores the folders the vault scan ignores', async () => {
    await addNote('.trash', 'Loop Engineering.md');
    await addNote('.obsidian', 'Loop Engineering.md');
    await addNote(join('Articles', '.git'), 'Loop Engineering.md');
    await addNote('node_modules', 'Loop Engineering.md');
    expect(await importedName('Loop Engineering')).toBe('Loop Engineering.md');
  });

  it('ignores files in an attachments folder that are not notes', async () => {
    await mkdir(join(vault, 'Clippings', '_attachments'), { recursive: true });
    await writeFile(join(vault, 'Clippings', '_attachments', 'Loop Engineering.png'), 'png');
    expect(await importedName('Loop Engineering')).toBe('Loop Engineering.md');
  });

  it('still finds a moved note by its source URL, so it is not imported again', async () => {
    await addNote('Articles', 'Moved.md', 'https://example.com/moved?utm_source=x');
    for (const content of [true, false]) {
      const { urls } = await scanVault(vault, { content });
      expect(urls.has('https://example.com/moved')).toBe(true);
    }
  });
});
