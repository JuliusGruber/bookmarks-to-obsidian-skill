import { describe, it, expect } from 'vitest';
import {
  readTags,
  readProperty,
  noteBody,
  editTags,
  addTags,
  tagsProblem,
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

describe('a tag edit never corrupts a note', () => {
  it('reads a flow list that spans lines and turns it into a block list', () => {
    const note = '---\ntitle: A\ntags: [clippings,\n  bookmark-import]\nx: 1\n---\nBody\n';
    expect(readTags(note)).toEqual(['clippings', 'bookmark-import']);
    expect(tagsProblem(note)).toBe(null);
    expect(addTags(note, ['topic/mcp'])).toBe(
      '---\ntitle: A\ntags:\n  - "clippings"\n  - "bookmark-import"\n  - "topic/mcp"\nx: 1\n---\nBody\n',
    );
  });

  it('keeps the comment behind a one-line flow list or single value', () => {
    expect(addTags('---\ntags: [a, b]  # mine\nx: 1\n---\nBody\n', ['topic/mcp']))
      .toBe('---\ntags:  # mine\n  - "a"\n  - "b"\n  - "topic/mcp"\nx: 1\n---\nBody\n');
    expect(addTags('---\ntags: solo # mine\n---\nBody\n', ['topic/mcp']))
      .toBe('---\ntags:  # mine\n  - "solo"\n  - "topic/mcp"\n---\nBody\n');
  });

  it('reads and edits a note that starts with a BOM, and keeps the BOM', () => {
    const note = '﻿---\ntitle: A\ntags:\n  - clippings\n---\nBody\n';
    expect(readTags(note)).toEqual(['clippings']);
    expect(readProperty(note, 'title')).toBe('A');
    expect(noteBody(note)).toBe('Body\n');
    expect(addTags(note, ['topic/mcp'])).toBe('﻿---\ntitle: A\ntags:\n  - clippings\n  - topic/mcp\n---\nBody\n');
    expect(addTags('﻿just text\n', ['topic/mcp'])).toBe('﻿---\ntags:\n  - "topic/mcp"\n---\njust text\n');
  });

  it('reads past a comment, a blank line and an empty item in the list and keeps them', () => {
    const note = '---\ntags:\n  - clippings\n  # note to self\n\n  - bookmark-import\n  -\n  - other\nx: 1\n---\nBody\n';
    expect(readTags(note)).toEqual(['clippings', 'bookmark-import', 'other']);
    expect(addTags(note, ['topic/mcp'])).toBe(
      '---\ntags:\n  - clippings\n  # note to self\n\n  - bookmark-import\n  -\n  - other\n  - topic/mcp\nx: 1\n---\nBody\n',
    );
    // A comment stays in the list when the tag before or after it goes.
    expect(editTags(note, (tags) => tags.filter((t) => t !== 'bookmark-import'))).toBe(
      '---\ntags:\n  - clippings\n  # note to self\n\n  -\n  - other\nx: 1\n---\nBody\n',
    );
  });

  it('does not take a comment or blank line after the list for part of it', () => {
    const note = '---\ntags:\n  - a\n\n# about x\nx: 1\n---\nBody\n';
    expect(addTags(note, ['topic/mcp'])).toBe('---\ntags:\n  - a\n  - topic/mcp\n\n# about x\nx: 1\n---\nBody\n');
  });

  it.each([
    ['a flow list with a comment between its lines', '---\ntags: [a, # first\n  b]\n---\nBody\n'],
    ['a flow list that is not closed', '---\ntags: [a,\nx: 1\n---\nBody\n'],
    ['a flow list with text behind it', '---\ntags: [a, b] c\n---\nBody\n'],
    ['a nested flow list', '---\ntags: [a, [b, c]]\n---\nBody\n'],
    ['a block scalar', '---\ntags: |\n  a\n  b\n---\nBody\n'],
    ['a value that continues on the next line', '---\ntags: a\n  b\n---\nBody\n'],
    ['a list item that continues on the next line', '---\ntags:\n  - a\n    b\n  - c\n---\nBody\n'],
    ['a nested list', '---\ntags:\n  - a\n    - b\n---\nBody\n'],
    ['a list item that is a mapping', '---\ntags:\n  - a: b\n---\nBody\n'],
    ['a quoted tags key', '---\n"tags": [a]\n---\nBody\n'],
    ['a tags key in another case', '---\nTags:\n  - a\n---\nBody\n'],
    ['frontmatter that is not closed', '---\ntags:\n  - a\nBody\n'],
  ])('refuses to edit %s', (_n, note) => {
    expect(tagsProblem(note)).toBe('tags-not-editable');
    expect(() => addTags(note, ['topic/mcp'])).toThrow(/tags-not-editable/);
  });

  it('finds no problem in the shapes it edits', () => {
    for (const note of [IMPORTED, 'just text\n', '---\ntitle: x\n---\n', '---\ntags: [a, "b, c"]\n---\n', '---\ntags:\n- a\n---\n']) {
      expect(tagsProblem(note)).toBe(null);
    }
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
