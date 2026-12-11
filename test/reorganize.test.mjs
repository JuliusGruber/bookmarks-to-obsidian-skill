import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  rewriteTopic,
  readDeclined,
  declineSuggestion,
} from '../bookmarks-to-obsidian/scripts/src/reorganize.mjs';
import { readTags } from '../bookmarks-to-obsidian/scripts/src/note-frontmatter.mjs';
import { buildFrontmatter } from '../bookmarks-to-obsidian/scripts/src/frontmatter.mjs';

let vault;

/** A note as the importer writes it, plus Topic tags. */
function note(title, tags = []) {
  return buildFrontmatter({
    title,
    source: `https://example.com/${encodeURIComponent(title)}`,
    created: '2026-06-14',
    tags: ['clippings', 'bookmark-import', ...tags],
  }) + `\nBody of ${title}.\n`;
}

async function put(rel, text) {
  const full = join(vault, rel);
  await mkdir(join(full, '..'), { recursive: true });
  await writeFile(full, text, 'utf8');
}

const read = (rel) => readFile(join(vault, rel), 'utf8');
const topicsOf = async (rel) => readTags(await read(rel)).filter((t) => t.startsWith('topic/'));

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
  vault = await mkdtemp(join(tmpdir(), 'b2o-reorganize-'));
});
afterEach(async () => {
  await rm(vault, { recursive: true, force: true });
});

