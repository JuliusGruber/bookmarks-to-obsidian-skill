// Topics: the tags under `topic/` that record what a note is about (ADR 0001).
// A Topic is `topic/<name>`, a Subtopic `topic/<name>/<name>`; names are
// lowercase kebab-case and the depth below the prefix is at most two.

export const TOPIC_PREFIX = 'topic/';
export const MAX_TOPIC_DEPTH = 2;

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** True for any tag under the prefix, well-formed or not (used when reading the vault). */
export function isTopicTag(tag) {
  return typeof tag === 'string' && tag.startsWith(TOPIC_PREFIX);
}

/**
 * Why `tag` is not a well-formed Topic, or null when it is one.
 * Returns 'not-a-string' | 'wrong-prefix' | 'not-kebab-case' | 'too-deep'.
 */
export function topicProblem(tag) {
  if (typeof tag !== 'string') return 'not-a-string';
  if (!tag.startsWith(TOPIC_PREFIX)) return 'wrong-prefix';
  const levels = tag.slice(TOPIC_PREFIX.length).split('/');
  if (!levels.every((l) => KEBAB.test(l))) return 'not-kebab-case';
  if (levels.length > MAX_TOPIC_DEPTH) return 'too-deep';
  return null;
}

/** True when `tag` is the Topic `topic` itself or one of its Subtopics. */
export function isUnderTopic(tag, topic) {
  return typeof tag === 'string' && (tag === topic || tag.startsWith(`${topic}/`));
}

/** The Topics a tag is nested under, nearest last: topic/a/b -> [topic/a]. */
export function topicAncestors(tag) {
  const levels = tag.slice(TOPIC_PREFIX.length).split('/');
  const out = [];
  for (let n = 1; n < levels.length; n += 1) {
    out.push(TOPIC_PREFIX + levels.slice(0, n).join('/'));
  }
  return out;
}
