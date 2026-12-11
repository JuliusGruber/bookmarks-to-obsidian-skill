import { describe, it, expect, beforeEach } from 'vitest';
import { join } from 'node:path';
import { topicDigest } from '../bookmarks-to-obsidian/scripts/src/filing.mjs';
import { applyRefilingPlan } from '../bookmarks-to-obsidian/scripts/src/reorganize.mjs';
import { readTags } from '../bookmarks-to-obsidian/scripts/src/note-frontmatter.mjs';
import { useTempVault, note } from './helpers.mjs';

const tmp = useTempVault('b2o-split-');
const { put, read, snapshot } = tmp;
let vault;
beforeEach(() => {
  vault = tmp.path;
});

const topicsOf = async (rel) => readTags(await read(rel)).filter((t) => t.startsWith('topic/'));

describe('topicDigest', () => {
  it('digests every note that carries the Topic or one of its Subtopics, wherever it sits', async () => {
    await put('Articles/A.md', note({ title: 'Alpha', tags: ['topic/agents'] }));
    await put('Articles/B.md', note({ title: 'Beta', tags: ['topic/agents/loops', 'topic/evals'] }));
    await put('Clippings/C.md', note({ title: 'Gamma', tags: ['topic/agents'] }));
    await put('Articles/D.md', note({ title: 'Delta', tags: ['topic/evals'] }));
    // A Topic that merely starts with the same letters is another Topic.
    await put('Articles/E.md', note({ title: 'Epsilon', tags: ['topic/agents-sdk'] }));
    await put('Articles/F.md', note({ title: 'Zeta' }));

    const digest = await topicDigest(vault, 'topic/agents', { minWords: 2 });

    expect(digest.topic).toBe('topic/agents');
    expect(digest.notes.map((n) => n.file)).toEqual(['Articles/A.md', 'Articles/B.md', 'Clippings/C.md']);
    expect(digest.notes[1]).toEqual({
      file: 'Articles/B.md',
      title: 'Beta',
      description: '',
      source: 'https://example.com/Beta',
      tags: ['clippings', 'bookmark-import', 'topic/agents/loops', 'topic/evals'],
      headings: [],
      wordCount: 3,
      tooShort: false,
      excerpt: 'Body of Beta.',
    });
  });

  it('refuses a malformed Topic', async () => {
    expect(await topicDigest(vault, 'topic/Agents')).toMatchObject({
      ok: false,
      error: 'topic-refused',
      problems: [{ topic: 'topic/Agents', problem: 'not-kebab-case' }],
    });
  });
});

