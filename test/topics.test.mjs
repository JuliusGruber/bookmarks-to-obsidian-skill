import { describe, it, expect } from 'vitest';
import { topicProblem, topicAncestors } from '../bookmarks-to-obsidian/scripts/src/topics.mjs';

describe('topicProblem', () => {
  it('accepts a Topic and a Subtopic in lowercase kebab-case', () => {
    expect(topicProblem('topic/mcp')).toBe(null);
    expect(topicProblem('topic/agent-loops')).toBe(null);
    expect(topicProblem('topic/mcp/apps')).toBe(null);
    expect(topicProblem('topic/web3/layer-2')).toBe(null);
  });

  it('refuses a tag outside the topic/ prefix', () => {
    expect(topicProblem('mcp')).toBe('wrong-prefix');
    expect(topicProblem('topics/mcp')).toBe('wrong-prefix');
    expect(topicProblem('#topic/mcp')).toBe('wrong-prefix');
    expect(topicProblem('Topic/mcp')).toBe('wrong-prefix');
  });

  it('refuses a name that is not lowercase kebab-case', () => {
    expect(topicProblem('topic/MCP')).toBe('not-kebab-case');
    expect(topicProblem('topic/agent_loops')).toBe('not-kebab-case');
    expect(topicProblem('topic/agent loops')).toBe('not-kebab-case');
    expect(topicProblem('topic/-mcp')).toBe('not-kebab-case');
    expect(topicProblem('topic/mcp/')).toBe('not-kebab-case');
    expect(topicProblem('topic/')).toBe('not-kebab-case');
  });

  it('refuses more than two levels below the prefix', () => {
    expect(topicProblem('topic/mcp/apps/ui')).toBe('too-deep');
  });

  it('refuses a value that is not a string', () => {
    expect(topicProblem(undefined)).toBe('not-a-string');
    expect(topicProblem(7)).toBe('not-a-string');
  });
});

describe('topicAncestors', () => {
  it('lists the parent of a Subtopic and nothing for a top-level Topic', () => {
    expect(topicAncestors('topic/mcp/apps')).toEqual(['topic/mcp']);
    expect(topicAncestors('topic/mcp')).toEqual([]);
  });
});