describe('rewriteTopic', () => {
  it('replaces the Topic on every note that carries it, in the Inbox and among the filed notes', async () => {
    await put('Articles/A.md', note('Alpha', ['topic/looping']));
    await put('Clippings/B.md', note('Beta', ['topic/looping', 'topic/evals']));
    await put('Articles/C.md', note('Gamma', ['topic/evals']));

    const result = await rewriteTopic(vault, { from: 'topic/looping', to: 'topic/agent-loops' });

    expect(result).toMatchObject({ ok: true, dryRun: false, from: 'topic/looping', to: 'topic/agent-loops' });
    expect(result.changed).toEqual([
      { file: 'Articles/A.md', title: 'Alpha', before: ['topic/looping'], after: ['topic/agent-loops'] },
      {
        file: 'Clippings/B.md',
        title: 'Beta',
        before: ['topic/looping', 'topic/evals'],
        after: ['topic/agent-loops', 'topic/evals'],
      },
    ]);
    expect(await topicsOf('Articles/A.md')).toEqual(['topic/agent-loops']);
    expect(await topicsOf('Clippings/B.md')).toEqual(['topic/agent-loops', 'topic/evals']);
    expect(await topicsOf('Articles/C.md')).toEqual(['topic/evals']);
  });

  it('carries the Subtopics along when a parent Topic is rewritten', async () => {
    await put('Articles/A.md', note('Alpha', ['topic/mcp']));
    await put('Articles/B.md', note('Beta', ['topic/mcp/apps']));
    await put('Articles/C.md', note('Gamma', ['topic/mcp-servers']));

    const result = await rewriteTopic(vault, { from: 'topic/mcp', to: 'topic/model-context-protocol' });

    expect(result.changed.map((c) => c.file)).toEqual(['Articles/A.md', 'Articles/B.md']);
    expect(await topicsOf('Articles/A.md')).toEqual(['topic/model-context-protocol']);
    expect(await topicsOf('Articles/B.md')).toEqual(['topic/model-context-protocol/apps']);
    // A Topic that merely starts with the same letters is another Topic.
    expect(await topicsOf('Articles/C.md')).toEqual(['topic/mcp-servers']);
  });

  it('leaves the target tag exactly once on a note that already has it (merge)', async () => {
    await put('Articles/A.md', note('Alpha', ['topic/agent-loops', 'topic/looping']));
    await put('Articles/B.md', note('Beta', ['topic/looping', 'topic/evals', 'topic/agent-loops']));

    await rewriteTopic(vault, { from: 'topic/looping', to: 'topic/agent-loops' });

    expect(await topicsOf('Articles/A.md')).toEqual(['topic/agent-loops']);
    expect(await topicsOf('Articles/B.md')).toEqual(['topic/agent-loops', 'topic/evals']);
  });

  it('nests a Topic under another and lifts a Subtopic to the top level', async () => {
    await put('Articles/A.md', note('Alpha', ['topic/apps']));
    await put('Articles/B.md', note('Beta', ['topic/agents/evals']));

    const nest = await rewriteTopic(vault, { from: 'topic/apps', to: 'topic/mcp/apps' });
    const lift = await rewriteTopic(vault, { from: 'topic/agents/evals', to: 'topic/evals' });

    expect(nest.ok).toBe(true);
    expect(lift.ok).toBe(true);
    expect(await topicsOf('Articles/A.md')).toEqual(['topic/mcp/apps']);
    expect(await topicsOf('Articles/B.md')).toEqual(['topic/evals']);
  });

  it('drops the parent tag when a nesting leaves a note with a Topic and its own Subtopic', async () => {
    await put('Articles/A.md', note('Alpha', ['topic/mcp', 'topic/apps']));
    // An unrelated parent and Subtopic pair on the same note is not this rewrite's business.
    await put('Articles/B.md', note('Beta', ['topic/x', 'topic/x/y', 'topic/apps']));

    await rewriteTopic(vault, { from: 'topic/apps', to: 'topic/mcp/apps' });

    expect(await topicsOf('Articles/A.md')).toEqual(['topic/mcp/apps']);
    expect(await topicsOf('Articles/B.md')).toEqual(['topic/x', 'topic/x/y', 'topic/mcp/apps']);
  });

  it('refuses a malformed target and changes nothing', async () => {
    await put('Articles/A.md', note('Alpha', ['topic/mcp']));
    const before = await snapshot();

    const cases = [
      [{ from: 'topic/mcp', to: 'topic/Model Context' }, { topic: 'topic/Model Context', problem: 'not-kebab-case' }],
      [{ from: 'topic/mcp', to: 'mcp' }, { topic: 'mcp', problem: 'wrong-prefix' }],
      [{ from: 'topic/mcp', to: 'topic/a/b/c' }, { topic: 'topic/a/b/c', problem: 'too-deep' }],
      [{ from: 'mcp', to: 'topic/protocols' }, { topic: 'mcp', problem: 'wrong-prefix' }],
      [{ from: 'topic/mcp', to: 'topic/mcp' }, { topic: 'topic/mcp', problem: 'same-topic' }],
      [{ from: 'topic/mcp', to: 'topic/mcp/general' }, { topic: 'topic/mcp/general', problem: 'target-inside-source' }],
    ];
    for (const [rewrite, problem] of cases) {
      const result = await rewriteTopic(vault, rewrite);
      expect(result).toMatchObject({ ok: false, error: 'rewrite-refused', problems: [problem] });
    }
    expect(await snapshot()).toEqual(before);
  });

  it('refuses a rewrite that would push a Subtopic past two levels, and changes nothing', async () => {
    await put('Articles/A.md', note('Alpha', ['topic/mcp']));
    await put('Articles/B.md', note('Beta', ['topic/mcp/apps']));
    const before = await snapshot();

    const result = await rewriteTopic(vault, { from: 'topic/mcp', to: 'topic/protocols/mcp' });

    expect(result).toMatchObject({
      ok: false,
      error: 'rewrite-refused',
      problems: [{ file: 'Articles/B.md', topic: 'topic/protocols/mcp/apps', problem: 'too-deep' }],
    });
    expect(await snapshot()).toEqual(before);
  });

  it('leaves all other frontmatter and the body byte-for-byte unchanged', async () => {
    const text = [
      '---',
      'title:   "Hand: edited"   # keep me',
      'author: [Ann, "Bob, Jr."]',
      'tags:',
      '    - clippings',
      "    - 'topic/looping'",
      '    - topic/evals',
      'custom:',
      '  nested: {a: 1}',
      '---',
      '',
      '# Heading with #topic/looping in the text',
      '',
      'tags:',
      '  - topic/looping',
      '',
    ].join('\r\n');
    await put('Articles/A.md', text);

    await rewriteTopic(vault, { from: 'topic/looping', to: 'topic/agent-loops' });

    // The new tag is written in the style of the list's first item (bare here).
    expect(await read('Articles/A.md')).toBe(text.replace("    - 'topic/looping'", '    - topic/agent-loops'));
  });

  it('changes nothing when repeated', async () => {
    await put('Articles/A.md', note('Alpha', ['topic/mcp', 'topic/evals']));
    await put('Articles/B.md', note('Beta', ['topic/mcp/apps']));
    await rewriteTopic(vault, { from: 'topic/mcp', to: 'topic/model-context-protocol' });
    const after = await snapshot();

    const again = await rewriteTopic(vault, { from: 'topic/mcp', to: 'topic/model-context-protocol' });

    expect(again).toMatchObject({ ok: true, changed: [] });
    expect(await snapshot()).toEqual(after);
  });

  it('dry-run lists the affected notes and changes nothing', async () => {
    await put('Articles/A.md', note('Alpha', ['topic/looping']));
    await put('Clippings/B.md', note('Beta', ['topic/evals']));
    const before = await snapshot();

    const result = await rewriteTopic(vault, { from: 'topic/looping', to: 'topic/agent-loops' }, { dryRun: true });

    expect(result).toEqual({
      ok: true,
      dryRun: true,
      from: 'topic/looping',
      to: 'topic/agent-loops',
      changed: [{ file: 'Articles/A.md', title: 'Alpha', before: ['topic/looping'], after: ['topic/agent-loops'] }],
      notEdited: [],
    });
    expect(await snapshot()).toEqual(before);
  });

  it('leaves a note whose tags it cannot edit safely untouched and reports it', async () => {
    const odd = '---\ntitle: Odd\ntags: [topic/looping, # old name\n  mine]\n---\nBody\n';
    await put('Articles/Odd.md', odd);
    await put('Articles/A.md', note('Alpha', ['topic/looping']));

    const result = await rewriteTopic(vault, { from: 'topic/looping', to: 'topic/agent-loops' });

    expect(result.ok).toBe(true);
    expect(result.notEdited).toEqual([{ file: 'Articles/Odd.md', problem: 'tags-not-editable' }]);
    expect(result.changed.map((c) => c.file)).toEqual(['Articles/A.md']);
    expect(await read('Articles/Odd.md')).toBe(odd);
  });

  it('rewrites a note with a BOM and one with a comment in its tags list, losing neither', async () => {
    await put('Articles/Bom.md', '\uFEFF---\ntags:\n  - topic/looping\n---\nBody\n');
    await put('Articles/C.md', '---\ntags:\n  - clippings\n  # why\n  - topic/looping\n  - z\n---\nBody\n');

    await rewriteTopic(vault, { from: 'topic/looping', to: 'topic/agent-loops' });

    expect(await read('Articles/Bom.md')).toBe('\uFEFF---\ntags:\n  - topic/agent-loops\n---\nBody\n');
    expect(await read('Articles/C.md')).toBe('---\ntags:\n  - clippings\n  # why\n  - topic/agent-loops\n  - z\n---\nBody\n');
  });
});