describe('applyRefilingPlan', () => {
  it('replaces the split Topic by the new Topics on each note and leaves the other Topics alone', async () => {
    await put('Articles/A.md', note({ title: 'Alpha', tags: ['topic/agents'] }));
    await put('Articles/B.md', note({ title: 'Beta', tags: ['topic/evals', 'topic/agents', 'topic/mcp'] }));
    await put('Clippings/C.md', note({ title: 'Gamma', tags: ['topic/agents', 'topic/evals'] }));
    await put('Articles/D.md', note({ title: 'Delta', tags: ['topic/evals'] }));

    const result = await applyRefilingPlan(vault, 'topic/agents', {
      notes: [
        { file: 'Articles/A.md', topics: ['topic/agent-loops'] },
        { file: 'Articles/B.md', topics: ['topic/agent-loops', 'topic/subagents'] },
        // This note already carries one of its new Topics.
        { file: 'Clippings/C.md', topics: ['topic/subagents', 'topic/evals'] },
      ],
    });

    expect(result).toEqual({
      ok: true,
      dryRun: false,
      topic: 'topic/agents',
      refiled: [
        { file: 'Articles/A.md', title: 'Alpha', before: ['topic/agents'], after: ['topic/agent-loops'] },
        {
          file: 'Articles/B.md',
          title: 'Beta',
          before: ['topic/evals', 'topic/agents', 'topic/mcp'],
          after: ['topic/evals', 'topic/agent-loops', 'topic/subagents', 'topic/mcp'],
        },
        {
          file: 'Clippings/C.md',
          title: 'Gamma',
          before: ['topic/agents', 'topic/evals'],
          after: ['topic/subagents', 'topic/evals'],
        },
      ],
      unchanged: [],
      kept: [],
      notEdited: [],
      newTopics: ['topic/agent-loops', 'topic/subagents'],
    });
    expect(await topicsOf('Articles/A.md')).toEqual(['topic/agent-loops']);
    expect(await topicsOf('Articles/B.md')).toEqual(['topic/evals', 'topic/agent-loops', 'topic/subagents', 'topic/mcp']);
    expect(await topicsOf('Clippings/C.md')).toEqual(['topic/subagents', 'topic/evals']);
    expect(await topicsOf('Articles/D.md')).toEqual(['topic/evals']);
    // The other tags stay, and no note moved.
    expect(readTags(await read('Articles/A.md'))).toEqual(['clippings', 'bookmark-import', 'topic/agent-loops']);
    expect(Object.keys(await snapshot())).toEqual(['Articles/A.md', 'Articles/B.md', 'Articles/D.md', 'Clippings/C.md']);
  });

  it('splits a Topic into its own Subtopics, and replaces a Subtopic a note carried', async () => {
    await put('Articles/A.md', note({ title: 'Alpha', tags: ['topic/agents'] }));
    await put('Articles/B.md', note({ title: 'Beta', tags: ['topic/agents/loops'] }));
    await put('Articles/C.md', note({ title: 'Gamma', tags: ['topic/agents'] }));

    const result = await applyRefilingPlan(vault, 'topic/agents', {
      notes: [
        { file: 'Articles/A.md', topics: ['topic/agents/loops'] },
        { file: 'Articles/B.md', topics: ['topic/subagents'] },
        // A note may stay in the split Topic itself.
        { file: 'Articles/C.md', topics: ['topic/agents'] },
      ],
    });

    expect(result.refiled.map((r) => r.file)).toEqual(['Articles/A.md', 'Articles/B.md']);
    expect(result.unchanged).toEqual([{ file: 'Articles/C.md', topics: ['topic/agents'] }]);
    expect(result.newTopics).toEqual(['topic/subagents']);
    expect(await topicsOf('Articles/A.md')).toEqual(['topic/agents/loops']);
    expect(await topicsOf('Articles/B.md')).toEqual(['topic/subagents']);
    expect(await topicsOf('Articles/C.md')).toEqual(['topic/agents']);
  });

  it('never leaves a note with a Topic and its own Subtopic: the parent tag goes', async () => {
    await put('Articles/A.md', note({ title: 'Alpha', tags: ['topic/mcp', 'topic/agents'] }));
    await put('Articles/B.md', note({ title: 'Beta', tags: ['topic/agents', 'topic/mcp/apps'] }));

    await applyRefilingPlan(vault, 'topic/agents', {
      notes: [
        { file: 'Articles/A.md', topics: ['topic/mcp/servers'] },
        { file: 'Articles/B.md', topics: ['topic/mcp', 'topic/evals'] },
      ],
    });

    expect(await topicsOf('Articles/A.md')).toEqual(['topic/mcp/servers']);
    expect(await topicsOf('Articles/B.md')).toEqual(['topic/evals', 'topic/mcp/apps']);
  });

  it('reports a note of the Topic that is absent from the plan, and it keeps the old Topic', async () => {
    await put('Articles/A.md', note({ title: 'Alpha', tags: ['topic/agents'] }));
    await put('Articles/B.md', note({ title: 'Beta', tags: ['topic/agents', 'topic/evals'] }));
    await put('Articles/C.md', note({ title: 'Gamma', tags: ['topic/agents/loops'] }));

    const result = await applyRefilingPlan(vault, 'topic/agents', {
      notes: [{ file: 'Articles/A.md', topics: ['topic/subagents'] }],
    });

    expect(result.kept).toEqual([
      { file: 'Articles/B.md', title: 'Beta', topics: ['topic/agents'] },
      { file: 'Articles/C.md', title: 'Gamma', topics: ['topic/agents/loops'] },
    ]);
    expect(await topicsOf('Articles/B.md')).toEqual(['topic/agents', 'topic/evals']);
    expect(await topicsOf('Articles/C.md')).toEqual(['topic/agents/loops']);
  });

  it('refuses malformed Topics as Filing does, and changes nothing', async () => {
    await put('Articles/A.md', note({ title: 'Alpha', tags: ['topic/agents'] }));
    await put('Articles/B.md', note({ title: 'Beta', tags: ['topic/agents'] }));
    const before = await snapshot();
    const good = { file: 'Articles/B.md', topics: ['topic/subagents'] };

    const cases = [
      [['topic/Agent Loops'], { file: 'Articles/A.md', topic: 'topic/Agent Loops', problem: 'not-kebab-case' }],
      [['agent-loops'], { file: 'Articles/A.md', topic: 'agent-loops', problem: 'wrong-prefix' }],
      [['topic/a/b/c'], { file: 'Articles/A.md', topic: 'topic/a/b/c', problem: 'too-deep' }],
      [['topic/mcp', 'topic/mcp/apps'], { file: 'Articles/A.md', topic: 'topic/mcp', problem: 'parent-of-subtopic' }],
      [[], { file: 'Articles/A.md', problem: 'no-topics' }],
    ];
    for (const [topics, problem] of cases) {
      const result = await applyRefilingPlan(vault, 'topic/agents', { notes: [good, { file: 'Articles/A.md', topics }] });
      expect(result).toMatchObject({ ok: false, error: 'plan-refused', problems: [problem] });
    }
    expect(await snapshot()).toEqual(before);
  });

  it('refuses a plan for a note that is missing or does not carry the Topic, and changes nothing', async () => {
    await put('Articles/A.md', note({ title: 'Alpha', tags: ['topic/agents'] }));
    await put('Articles/D.md', note({ title: 'Delta', tags: ['topic/evals'] }));
    const before = await snapshot();
    const plan = (notes) => applyRefilingPlan(vault, 'topic/agents', {
      notes: [{ file: 'Articles/A.md', topics: ['topic/subagents'] }, ...notes],
    });

    expect(await plan([{ file: 'Articles/Nope.md', topics: ['topic/subagents'] }]))
      .toMatchObject({ ok: false, error: 'plan-refused', problems: [{ file: 'Articles/Nope.md', problem: 'not-found' }] });
    expect(await plan([{ file: '../outside.md', topics: ['topic/subagents'] }]))
      .toMatchObject({ ok: false, problems: [{ file: '../outside.md', problem: 'not-found' }] });
    expect(await plan([{ file: 'Articles/D.md', topics: ['topic/subagents'] }]))
      .toMatchObject({ ok: false, problems: [{ file: 'Articles/D.md', problem: 'not-in-topic' }] });
    expect(await plan([{ file: 'Articles/A.md', topics: ['topic/evals'] }]))
      .toMatchObject({ ok: false, problems: [{ file: 'Articles/A.md', problem: 'listed-twice' }] });
    expect(await plan([{ topics: ['topic/evals'] }]))
      .toMatchObject({ ok: false, problems: [{ problem: 'not-a-note-name' }] });
    expect(await applyRefilingPlan(vault, 'topic/agents', {}))
      .toMatchObject({ ok: false, error: 'plan-refused', problems: [{ problem: 'not-a-plan' }] });
    expect(await applyRefilingPlan(vault, 'agents', { notes: [] }))
      .toMatchObject({ ok: false, error: 'plan-refused', problems: [{ topic: 'agents', problem: 'wrong-prefix' }] });
    expect(await snapshot()).toEqual(before);
  });

  it('leaves all other frontmatter and the body byte-for-byte unchanged', async () => {
    const text = [
      '---',
      'title:   "Hand: edited"   # keep me',
      'author: [Ann, "Bob, Jr."]',
      'tags:',
      '    - clippings',
      "    - 'topic/agents'",
      '    - topic/evals',
      'custom:',
      '  nested: {a: 1}',
      '---',
      '',
      '# Heading with #topic/agents in the text',
      '',
      'tags:',
      '  - topic/agents',
      '',
    ].join('\r\n');
    await put('Articles/A.md', text);

    await applyRefilingPlan(vault, 'topic/agents', {
      notes: [{ file: 'Articles/A.md', topics: ['topic/agent-loops', 'topic/subagents'] }],
    });

    // The new tags are written in the style of the list's first item (bare here).
    expect(await read('Articles/A.md')).toBe(
      text.replace("    - 'topic/agents'", '    - topic/agent-loops\r\n    - topic/subagents'),
    );
  });

  it('changes nothing when the plan is repeated', async () => {
    await put('Articles/A.md', note({ title: 'Alpha', tags: ['topic/agents'] }));
    await put('Articles/B.md', note({ title: 'Beta', tags: ['topic/agents', 'topic/evals'] }));
    await put('Articles/C.md', note({ title: 'Gamma', tags: ['topic/agents'] }));
    const plan = {
      notes: [
        { file: 'Articles/A.md', topics: ['topic/agent-loops', 'topic/subagents'] },
        { file: 'Articles/B.md', topics: ['topic/agents/loops'] },
      ],
    };
    await applyRefilingPlan(vault, 'topic/agents', plan);
    const after = await snapshot();

    const again = await applyRefilingPlan(vault, 'topic/agents', plan);

    expect(again).toMatchObject({
      ok: true,
      refiled: [],
      unchanged: [
        { file: 'Articles/A.md', topics: ['topic/agent-loops', 'topic/subagents'] },
        { file: 'Articles/B.md', topics: ['topic/agents/loops'] },
      ],
      kept: [{ file: 'Articles/C.md', title: 'Gamma', topics: ['topic/agents'] }],
      newTopics: [],
    });
    expect(await snapshot()).toEqual(after);
  });

  it('leaves a note whose tags it cannot edit safely untouched and reports it', async () => {
    const odd = '---\ntitle: Odd\ntags:\n  - topic/agents\n    - nested\n---\nBody\n';
    await put('Articles/Odd.md', odd);
    await put('Articles/A.md', note({ title: 'Alpha', tags: ['topic/agents'] }));

    const result = await applyRefilingPlan(vault, 'topic/agents', {
      notes: [
        { file: 'Articles/Odd.md', topics: ['topic/subagents'] },
        { file: 'Articles/A.md', topics: ['topic/subagents'] },
      ],
    });

    expect(result.ok).toBe(true);
    expect(result.notEdited).toEqual([{ file: 'Articles/Odd.md', problem: 'tags-not-editable' }]);
    expect(result.refiled.map((r) => r.file)).toEqual(['Articles/A.md']);
    expect(result.kept).toEqual([]);
    expect(await read('Articles/Odd.md')).toBe(odd);
  });

  it('finds a note whose path the plan writes in another case or with backslashes', async () => {
    await put('Articles/A.md', note({ title: 'Alpha', tags: ['topic/agents'] }));
    await put('Articles/B.md', note({ title: 'Beta', tags: ['topic/agents'] }));
    const before = await snapshot();

    const twice = await applyRefilingPlan(vault, 'topic/agents', {
      notes: [
        { file: 'Articles/A.md', topics: ['topic/subagents'] },
        { file: 'articles/a.md', topics: ['topic/evals'] },
      ],
    });
    expect(twice.problems).toEqual([{ file: 'articles/a.md', problem: 'listed-twice' }]);
    expect(await snapshot()).toEqual(before);

    const result = await applyRefilingPlan(vault, 'topic/agents', {
      notes: [{ file: 'articles\\b.md', topics: ['topic/subagents'] }],
    });
    expect(result.refiled.map((r) => r.file)).toEqual(['Articles/B.md']);
    expect(result.kept.map((k) => k.file)).toEqual(['Articles/A.md']);
    expect(await topicsOf('Articles/B.md')).toEqual(['topic/subagents']);
  });

  it('dry-run reports the same result and changes nothing', async () => {
    await put('Articles/A.md', note({ title: 'Alpha', tags: ['topic/agents'] }));
    await put('Articles/B.md', note({ title: 'Beta', tags: ['topic/agents'] }));
    const before = await snapshot();
    const plan = { notes: [{ file: 'Articles/A.md', topics: ['topic/subagents'] }] };

    const dry = await applyRefilingPlan(vault, 'topic/agents', plan, { dryRun: true });

    expect(await snapshot()).toEqual(before);
    const real = await applyRefilingPlan(vault, 'topic/agents', plan);
    expect(dry).toEqual({ ...real, dryRun: true });
    expect(real.refiled).toHaveLength(1);
  });
});
