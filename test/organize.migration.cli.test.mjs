import { describe, it, expect, beforeEach } from 'vitest';
import { writeFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { useTempVault, note, run } from './helpers.mjs';

const tmp = useTempVault('b2o-organize-migration-');
const { put } = tmp;
let vault;
beforeEach(() => {
  vault = tmp.path;
});

describe('organize.mjs migration commands', () => {
  it('folders prints the folder report for the folder named by --filed', async () => {
    await put('Read/MCP/A.md', note({ title: 'Alpha' }));
    const { code, json } = run(['folders', '--vault', vault, '--filed', 'Read']);
    expect(code).toBe(0);
    expect(json.folders).toEqual([{ folder: 'MCP', notes: 1, otherFiles: 0, sampleTitles: ['Alpha'] }]);
  });

  it('migrate applies a mapping from a file, after a dry-run that changes nothing', async () => {
    await put('Read/MCP/A.md', note({ title: 'Alpha' }));
    await put('Read/News/B.md', note({ title: 'Beta' }));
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
    await put('Articles/MCP/A.md', note({ title: 'Alpha' }));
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
