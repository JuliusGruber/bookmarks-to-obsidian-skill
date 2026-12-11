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

async function put(rel, title) {
  const full = join(vault, rel);
  await mkdir(join(full, '..'), { recursive: true });
  await writeFile(full, buildFrontmatter({
    title,
    source: `https://example.com/${title}`,
    created: '2026-06-14',
  }) + '\nSome body text.\n', 'utf8');
}

beforeEach(async () => {
  vault = await mkdtemp(join(tmpdir(), 'b2o-organize-migration-'));
});
afterEach(async () => {
  await rm(vault, { recursive: true, force: true });
});

describe('organize.mjs migration commands', () => {
  it('folders prints the folder report for the folder named by --filed', async () => {
    await put('Read/MCP/A.md', 'Alpha');
    const { code, json } = run(['folders', '--vault', vault, '--filed', 'Read']);
    expect(code).toBe(0);
    expect(json.folders).toEqual([{ folder: 'MCP', notes: 1, otherFiles: 0, sampleTitles: ['Alpha'] }]);
  });

  it('migrate applies a mapping from a file, after a dry-run that changes nothing', async () => {
    await put('Read/MCP/A.md', 'Alpha');
    await put('Read/News/B.md', 'Beta');
    const mappingPath = join(vault, 'mapping.json');
    await writeFile(mappingPath, JSON.stringify({
      folders: [{ folder: 'MCP', topic: 'topic/mcp' }, { folder: 'News', fileIndividually: true }],
    }));
    const args = ['migrate', '--vault', vault, '--filed', 'Read', '--inbox', 'Inbox', '--mapping', mappingPath];

    const dry = run([...args, '--dry-run']);
    expect(dry.code).toBe(0);
    expect(dry.json).toMatchObject({ ok: true, dryRun: true, removedFolders: ['MCP', 'News'] });
    expect(existsSync(join(vault, 'Read/MCP/A.md'))).toBe(true);

    const real = run(args);
    expect(real.code).toBe(0);
    expect(real.json.inherited[0].to).toBe('Read/A.md');
    expect(real.json.toInbox[0].to).toBe('Inbox/B.md');
    expect(await readFile(join(vault, 'Read/A.md'), 'utf8')).toContain('  - "topic/mcp"\n');
    expect(existsSync(join(vault, 'Inbox/B.md'))).toBe(true);
    expect(existsSync(join(vault, 'Read/MCP'))).toBe(false);
  });

  it('migrate reads the mapping from stdin and exits 2 when it is refused', async () => {
    await put('Articles/MCP/A.md', 'Alpha');
    const mapping = JSON.stringify({ folders: [{ folder: 'MCP', topic: 'topic/Bad' }] });

    const { code, json } = run(['migrate', '--vault', vault, '--mapping', '-'], mapping);

    expect(code).toBe(2);
    expect(json).toMatchObject({
      ok: false,
      error: 'mapping-refused',
      problems: [{ folder: 'MCP', topic: 'topic/Bad', problem: 'not-kebab-case' }],
    });
    expect(existsSync(join(vault, 'Articles/MCP/A.md'))).toBe(true);
    expect(run(['migrate', '--vault', vault]).json.error).toBe('missing-mapping');
    expect(run(['migrate', '--vault', vault, '--mapping', '-'], '{not json').json.error).toBe('invalid-mapping');
    expect(run(['migrate', '--vault', vault, '--mapping', join(vault, 'nope.json')]).json.error).toBe('mapping-unreadable');
  });
});