describe('declined suggestions', () => {
  it('reads a missing store as empty', async () => {
    expect(await readDeclined(vault)).toEqual({ file: 'Clippings/.declined-suggestions.json', declined: [] });
  });

  it('stores a declined suggestion and reads it back with its kind, Topics and counts', async () => {
    await put('Articles/A.md', note('Alpha', ['topic/looping']));
    await put('Articles/B.md', note('Beta', ['topic/agent-loops']));
    await put('Articles/C.md', note('Gamma', ['topic/agent-loops/ralph']));

    const result = await declineSuggestion(
      vault,
      { kind: 'merge', topics: ['topic/looping', 'topic/agent-loops'] },
      { now: '2026-12-11' },
    );

    const entry = {
      kind: 'merge',
      topics: [{ topic: 'topic/looping', count: 1 }, { topic: 'topic/agent-loops', count: 2 }],
      declinedAt: '2026-12-11',
    };
    expect(result).toEqual({ ok: true, dryRun: false, file: 'Clippings/.declined-suggestions.json', entry });
    // The store sits next to the import manifest, in the Inbox.
    expect(JSON.parse(await read('Clippings/.declined-suggestions.json')).declined).toEqual([entry]);

    // Reading back adds today's count, so a marked change since is visible.
    await put('Articles/D.md', note('Delta', ['topic/looping']));
    expect((await readDeclined(vault)).declined).toEqual([{
      kind: 'merge',
      topics: [
        { topic: 'topic/looping', count: 1, countNow: 2 },
        { topic: 'topic/agent-loops', count: 2, countNow: 2 },
      ],
      declinedAt: '2026-12-11',
    }]);
  });

  it('keeps earlier entries, and replaces the entry of a suggestion declined again', async () => {
    await put('Articles/A.md', note('Alpha', ['topic/looping']));
    await declineSuggestion(vault, { kind: 'rename', topics: ['topic/looping', 'topic/loops'] }, { now: '2026-12-01' });
    await declineSuggestion(vault, { kind: 'nest', topics: ['topic/looping', 'topic/agents/looping'] }, { now: '2026-12-02' });

    await put('Articles/B.md', note('Beta', ['topic/looping']));
    await declineSuggestion(vault, { kind: 'rename', topics: ['topic/looping', 'topic/loops'] }, { now: '2026-12-11' });

    expect((await readDeclined(vault)).declined.map((d) => [d.kind, d.declinedAt, d.topics[0].count])).toEqual([
      ['nest', '2026-12-02', 1],
      ['rename', '2026-12-11', 2],
    ]);
  });

  it('stores nothing in a dry-run and reports the entry it would store', async () => {
    await put('Articles/A.md', note('Alpha', ['topic/looping']));
    const before = await snapshot();
    const suggestion = { kind: 'merge', topics: ['topic/looping', 'topic/agent-loops'] };

    const dry = await declineSuggestion(vault, suggestion, { now: '2026-12-11', dryRun: true });

    expect(await snapshot()).toEqual(before);
    const real = await declineSuggestion(vault, suggestion, { now: '2026-12-11' });
    expect(dry).toEqual({ ...real, dryRun: true });
  });

  it('uses the configured Inbox', async () => {
    await declineSuggestion(vault, { kind: 'lift', topics: ['topic/mcp/apps', 'topic/apps'] }, { inbox: 'Inbox' });

    expect((await readDeclined(vault, { inbox: 'Inbox' })).declined).toHaveLength(1);
    expect((await readDeclined(vault)).declined).toEqual([]);
  });

  it('refuses an unknown kind or a missing Topic and stores nothing', async () => {
    const badKind = await declineSuggestion(vault, { kind: 'shuffle', topics: ['topic/mcp'] });
    const noTopics = await declineSuggestion(vault, { kind: 'merge', topics: [] });
    const notTopic = await declineSuggestion(vault, { kind: 'merge', topics: ['mcp', 'topic/evals'] });

    expect(badKind).toMatchObject({ ok: false, error: 'suggestion-refused', problems: [{ kind: 'shuffle', problem: 'unknown-kind' }] });
    expect(noTopics).toMatchObject({ ok: false, problems: [{ problem: 'no-topics' }] });
    expect(notTopic).toMatchObject({ ok: false, problems: [{ topic: 'mcp', problem: 'wrong-prefix' }] });
    expect(await snapshot()).toEqual({});
  });
});