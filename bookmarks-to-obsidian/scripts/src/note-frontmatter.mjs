// Read an existing note's frontmatter and edit its `tags` list in place.
//
// The edit is textual on purpose: a YAML round trip would reformat the other
// properties, and Filing must leave everything except `tags` byte-for-byte
// unchanged. (frontmatter.mjs builds the frontmatter of a new note; this module
// handles notes that already exist, including ones edited by hand.)
//
// This is not a YAML parser. It edits the shapes of `tags` it understands (a
// block list, a flow list, a single value) and refuses the rest: tagsProblem
// names such a note, and editTags throws rather than write a guess.

const BOM = '﻿';
/** The problem tagsProblem reports for a note whose tags cannot be edited safely. */
export const TAGS_NOT_EDITABLE = 'tags-not-editable';

/**
 * Split a note into the pieces around its frontmatter. `fm` is the text between
 * the two `---` lines (each line with its line ending); head + fm + close + body
 * is always the original text. A BOM belongs to `head`. Returns null for a note
 * without frontmatter and { unclosed: true } when the frontmatter never ends.
 */
function splitNote(text) {
  const bom = text.startsWith(BOM) ? BOM : '';
  const open = /^---[ \t]*(\r?\n)/.exec(text.slice(bom.length));
  if (!open) return null;
  const head = bom + open[0];
  const closeRe = /^---[ \t]*(?:\r?\n|$)/gm;
  closeRe.lastIndex = head.length;
  const close = closeRe.exec(text);
  if (!close) return { unclosed: true };
  return {
    head,
    fm: text.slice(head.length, close.index),
    close: close[0],
    body: text.slice(close.index + close[0].length),
    eol: open[1],
  };
}

const splitLines = (s) => s.match(/[^\n]*\n|[^\n]+$/g) || [];
const stripEol = (line) => line.replace(/\r?\n$/, '');
const isTrivia = (line) => /^[ \t]*(?:#.*)?$/.test(stripEol(line));

/**
 * Walk a line outside its quoted strings: `visit(char, index)` is called for
 * every other character and stops the walk by returning true. Returns the index
 * it stopped at, or -1.
 */
function scanUnquoted(s, visit) {
  let quote = null;
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (quote) {
      if (c === '\\' && quote === '"') i += 1;
      else if (c === quote) quote = null;
    } else if ((c === '"' || c === "'") && /^[\s,[]?$/.test(s[i - 1] ?? '')) quote = c;
    else if (visit(c, i)) return i;
  }
  return -1;
}

/** Split one line's value from the YAML comment behind it. */
function splitComment(s) {
  const at = scanUnquoted(s, (c, i) => c === '#' && (i === 0 || /\s/.test(s[i - 1])));
  return at === -1 ? { value: s.trim(), comment: '' } : { value: s.slice(0, at).trim(), comment: s.slice(at).trim() };
}

/** Parse one YAML scalar as far as notes need it: quoted or bare, one line. */
function parseScalar(raw) {
  const s = raw.trim();
  if (s.startsWith('"')) {
    const end = /^"(?:[^"\\]|\\.)*"/.exec(s);
    if (end) {
      try { return JSON.parse(end[0]); } catch { return end[0].slice(1, -1); }
    }
  }
  if (s.startsWith("'")) {
    const end = /^'(?:[^']|'')*'/.exec(s);
    if (end) return end[0].slice(1, -1).replace(/''/g, "'");
  }
  return s.replace(/\s+#.*$/, '').trim();
}

