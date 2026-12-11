import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  taxonomyReport,
  inboxDigest,
  applyFilingPlan,
} from '../bookmarks-to-obsidian/scripts/src/filing.mjs';
import { buildFrontmatter } from '../bookmarks-to-obsidian/scripts/src/frontmatter.mjs';
import { scanVault } from '../bookmarks-to-obsidian/scripts/src/dedup.mjs';

let vault;

const WORDS = (n) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');

/** A note as the importer writes it, plus optional extra tags. */
function note({ title, source = `https://example.com/${encodeURIComponent(title)}`, description = '', tags, body }) {
  return buildFrontmatter({
    title,
    source,
    description,
    created: '2026-06-14',
    ...(tags ? { tags: ['clippings', 'bookmark-import', ...tags] } : {}),
  }) + `\n${body ?? WORDS(250)}\n`;
}

async function put(rel, text) {
  const full = join(vault, rel);
  await mkdir(join(full, '..'), { recursive: true });
  await writeFile(full, text, 'utf8');
  return full;
}

const read = (rel) => readFile(join(vault, rel), 'utf8');

/** Every file in the vault with its content, to prove that nothing changed. */
async function snapshot(dir = vault, prefix = '') {
  const out = {};
  for (const e of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) Object.assign(out, await snapshot(join(dir, e.name), rel));
    else out[rel] = await readFile(join(dir, e.name), 'utf8');
  }
  return out;
}

beforeEach(async () => {
  vault = await mkdtemp(join(tmpdir(), 'b2o-filing-'));
});
afterEach(async () => {
  await rm(vault, { recursive: true, force: true });
});

describe('taxonomyReport', () => {
  it('lists every Topic with its note count and sample titles', async () => {
    await put('Articles/A.md', note({ title: 'Alpha', tags: ['topic/mcp', 'topic/evals'] }));
    await put('Articles/B.md', note({ title: 'Beta', tags: ['topic/mcp'] }));

    const report = await taxonomyReport(vault);
    expect(report.topics).toEqual([
      { topic: 'topic/evals', count: 1, direct: 1, sampleTitles: ['Alpha'] },
      { topic: 'topic/mcp', count: 2, direct: 2, sampleTitles: ['Alpha', 'Beta'] },
    ]);
  });

  it('counts a Subtopic note under its parent as well', async () => {
    await put('Articles/A.md', note({ title: 'Alpha', tags: ['topic/mcp'] }));
    await put('Articles/B.md', note({ title: 'Beta', tags: ['topic/mcp/apps'] }));
    await put('Articles/C.md', note({ title: 'Gamma', tags: ['topic/agents/loops'] }));
    // Carrying parent and Subtopic by hand must not count the note twice.
    await put('Articles/D.md', note({ title: 'Delta', tags: ['topic/mcp', 'topic/mcp/apps'] }));

    const { topics } = await taxonomyReport(vault);
    expect(topics.map((t) => [t.topic, t.count, t.direct])).toEqual([
      ['topic/agents', 1, 0],
      ['topic/agents/loops', 1, 1],
      ['topic/mcp', 3, 2],
      ['topic/mcp/apps', 2, 2],
    ]);
    expect(topics.find((t) => t.topic === 'topic/agents').sampleTitles).toEqual(['Gamma']);
  });

  it('ignores tags outside the prefix and notes without Topics', async () => {
    await put('Articles/A.md', note({ title: 'Alpha', tags: ['mcp', 'topics/x', 'project/topic/y'] }));
    await put('Clippings/B.md', note({ title: 'Beta' }));

    const report = await taxonomyReport(vault);
    expect(report.topics).toEqual([]);
    expect(report.notes).toBe(2);
  });

  it('reads the whole vault but not ignored folders, and caps the samples', async () => {
    for (const t of ['E', 'D', 'C', 'B', 'A']) {
      await put(`Deep/Sub/${t}.md`, note({ title: `Title ${t}`, tags: ['topic/mcp'] }));
    }
    await put('.trash/Gone.md', note({ title: 'Gone', tags: ['topic/gone'] }));
    await put('.obsidian/x.md', note({ title: 'Cfg', tags: ['topic/cfg'] }));

    const { topics } = await taxonomyReport(vault);
    expect(topics).toEqual([
      { topic: 'topic/mcp', count: 5, direct: 5, sampleTitles: ['Title A', 'Title B', 'Title C'] },
    ]);
  });
});

