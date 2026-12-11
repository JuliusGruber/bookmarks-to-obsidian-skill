// Reorganization suggestions: the operations behind changing the Taxonomy.
//
// A merge, a rename, a nesting and a lift are all one tag rewrite. Claude
// suggests, the maintainer approves or declines; the scripts carry out an
// approved rewrite and remember the declined suggestions. They decide nothing.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, isAbsolute, resolve } from 'node:path';
import { TOPIC_PREFIX, isTopicTag, isUnderTopic, topicProblem, topicAncestors } from './topics.mjs';
import { readTags, readProperty, editTags } from './note-frontmatter.mjs';
import { listNotes, vaultPath } from './vault.mjs';
import { taxonomyReport, planProblems, DEFAULT_INBOX } from './filing.mjs';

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

/**
 * The note's tags after re-filing: the tags under `topic` (the Topic itself or
 * a Subtopic) give way to `topics`, at the place of the first one. A new Topic
 * the note already carries stays where it is, and a parent tag next to its own
 * Subtopic goes, as in a tag rewrite.
 */
function refileTags(tags, topic, topics) {
  const first = tags.findIndex((tag) => isUnderTopic(tag, topic));
  const at = first === -1 ? tags.length : first;
  const stay = (tag) => !isUnderTopic(tag, topic);
  const others = new Set(tags.filter(stay));
  const merged = [
    ...tags.slice(0, at),
    ...topics.filter((t) => !others.has(t)),
    ...tags.slice(at).filter(stay),
  ];
  const redundant = (tag) => isTopicTag(tag) && merged.some((other) => (
    isTopicTag(other)
    && topicAncestors(other).includes(tag)
    && (topics.includes(tag) || topics.includes(other))
  ));
  return [...new Set(merged.filter((tag) => !redundant(tag)))];
}

const isNotePath = (f) => typeof f === 'string' && /\.md$/i.test(f);

/**
 * Apply the re-filing plan of a split: { notes: [{ file, topics: [...] }] },
 * where `file` is a note's vault-relative path as the Topic digest gives it.
 * On each note the Topic `topic` (and any Subtopic of it the note carries) is
 * replaced by the note's new Topics. Its other tags stay and the note does not
 * move; only the `tags` property changes. The new Topics may be Subtopics of
 * `topic`, or `topic` itself for a note that stays.
 *
 * The whole plan is checked first, with the checks of a Filing plan. With a
 * malformed Topic, a note that does not exist or a note that does not carry the
 * Topic, the result is { ok: false, error: 'plan-refused', problems } and
 * nothing changes. Otherwise { ok: true, topic, refiled, unchanged, kept,
 * newTopics }:
 *   - refiled: each changed note with its Topics before and after;
 *   - unchanged: notes that already have exactly this outcome (a repeated plan);
 *   - kept: notes of the Topic that the plan leaves out; they keep it;
 *   - newTopics: Topics of this plan that the vault did not have before.
 * With { dryRun: true } the result is the same and nothing changes.
 */
export async function applyRefilingPlan(vault, topic, plan, { dryRun = false } = {}) {
  const vaultAbs = abs(vault);
  const refuse = (problems) => ({ ok: false, error: 'plan-refused', dryRun, topic, problems });
  const topicFault = topicProblem(topic);
  if (topicFault) return refuse([{ topic, problem: topicFault }]);
  if (!plan || !Array.isArray(plan.notes)) return refuse([{ problem: 'not-a-plan' }]);

  // 1. Check the whole plan against the vault before touching anything.
  const notes = new Map();
  for (const n of await listNotes(vaultAbs)) notes.set(n.rel, { ...n, text: await readFile(n.path, 'utf8') });

  const steps = [];
  const problems = await planProblems(plan, isNotePath, ({ file, topics }) => {
    const n = notes.get(file);
    if (!n) return 'not-found';
    const current = readTags(n.text);
    const next = refileTags(current, topic, topics);
    const same = next.length === current.length && next.every((t, i) => t === current[i]);
    if (!same && !current.some((tag) => isUnderTopic(tag, topic))) return 'not-in-topic';
    steps.push({ n, file, topics, current, next, same });
    return null;
  });
  if (problems.length) return refuse(problems);

  const known = new Set((await taxonomyReport(vaultAbs)).topics.map((t) => t.topic));

  // 2. Carry it out.
  const result = { ok: true, dryRun, topic, refiled: [], unchanged: [], kept: [], newTopics: [] };
  const usedTopics = new Set();
  for (const { n, file, topics, current, next, same } of steps) {
    if (same) {
      result.unchanged.push({ file, topics });
      continue;
    }
    if (!dryRun) await writeFile(n.path, editTags(n.text, () => next), 'utf8');
    for (const t of topics) usedTopics.add(t);
    result.refiled.push({
      file,
      title: titleOf(n.text, n.name),
      before: current.filter(isTopicTag),
      after: next.filter(isTopicTag),
    });
  }
  const planned = new Set(steps.map((s) => s.file));
  for (const [file, n] of notes) {
    const under = readTags(n.text).filter((tag) => isUnderTopic(tag, topic));
    if (under.length && !planned.has(file)) result.kept.push({ file, title: titleOf(n.text, n.name), topics: under });
  }
  result.newTopics = [...usedTopics].filter((t) => !known.has(t)).sort();
  return result;
}

const sameSuggestion =(a, b) => a.kind === b.kind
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