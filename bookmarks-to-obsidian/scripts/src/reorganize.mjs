// Reorganization suggestions: the operations behind changing the Taxonomy.
//
// A merge, a rename, a nesting and a lift are all one tag rewrite. Claude
// suggests, the maintainer approves or declines; the scripts carry out an
// approved rewrite and remember the declined suggestions. They decide nothing.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, isAbsolute, resolve } from 'node:path';
import { TOPIC_PREFIX, isTopicTag, topicProblem, topicAncestors } from './topics.mjs';
import { readTags, readProperty, editTags } from './note-frontmatter.mjs';
import { listNotes, vaultPath } from './vault.mjs';
import { taxonomyReport, DEFAULT_INBOX } from './filing.mjs';

export const DECLINED_FILE = '.declined-suggestions.json';
export const SUGGESTION_KINDS = ['merge', 'rename', 'nest', 'lift', 'split'];

const abs = (p) => (isAbsolute(p) ? p : resolve(p));
const titleOf = (text, name) => readProperty(text, 'title') || name.replace(/\.md$/i, '');

/**
 * The note's tags after the rewrite. `from` becomes `to` and a Subtopic of
 * `from` moves along. Where the rewrite leaves a note with a Topic and one of
 * its own Subtopics, the parent tag goes: a Subtopic note carries no parent tag.
 */
function rewriteTags(tags, from, to) {
  const produced = new Set();
  const mapped = tags.map((tag) => {
    if (tag !== from && !tag.startsWith(`${from}/`)) return tag;
    const next = to + tag.slice(from.length);
    produced.add(next);
    return next;
  });
  if (!produced.size) return { tags, produced };
  const redundant = (tag) => isTopicTag(tag) && mapped.some((other) => (
    isTopicTag(other)
    && topicAncestors(other).includes(tag)
    && (produced.has(tag) || produced.has(other))
  ));
  return { tags: [...new Set(mapped.filter((tag) => !redundant(tag)))], produced };
}

/**
 * Apply a tag rewrite: replace the Topic `from` by `to` on every note in the
 * vault that carries it, Inbox and filed notes alike. Subtopics of `from` are
 * carried along (topic/mcp -> topic/model-context-protocol also moves
 * topic/mcp/apps), and a note that already has the target keeps it once. Only
 * the `tags` property of a note changes.
 *
 * Everything is checked first. When `to` is malformed, or a carried Subtopic
 * would end up deeper than two levels, the result is { ok: false, error:
 * 'rewrite-refused', problems } and nothing changes. Otherwise { ok: true,
 * from, to, changed: [{ file, title, before, after }] } with the Topics of each
 * affected note before and after. A repeat finds no note left to change.
 * With { dryRun: true } the result is the same and nothing changes.
 */
export async function rewriteTopic(vault, { from, to } = {}, { dryRun = false } = {}) {
  const refuse = (problems) => ({ ok: false, error: 'rewrite-refused', dryRun, from, to, problems });

  const problems = [];
  if (typeof from !== 'string') problems.push({ topic: from, problem: 'not-a-string' });
  else if (!isTopicTag(from) || from.length === TOPIC_PREFIX.length || from.endsWith('/')) {
    problems.push({ topic: from, problem: 'wrong-prefix' });
  }
  const toProblem = topicProblem(to);
  if (toProblem) problems.push({ topic: to, problem: toProblem });
  if (problems.length) return refuse(problems);
  if (from === to) return refuse([{ topic: to, problem: 'same-topic' }]);
  if (to.startsWith(`${from}/`)) return refuse([{ topic: to, problem: 'target-inside-source' }]);

  // 1. Work out every note's new text before touching anything.
  const steps = [];
  for (const n of await listNotes(abs(vault))) {
    const text = await readFile(n.path, 'utf8');
    const current = readTags(text);
    const { tags: next, produced } = rewriteTags(current, from, to);
    if (!produced.size) continue;
    for (const topic of produced) {
      const problem = topicProblem(topic);
      if (problem) problems.push({ file: n.rel, topic, problem });
    }
    steps.push({
      path: n.path,
      text,
      next: editTags(text, () => next),
      change: {
        file: n.rel,
        title: titleOf(text, n.name),
        before: current.filter(isTopicTag),
        after: next.filter(isTopicTag),
      },
    });
  }
  if (problems.length) return refuse(problems);

  // 2. Carry it out.
  if (!dryRun) {
    for (const step of steps) {
      if (step.next !== step.text) await writeFile(step.path, step.next, 'utf8');
    }
  }
  return { ok: true, dryRun, from, to, changed: steps.map((s) => s.change) };
}

