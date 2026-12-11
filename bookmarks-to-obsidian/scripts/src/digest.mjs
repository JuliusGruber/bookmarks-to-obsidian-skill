// Note digest: the few facts Claude needs to decide a note's Topics without
// reading the whole article.
import { readProperty, readTags, noteBody } from './note-frontmatter.mjs';

export const DIGEST_WORDS = 300;
export const DIGEST_MIN_WORDS = 100;
const MAX_HEADINGS = 40;

/** Markdown reduced to its readable words: no embeds, link targets or markup. */
function plainText(markdown) {
  return markdown
    .replace(/!\[\[[^\]]*\]\]/g, ' ')            // ![[embed]]
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')       // ![alt](image)
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1') // [[link|text]]
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')     // [text](url)
    .replace(/<[^>]+>/g, ' ')
    .replace(/^\s{0,3}(?:#{1,6}|>+|[-*+]|\d+\.)\s+/gm, '')
    .replace(/^\s*(?:```|~~~).*$/gm, ' ')
    .replace(/[*_`]+/g, '');
}

function headingsOf(markdown) {
  const out = [];
  let fence = null;
  for (const line of markdown.split(/\r?\n/)) {
    const f = /^\s*(```|~~~)/.exec(line);
    if (f) {
      if (!fence) fence = f[1];
      else if (fence === f[1]) fence = null;
      continue;
    }
    if (fence) continue;
    const h = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (h && h[1]) out.push(plainText(h[1]).trim());
  }
  return out.slice(0, MAX_HEADINGS);
}

/**
 * Digest one note. `file` is its file name, used as the title when the
 * frontmatter has none. `tooShort` marks a body with fewer than `minWords`
 * words: too little to judge what the note is about.
 */
export function digestNote(text, { file, words = DIGEST_WORDS, minWords = DIGEST_MIN_WORDS } = {}) {
  const body = noteBody(text);
  const tokens = plainText(body).split(/\s+/).filter(Boolean);
  return {
    file,
    title: readProperty(text, 'title') || String(file ?? '').replace(/\.md$/i, ''),
    description: readProperty(text, 'description') || '',
    source: readProperty(text, 'source') || '',
    tags: readTags(text),
    headings: headingsOf(body),
    wordCount: tokens.length,
    tooShort: tokens.length < minWords,
    excerpt: tokens.slice(0, words).join(' '),
  };
}
