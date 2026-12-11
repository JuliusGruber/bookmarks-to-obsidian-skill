import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { folderReport, applyMigration, MIGRATION_STATE } from '../bookmarks-to-obsidian/scripts/src/migration.mjs';
import { buildFrontmatter } from '../bookmarks-to-obsidian/scripts/src/frontmatter.mjs';
import { scanVault } from '../bookmarks-to-obsidian/scripts/src/dedup.mjs';
import { applyFilingPlan } from '../bookmarks-to-obsidian/scripts/src/filing.mjs';

let vault;

/** A note as the importer writes it, plus optional extra tags. */
function note({ title, source = `https://example.com/${encodeURIComponent(title)}`, tags, body = 'Some body text.' }) {
  return buildFrontmatter({
    title,
    source,
    description: 'Desc',
    created: '2026-06-14',
    ...(tags ? { tags: ['clippings', 'bookmark-import', ...tags] } : {}),
  }) + `\n${body}\n`;
}

async function put(rel, text) {
  const full = join(vault, rel);
  await mkdir(join(full, '..'), { recursive: true });
  await writeFile(full, text, 'utf8');
  return full;
}

const read = (rel) => readFile(join(vault, rel), 'utf8');
const exists = (rel) => existsSync(join(vault, rel));

/** Every file and folder in the vault with its content, to prove that nothing changed. */
async function snapshot(dir = vault, prefix = '') {
  const out = {};
  for (const e of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) {
      out[`${rel}/`] = 'dir';
      Object.assign(out, await snapshot(join(dir, e.name), rel));
    } else out[rel] = await readFile(join(dir, e.name), 'utf8');
  }
  return out;
}

beforeEach(async () => {
  vault = await mkdtemp(join(tmpdir(), 'b2o-migration-'));
});
afterEach(async () => {
  await rm(vault, { recursive: true, force: true });
});

describe('folderReport', () => {
  it('lists each folder below the folder for filed notes with its count and sample titles', async () => {
    for (const t of ['E', 'D', 'C', 'B', 'A']) await put(`Articles/MCP/${t}.md`, note({ title: `Title ${t}` }));
    await put('Articles/SKILL.md/One.md', note({ title: 'One' }));
    await put('Articles/RalpLoop/No Frontmatter.md', 'Just text.\n');
    await put('Articles/RalpLoop/diagram.png', 'png');
    await mkdir(join(vault, 'Articles/Empty'));
    await put('Articles/Flat.md', note({ title: 'Flat' }));
    await put('Clippings/Inbox Note.md', note({ title: 'Inbox Note' }));
    await put('Clippings/_attachments/pic.png', 'png');

    expect(await folderReport(vault)).toEqual({
      filed: 'Articles',
      flatNotes: 1,
      folders: [
        { folder: 'Empty', notes: 0, otherFiles: 0, sampleTitles: [] },
        { folder: 'MCP', notes: 5, otherFiles: 0, sampleTitles: ['Title A', 'Title B', 'Title C'] },
        { folder: 'RalpLoop', notes: 1, otherFiles: 1, sampleTitles: ['No Frontmatter'] },
        { folder: 'SKILL.md', notes: 1, otherFiles: 0, sampleTitles: ['One'] },
      ],
    });
  });

  it('lists nested folders by their path and reports none for a missing or flat folder', async () => {
    await put('Read/A/B/Deep.md', note({ title: 'Deep' }));
    await put('Read/.trash/Gone.md', note({ title: 'Gone' }));

    const report = await folderReport(vault, { filed: 'Read' });
    expect(report.folders.map((f) => [f.folder, f.notes])).toEqual([['A', 0], ['A/B', 1]]);
    expect((await folderReport(vault)).folders).toEqual([]);
  });
});