/** Split the inside of a flow list (`a, "b, c"`) on the commas outside quotes. */
function splitFlow(inner) {
  const parts = inner.match(/"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^,]+/g) || [];
  return parts.map((p) => parseScalar(p)).filter(Boolean);
}

/** A flow list (`[a, b]`, possibly over several lines) starting on lines[start]. */
function readFlowList(lines, start, first) {
  const closeOf = (s) => scanUnquoted(s, (c) => c === ']');
  let text = first.value;
  let end = start + 1;
  let comment = first.comment; // the comment behind the last line read
  let commentInside = false;
  // A line that starts at the margin is the next property: the list never closed.
  while (closeOf(text) === -1 && end < lines.length && !/^\S/.test(lines[end])) {
    if (comment) commentInside = true;
    const next = splitComment(stripEol(lines[end]));
    text += ` ${next.value}`;
    comment = next.comment;
    end += 1;
  }
  const close = closeOf(text);
  const inner = close === -1 ? text.slice(1) : text.slice(1, close);
  const spansLines = end > start + 1;
  const problem = close === -1
    || text.slice(close + 1).trim() !== ''
    || scanUnquoted(inner, (c) => '[]{}'.includes(c)) !== -1
    || (spansLines && (commentInside || comment !== ''));
  return { end, tags: splitFlow(inner), comment, problem };
}

/**
 * A block list (`- a` lines) below lines[start]. A comment, a blank line or an
 * empty item inside it is kept as the `lead` of the item after it, or in `tail`
 * when no item follows.
 */
function readBlockList(lines, start) {
  const items = [];
  let lead = [];
  let tail = [];
  let end = start + 1;
  let indent = null;
  let quote = null;
  let problem = false;
  for (let i = start + 1; i < lines.length; i += 1) {
    const m = /^([ \t]*)-(?:[ \t]+(.*))?$/.exec(stripEol(lines[i]));
    if (!m && !isTrivia(lines[i])) break;
    const raw = m ? splitComment(m[2] || '').value : '';
    if (m && indent !== null && m[1] !== indent) problem = true; // a nested list
    if (!raw) {
      lead.push(lines[i]);
      if (m) { // an empty item still belongs to the list
        tail = [...lead];
        end = i + 1;
      }
      continue;
    }
    if (indent === null) {
      indent = m[1];
      quote = raw[0] === '"' || raw[0] === "'" ? raw[0] : '';
    }
    // Not a plain tag: a nested collection, a block scalar, an alias, a mapping.
    const quoted = raw[0] === '"' || raw[0] === "'";
    if (/^[[{|>&*!]/.test(raw) || (!quoted && /:(?:\s|$)/.test(raw))) problem = true;
    items.push({ tag: parseScalar(raw), line: lines[i], lead });
    lead = [];
    tail = [];
    end = i + 1;
  }
  return { end, items, tail, indent, quote, problem };
}

/**
 * Locate the `tags` property in the frontmatter lines. Returns { tags } alone
 * when there is none, else { start, end, tags, block, problem, ... }:
 * lines[start..end) is the property, `block` says whether it is a block list
 * (then with `items`, `tail`, `indent`, `quote`), and `problem` is true for a
 * shape that cannot be edited without losing something.
 */
function findTags(lines) {
  const start = lines.findIndex((l) => /^tags[ \t]*:/.test(l));
  // A `tags` key written another way ("tags", Tags) is one this module cannot
  // read, and adding a second `tags` next to it would be a guess.
  if (start === -1) return { tags: [], problem: lines.some((l) => /^["']?tags["']?[ \t]*:/i.test(l)) };
  const first = splitComment(stripEol(lines[start]).replace(/^tags[ \t]*:/, ''));

  let found;
  if (!first.value) {
    const list = readBlockList(lines, start);
    found = { ...list, tags: list.items.map((i) => i.tag), block: true };
  } else if (first.value.startsWith('[')) {
    found = { ...readFlowList(lines, start, first), block: false };
  } else {
    found = {
      end: start + 1,
      tags: splitFlow(first.value),
      comment: first.comment,
      block: false,
      problem: /^[{|>&*!]/.test(first.value),
    };
  }
  // An indented line right after the property is a continuation of it that
  // none of the shapes above account for.
  const after = lines.slice(found.end).find((l) => !isTrivia(l));
  if (after && /^[ \t]/.test(after)) found.problem = true;
  return { start, ...found };
}

/** The note's frontmatter lines and its `tags` property, read once. */
function readNote(text) {
  const parts = splitNote(text);
  if (!parts) return { parts: null, lines: [], found: { tags: [], problem: false } };
  if (parts.unclosed) return { parts: null, lines: [], found: { tags: [], problem: true } };
  const lines = splitLines(parts.fm);
  return { parts, lines, found: findTags(lines) };
}

function formatItem(tag, { indent, quote }, eol) {
  const bare = /^[A-Za-z0-9_][A-Za-z0-9_/-]*$/.test(tag);
  let value;
  if (quote === '' && bare) value = tag;
  else if (quote === "'") value = `'${tag.replace(/'/g, "''")}'`;
  else value = JSON.stringify(tag);
  return `${indent}- ${value}${eol}`;
}

/**
 * The note's frontmatter tags, in order. A note without any has []. For a note
 * with a tagsProblem this is the best reading there is.
 */
export function readTags(text) {
  return readNote(text).found.tags;
}

/**
 * Why the note's tags cannot be edited: TAGS_NOT_EDITABLE when the `tags`
 * property (or the frontmatter around it) has a shape this module would damage,
 * such as a nested list or a value that runs over several lines. null when
 * editTags is safe.
 */
export function tagsProblem(text) {
  return readNote(text).found.problem ? TAGS_NOT_EDITABLE : null;
}

/** One single-line frontmatter property as a string, or null when absent. */
export function readProperty(text, key) {
  for (const line of readNote(text).lines) {
    const l = stripEol(line);
    if (l.startsWith(`${key}:`)) return parseScalar(l.slice(key.length + 1));
  }
  return null;
}

/** The note's text after the frontmatter (the whole text when it has none). */
export function noteBody(text) {
  const { parts } = readNote(text);
  if (parts) return parts.body;
  return text.startsWith(BOM) ? text.slice(BOM.length) : text;
}

/**
 * Rewrite the note's tags to `fn(currentTags)` and return the new text. Only
 * the `tags` property changes; the line of every tag that stays is kept as it
 * was written, and so are the comments and blank lines inside the list. A flow
 * list or single value becomes a block list. When `fn` returns the same list,
 * the text is returned unchanged.
 *
 * Throws when the tags would change on a note with a tagsProblem: check that
 * first and leave such a note alone.
 */
export function editTags(text, fn) {
  const { parts, lines, found } = readNote(text);
  const current = found.tags;
  const next = [...new Set(fn([...current]))];
  if (next.length === current.length && next.every((t, i) => t === current[i])) return text;
  if (found.problem) throw new Error(`Cannot edit the tags of this note (${TAGS_NOT_EDITABLE}).`);

  const eol = parts ? parts.eol : '\n';
  const style = { indent: found.indent ?? '  ', quote: found.quote ?? '"' };

  // A tag that stays keeps its line and the lines before it (`lead`). A new tag
  // takes the place, and the lead, of the tag that went there; any other lead
  // of a tag that went stays where it was in the list.
  const items = found.items ?? [];
  const keep = new Map(); // tag -> index of the item that stays for it
  items.forEach((item, i) => {
    if (next.includes(item.tag) && !keep.has(item.tag)) keep.set(item.tag, i);
  });
  const stays = new Set(keep.values());
  const list = [];
  let at = 0; // the first item whose lead is not placed yet
  for (const tag of next) {
    const index = keep.get(tag);
    if (index === undefined) {
      if (at < items.length && !stays.has(at)) list.push(...items[at++].lead);
      list.push(formatItem(tag, style, eol));
      continue;
    }
    for (; at < index; at += 1) if (!stays.has(at)) list.push(...items[at].lead);
    list.push(...items[index].lead, items[index].line);
    if (at === index) at += 1;
  }
  for (; at < items.length; at += 1) if (!stays.has(at)) list.push(...items[at].lead);

  const keyLine = found.block ? lines[found.start] : `tags:${found.comment ? `  ${found.comment}` : ''}${eol}`;
  const block = [keyLine, ...list, ...(found.tail ?? [])];

  if (!parts) {
    const bom = text.startsWith(BOM) ? BOM : '';
    return `${bom}---${eol}${block.join('')}---${eol}${text.slice(bom.length)}`;
  }
  const out = found.start === undefined
    ? [...lines, ...block]
    : [...lines.slice(0, found.start), ...block, ...lines.slice(found.end)];
  return parts.head + out.join('') + parts.close + parts.body;
}

/** Add the tags the note does not carry yet, after the ones it has. */
export function addTags(text, tags) {
  return editTags(text, (current) => [...current, ...tags]);
}