describe('inboxDigest', () => {
  it('describes every note in the Inbox', async () => {
    const body = `# Evals\n\nIntro ![[pic.png]] text [link](https://x.test/y).\n\n## Method\n\n${WORDS(400)}\n\n\`\`\`\n# not a heading\n\`\`\`\n`;
    await put('Clippings/One.md', note({
      title: 'One: evals', source: 'https://example.com/one', description: 'About evals', body,
    }));
    await put('Clippings/Two.md', note({ title: 'Two' }));
    await put('Articles/Filed.md', note({ title: 'Filed' }));
    await put('Clippings/_attachments/pic.png', 'png');

    const digest = await inboxDigest(vault, { inbox: 'Clippings' });
    expect(digest.notes.map((n) => n.file)).toEqual(['One.md', 'Two.md']);

    const one = digest.notes[0];
    expect(one).toMatchObject({
      file: 'One.md',
      title: 'One: evals',
      description: 'About evals',
      source: 'https://example.com/one',
      headings: ['Evals', 'Method'],
      tooShort: false,
    });
    expect(one.wordCount).toBeGreaterThan(400);
    expect(one.excerpt.startsWith('Evals Intro text link. Method word0 word1')).toBe(true);
    expect(one.excerpt.split(' ')).toHaveLength(300);
  });

  it('marks a note whose body is too short to judge', async () => {
    await put('Clippings/Stub.md', note({ title: 'Stub', body: 'Subscribe to continue reading.' }));
    await put('Clippings/Full.md', note({ title: 'Full' }));

    const { notes } = await inboxDigest(vault, { inbox: 'Clippings' });
    expect(notes.map((n) => [n.file, n.tooShort])).toEqual([['Full.md', false], ['Stub.md', true]]);
    expect(notes[1].wordCount).toBe(4);
  });

  it('falls back to the file name for a note without a title', async () => {
    await put('Clippings/Hand Dropped.md', `${WORDS(150)}\n`);
    const { notes } = await inboxDigest(vault, { inbox: 'Clippings' });
    expect(notes[0]).toMatchObject({ title: 'Hand Dropped', source: '', description: '', tooShort: false });
  });

  it('reports an empty Inbox, also when the folder does not exist', async () => {
    expect((await inboxDigest(vault, { inbox: 'Clippings' })).notes).toEqual([]);
  });
});