describe('applyMigration', () => {
  const inherit = (folder, topic) => ({ folder, topic });
  const individually = (folder) => ({ folder, fileIndividually: true });

  it('gives the notes of an inherit folder the mapped Topic and moves them to the flat folder', async () => {
    const a = note({ title: 'A', body: 'Body ![[A-1.png]]\n\n---\n\nmore' });
    const b = note({ title: 'B', tags: ['mine'] });
    await put('Articles/RalpLoop/A.md', a);
    await put('Articles/RalpLoop/B.md', b);
    await put('Clippings/_attachments/A-1.png', 'png-bytes');

    const result = await applyMigration(vault, { folders: [inherit('RalpLoop', 'topic/agent-loops')] });

    expect(result).toEqual({
      ok: true,
      dryRun: false,
      inherited: [
        { file: 'A.md', title: 'A', folder: 'RalpLoop', topic: 'topic/agent-loops', added: ['topic/agent-loops'], from: 'Articles/RalpLoop/A.md', to: 'Articles/A.md' },
        { file: 'B.md', title: 'B', folder: 'RalpLoop', topic: 'topic/agent-loops', added: ['topic/agent-loops'], from: 'Articles/RalpLoop/B.md', to: 'Articles/B.md' },
      ],
      toInbox: [],
      collisions: [],
      notEdited: [],
      removedFolders: ['RalpLoop'],
      alreadyRemoved: [],
      keptFolders: [],
    });
    // Everything but the added tag line is byte-for-byte the original.
    expect(await read('Articles/A.md')).toBe(a.replace(
      '  - "bookmark-import"\n',
      '  - "bookmark-import"\n  - "topic/agent-loops"\n',
    ));
    expect(await read('Articles/B.md')).toBe(b.replace('  - "mine"\n', '  - "mine"\n  - "topic/agent-loops"\n'));
    expect(exists('Articles/RalpLoop')).toBe(false);
    // The image stays where it is, so the embed still resolves by name.
    expect(await read('Clippings/_attachments/A-1.png')).toBe('png-bytes');
    expect(await readdir(join(vault, 'Articles'))).toEqual(['A.md', 'B.md']);
  });

  it('moves the notes of a file-individually folder to the Inbox without a Topic', async () => {
    const good = note({ title: 'Good' });
    await put('Articles/GoodStuff/Good.md', good);
    await put('Clippings/Waiting.md', note({ title: 'Waiting' }));
    await put('Clippings/_attachments/pic.png', 'png-bytes');

    const result = await applyMigration(vault, { folders: [individually('GoodStuff')] });

    expect(result.toInbox).toEqual([
      { file: 'Good.md', title: 'Good', folder: 'GoodStuff', removed: [], from: 'Articles/GoodStuff/Good.md', to: 'Clippings/Good.md' },
    ]);
    expect(result.removedFolders).toEqual(['GoodStuff']);
    expect(await read('Clippings/Good.md')).toBe(good);
    expect(exists('Articles/GoodStuff')).toBe(false);
    expect(await read('Clippings/_attachments/pic.png')).toBe('png-bytes');
    expect(exists('Clippings/Waiting.md')).toBe(true);
  });

  it.each([
    ['omits a folder', [inherit('MCP', 'topic/mcp')], [{ folder: 'News', problem: 'not-mapped' }]],
    [
      'names a folder that does not exist',
      [inherit('MCP', 'topic/mcp'), individually('News'), inherit('Mcp-typo', 'topic/mcp')],
      [{ folder: 'Mcp-typo', problem: 'no-such-folder' }],
    ],
    [
      'contains a malformed Topic',
      [inherit('MCP', 'topic/MCP'), individually('News')],
      [{ folder: 'MCP', topic: 'topic/MCP', problem: 'not-kebab-case' }],
    ],
    [
      'gives a folder no treatment, two treatments, or lists it twice',
      [{ folder: 'MCP' }, { folder: 'News', topic: 'topic/news', fileIndividually: true }, individually('News')],
      [
        { folder: 'MCP', problem: 'no-treatment' },
        { folder: 'News', problem: 'two-treatments' },
        { folder: 'News', problem: 'listed-twice' },
      ],
    ],
  ])('refuses a mapping that %s and changes nothing', async (_n, folders, problems) => {
    await put('Articles/MCP/A.md', note({ title: 'A' }));
    await put('Articles/News/B.md', note({ title: 'B' }));
    const before = await snapshot();

    const result = await applyMigration(vault, { folders });

    expect(result).toEqual({ ok: false, error: 'mapping-refused', dryRun: false, problems });
    expect(await snapshot()).toEqual(before);
    expect((await applyMigration(vault, { folders: 'nope' })).problems).toEqual([{ problem: 'not-a-mapping' }]);
  });

  it('never overwrites: the second of two notes with the same name stays in place and is reported', async () => {
    const first = note({ title: 'Same', source: 'https://example.com/first' });
    const second = note({ title: 'Same', source: 'https://example.com/second' });
    const third = note({ title: 'Same', source: 'https://example.com/third' });
    await put('Articles/Evals/Same.md', first);
    await put('Articles/MCP/Same.md', second);
    await put('Articles/MCP/Other.md', note({ title: 'Other' }));
    await put('Articles/News/Same.md', third);

    const result = await applyMigration(vault, {
      folders: [inherit('MCP', 'topic/mcp'), inherit('Evals', 'topic/evals'), individually('News')],
    });

    expect(result.ok).toBe(true);
    expect(result.inherited.map((n) => n.from)).toEqual(['Articles/Evals/Same.md', 'Articles/MCP/Other.md']);
    expect(result.collisions).toEqual([
      { file: 'Same.md', folder: 'MCP', from: 'Articles/MCP/Same.md', problem: 'name-taken', existing: 'Articles/Same.md' },
      // The name is taken by the note this run moved to the flat folder.
      { file: 'Same.md', folder: 'News', from: 'Articles/News/Same.md', problem: 'name-taken', existing: 'Articles/Same.md' },
    ]);
    expect(await read('Articles/Same.md')).toBe(first.replace('  - "bookmark-import"\n', '  - "bookmark-import"\n  - "topic/evals"\n'));
    expect(await read('Articles/MCP/Same.md')).toBe(second);
    expect(await read('Articles/News/Same.md')).toBe(third);
    expect(result.removedFolders).toEqual(['Evals']);
    expect(result.keptFolders).toEqual([
      { folder: 'MCP', remaining: ['Same.md'] },
      { folder: 'News', remaining: ['Same.md'] },
    ]);
  });

  it('does not overwrite a note that already sits in the flat folder or the Inbox', async () => {
    const flat = note({ title: 'Flat', tags: ['topic/old'] });
    const waiting = note({ title: 'Waiting' });
    await put('Articles/Flat.md', flat);
    await put('Clippings/Waiting.md', waiting);
    await put('Articles/MCP/Flat.md', note({ title: 'Flat 2' }));
    await put('Articles/News/Waiting.md', note({ title: 'Waiting 2' }));

    const result = await applyMigration(vault, { folders: [inherit('MCP', 'topic/mcp'), individually('News')] });

    expect(result.collisions.map((c) => [c.from, c.existing])).toEqual([
      ['Articles/MCP/Flat.md', 'Articles/Flat.md'],
      ['Articles/News/Waiting.md', 'Clippings/Waiting.md'],
    ]);
    expect(await read('Articles/Flat.md')).toBe(flat);
    expect(await read('Clippings/Waiting.md')).toBe(waiting);
    expect(result.removedFolders).toEqual([]);
  });

  it('does not give an inherit note the mapped Topic when it carries a Subtopic of it', async () => {
    const sub = note({ title: 'S', tags: ['topic/mcp/apps'] });
    await put('Articles/MCP/S.md', sub);

    const result = await applyMigration(vault, { folders: [inherit('MCP', 'topic/mcp')] });

    expect(result.inherited.map((n) => [n.file, n.added])).toEqual([['S.md', []]]);
    expect(await read('Articles/S.md')).toBe(sub);
  });

  it('strips the Topic tags of a file-individually note, so it arrives in the Inbox without a Topic', async () => {
    const old = note({ title: 'Old', tags: ['mine', 'topic/old', 'topic/mcp/apps'] });
    await put('Articles/Good/Old.md', old);

    const dry = await applyMigration(vault, { folders: [individually('Good')] }, { dryRun: true });
    const result = await applyMigration(vault, { folders: [individually('Good')] });

    expect(result.toInbox).toEqual([{
      file: 'Old.md', title: 'Old', folder: 'Good', removed: ['topic/old', 'topic/mcp/apps'],
      from: 'Articles/Good/Old.md', to: 'Clippings/Old.md',
    }]);
    expect(await read('Clippings/Old.md')).toBe(old.replace('  - "topic/old"\n  - "topic/mcp/apps"\n', ''));
    expect({ ...dry, dryRun: false }).toEqual(result);
  });

  it('names the note that holds the name when it sits in the other folder or differs in case', async () => {
    await put('Clippings/a.md', note({ title: 'a' }));
    await put('Articles/MCP/A.md', note({ title: 'A' }));

    const result = await applyMigration(vault, { folders: [inherit('MCP', 'topic/mcp')] });

    expect(result.collisions).toEqual([
      { file: 'A.md', folder: 'MCP', from: 'Articles/MCP/A.md', problem: 'name-taken', existing: 'Clippings/a.md' },
    ]);
  });

  it('leaves a note whose tags it cannot edit safely in its folder, untouched, and reports it', async () => {
    const odd = '---\ntitle: Odd\ntags: [clippings,\n  mine] # old\n---\nBody\n';
    await put('Articles/MCP/Odd.md', odd);
    await put('Articles/MCP/A.md', note({ title: 'A' }));
    await put('Articles/News/Odd2.md', odd);

    const result = await applyMigration(vault, { folders: [inherit('MCP', 'topic/mcp'), individually('News')] });

    expect(result.notEdited).toEqual([
      { file: 'Odd.md', folder: 'MCP', from: 'Articles/MCP/Odd.md', problem: 'tags-not-editable' },
    ]);
    expect(await read('Articles/MCP/Odd.md')).toBe(odd);
    expect(result.keptFolders).toEqual([{ folder: 'MCP', remaining: ['Odd.md'] }]);
    // Without a Topic tag to strip, the same note moves to the Inbox as it is.
    expect(await read('Clippings/Odd2.md')).toBe(odd);
  });

  it('fails on a corrupt state file instead of reading it as empty', async () => {
    await put('Articles/MCP/A.md', note({ title: 'A' }));
    await put(`Clippings/${MIGRATION_STATE}`, '{not json');

    await expect(applyMigration(vault, { folders: [inherit('MCP', 'topic/mcp')] })).rejects.toThrow();
    expect(exists('Articles/MCP/A.md')).toBe(true);
  });

  it('removes emptied folders and keeps a folder that still holds a file', async () => {
    await put('Articles/SKILL.md/A.md', note({ title: 'A' }));
    await put('Articles/MartinFolwer/B.md', note({ title: 'B' }));
    await put('Articles/MartinFolwer/scan.pdf', 'pdf-bytes');
    await put('Articles/Outer/Inner/C.md', note({ title: 'C' }));
    await put('Articles/Outer2/Inner/D.md', note({ title: 'D' }));
    await put('Articles/Outer2/Inner/keep.txt', 'keep');
    await mkdir(join(vault, 'Articles/Empty'));

    const result = await applyMigration(vault, {
      folders: [
        inherit('SKILL.md', 'topic/skills'),
        individually('MartinFolwer'),
        inherit('Outer', 'topic/outer'),
        inherit('Outer/Inner', 'topic/outer/inner'),
        inherit('Outer2', 'topic/outer'),
        inherit('Outer2/Inner', 'topic/outer/inner'),
        individually('Empty'),
      ],
    });

    expect(result.removedFolders).toEqual(['Empty', 'Outer', 'Outer/Inner', 'SKILL.md']);
    expect(result.keptFolders).toEqual([
      { folder: 'MartinFolwer', remaining: ['scan.pdf'] },
      { folder: 'Outer2', remaining: ['Inner/'] },
      { folder: 'Outer2/Inner', remaining: ['keep.txt'] },
    ]);
    expect((await readdir(join(vault, 'Articles'))).sort()).toEqual(['A.md', 'C.md', 'D.md', 'MartinFolwer', 'Outer2']);
    expect(await read('Articles/MartinFolwer/scan.pdf')).toBe('pdf-bytes');
    expect(await read('Articles/Outer2/Inner/keep.txt')).toBe('keep');
    expect(exists('Clippings/B.md')).toBe(true);
  });

  it('completes a run that was interrupted halfway when repeated with the same mapping', async () => {
    const mapping = {
      folders: [inherit('Done', 'topic/done'), inherit('MCP', 'topic/mcp'), individually('News'), inherit('Evals', 'topic/evals')],
    };
    const tagged = (title, topic) => note({ title, tags: [topic] });
    // The state an interrupted run leaves behind: `Done` moved and removed,
    // `MCP` half moved with one note tagged but not moved yet, `News` half
    // moved, `Evals` untouched.
    await put('Articles/D1.md', tagged('D1', 'topic/done'));
    await put(`Clippings/${MIGRATION_STATE}`, JSON.stringify({ removedFolders: ['Articles/Done'] }));
    await put('Articles/M1.md', tagged('M1', 'topic/mcp'));
    await put('Articles/MCP/M2.md', tagged('M2', 'topic/mcp'));
    await put('Articles/MCP/M3.md', note({ title: 'M3' }));
    await put('Clippings/N1.md', note({ title: 'N1' }));
    await put('Articles/News/N2.md', note({ title: 'N2' }));
    await put('Articles/Evals/E1.md', note({ title: 'E1' }));

    const result = await applyMigration(vault, mapping);

    expect(result.ok).toBe(true);
    expect(result.alreadyRemoved).toEqual(['Done']);
    expect(result.inherited.map((n) => [n.file, n.added])).toEqual([
      ['E1.md', ['topic/evals']],
      ['M2.md', []],
      ['M3.md', ['topic/mcp']],
    ]);
    expect(result.toInbox.map((n) => n.file)).toEqual(['N2.md']);
    expect((await readdir(join(vault, 'Articles'))).sort()).toEqual(['D1.md', 'E1.md', 'M1.md', 'M2.md', 'M3.md']);
    expect((await readdir(join(vault, 'Clippings'))).sort()).toEqual([MIGRATION_STATE, 'N1.md', 'N2.md']);
    // No tag was duplicated.
    for (const [file, topic] of [['M1', 'topic/mcp'], ['M2', 'topic/mcp'], ['M3', 'topic/mcp'], ['E1', 'topic/evals']]) {
      expect(await read(`Articles/${file}.md`)).toBe(tagged(file, topic));
    }
  });

  it('changes nothing when a completed migration is applied again, also after Filing emptied the Inbox', async () => {
    await put('Articles/MCP/A.md', note({ title: 'A' }));
    await put('Articles/News/B.md', note({ title: 'B' }));
    const mapping = { folders: [inherit('MCP', 'topic/mcp'), individually('News')] };

    await applyMigration(vault, mapping);
    await applyFilingPlan(vault, { notes: [{ file: 'B.md', topics: ['topic/evals'] }] });
    const after = await snapshot();
    const again = await applyMigration(vault, mapping);

    expect(again).toEqual({
      ok: true, dryRun: false, inherited: [], toInbox: [], collisions: [], notEdited: [],
      removedFolders: [], alreadyRemoved: ['MCP', 'News'], keptFolders: [],
    });
    expect(await snapshot()).toEqual(after);
    expect((await readdir(join(vault, 'Articles'))).sort()).toEqual(['A.md', 'B.md']);
  });

  it('changes nothing in a dry-run and reports every move and tag', async () => {
    await put('Articles/MCP/A.md', note({ title: 'A' }));
    await put('Articles/MCP/Same.md', note({ title: 'Same' }));
    await put('Articles/News/Same.md', note({ title: 'Same' }));
    await put('Articles/News/B.md', note({ title: 'B' }));
    await put('Articles/Kept/C.md', note({ title: 'C', tags: ['topic/kept'] }));
    await put('Articles/Kept/file.bin', 'x');
    const before = await snapshot();
    const mapping = { folders: [inherit('MCP', 'topic/mcp'), individually('News'), inherit('Kept', 'topic/kept')] };

    const dry = await applyMigration(vault, mapping, { dryRun: true });

    expect(await snapshot()).toEqual(before);
    expect(dry.dryRun).toBe(true);
    expect(dry.inherited.map((n) => [n.from, n.to, n.added])).toEqual([
      ['Articles/Kept/C.md', 'Articles/C.md', []],
      ['Articles/MCP/A.md', 'Articles/A.md', ['topic/mcp']],
      ['Articles/MCP/Same.md', 'Articles/Same.md', ['topic/mcp']],
    ]);
    expect(dry.toInbox.map((n) => [n.from, n.to])).toEqual([['Articles/News/B.md', 'Clippings/B.md']]);
    expect(dry.collisions.map((c) => c.from)).toEqual(['Articles/News/Same.md']);
    expect(dry.removedFolders).toEqual(['MCP']);
    const real = await applyMigration(vault, mapping);
    expect({ ...dry, dryRun: false }).toEqual(real);
  });

  it('still recognizes a migrated note as already imported', async () => {
    await put('Articles/MCP/A.md', note({ title: 'A', source: 'https://example.com/a?utm_source=x' }));
    await put('Articles/News/B.md', note({ title: 'B', source: 'https://example.com/b' }));

    await applyMigration(vault, { folders: [inherit('MCP', 'topic/mcp'), individually('News')] });

    const { urls } = await scanVault(vault, { content: false });
    expect(urls.has('https://example.com/a')).toBe(true);
    expect(urls.has('https://example.com/b')).toBe(true);
  });

  it('uses the configured Inbox and folder for filed notes', async () => {
    await put('Library/Read/MCP/A.md', note({ title: 'A' }));
    await put('Library/Read/News/B.md', note({ title: 'B' }));

    const result = await applyMigration(vault, {
      folders: [inherit('MCP', 'topic/mcp'), individually('News')],
    }, { inbox: 'Inbox', filed: 'Library/Read' });

    expect(result.inherited[0].to).toBe('Library/Read/A.md');
    expect(result.toInbox[0].to).toBe('Inbox/B.md');
    expect(exists('Library/Read/A.md')).toBe(true);
    expect(exists('Inbox/B.md')).toBe(true);
    expect(exists('Library/Read/MCP')).toBe(false);
  });
});
