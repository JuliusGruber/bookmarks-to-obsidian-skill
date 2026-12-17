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
  `scripts/vendor/` as the single source of truth. Do not add the skill's runtime
  dependencies, or a `file:` dependency on the skill folder, to the root. Run
  `npm install` then `npm test` at the repo root.

## The skill ships its dependencies as bundles in `scripts/vendor/`

`bookmarks-to-obsidian/scripts/vendor/` is committed and holds one bundled,
unminified file per runtime dependency, Defuddle's browser bundle (injected into
the page by `render.mjs`) and `THIRD-PARTY-NOTICES.txt` with the licences of
everything bundled. So the copied folder runs with **no `npm install`** and has
no `node_modules/`. The bundles are pure JavaScript, so they are cross-platform.

- The skill's code imports a dependency **from `scripts/vendor/` only**, never by
  package name: a bare `import 'defuddle'` fails on a user's machine.
- The skill's `package.json` and `package-lock.json` say which versions are
  bundled. The bundler (`esbuild`) is dev tooling and belongs to the root
  `package.json`.
- Never edit a file in `scripts/vendor/` by hand.

Rebuild after a dependency bump:

```
npm run vendor                            # scripts/vendor.mjs, then a real offline extraction
git add bookmarks-to-obsidian/scripts/vendor
```

A new dependency, or a new export of an existing one, also needs a line in
`ENTRIES` in `scripts/vendor.mjs`. Never install with `--omit=optional` there:
`defuddle/node` loads `linkedom` and `turndown` from `optionalDependencies` at
runtime, so omitting optionals would pass `--help` but break real extraction.