const sameSuggestion = (a, b) => a.kind === b.kind
  && a.topics.length === b.topics.length
  && a.topics.every((t, i) => t.topic === b.topics[i].topic);

async function readStore(path) {
  let raw;
  try {
    raw = await readFile(path, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
  const data = JSON.parse(raw);
  return Array.isArray(data.declined) ? data.declined : [];
}

async function topicCounts(vault) {
  const report = await taxonomyReport(vault);
  return new Map(report.topics.map((t) => [t.topic, t.count]));
}

/**
 * The declined Reorganization suggestions: { file, declined: [{ kind, topics:
 * [{ topic, count, countNow }], declinedAt }] }. `count` is the Topic's note
 * count when the suggestion was declined, `countNow` the count today (Subtopic
 * notes included in both). A missing store reads as empty.
 */
export async function readDeclined(vault, { inbox = DEFAULT_INBOX } = {}) {
  const vaultAbs = abs(vault);
  const stored = await readStore(join(vaultAbs, inbox, DECLINED_FILE));
  const counts = stored.length ? await topicCounts(vaultAbs) : new Map();
  return {
    file: vaultPath(inbox, DECLINED_FILE),
    declined: stored.map((d) => ({
      ...d,
      topics: d.topics.map((t) => ({ ...t, countNow: counts.get(t.topic) ?? 0 })),
    })),
  };
}

/**
 * Record a declined suggestion: { kind, topics: [...] } with the Topics it
 * involves, the one to change first. The store is a JSON file in the Inbox,
 * next to the import manifest; the entry gets each Topic's note count as of
 * now. Declining the same suggestion again replaces its entry. An unknown kind
 * or a tag that is not a Topic gives { ok: false, error: 'suggestion-refused',
 * problems } and stores nothing.
 */
export async function declineSuggestion(vault, suggestion, {
  inbox = DEFAULT_INBOX,
  now = new Date().toISOString().slice(0, 10),
} = {}) {
  const { kind, topics } = suggestion || {};
  const problems = [];
  if (!SUGGESTION_KINDS.includes(kind)) problems.push({ kind, problem: 'unknown-kind' });
  if (!Array.isArray(topics) || topics.length === 0) problems.push({ problem: 'no-topics' });
  else {
    for (const topic of topics) {
      if (typeof topic !== 'string') problems.push({ topic, problem: 'not-a-string' });
      else if (!isTopicTag(topic)) problems.push({ topic, problem: 'wrong-prefix' });
    }
  }
  if (problems.length) return { ok: false, error: 'suggestion-refused', problems };

  const vaultAbs = abs(vault);
  const dir = join(vaultAbs, inbox);
  const path = join(dir, DECLINED_FILE);
  const counts = await topicCounts(vaultAbs);
  const entry = {
    kind,
    topics: topics.map((topic) => ({ topic, count: counts.get(topic) ?? 0 })),
    declinedAt: now,
  };
  const declined = [...(await readStore(path)).filter((d) => !sameSuggestion(d, entry)), entry];
  await mkdir(dir, { recursive: true });
  await writeFile(path, `${JSON.stringify({ version: 1, declined }, null, 2)}\n`, 'utf8');
  return { ok: true, file: vaultPath(inbox, DECLINED_FILE), entry };
}