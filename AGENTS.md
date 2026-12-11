# Repository conventions

## Specs and tickets live in GitHub Issues

New specs and the tickets that implement them are **GitHub issues**, not files.
See the `## Agent skills` section below and `docs/agents/issue-tracker.md`.

Do not create spec or plan files anywhere in the repo.

### The old `specs/` and `plans/` folders

This repo used the superpowers plugin until December 2026, which kept design
specs in a root `specs/` folder and implementation plans in `plans/`. Both
folders were deleted; the git tag `superpowers-archive` points at the last
commit that contains them. To read one:

```
git ls-tree --name-only superpowers-archive specs/ plans/
git show superpowers-archive:specs/<file>
```

## Tests live at the repo root, outside the skill folder

The distributable skill is the self-contained `bookmarks-to-obsidian/` folder —
the only thing users copy and the only thing packaged into a `.skill`. To keep
that folder shippable, **dev artifacts must not live inside it**:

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

The skill **ships its vendored `node_modules/`**: the committed
`bookmarks-to-obsidian/node_modules/` is a runtime-only tree (`npm ci --omit=dev`
from the skill's lockfile) so the copied folder runs with **no `npm install`**.
Both distribution routes are copy-and-run — the repo's own packager
(`npm run package`) includes `node_modules/` in the `.skill` archive (the official
`skill-creator` packager strips it). The tree is pure JavaScript (nothing compiles
native code), so it is cross-platform. The root harness still stays behind.

Re-vendor after a dependency bump (keeps the committed tree correct):

```
npm run vendor                            # (cd bookmarks-to-obsidian && npm ci --omit=dev)
git add bookmarks-to-obsidian/node_modules
```

Keep `--omit=dev` **only** — not `--omit=optional`: `defuddle/node` loads
`linkedom` and `turndown` from `optionalDependencies` at runtime, so omitting
optionals would pass `--help` but break real extraction.

## Git workflow — commit directly to `main`

This is a single-maintainer repository. **Commit directly to `main` and push to
`origin/main`.** Do not create feature branches, git worktrees, or pull requests
for changes here — this deliberately overrides the default "branch first when on
the default branch" behavior.

### Exception: skills that need branches

These skills need branches to work, so they may create them:

- `/implement-spec` may create its integration branch and one worktree and
  branch per ticket. Clean up the worktrees and ticket branches when the run
  ends.
- `/wayfinder` may push its throwaway `research/<name>` branches.
- `/prototype` may commit a finished prototype to a throwaway branch and push
  it, so the prototype stays out of `main`.
- A wide refactor planned by `/to-tickets` may use a shared integration branch
  when its batches cannot stay green on their own.

Pull requests stay off even here. Merge an integration branch into `main` only
once the maintainer says so; throwaway branches are never merged.

### Reference the issue in commits

When a commit implements a GitHub issue, name it in the message: `Refs #12`
for partial work, `Closes #12` on the commit that finishes it. Pushing to
`main` then closes the ticket, and code review uses the reference to find the
spec.

## Git commit messages — shell syntax

This is a Windows repo with two shells available: PowerShell **and** the Bash
tool (Git Bash / POSIX sh). Each parses multi-line strings differently, and
mixing them corrupts commit messages.

- **PowerShell here-strings** use `@'` … `'@`. They are **only** valid in the
  PowerShell tool.
- **The Bash tool does not understand `@'…'@`.** It reads `@` as a literal
  character, so a PowerShell here-string passed to `git commit -m` leaks a stray
  `@` into the commit subject.

To stay shell-agnostic, write commit messages with **repeated `-m` flags** (one
per paragraph) — this works identically in both shells:

```sh
git commit -m "subject line" -m "body paragraph one" -m "body paragraph two"
```

Only use a here-string when you have matched the syntax to the tool: `@'…'@` in
the **PowerShell** tool, or a POSIX heredoc (`git commit -F - <<'EOF' … EOF`)
in the **Bash** tool.

### Prefer the PowerShell tool for git in this repo

This machine's interactive shell is PowerShell, so **run git commands through the
PowerShell tool** to match the user's environment. Reserve the Bash tool for
genuinely POSIX scripts (e.g. `*.sh` files, shebang scripts). Picking one shell
deliberately — rather than drifting between them — is what prevents the
syntax-mismatch class of bug described above.

## Agent skills

### Issue tracker

Issues are tracked in this repo's GitHub Issues (`JuliusGruber/bookmarks-to-obsidian-skill`) via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default triage labels are used unchanged: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

### Code review

When a skill says to call `code-review`, call `mattpocock-skills:code-review`
(the standards-and-spec review), not the built-in `code-review` or the
`code-review:code-review` plugin.

### Checks

`npm test` at the repo root is the only automated check. The code is plain
`.mjs` with no typecheck or lint step, so skip any "run typechecking"
instruction. Run one test file with `npx vitest run test/<file>`.

### Research notes

`/research` saves its findings to `docs/research/<slug>.md`.
