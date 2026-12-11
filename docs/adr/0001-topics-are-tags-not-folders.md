# Topics are tags, not folders

A note's Topics are recorded as nested tags under a `topic/` prefix (for example
`topic/mcp/apps`), and folders only say whether a note is still in the Inbox or
has been filed: every filed note sits in one flat folder. We chose this because a
note is often about more than one subject, and because the Taxonomy is meant to
keep changing: renaming, merging or splitting a Topic is a frontmatter rewrite,
while a folder taxonomy needs a file move per note. The 34 hand-made folders the
vault had before mixed subject, verdict, author and form, which showed that one
folder per note could not hold what the maintainer wanted to say about it.

## Considered Options

- **A folder per Topic, with subfolders for Subtopics.** This was the first
  design. Dropped because a note can sit in only one folder, and because every
  Reorganization suggestion would turn into file moves.
- **A `topics` list property instead of tags.** Dropped because properties have
  no hierarchy, while nested tags give Subtopics for free: Obsidian's tag pane
  and the Bases function `file.hasTag("topic/mcp")` both include
  `topic/mcp/apps`.
- **Topic tags without a prefix.** Dropped because the Taxonomy is read from the
  vault itself, and the prefix is what separates Topics from other tags such as
  `clippings`, `bookmark-import` and tags the maintainer sets by hand.

## Consequences

- The file explorer no longer shows subjects. Browsing goes through the tag pane
  and a Base that lists all filed notes.
- The old verdict folders (`GoodStuff`, `WildIdea`, `Slop`) have no successor.
  The maintainer chose to drop the judgement and file those notes by subject
  only.
- With all filed notes in one folder, note file names must be unique across the
  whole vault, not only within the Inbox.
