# Coding standards

Rules a change to this repo must follow. Code review checks a diff against this
file. Process rules (git workflow, commit messages, issue tracker) are in
`AGENTS.md`.

## The skill folder ships; everything else stays behind

The distributable skill is the self-contained `bookmarks-to-obsidian/` folder —
the only thing users copy and the only thing packaged into a `.skill`. To keep
that folder shippable, **dev artifacts must not live inside it**.

## Tests live at the repo root, outside the skill folder

- The **test suite** lives in the root-level `test/` folder and imports the code
  under test from `../bookmarks-to-obsidian/scripts/src/`. Never put tests,
  fixtures, `vitest`, or other dev tooling inside `bookmarks-to-obsidian/`.
- The **skill's own `package.json`** declares **runtime dependencies only** (no
  `devDependencies`, no test scripts).
- The **root `package.json`** is the dev/test harness: it depends on `vitest` and
  packaging tools only. Tests import runtime code and vendored modules directly
  from the skill folder, keeping the skill's lockfile and committed
  `node_modules/` as the single source of truth. Do not add a `file:` dependency
  on the skill folder: root `npm install` can prune the committed vendored tree
  while cleaning that linked package. Run `npm install` then `npm test` at the
  repo root.

## The skill ships its vendored `node_modules/`

The committed `bookmarks-to-obsidian/node_modules/` is a runtime-only tree
(`npm ci --omit=dev` from the skill's lockfile) so the copied folder runs with
**no `npm install`**. Both distribution routes are copy-and-run — the repo's own
packager (`npm run package`) includes `node_modules/` in the `.skill` archive
(the official `skill-creator` packager strips it). The tree is pure JavaScript
(nothing compiles native code), so it is cross-platform. The root harness still
stays behind.

Re-vendor after a dependency bump (keeps the committed tree correct):

```
npm run vendor                            # (cd bookmarks-to-obsidian && npm ci --omit=dev)
git add bookmarks-to-obsidian/node_modules
```

Keep `--omit=dev` **only** — not `--omit=optional`: `defuddle/node` loads
`linkedom` and `turndown` from `optionalDependencies` at runtime, so omitting
optionals would pass `--help` but break real extraction.
