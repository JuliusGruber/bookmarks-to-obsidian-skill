import { describe, it, expect } from 'vitest';
import {
  dockerRmArgs,
  classifyTeardown,
} from '../bookmarks-to-obsidian/scripts/src/bootstrap/teardown.mjs';

describe('dockerRmArgs', () => {
  it('force-removes the cbg container by default', () => {
    expect(dockerRmArgs()).toEqual(['rm', '-f', 'cbg']);
  });

  it('honors a custom container name', () => {
    expect(dockerRmArgs('other')).toEqual(['rm', '-f', 'other']);
  });
});

describe('classifyTeardown', () => {
  it('is "down" when every component succeeded', () => {
    expect(classifyTeardown({ container: 'removed', proxy: 'killed', chrome: 'closed' })).toBe('down');
  });

  it('treats absent / docker-unavailable as success, not error', () => {
    expect(classifyTeardown({ container: 'docker-unavailable', proxy: 'absent', chrome: 'absent' })).toBe('down');
  });

  it('is "partial" when the container errored', () => {
    expect(classifyTeardown({ container: 'error', proxy: 'killed', chrome: 'closed' })).toBe('partial');
  });

  it('is "partial" when the proxy errored', () => {
    expect(classifyTeardown({ container: 'removed', proxy: 'error', chrome: 'closed' })).toBe('partial');
  });

  it('is "partial" when chrome errored', () => {
    expect(classifyTeardown({ container: 'removed', proxy: 'killed', chrome: 'error' })).toBe('partial');
  });
});
