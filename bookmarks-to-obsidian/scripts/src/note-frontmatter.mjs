// Read an existing note's frontmatter and edit its `tags` list in place.
//
// The edit is textual on purpose: a YAML round trip would reformat the other
// properties, and Filing must leave everything except `tags` byte-for-byte
// unchanged. (frontmatter.mjs builds the frontmatter of a new note; this module
// handles notes that already exist, including ones edited by hand.)

/**
 * Split a note into the pieces around its frontmatter. `fm` is the text between
 * the two `---` lines (each line with its line ending); head + fm + close + body
 * is always the original text.
 */
function splitNote(text) {
  const open = /^---[ \t]*(\r?\n)/.exec(text);
  if (!open) return null;
  const closeRe = /^---[ \t]*(?:\r?\n|$)/gm;
  closeRe.lastIndex = open[0].length;
  const close = closeRe.exec(text);
  if (!close) return null;
  return {
    head: open[0],
    fm: text.slice(open[0].length, close.index),
    close: close[0],
    body: text.slice(close.index + close[0].length),
    eol: open[1],
  };
}

const splitLines = (s) => s.match(/[^\n]*\n|[^\n]+$/g) || [];
const stripEol = (line) => line.replace(/\r?\n$/, '');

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

/**
 * Locate the `tags` property in the frontmatter lines. Returns null when there
 * is none, else { start, end, items:[{ tag, line }], block, indent, quote }:
 * lines[start..end) is the property, `block` says whether it is a block list.
 */
function findTags(lines) {
  const start = lines.findIndex((l) => /^tags[ \t]*:/.test(l));
  if (start === -1) return null;
  const inline = stripEol(lines[start]).replace(/^tags[ \t]*:/, '').replace(/^\s+#.*$/, '').trim();

  if (inline) {
    const flow = /^\[(.*)\]/.exec(inline);
    const tags = flow ? splitFlow(flow[1]) : splitFlow(inline);
    return { start, end: start + 1, items: tags.map((tag) => ({ tag, line: null })), block: false };
  }

  const items = [];
  let end = start + 1;
  let indent = null;
  let quote = null;
  for (; end < lines.length; end += 1) {
    const m = /^([ \t]*)-(?:[ \t]+(.*))?$/.exec(stripEol(lines[end]));
    if (!m) break;
    const raw = (m[2] || '').trim();
    if (!raw) continue;
    if (indent === null) {
      indent = m[1];
      quote = raw[0] === '"' || raw[0] === "'" ? raw[0] : '';
    }
    items.push({ tag: parseScalar(raw), line: lines[end] });
  }
  return { start, end, items, block: true, indent, quote };
}

function formatItem(tag, { indent, quote }, eol) {
  const bare = /^[A-Za-z0-9_][A-Za-z0-9_/-]*$/.test(tag);
  let value;
  if (quote === '' && bare) value = tag;
  else if (quote === "'") value = `'${tag.replace(/'/g, "''")}'`;
  else value = JSON.stringify(tag);
  return `${indent}- ${value}${eol}`;
}

/** The note's frontmatter tags, in order. A note without any has []. */
export function readTags(text) {
  const parts = splitNote(text);
  if (!parts) return [];
  const found = findTags(splitLines(parts.fm));
  return found ? found.items.map((i) => i.tag) : [];
}

/** One single-line frontmatter property as a string, or null when absent. */
export function readProperty(text, key) {
  const parts = splitNote(text);
  if (!parts) return null;
  for (const line of splitLines(parts.fm)) {
    const l = stripEol(line);
    if (l.startsWith(`${key}:`)) return parseScalar(l.slice(key.length + 1));
  }
  return null;
}

/** The note's text after the frontmatter (the whole text when it has none). */
export function noteBody(text) {
  const parts = splitNote(text);
  return parts ? parts.body : text;
}

/**
 * Rewrite the note's tags to `fn(currentTags)` and return the new text. Only
 * the `tags` property changes; the line of every tag that stays is kept as it
 * was written. When `fn` returns the same list, the text is returned unchanged.
 */
export function editTags(text, fn) {
  const parts = splitNote(text);
  const lines = parts ? splitLines(parts.fm) : [];
  const found = parts ? findTags(lines) : null;
  const current = found ? found.items.map((i) => i.tag) : [];
  const next = [...new Set(fn([...current]))];
  if (next.length === current.length && next.every((t, i) => t === current[i])) return text;

  const eol = parts ? parts.eol : '\n';
  const style = {
    indent: (found && found.indent) ?? '  ',
    quote: (found && found.quote) ?? '"',
  };
  const kept = new Map();
  if (found && found.block) {
    for (const item of found.items) if (!kept.has(item.tag)) kept.set(item.tag, item.line);
  }
  const keyLine = found && found.block ? lines[found.start] : `tags:${eol}`;
  const block = [keyLine, ...next.map((t) => kept.get(t) ?? formatItem(t, style, eol))];

  if (!parts) return `---${eol}${block.join('')}---${eol}${text}`;
  const out = found
    ? [...lines.slice(0, found.start), ...block, ...lines.slice(found.end)]
    : [...lines, ...block];
  return parts.head + out.join('') + parts.close + parts.body;
}

/** Add the tags the note does not carry yet, after the ones it has. */
export function addTags(text, tags) {
  return editTags(text, (current) => [...current, ...tags]);
}
