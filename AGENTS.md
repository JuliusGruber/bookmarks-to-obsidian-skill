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

## Coding standards

The rules for code, tests and dependencies are in `CODING_STANDARDS.md`. Read it
before adding a test, editing either `package.json`, or touching
`bookmarks-to-obsidian/scripts/vendor/`. The two that bite most often:

- Tests and dev tooling go in the root `test/` folder, never inside
  `bookmarks-to-obsidian/`.
- After a dependency bump, rebuild the bundles with `npm run vendor`. Never edit
  the files in `scripts/vendor/` by hand.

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
