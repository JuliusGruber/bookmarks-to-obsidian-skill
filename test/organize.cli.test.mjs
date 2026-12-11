import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFrontmatter } from '../bookmarks-to-obsidian/scripts/src/frontmatter.mjs';

const CLI = fileURLToPath(new URL('../bookmarks-to-obsidian/scripts/organize.mjs', import.meta.url));

let vault;

function run(args, input) {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', input });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* not JSON */ }
  return { code: r.status, json, stdout: r.stdout, stderr: r.stderr };
}

async function put(rel, title, tags = []) {
  const full = join(vault, rel);
  await mkdir(join(full, '..'), { recursive: true });
  await writeFile(full, buildFrontmatter({
    title,
    source: `https://example.com/${title}`,
    created: '2026-06-14',
    tags: ['clippings', 'bookmark-import', ...tags],
  }) + '\nSome body text.\n', 'utf8');
}

beforeEach(async () => {
  vault = await mkdtemp(join(tmpdir(), 'b2o-organize-'));
});
afterEach(async () => {
  await rm(vault, { recursive: true, force: true });
});

describe('organize.mjs', () => {
  it('taxonomy prints the Taxonomy report as JSON', async () => {
    await put('Articles/A.md', 'Alpha', ['topic/mcp/apps']);
    const { code, json } = run(['taxonomy', '--vault', vault]);
    expect(code).toBe(0);
    expect(json.topics.map((t) => t.topic)).toEqual(['topic/mcp', 'topic/mcp/apps']);
  });

  it('digest prints the Inbox digest for the given Inbox', async () => {
    await put('Inbox/A.md', 'Alpha');
    const { code, json } = run(['digest', '--vault', vault, '--inbox', 'Inbox', '--min-words', '2']);
    expect(code).toBe(0);
    expect(json.notes).toHaveLength(1);
    expect(json.notes[0]).toMatchObject({ file: 'A.md', title: 'Alpha', tooShort: false });
  });

  it('file applies a plan from a file, into the folder named by --filed', async () => {
    await put('Clippings/A.md', 'Alpha');
    const planPath = join(vault, 'plan.json');
    await writeFile(planPath, JSON.stringify({ notes: [{ file: 'A.md', topics: ['topic/mcp'] }] }));

    const dry = run(['file', '--vault', vault, '--filed', 'Read', '--plan', planPath, '--dry-run']);
    expect(dry.code).toBe(0);
    expect(dry.json).toMatchObject({ ok: true, dryRun: true });
    expect(existsSync(join(vault, 'Clippings/A.md'))).toBe(true);

    const real = run(['file', '--vault', vault, '--filed', 'Read', '--plan', planPath]);
    expect(real.code).toBe(0);
    expect(real.json.filed[0].to).toBe('Read/A.md');
    expect(await readFile(join(vault, 'Read/A.md'), 'utf8')).toContain('  - "topic/mcp"\n');
  });

  it('file reads the plan from stdin and exits 2 when the plan is refused', async () => {
    await put('Clippings/A.md', 'Alpha');
    const plan = JSON.stringify({ notes: [{ file: 'A.md', topics: ['topic/Bad'] }] });

    const { code, json } = run(['file', '--vault', vault, '--plan', '-'], plan);

    expect(code).toBe(2);
    expect(json).toMatchObject({
      ok: false,
      error: 'plan-refused',
      problems: [{ file: 'A.md', topic: 'topic/Bad', problem: 'not-kebab-case' }],
    });
    expect(existsSync(join(vault, 'Clippings/A.md'))).toBe(true);
  });

  it('digest --topic digests the notes of one Topic, and file --topic re-files them where they are', async () => {
    await put('Articles/A.md', 'Alpha', ['topic/agents']);
    await put('Articles/B.md', 'Beta', ['topic/agents/loops']);
    await put('Clippings/C.md', 'Gamma');

    const digest = run(['digest', '--vault', vault, '--topic', 'topic/agents']);
    expect(digest.code).toBe(0);
    expect(digest.json.topic).toBe('topic/agents');
    expect(digest.json.notes.map((n) => n.file)).toEqual(['Articles/A.md', 'Articles/B.md']);

    const plan = JSON.stringify({ notes: [{ file: 'Articles/A.md', topics: ['topic/subagents'] }] });
    const args = ['file', '--vault', vault, '--topic', 'topic/agents', '--plan', '-'];

    const dry = run([...args, '--dry-run'], plan);
    expect(dry.code).toBe(0);
    expect(dry.json).toMatchObject({ ok: true, dryRun: true, refiled: [{ file: 'Articles/A.md' }] });
    expect(await readFile(join(vault, 'Articles/A.md'), 'utf8')).toContain('topic/agents');

    const real = run(args, plan);
    expect(real.code).toBe(0);
    expect(real.json.kept).toMatchObject([{ file: 'Articles/B.md' }]);
    const text = await readFile(join(vault, 'Articles/A.md'), 'utf8');
    expect(text).toContain('  - "topic/subagents"\n');
    expect(text).not.toContain('topic/agents');

    const refused = run(args, JSON.stringify({ notes: [{ file: 'Articles/B.md', topics: ['topic/Bad'] }] }));
    expect(refused.code).toBe(2);
    expect(refused.json).toMatchObject({ ok: false, error: 'plan-refused' });
    expect(run(['digest', '--vault', vault, '--topic', 'agents']).code).toBe(2);
  });

  it('rewrite previews with --dry-run, then replaces the Topic on every note', async () => {
    await put('Articles/A.md', 'Alpha', ['topic/looping']);
    const args = ['rewrite', '--vault', vault, '--from', 'topic/looping', '--to', 'topic/agent-loops'];

    const dry = run([...args, '--dry-run']);
    expect(dry.code).toBe(0);
    expect(dry.json).toMatchObject({ ok: true, dryRun: true, changed: [{ file: 'Articles/A.md' }] });
    expect(await readFile(join(vault, 'Articles/A.md'), 'utf8')).toContain('topic/looping');

    const real = run(args);
    expect(real.code).toBe(0);
    expect(real.json.changed).toHaveLength(1);
    const text = await readFile(join(vault, 'Articles/A.md'), 'utf8');
    expect(text).toContain('  - "topic/agent-loops"\n');
    expect(text).not.toContain('topic/looping');
  });

  it('rewrite exits 2 when the rewrite is refused or a Topic is missing', async () => {
    await put('Articles/A.md', 'Alpha', ['topic/looping']);

    const refused = run(['rewrite', '--vault', vault, '--from', 'topic/looping', '--to', 'topic/Agent Loops']);
    expect(refused.code).toBe(2);
    expect(refused.json).toMatchObject({ ok: false, error: 'rewrite-refused' });

    const missing = run(['rewrite', '--vault', vault, '--from', 'topic/looping']);
    expect(missing.code).toBe(2);
    expect(missing.json.error).toBe('missing-topics');
    expect(await readFile(join(vault, 'Articles/A.md'), 'utf8')).toContain('topic/looping');
  });

  it('decline stores a declined suggestion in the given Inbox and declined reads it back', async () => {
    await put('Articles/A.md', 'Alpha', ['topic/looping']);
    expect(run(['declined', '--vault', vault, '--inbox', 'Inbox']).json.declined).toEqual([]);

    const declineArgs = ['decline', '--vault', vault, '--inbox', 'Inbox', '--kind', 'merge',
      '--topics', 'topic/looping, topic/agent-loops'];
    const dry = run([...declineArgs, '--dry-run']);
    expect(dry.code).toBe(0);
    expect(dry.json).toMatchObject({ ok: true, dryRun: true, entry: { kind: 'merge' } });
    expect(existsSync(join(vault, 'Inbox/.declined-suggestions.json'))).toBe(false);

    const stored = run(declineArgs);
    expect(stored.code).toBe(0);
    expect(existsSync(join(vault, 'Inbox/.declined-suggestions.json'))).toBe(true);

    const { code, json } = run(['declined', '--vault', vault, '--inbox', 'Inbox']);
    expect(code).toBe(0);
    expect(json.declined).toMatchObject([{
      kind: 'merge',
      topics: [
        { topic: 'topic/looping', count: 1, countNow: 1 },
        { topic: 'topic/agent-loops', count: 0, countNow: 0 },
      ],
    }]);

    const bad = run(['decline', '--vault', vault, '--kind', 'shuffle', '--topics', 'topic/looping']);
    expect(bad.code).toBe(2);
    expect(bad.json.error).toBe('suggestion-refused');
  });

  it('base creates the Base once, for the folders named by --inbox and --filed', async () => {
    const args = ['base', '--vault', vault, '--inbox', 'Inbox', '--filed', 'Read'];

    const dry = run([...args, '--dry-run']);
    expect(dry.code).toBe(0);
    expect(dry.json).toEqual({ ok: true, dryRun: true, base: 'Read.base', created: true });
    expect(existsSync(join(vault, 'Read.base'))).toBe(false);

    const real = run(args);
    expect(real.code).toBe(0);
    expect(real.json).toEqual({ ok: true, dryRun: false, base: 'Read.base', created: true });
    const text = await readFile(join(vault, 'Read.base'), 'utf8');
    expect(text).toContain('file.inFolder("Read")');
    expect(text).toContain('file.inFolder("Inbox")');

    await writeFile(join(vault, 'Read.base'), 'edited by hand', 'utf8');
    const again = run(args);
    expect(again.code).toBe(0);
    expect(again.json.created).toBe(false);
    expect(await readFile(join(vault, 'Read.base'), 'utf8')).toBe('edited by hand');
  });

  it('reports a missing vault, an unknown command and an unreadable plan as JSON errors', async () => {
    expect(run(['taxonomy']).json.error).toBe('missing-vault');
    expect(run(['taxonomy', '--vault', join(vault, 'nope')]).json.error).toBe('vault-not-found');
    expect(run(['frobnicate', '--vault', vault]).json.error).toBe('unknown-command');
    expect(run(['file', '--vault', vault]).json.error).toBe('missing-plan');
    const bad = run(['file', '--vault', vault, '--plan', '-'], '{not json');
    expect(bad.code).toBe(2);
    expect(bad.json.error).toBe('invalid-plan');
  });
});
