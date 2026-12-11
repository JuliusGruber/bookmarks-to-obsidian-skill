import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBase } from '../bookmarks-to-obsidian/scripts/src/base.mjs';

let vault;

const read = (rel) => readFile(join(vault, rel), 'utf8');

// The Base for the default folders, written out by hand from the Bases schema:
// a global filter, display names under `note.`/`file.` keys, and two table
// views that each filter by folder and sort with an uppercase direction.
const DEFAULT_BASE = `filters:
  and:
    - 'file.ext == "md"'
properties:
  file.name:
    displayName: "Title"
  note.tags:
    displayName: "Topics"
  note.author:
    displayName: "Author"
  note.source:
    displayName: "Source"
  note.created:
    displayName: "Created"
views:
  - type: table
    name: "Filed notes"
    filters:
      and:
        - 'file.inFolder("Articles")'
    order:
      - file.name
      - tags
      - author
      - source
      - created
    sort:
      - property: created
        direction: DESC
      - property: file.name
        direction: ASC
  - type: table
    name: "Inbox"
    filters:
      and:
        - 'file.inFolder("Clippings")'
    order:
      - file.name
      - tags
      - author
      - source
      - created
    sort:
      - property: created
        direction: DESC
      - property: file.name
        direction: ASC
`;

beforeEach(async () => {
  vault = await mkdtemp(join(tmpdir(), 'b2o-base-'));
});
afterEach(async () => {
  await rm(vault, { recursive: true, force: true });
});

describe('createBase', () => {
  it('creates the Base at the vault root, named after the folder for filed notes, with the two views', async () => {
    const result = await createBase(vault);

    expect(result).toEqual({ ok: true, dryRun: false, base: 'Articles.base', created: true });
    expect(await read('Articles.base')).toBe(DEFAULT_BASE);
  });

  it('uses the configured Inbox and folder for filed notes in the name and in both views', async () => {
    const result = await createBase(vault, { inbox: 'Inbox', filed: 'Read' });

    expect(result).toMatchObject({ base: 'Read.base', created: true });
    const text = await read('Read.base');
    expect(text).toContain(`        - 'file.inFolder("Read")'\n`);
    expect(text).toContain(`        - 'file.inFolder("Inbox")'\n`);
    expect(text).not.toContain('Articles');
    expect(text).not.toContain('Clippings');
    expect(await readdir(vault)).toEqual(['Read.base']);
  });

  it('names the Base after the last part of a nested folder and filters by its whole path', async () => {
    const result = await createBase(vault, { inbox: 'In\\New', filed: 'Reading/Articles/' });

    expect(result.base).toBe('Articles.base');
    const text = await read('Articles.base');
    expect(text).toContain(`        - 'file.inFolder("Reading/Articles")'\n`);
    expect(text).toContain(`        - 'file.inFolder("In/New")'\n`);
  });

  it('quotes a folder name with quote characters for both the filter and YAML', async () => {
    // The Inbox carries the double quotes: Windows allows none in a file name.
    await createBase(vault, { inbox: 'The "New" ones', filed: "Tom's Best" });

    const text = await read("Tom's Best.base");
    expect(text).toContain(`        - 'file.inFolder("Tom''s Best")'\n`);
    expect(text).toContain(`        - 'file.inFolder("The \\"New\\" ones")'\n`);
  });

  it('leaves an existing Base byte-for-byte unchanged, also when it differs from the default', async () => {
    const own = 'views:\r\n  - type: cards\r\n    name: "Mine"\r\n# edited by hand\r\n';
    await writeFile(join(vault, 'Articles.base'), own, 'utf8');

    const result = await createBase(vault);

    expect(result).toEqual({ ok: true, dryRun: false, base: 'Articles.base', created: false });
    expect(await readFile(join(vault, 'Articles.base'))).toEqual(Buffer.from(own, 'utf8'));
  });

  it('creates it once: a second run changes nothing', async () => {
    await createBase(vault);
    const second = await createBase(vault, { inbox: 'Other' });

    expect(second.created).toBe(false);
    expect(await read('Articles.base')).toBe(DEFAULT_BASE);
  });

  it('with dryRun reports what would happen and creates nothing', async () => {
    const result = await createBase(vault, { dryRun: true });

    expect(result).toEqual({ ok: true, dryRun: true, base: 'Articles.base', created: true });
    expect(await readdir(vault)).toEqual([]);

    await mkdir(join(vault, 'Articles'));
    await writeFile(join(vault, 'Articles.base'), 'mine', 'utf8');
    expect(await createBase(vault, { dryRun: true })).toMatchObject({ dryRun: true, created: false });
    expect(await read('Articles.base')).toBe('mine');
  });

  it('refuses a folder for filed notes that has no name', async () => {
    expect(await createBase(vault, { filed: '/' })).toMatchObject({ ok: false, error: 'no-filed-folder' });
    expect(await readdir(vault)).toEqual([]);
  });
});
