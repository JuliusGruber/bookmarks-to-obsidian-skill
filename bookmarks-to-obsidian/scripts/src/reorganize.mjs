// Reorganization suggestions: the operations behind changing the Taxonomy.
//
// A merge, a rename, a nesting and a lift are all one tag rewrite. Claude
// suggests, the maintainer approves or declines; the scripts carry out an
// approved rewrite and remember the declined suggestions. They decide nothing.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { TOPIC_PREFIX, isTopicTag, isUnderTopic, topicProblem } from './topics.mjs';
import { readTags, editTags, tagsProblem } from './note-frontmatter.mjs';
import { DEFAULT_INBOX, absPath, isNoteName, noteKey, titleOf, listNotes, vaultPath } from './vault.mjs';
import { taxonomyReport, planProblems, newTopicsTracker } from './filing.mjs';

const DECLINED_FILE = '.declined-suggestions.json';
export const SUGGESTION_KINDS = ['merge', 'rename', 'nest', 'lift', 'split'];

/**
 * `tags` without the parent tags an edit made redundant: a Topic goes when the
 * list also holds one of its Subtopics and `isNew` is true for either of the
 * two. A Subtopic note carries no parent tag; a pair the edit did not touch is
 * left as the maintainer wrote it.
 */
function dropRedundantParents(tags, isNew) {
  const redundant = (tag) => isTopicTag(tag) && tags.some((other) => (
    other !== tag && isUnderTopic(other, tag) && (isNew(tag) || isNew(other))
  ));
  return [...new Set(tags.filter((tag) => !redundant(tag)))];
}

/**
 * The note's tags after the rewrite. `from` becomes `to` and a Subtopic of
 * `from` moves along; a parent tag the rewrite made redundant goes.
 */
function rewriteTags(tags, from, to) {
  const produced = new Set();
  const mapped = tags.map((tag) => {
    if (!isUnderTopic(tag, from)) return tag;
    const next = to + tag.slice(from.length);
    produced.add(next);
    return next;
  });
  if (!produced.size) return { tags, produced };
  return { tags: dropRedundantParents(mapped, (tag) => produced.has(tag)), produced };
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
 * from, to, changed: [{ file, title, before, after }], notEdited } with the
 * Topics of each affected note before and after. `notEdited` lists the notes
 * that carry `from` but whose tags cannot be edited safely (see tagsProblem);
 * they are left untouched. A repeat finds no note left to change.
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
  if (isUnderTopic(to, from)) return refuse([{ topic: to, problem: 'target-inside-source' }]);

  // 1. Work out every note's new text before touching anything.
  const steps = [];
  const notEdited = [];
  for (const n of await listNotes(absPath(vault))) {
    const text = await readFile(n.path, 'utf8');
    const current = readTags(text);
    const { tags: next, produced } = rewriteTags(current, from, to);
    if (!produced.size) continue;
    const tagsFault = tagsProblem(text);
    if (tagsFault) {
      notEdited.push({ file: n.rel, problem: tagsFault });
      continue;
    }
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
  return { ok: true, dryRun, from, to, changed: steps.map((s) => s.change), notEdited };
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
  return dropRedundantParents(merged, (tag) => topics.includes(tag));
}

/**
 * Apply the re-filing plan of a split: { notes: [{ file, topics: [...] }] },
 * where `file` is a note's vault-relative path as the Topic digest gives it
 * (case and the kind of slash are ignored).
 * On each note the Topic `topic` (and any Subtopic of it the note carries) is
 * replaced by the note's new Topics. Its other tags stay and the note does not
 * move; only the `tags` property changes. The new Topics may be Subtopics of
 * `topic`, or `topic` itself for a note that stays.
 *
 * The whole plan is checked first, with the checks of a Filing plan. With a
 * malformed Topic, a note that does not exist or a note that does not carry the
 * Topic, the result is { ok: false, error: 'plan-refused', problems } and
 * nothing changes. Otherwise { ok: true, topic, refiled, unchanged, kept,
 * notEdited, newTopics }:
 *   - refiled: each changed note with its Topics before and after;
 *   - unchanged: notes that already have exactly this outcome (a repeated plan);
 *   - kept: notes of the Topic that the plan leaves out; they keep it;
 *   - notEdited: notes whose tags cannot be edited safely (see tagsProblem);
 *     they are left untouched;
 *   - newTopics: Topics of this plan that the vault did not have before.
 * With { dryRun: true } the result is the same and nothing changes.
 */
