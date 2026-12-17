import { readdir, readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

const rootPackage = JSON.parse(
  await readFile(new URL('../package.json', import.meta.url), 'utf8'),
);
const skillPackage = JSON.parse(
  await readFile(new URL('../bookmarks-to-obsidian/package.json', import.meta.url), 'utf8'),
);

describe('root test harness dependencies', () => {
  it('does not duplicate skill runtime dependencies', () => {
    const rootDependencies = {
      ...rootPackage.dependencies,
      ...rootPackage.devDependencies,
      ...rootPackage.optionalDependencies,
    };
    const duplicated = Object.keys(skillPackage.dependencies ?? {})
      .filter((name) => name in rootDependencies);

    expect(duplicated).toEqual([]);
  });
});

describe('skill runtime imports', () => {
  // A bare package import works here when a node_modules/ happens to be around,
  // but fails in the copied folder, which ships none.
  it('load from the skill folder or Node itself, never by package name', async () => {
    const scripts = new URL('../bookmarks-to-obsidian/scripts/', import.meta.url);
    const bare = [];
    for (const dir of [scripts, new URL('src/', scripts)]) {
      for (const name of (await readdir(dir)).filter((n) => n.endsWith('.mjs'))) {
        const code = await readFile(new URL(name, dir), 'utf8');
        for (const [, spec] of code.matchAll(/(?:^import\s+|^(?:import|export)\s[^;]*?\sfrom\s+|\bimport\()['"]([^'"]+)['"]/gm)) {
          if (!/^(\.|node:)/.test(spec)) bare.push(`${name}: ${spec}`);
        }
      }
    }
    expect(bare).toEqual([]);
  });
});
