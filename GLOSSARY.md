# Bookmarks to Obsidian

Turns the bookmarks in one Chrome folder into full-article notes in an Obsidian
vault, and keeps those notes labelled by subject as the collection grows.

## Language

### Collecting

**Inbox**:
The vault folder where a freshly imported note lands before it has been filed.
_Avoid_: Clippings (that is only the folder's default name)

### Organizing

**Topic**:
A subject the collection covers. A note carries every **Topic** it is about, usually one to three. A **Topic** may contain narrower **Topics**.
_Avoid_: Category, folder, tag (a **Topic** is recorded as a tag, but not every tag is a **Topic**)

**Subtopic**:
A **Topic** that sits inside another **Topic** and narrows it. A note that carries a **Subtopic** also belongs to its parent.

**Taxonomy**:
The whole tree of **Topics** as it stands today. It is expected to change as the collection grows.
_Avoid_: Schema, folder structure

**Filing**:
Deciding which **Topics** a note in the **Inbox** belongs to, creating a **Topic** if the **Taxonomy** has no fitting one, and taking the note out of the **Inbox**. Claude does it without asking.
_Avoid_: Sorting, classification (in the code "classify" means new / existing / declined bookmarks)

**Verdict**:
The maintainer's own judgement of a note, such as good stuff, wild idea or slop. Only the maintainer sets it; it is not a **Topic** and **Filing** never touches it.
_Avoid_: Rating, quality tag

**Reorganization suggestion**:
A proposed change to the **Taxonomy** itself, such as merging, splitting, renaming or nesting **Topics**. It changes nothing until the maintainer approves it.
