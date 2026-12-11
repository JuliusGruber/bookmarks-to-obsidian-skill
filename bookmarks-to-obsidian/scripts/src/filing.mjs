// Filing: the operations behind giving the notes in the Inbox their Topics.
//
// The scripts report facts (Taxonomy report, Inbox digest) and carry out a
// Filing plan that Claude hands them. They decide nothing and call no model.
// Every operation takes the vault path and works through the file system.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isTopicTag, isUnderTopic, topicProblem, topicAncestors } from './topics.mjs';
import { readTags, addTags, tagsProblem } from './note-frontmatter.mjs';
import { digestNote, DIGEST_WORDS, DIGEST_MIN_WORDS } from './digest.mjs';
import {
  DEFAULT_INBOX, DEFAULT_FILED, absPath, byText, isNoteName, noteKey, titleOf, listNotes, moveNote, vaultPath,
} from './vault.mjs';

const SAMPLE_TITLES = 3;

/**
 * Taxonomy report: every Topic in the vault with its note count and a few
 * sample titles. `count` includes the notes of its Subtopics, `direct` counts
 * only the notes that carry the tag itself. A Topic that exists only as the
 * parent of a Subtopic is listed with direct 0.
 */
export async function taxonomyReport(vault, { samples = SAMPLE_TITLES } = {}) {
  const notes = await listNotes(absPath(vault));
  const topics = new Map(); // topic -> { direct, titles: note path -> title }
  const entry = (topic) => {
    if (!topics.has(topic)) topics.set(topic, { direct: 0, titles: new Map() });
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
    for (const topic of belongs) entry(topic).titles.set(n.rel, title);
  }

  return {
    notes: notes.length,
    topics: [...topics.entries()]
      .sort((a, b) => byText(a[0], b[0]))
      .map(([topic, t]) => ({
        topic,
        count: t.titles.size,
        direct: t.direct,
        sampleTitles: [...t.titles.values()].sort(byText).slice(0, samples),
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
  const notes = await listNotes(join(absPath(vault), inbox), { recursive: false });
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
  for (const n of await listNotes(absPath(vault))) {
    const text = await readFile(n.path, 'utf8');
    if (!readTags(text).some((tag) => isUnderTopic(tag, topic))) continue;
    out.push({ ...digestNote(text, { file: n.name, words, minWords }), file: n.rel });
  }
  return { topic, minWords, notes: out };
}

/**
 * Collects the Topics an operation gives to notes and tells which of them the
 * vault did not have before. Create it before any note changes.
 */
export async function newTopicsTracker(vault) {
  const known = new Set((await taxonomyReport(vault)).topics.map((t) => t.topic));
  const used = new Set();
  return {
    use: (topics) => topics.forEach((t) => used.add(t)),
    newTopics: () => [...used].filter((t) => !known.has(t)).sort(byText),
  };
}

/** Problems in the Topics one plan entry asks for; [] when they are fine. */
function topicListProblems(topics) {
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
 * must pass `isFile` and be listed once (case is ignored), and the Topics must
 * be well-formed.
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
    if (seen.has(noteKey(file))) {
      problems.push({ file, problem: 'listed-twice' });
      continue;
    }
    seen.add(noteKey(file));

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

const isInboxNoteName = (f) => isNoteName(f) && !/[\\/]/.test(f);

/** The notes directly in `dir` by the key their names are compared under. */
async function notesByKey(dir) {
  const notes = await listNotes(dir, { recursive: false });
  return new Map(notes.map((n) => [noteKey(n.name), n.name]));
}

/**
 * Apply a Filing plan: { notes: [{ file, topics: [...] }] }, where `file` is
 * the name of a note in the Inbox (case is ignored). Each note gets the Topic
 * tags it does not carry yet and moves to the folder for filed notes. Notes not
 * in the plan are left alone.
 *
 * The whole plan is checked first. With a malformed Topic or a note that is
 * neither in the Inbox nor in the folder for filed notes the result is
 * { ok: false, error: 'plan-refused', problems } and nothing changes. Otherwise
 * { ok: true, filed, alreadyFiled, collisions, notEdited, newTopics }, where
 * `file` is the note's name as it is on disk:
 *   - alreadyFiled: the note is no longer in the Inbox and sits in the folder
 *     for filed notes (a repeated plan). It is left as it is, whatever Topics
 *     it carries by now;
 *   - collisions: the target folder holds another note of that name; the Inbox
 *     note is left untouched;
 *   - notEdited: the note's tags cannot be edited safely (see tagsProblem); it
 *     stays in the Inbox, untouched;
 *   - newTopics: Topics of this plan that the vault did not have before.
 * With { dryRun: true } the result is the same and nothing changes.
 */
export async function applyFilingPlan(vault, plan, {
  inbox = DEFAULT_INBOX,
  filed = DEFAULT_FILED,
  dryRun = false,
} = {}) {
  const vaultAbs = absPath(vault);
  const refuse = (problems) => ({ ok: false, error: 'plan-refused', dryRun, problems });
  if (!plan || !Array.isArray(plan.notes)) return refuse([{ problem: 'not-a-plan' }]);

  // 1. Check the whole plan against the vault before touching anything.
  const inInbox = await notesByKey(join(vaultAbs, inbox));
  const inFiled = await notesByKey(join(vaultAbs, filed));
  const steps = [];
  const problems = await planProblems(plan, isInboxNoteName, ({ file, topics }) => {
    const name = inInbox.get(noteKey(file));
    const filedName = inFiled.get(noteKey(file));
    if (!name && !filedName) return 'not-in-inbox';
    steps.push({ name, filedName, topics });
    return null;
  });
  if (problems.length) return refuse(problems);

  const tracker = await newTopicsTracker(vaultAbs);

  // 2. Carry it out.
  const result = {
    ok: true, dryRun, filed: [], alreadyFiled: [], collisions: [], notEdited: [], newTopics: [],
  };
  for (const { name, filedName, topics } of steps) {
    if (!name) {
      result.alreadyFiled.push({ file: filedName, topics, path: vaultPath(filed, filedName) });
      continue;
    }
    const file = name;
    if (filedName) {
      result.collisions.push({ file, problem: 'name-taken', existing: vaultPath(filed, filedName) });
      continue;
    }
    const from = join(vaultAbs, inbox, file);
    const toRel = vaultPath(filed, file);
    const text = await readFile(from, 'utf8');
    const have = new Set(readTags(text));
    const added = topics.filter((t) => !have.has(t));
    const problem = added.length ? tagsProblem(text) : null;
    if (problem) {
      result.notEdited.push({ file, problem });
      continue;
    }
    if (!dryRun) {
      const next = addTags(text, added);
      if (next !== text) await writeFile(from, next, 'utf8');
      const moved = await moveNote(from, join(vaultAbs, filed, file));
      if (!moved.moved) {
        result.collisions.push({ file, problem: moved.reason, existing: toRel });
        continue;
      }
    }
    tracker.use(topics);
    result.filed.push({
      file,
      title: titleOf(text, file),
      topics,
      added,
      from: vaultPath(inbox, file),
      to: toRel,
    });
  }
  result.newTopics = tracker.newTopics();
  return result;
}