export async function applyRefilingPlan(vault, topic, plan, { dryRun = false } = {}) {
  const vaultAbs = absPath(vault);
  const refuse = (problems) => ({ ok: false, error: 'plan-refused', dryRun, topic, problems });
  const topicFault = topicProblem(topic);
  if (topicFault) return refuse([{ topic, problem: topicFault }]);
  if (!plan || !Array.isArray(plan.notes)) return refuse([{ problem: 'not-a-plan' }]);

  // 1. Check the whole plan against the vault before touching anything.
  const notes = new Map();
  for (const n of await listNotes(vaultAbs)) notes.set(noteKey(n.rel), { ...n, text: await readFile(n.path, 'utf8') });

  const steps = [];
  const problems = await planProblems(plan, isNoteName, ({ file, topics }) => {
    const n = notes.get(noteKey(file));
    if (!n) return 'not-found';
    const current = readTags(n.text);
    const next = refileTags(current, topic, topics);
    const same = next.length === current.length && next.every((t, i) => t === current[i]);
    if (!same && !current.some((tag) => isUnderTopic(tag, topic))) return 'not-in-topic';
    steps.push({ n, topics, current, next, same });
    return null;
  });
  if (problems.length) return refuse(problems);

  const tracker = await newTopicsTracker(vaultAbs);

  // 2. Carry it out.
  const result = {
    ok: true, dryRun, topic, refiled: [], unchanged: [], kept: [], notEdited: [], newTopics: [],
  };
  for (const { n, topics, current, next, same } of steps) {
    const file = n.rel;
    if (same) {
      result.unchanged.push({ file, topics });
      continue;
    }
    const tagsFault = tagsProblem(n.text);
    if (tagsFault) {
      result.notEdited.push({ file, problem: tagsFault });
      continue;
    }
    if (!dryRun) await writeFile(n.path, editTags(n.text, () => next), 'utf8');
    tracker.use(topics);
    result.refiled.push({
      file,
      title: titleOf(n.text, n.name),
      before: current.filter(isTopicTag),
      after: next.filter(isTopicTag),
    });
  }
  const planned = new Set(steps.map((s) => s.n));
  for (const n of notes.values()) {
    const under = readTags(n.text).filter((tag) => isUnderTopic(tag, topic));
    if (under.length && !planned.has(n)) result.kept.push({ file: n.rel, title: titleOf(n.text, n.name), topics: under });
  }
  result.newTopics = tracker.newTopics();
  return result;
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
  const vaultAbs = absPath(vault);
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
 * problems } and stores nothing. With { dryRun: true } the result is the same
 * and nothing is stored.
 */
export async function declineSuggestion(vault, suggestion, {
  inbox = DEFAULT_INBOX,
  now = new Date().toISOString().slice(0, 10),
  dryRun = false,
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
  if (problems.length) return { ok: false, error: 'suggestion-refused', dryRun, problems };

  const vaultAbs = absPath(vault);
  const dir = join(vaultAbs, inbox);
  const path = join(dir, DECLINED_FILE);
  const counts = await topicCounts(vaultAbs);
  const entry = {
    kind,
    topics: topics.map((topic) => ({ topic, count: counts.get(topic) ?? 0 })),
    declinedAt: now,
  };
  const declined = [...(await readStore(path)).filter((d) => !sameSuggestion(d, entry)), entry];
  if (!dryRun) {
    await mkdir(dir, { recursive: true });
    await writeFile(path, `${JSON.stringify({ version: 1, declined }, null, 2)}\n`, 'utf8');
  }
  return { ok: true, dryRun, file: vaultPath(inbox, DECLINED_FILE), entry };
}