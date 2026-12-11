// Filing: the operations behind giving the notes in the Inbox their Topics.
//
// The scripts report facts (Taxonomy report, Inbox digest) and carry out a
// Filing plan that Claude hands them. They decide nothing and call no model.
// Every operation takes the vault path and works through the file system.
import { readFile, writeFile } from 'node:fs/promises';
import { join, isAbsolute, resolve } from 'node:path';
import { isTopicTag, isUnderTopic, topicProblem, topicAncestors } from './topics.mjs';
import { readTags, readProperty, addTags } from './note-frontmatter.mjs';
import { digestNote, DIGEST_WORDS, DIGEST_MIN_WORDS } from './digest.mjs';
import { listNotes, moveNote, pathExists, vaultPath } from './vault.mjs';

export const DEFAULT_INBOX = 'Clippings';
export const DEFAULT_FILED = 'Articles';
const SAMPLE_TITLES = 3;

const abs = (p) => (isAbsolute(p) ? p : resolve(p));
const titleOf = (text, name) => readProperty(text, 'title') || name.replace(/\.md$/i, '');
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Taxonomy report: every Topic in the vault with its note count and a few
 * sample titles. `count` includes the notes of its Subtopics, `direct` counts
 * only the notes that carry the tag itself. A Topic that exists only as the
 * parent of a Subtopic is listed with direct 0.
 */
export async function taxonomyReport(vault, { samples = SAMPLE_TITLES } = {}) {
  const notes = await listNotes(abs(vault));
  const topics = new Map(); // topic -> { direct, titles:Set }
  const entry = (topic) => {
    if (!topics.has(topic)) topics.set(topic, { direct: 0, titles: new Set() });
    return topics.get(topic);
  };

  for (const n of notes) {
    const text = await readFile(n.path, 'utf8');
    const own = [...new Set(readTags(text).filter(isTopicTag))];
    if (!own.length) continue;
    const title = titleOf(text, n.name);
    for (const topic of own) entry(topic).direct += 1;
    // A note counts once per Topic it belongs to, however it got there.
    const belongs = new Set(own.flatMap((t) => [t, ...topicAncestors(t)]));
    for (const topic of belongs) entry(topic).titles.add(`${n.rel}\u0000${title}`);
  }

  return {
    notes: notes.length,
    topics: [...topics.entries()]
      .sort((a, b) => byText(a[0], b[0]))
      .map(([topic, t]) => ({
        topic,
        count: t.titles.size,
        direct: t.direct,
        sampleTitles: [...t.titles].map((k) => k.split('\u0000')[1]).sort(byText).slice(0, samples),
      })),
  };
}

/**
 * Digest of every note under one vault folder (see digestNote). The Inbox
 * digest is this for the Inbox, which is flat.
 */
export async function inboxDigest(vault, {
  inbox = DEFAULT_INBOX,
  words = DIGEST_WORDS,
  minWords = DIGEST_MIN_WORDS,
} = {}) {
  const notes = await listNotes(join(abs(vault), inbox), { recursive: false });
  const out = [];
  for (const n of notes) {
    out.push(digestNote(await readFile(n.path, 'utf8'), { file: n.name, words, minWords }));
  }
  return { inbox, minWords, notes: out };
}

/**
 * Digest of every note in the vault that carries the Topic `topic` or one of
 * its Subtopics, for re-filing them when the Topic is split. Same digest as the
 * Inbox digest, but `file` is the note's vault-relative path: the notes may sit
 * in any folder. A malformed Topic gives { ok: false, error: 'topic-refused' }.
 */
export async function topicDigest(vault, topic, {
  words = DIGEST_WORDS,
  minWords = DIGEST_MIN_WORDS,
} = {}) {
  const problem = topicProblem(topic);
  if (problem) return { ok: false, error: 'topic-refused', problems: [{ topic, problem }] };
  const out = [];
  for (const n of await listNotes(abs(vault))) {
    const text = await readFile(n.path, 'utf8');
    if (!readTags(text).some((tag) => isUnderTopic(tag, topic))) continue;
    out.push({ ...digestNote(text, { file: n.name, words, minWords }), file: n.rel });
  }
  return { topic, minWords, notes: out };
}

const isNoteName =(f) => typeof f === 'string' && /\.md$/i.test(f) && !/[\\/]/.test(f);

/** Problems in the Topics one plan entry asks for; [] when they are fine. */
export function topicListProblems(topics) {
  if (!Array.isArray(topics) || topics.length === 0) return [{ problem: 'no-topics' }];
  const problems = [];
  for (const topic of topics) {
    const problem = topicProblem(topic);
    if (problem) problems.push({ topic, problem });
  }
  // A note in a Subtopic carries only the Subtopic tag, not its parent's.
  for (const topic of topics) {
    if (typeof topic !== 'string' || !isTopicTag(topic)) continue;
    for (const parent of topicAncestors(topic)) {
      if (topics.includes(parent)) problems.push({ topic: parent, problem: 'parent-of-subtopic' });
    }
  }
  return problems;
}

