import { describe, it, expect } from 'vitest';
import {
  readTags,
  readProperty,
  noteBody,
  editTags,
  addTags,
} from '../bookmarks-to-obsidian/scripts/src/note-frontmatter.mjs';
import { buildFrontmatter } from '../bookmarks-to-obsidian/scripts/src/frontmatter.mjs';

const IMPORTED = buildFrontmatter({
  title: 'Evals for "MCP" servers',
  source: 'https://example.com/a',
  authors: ['Ada Lovelace'],
  published: '2026-06-01',
  description: 'Why tags: matter',
  created: '2026-06-14',
}) + '\n# Heading\n\nBody with ![[img.png]] and a line\n---\nafter a rule.\n';

describe('reading a note', () => {
  it('reads the tags the importer wrote', () => {
    expect(readTags(IMPORTED)).toEqual(['clippings', 'bookmark-import']);
  });

  it('reads quoted properties', () => {
    expect(readProperty(IMPORTED, 'title')).toBe('Evals for "MCP" servers');
    expect(readProperty(IMPORTED, 'source')).toBe('https://example.com/a');
    expect(readProperty(IMPORTED, 'description')).toBe('Why tags: matter');
    expect(readProperty(IMPORTED, 'published')).toBe('2026-06-01');
    expect(readProperty(IMPORTED, 'missing')).toBe(null);
  });

  it('returns the body after the frontmatter', () => {
    expect(noteBody(IMPORTED)).toBe('\n# Heading\n\nBody with ![[img.png]] and a line\n---\nafter a rule.\n');
    expect(noteBody('no frontmatter\n')).toBe('no frontmatter\n');
  });

  it('reads a flow list, a single value and an empty tags property', () => {
    expect(readTags('---\ntags: [a, "b c", \'d\']\n---\n')).toEqual(['a', 'b c', 'd']);
    expect(readTags('---\ntags: solo\n---\n')).toEqual(['solo']);
    expect(readTags('---\ntags:\ntitle: x\n---\n')).toEqual([]);
    expect(readTags('---\ntitle: x\n---\n')).toEqual([]);
    expect(readTags('plain text')).toEqual([]);
  });

  it('reads list items written without indentation or quotes', () => {
    expect(readTags('---\ntags:\n- one\n- two\ntitle: x\n---\n')).toEqual(['one', 'two']);
  });
});

describe('addTags', () => {
  it('appends to the existing list and changes nothing else', () => {
    const out = addTags(IMPORTED, ['topic/mcp', 'topic/evals']);
    expect(out).toBe(IMPORTED.replace(
      '  - "bookmark-import"\n',
      '  - "bookmark-import"\n  - "topic/mcp"\n  - "topic/evals"\n',
    ));
  });

  it('returns the identical text when every tag is already there', () => {
    const once = addTags(IMPORTED, ['topic/mcp']);
    expect(addTags(once, ['topic/mcp'])).toBe(once);
    expect(addTags(once, ['topic/mcp', 'topic/mcp'])).toBe(once);
  });

  it('adds only the missing tags', () => {
    const once = addTags(IMPORTED, ['topic/mcp']);
    expect(readTags(addTags(once, ['topic/mcp', 'topic/evals'])))
      .toEqual(['clippings', 'bookmark-import', 'topic/mcp', 'topic/evals']);
  });

  it('keeps the style of a hand-written list (indent, no quotes)', () => {
    const note = '---\ntitle: x\ntags:\n    - one\n    - two # mine\nsource: y\n---\nbody\n';
    expect(addTags(note, ['topic/mcp'])).toBe(
      '---\ntitle: x\ntags:\n    - one\n    - two # mine\n    - topic/mcp\nsource: y\n---\nbody\n',
    );
  });

  it('keeps CRLF line endings', () => {
    const note = '---\r\ntitle: x\r\ntags:\r\n  - "a"\r\n---\r\nbody\r\n';
    expect(addTags(note, ['topic/mcp'])).toBe(
      '---\r\ntitle: x\r\ntags:\r\n  - "a"\r\n  - "topic/mcp"\r\n---\r\nbody\r\n',
    );
  });

  it('turns a flow list or a single value into a block list', () => {
    expect(addTags('---\ntags: [a, b]\ntitle: x\n---\nbody', ['topic/mcp']))
      .toBe('---\ntags:\n  - "a"\n  - "b"\n  - "topic/mcp"\ntitle: x\n---\nbody');
    expect(addTags('---\ntags: solo\n---\nbody', ['topic/mcp']))
      .toBe('---\ntags:\n  - "solo"\n  - "topic/mcp"\n---\nbody');
  });

  it('adds a tags property when the frontmatter has none', () => {
    expect(addTags('---\ntitle: x\n---\nbody\n', ['topic/mcp']))
      .toBe('---\ntitle: x\ntags:\n  - "topic/mcp"\n---\nbody\n');
  });

  it('adds frontmatter to a note that has none, leaving the text intact', () => {
    expect(addTags('just text\n', ['topic/mcp']))
      .toBe('---\ntags:\n  - "topic/mcp"\n---\njust text\n');
  });
});

describe('editTags', () => {
  it('replaces a tag in place and keeps the lines of the others', () => {
    const note = '---\ntags:\n  - "clippings"\n  - topic/old\n  - "z"\n---\nbody\n';
    const out = editTags(note, (tags) => tags.map((t) => (t === 'topic/old' ? 'topic/new' : t)));
    expect(out).toBe('---\ntags:\n  - "clippings"\n  - "topic/new"\n  - "z"\n---\nbody\n');
  });

  it('removes a tag', () => {
    const note = '---\ntags:\n  - "a"\n  - "b"\n---\nbody\n';
    expect(editTags(note, (tags) => tags.filter((t) => t !== 'a')))
      .toBe('---\ntags:\n  - "b"\n---\nbody\n');
  });
});