describe('applyFilingPlan', () => {
  const opts = { inbox: 'Clippings', filed: 'Articles' };

  it('sets several Topics on a note and moves it to the folder for filed notes', async () => {
    const original = note({ title: 'Alpha', description: 'Desc', body: 'Body ![[Alpha-1.png]]\n\n---\n\nmore' });
    await put('Clippings/Alpha.md', original);

    const result = await applyFilingPlan(vault, {
      notes: [{ file: 'Alpha.md', topics: ['topic/mcp', 'topic/evals/judges'] }],
    }, opts);

    expect(result).toMatchObject({
      ok: true,
      dryRun: false,
      filed: [{
        file: 'Alpha.md',
        title: 'Alpha',
        topics: ['topic/mcp', 'topic/evals/judges'],
        from: 'Clippings/Alpha.md',
        to: 'Articles/Alpha.md',
      }],
      alreadyFiled: [],
      collisions: [],
    });
    expect(existsSync(join(vault, 'Clippings/Alpha.md'))).toBe(false);
    // Everything but the two added lines is byte-for-byte the original.
    expect(await read('Articles/Alpha.md')).toBe(original.replace(
      '  - "bookmark-import"\n',
      '  - "bookmark-import"\n  - "topic/mcp"\n  - "topic/evals/judges"\n',
    ));
  });

  it('leaves a note that is not in the plan in the Inbox, untouched', async () => {
    const stay = note({ title: 'Stay' });
    await put('Clippings/Go.md', note({ title: 'Go' }));
    await put('Clippings/Stay.md', stay);

    await applyFilingPlan(vault, { notes: [{ file: 'Go.md', topics: ['topic/mcp'] }] }, opts);

    expect(await read('Clippings/Stay.md')).toBe(stay);
    expect(existsSync(join(vault, 'Articles/Stay.md'))).toBe(false);
    expect(existsSync(join(vault, 'Articles/Go.md'))).toBe(true);
  });

  it.each([
    ['wrong prefix', 'mcp', 'wrong-prefix'],
    ['wrong case', 'topic/MCP', 'not-kebab-case'],
    ['more than two levels', 'topic/mcp/apps/ui', 'too-deep'],
  ])('refuses a plan with a malformed Topic (%s) and changes nothing', async (_n, topic, problem) => {
    await put('Clippings/Good.md', note({ title: 'Good' }));
    await put('Clippings/Bad.md', note({ title: 'Bad' }));
    const before = await snapshot();

    const result = await applyFilingPlan(vault, {
      notes: [
        { file: 'Good.md', topics: ['topic/mcp'] },
        { file: 'Bad.md', topics: ['topic/evals', topic] },
      ],
    }, opts);

    expect(result.ok).toBe(false);
    expect(result.error).toBe('plan-refused');
    expect(result.problems).toEqual([{ file: 'Bad.md', topic, problem }]);
    expect(await snapshot()).toEqual(before);
  });

  it('refuses a plan with a note that is not in the Inbox and changes nothing', async () => {
    await put('Clippings/Good.md', note({ title: 'Good' }));
    await put('Elsewhere/Other.md', note({ title: 'Other' }));
    const before = await snapshot();

    const result = await applyFilingPlan(vault, {
      notes: [
        { file: 'Good.md', topics: ['topic/mcp'] },
        { file: 'Other.md', topics: ['topic/mcp'] },
        { file: '../Elsewhere/Other.md', topics: ['topic/mcp'] },
        { file: 'Missing.md', topics: ['topic/mcp'] },
      ],
    }, opts);

    expect(result.ok).toBe(false);
    expect(result.problems).toEqual([
      { file: 'Other.md', problem: 'not-in-inbox' },
      { file: '../Elsewhere/Other.md', problem: 'not-a-note-name' },
      { file: 'Missing.md', problem: 'not-in-inbox' },
    ]);
    expect(await snapshot()).toEqual(before);
  });

  it('refuses a plan without Topics for a note, a repeated note, or a parent next to its Subtopic', async () => {
    await put('Clippings/A.md', note({ title: 'A' }));
    await put('Clippings/B.md', note({ title: 'B' }));
    const before = await snapshot();

    const result = await applyFilingPlan(vault, {
      notes: [
        { file: 'A.md', topics: [] },
        { file: 'B.md', topics: ['topic/mcp', 'topic/mcp/apps'] },
        { file: 'B.md', topics: ['topic/mcp'] },
      ],
    }, opts);

    expect(result.problems).toEqual([
      { file: 'A.md', problem: 'no-topics' },
      { file: 'B.md', topic: 'topic/mcp', problem: 'parent-of-subtopic' },
      { file: 'B.md', problem: 'listed-twice' },
    ]);
    expect(await snapshot()).toEqual(before);
    expect((await applyFilingPlan(vault, { notes: 'nope' }, opts)).problems).toEqual([{ problem: 'not-a-plan' }]);
  });

  it('does not move or overwrite when the target folder already holds a note of that name', async () => {
    const incoming = note({ title: 'Same', source: 'https://example.com/new' });
    const existing = note({ title: 'Same', source: 'https://example.com/old', tags: ['topic/old'] });
    await put('Clippings/Same.md', incoming);
    await put('Articles/Same.md', existing);
    await put('Clippings/Fine.md', note({ title: 'Fine' }));

    const result = await applyFilingPlan(vault, {
      notes: [
        { file: 'Same.md', topics: ['topic/mcp'] },
        { file: 'Fine.md', topics: ['topic/mcp'] },
      ],
    }, opts);

    expect(result.ok).toBe(true);
    expect(result.collisions).toEqual([
      { file: 'Same.md', problem: 'name-taken', existing: 'Articles/Same.md' },
    ]);
    expect(result.filed.map((f) => f.file)).toEqual(['Fine.md']);
    expect(await read('Clippings/Same.md')).toBe(incoming);
    expect(await read('Articles/Same.md')).toBe(existing);
  });

  it('keeps existing tags and adds only the missing Topics', async () => {
    await put('Clippings/A.md', note({ title: 'A', tags: ['mine', 'topic/mcp'] }));

    const result = await applyFilingPlan(vault, {
      notes: [{ file: 'A.md', topics: ['topic/mcp', 'topic/evals'] }],
    }, opts);

    expect(result.filed[0].added).toEqual(['topic/evals']);
    expect(await read('Articles/A.md')).toContain(
      'tags:\n  - "clippings"\n  - "bookmark-import"\n  - "mine"\n  - "topic/mcp"\n  - "topic/evals"\n',
    );
  });

  it('leaves images where they are, so the embeds still resolve by name', async () => {
    await put('Clippings/Pic.md', note({ title: 'Pic', body: `![[Pic-1.png]]\n\n${WORDS(200)}` }));
    await put('Clippings/_attachments/Pic-1.png', 'png-bytes');

    await applyFilingPlan(vault, { notes: [{ file: 'Pic.md', topics: ['topic/mcp'] }] }, opts);

    expect(await read('Clippings/_attachments/Pic-1.png')).toBe('png-bytes');
    expect(await read('Articles/Pic.md')).toContain('![[Pic-1.png]]');
    expect(await readdir(join(vault, 'Articles'))).toEqual(['Pic.md']);
  });

  it('changes nothing when the same plan is applied again', async () => {
    await put('Clippings/A.md', note({ title: 'A' }));
    await put('Clippings/B.md', note({ title: 'B' }));
    const plan = {
      notes: [
        { file: 'A.md', topics: ['topic/mcp'] },
        { file: 'B.md', topics: ['topic/evals', 'topic/mcp/apps'] },
      ],
    };
    await applyFilingPlan(vault, plan, opts);
    const after = await snapshot();

    const again = await applyFilingPlan(vault, plan, opts);

    expect(again.ok).toBe(true);
    expect(again.filed).toEqual([]);
    expect(again.alreadyFiled.map((n) => n.file)).toEqual(['A.md', 'B.md']);
    expect(await snapshot()).toEqual(after);
  });

  it('changes nothing in a dry-run and reports what it would do', async () => {
    await put('Clippings/A.md', note({ title: 'A' }));
    await put('Clippings/Same.md', note({ title: 'Same' }));
    await put('Articles/Same.md', note({ title: 'Same' }));
    const before = await snapshot();
    const plan = {
      notes: [
        { file: 'A.md', topics: ['topic/mcp'] },
        { file: 'Same.md', topics: ['topic/mcp'] },
      ],
    };

    const dry = await applyFilingPlan(vault, plan, { ...opts, dryRun: true });

    expect(await snapshot()).toEqual(before);
    expect(dry.dryRun).toBe(true);
    const real = await applyFilingPlan(vault, plan, opts);
    expect({ ...dry, dryRun: false }).toEqual(real);
  });

  it('reports the Topics that did not exist in the vault before', async () => {
    await put('Articles/Old.md', note({ title: 'Old', tags: ['topic/mcp/apps'] }));
    await put('Clippings/A.md', note({ title: 'A' }));
    await put('Clippings/B.md', note({ title: 'B' }));

    const result = await applyFilingPlan(vault, {
      notes: [
        { file: 'A.md', topics: ['topic/mcp', 'topic/evals'] },
        { file: 'B.md', topics: ['topic/evals', 'topic/agents/loops'] },
      ],
    }, opts);

    // topic/mcp exists already as the parent of topic/mcp/apps.
    expect(result.newTopics).toEqual(['topic/agents/loops', 'topic/evals']);
  });

  it('refuses a plan that lists one note twice in different case', async () => {
    await put('Clippings/Note.md', note({ title: 'N' }));
    const before = await snapshot();

    const result = await applyFilingPlan(vault, {
      notes: [
        { file: 'Note.md', topics: ['topic/a'] },
        { file: 'note.md', topics: ['topic/b'] },
      ],
    }, opts);

    expect(result.ok).toBe(false);
    expect(result.problems).toEqual([{ file: 'note.md', problem: 'listed-twice' }]);
    expect(await snapshot()).toEqual(before);
  });

  it('finds a note whose name the plan writes in another case, and keeps the name', async () => {
    await put('Clippings/Note.md', note({ title: 'N' }));

    const result = await applyFilingPlan(vault, { notes: [{ file: 'note.md', topics: ['topic/a'] }] }, opts);

    expect(result.filed).toMatchObject([{ file: 'Note.md', from: 'Clippings/Note.md', to: 'Articles/Note.md' }]);
    expect(await readdir(join(vault, 'Articles'))).toEqual(['Note.md']);
    expect(await readdir(join(vault, 'Clippings'))).toEqual([]);
  });

  it('reports a collision with a filed note whose name differs only in case', async () => {
    const incoming = note({ title: 'B' });
    await put('Clippings/B.md', incoming);
    await put('Articles/b.md', 'other\n');

    const result = await applyFilingPlan(vault, { notes: [{ file: 'B.md', topics: ['topic/b'] }] }, opts);

    expect(result.collisions).toEqual([{ file: 'B.md', problem: 'name-taken', existing: 'Articles/b.md' }]);
    expect(await read('Clippings/B.md')).toBe(incoming);
    expect(await read('Articles/b.md')).toBe('other\n');
  });

  it('files the rest of a repeated plan when a filed note has other Topics by now', async () => {
    await put('Clippings/A.md', note({ title: 'A' }));
    await put('Clippings/B.md', note({ title: 'B' }));
    const plan = { notes: [{ file: 'A.md', topics: ['topic/a'] }, { file: 'B.md', topics: ['topic/b'] }] };
    await applyFilingPlan(vault, { notes: [plan.notes[0]] }, opts);
    // What a tag rewrite does to the filed note between the two runs.
    const rewritten = (await read('Articles/A.md')).replace('topic/a', 'topic/z');
    await put('Articles/A.md', rewritten);

    const result = await applyFilingPlan(vault, plan, opts);

    expect(result.ok).toBe(true);
    expect(result.alreadyFiled).toEqual([{ file: 'A.md', topics: ['topic/a'], path: 'Articles/A.md' }]);
    expect(result.filed.map((f) => f.file)).toEqual(['B.md']);
    expect(await read('Articles/A.md')).toBe(rewritten);
    expect(result.newTopics).toEqual(['topic/b']);
  });

  it('leaves a note whose tags it cannot edit safely in the Inbox, untouched, and reports it', async () => {
    const odd = '---\ntitle: Odd\ntags:\n  - clippings\n    - nested\n---\nBody\n';
    await put('Clippings/Odd.md', odd);
    await put('Clippings/Fine.md', note({ title: 'Fine' }));
    const plan = { notes: [{ file: 'Odd.md', topics: ['topic/a'] }, { file: 'Fine.md', topics: ['topic/a'] }] };

    const dry = await applyFilingPlan(vault, plan, { ...opts, dryRun: true });
    const result = await applyFilingPlan(vault, plan, opts);

    expect(result.ok).toBe(true);
    expect(result.notEdited).toEqual([{ file: 'Odd.md', problem: 'tags-not-editable' }]);
    expect(result.filed.map((f) => f.file)).toEqual(['Fine.md']);
    expect(await read('Clippings/Odd.md')).toBe(odd);
    expect(existsSync(join(vault, 'Articles/Odd.md'))).toBe(false);
    expect({ ...dry, dryRun: false }).toEqual(result);
  });

  it('files a note that starts with a BOM without adding a second frontmatter', async () => {
    await put('Clippings/Bom.md', '\uFEFF---\ntitle: Bom\ntags:\n  - clippings\n---\nBody\n');

    await applyFilingPlan(vault, { notes: [{ file: 'Bom.md', topics: ['topic/a'] }] }, opts);

    expect(await read('Articles/Bom.md')).toBe('\uFEFF---\ntitle: Bom\ntags:\n  - clippings\n  - topic/a\n---\nBody\n');
  });

  it('still recognizes a filed note as already imported', async () => {
    await put('Clippings/A.md', note({ title: 'A', source: 'https://example.com/a?utm_source=x' }));

    await applyFilingPlan(vault, { notes: [{ file: 'A.md', topics: ['topic/mcp'] }] }, opts);

    const { urls } = await scanVault(vault, { content: false });
    expect(urls.has('https://example.com/a')).toBe(true);
  });

  it('files into the configured folder, creating it when needed', async () => {
    await put('Inbox/A.md', note({ title: 'A' }));

    const result = await applyFilingPlan(vault, {
      notes: [{ file: 'A.md', topics: ['topic/mcp'] }],
    }, { inbox: 'Inbox', filed: 'Library/Read' });

    expect(result.filed[0].to).toBe('Library/Read/A.md');
    expect(existsSync(join(vault, 'Library/Read/A.md'))).toBe(true);
  });

  it('defaults to the Clippings Inbox and the Articles folder', async () => {
    await put('Clippings/A.md', note({ title: 'A' }));
    await applyFilingPlan(vault, { notes: [{ file: 'A.md', topics: ['topic/mcp'] }] });
    expect(existsSync(join(vault, 'Articles/A.md'))).toBe(true);
  });
});