/**
 * Check the entries of a plan ({ notes: [{ file, topics }] }) in order: `file`
 * must pass `isFile` and be listed once, and the Topics must be well-formed.
 * A sound entry is then handed to `check({ file, topics })`, with its Topics
 * deduplicated, which looks at the vault and returns a problem name or nothing.
 * Returns every problem found. Shared by the Filing plan and the re-filing plan
 * of a split.
 */
export async function planProblems(plan, isFile, check) {
  const problems = [];
  const seen = new Set();
  for (const item of plan.notes) {
    const file = item && item.file;
    if (!isFile(file)) {
      problems.push({ file, problem: 'not-a-note-name' });
      continue;
    }
    if (seen.has(file)) {
      problems.push({ file, problem: 'listed-twice' });
      continue;
    }
    seen.add(file);

    const topicProblems = topicListProblems(item.topics);
    if (topicProblems.length) {
      for (const p of topicProblems) problems.push({ file, ...p });
      continue;
    }
    const problem = await check({ file, topics: [...new Set(item.topics)] });
    if (problem) problems.push({ file, problem });
  }
  return problems;
}

/**
 * Apply a Filing plan:{ notes: [{ file, topics: [...] }] }, where `file` is
 * the name of a note in the Inbox. Each note gets the Topic tags it does not
 * carry yet and moves to the folder for filed notes. Notes not in the plan are
 * left alone.
 *
 * The whole plan is checked first. With a malformed Topic or a note that is not
 * in the Inbox the result is { ok: false, error: 'plan-refused', problems } and
 * nothing changes. Otherwise { ok: true, filed, alreadyFiled, collisions,
 * newTopics }:
 *   - alreadyFiled: the note sits in the target folder with these Topics (a
 *     repeated plan), so there is nothing to do;
 *   - collisions: the target folder holds another note of that name; the Inbox
 *     note is left untouched;
 *   - newTopics: Topics of this plan that the vault did not have before.
 * With { dryRun: true } the result is the same and nothing changes.
 */
export async function applyFilingPlan(vault, plan, {
  inbox = DEFAULT_INBOX,
  filed = DEFAULT_FILED,
  dryRun = false,
} = {}) {
  const vaultAbs = abs(vault);
  const refuse = (problems) => ({ ok: false, error: 'plan-refused', dryRun, problems });
  if (!plan || !Array.isArray(plan.notes)) return refuse([{ problem: 'not-a-plan' }]);

  // 1. Check the whole plan against the vault before touching anything.
  const steps = [];
  const problems = await planProblems(plan, isNoteName, async ({ file, topics }) => {
    const from = join(vaultAbs, inbox, file);
    const to = join(vaultAbs, filed, file);
    const step = { file, topics, from, to };

    if (await pathExists(from)) {
      step.text = await readFile(from, 'utf8');
      step.action = (await pathExists(to)) ? 'collision' : 'file';
    } else if (await pathExists(to)) {
      const have = new Set(readTags(await readFile(to, 'utf8')));
      if (topics.every((t) => have.has(t))) step.action = 'already-filed';
    }
    if (!step.action) return 'not-in-inbox';
    steps.push(step);
    return null;
  });
  if (problems.length) return refuse(problems);

  const known = new Set((await taxonomyReport(vaultAbs)).topics.map((t) => t.topic));

  // 2. Carry it out.
  const result = { ok: true, dryRun, filed: [], alreadyFiled: [], collisions: [], newTopics: [] };
  const usedTopics = new Set();
  for (const step of steps) {
    const { file, topics } = step;
    const toRel = vaultPath(filed, file);
    if (step.action === 'already-filed') {
      result.alreadyFiled.push({ file, topics, path: toRel });
      continue;
    }
    if (step.action === 'collision') {
      result.collisions.push({ file, problem: 'name-taken', existing: toRel });
      continue;
    }
    const have = new Set(readTags(step.text));
    const added = topics.filter((t) => !have.has(t));
    if (!dryRun) {
      const next = addTags(step.text, added);
      if (next !== step.text) await writeFile(step.from, next, 'utf8');
      const moved = await moveNote(step.from, step.to);
      if (!moved.moved) {
        result.collisions.push({ file, problem: moved.reason, existing: toRel });
        continue;
      }
    }
    for (const t of topics) usedTopics.add(t);
    result.filed.push({
      file,
      title: titleOf(step.text, file),
      topics,
      added,
      from: vaultPath(inbox, file),
      to: toRel,
    });
  }
  result.newTopics = [...usedTopics].filter((t) => !known.has(t)).sort(byText);
  return result;
}
