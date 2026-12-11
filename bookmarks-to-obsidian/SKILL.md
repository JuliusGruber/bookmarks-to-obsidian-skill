---
name: bookmarks-to-obsidian
description: Use when the user wants to import, sync, or pull their Chrome bookmarks into an Obsidian vault as full-article markdown notes — e.g. "import my AI bookmarks", "sync bookmarks to obsidian", "pull new bookmarks into the vault", "clip my bookmarked articles" — or wants the notes in the vault's Inbox filed by Topic, e.g. "file my inbox", "file the new notes". Covers the AI reading folder in synced Chrome bookmarks.
---

# Bookmarks → Obsidian

## Overview

On-demand importer. Reads a Chrome bookmark folder via the local
`chrome-bookmarks-gateway`, **renders each new article in the gateway's Chrome
over CDP** and runs Defuddle in the live page (the Obsidian Web Clipper's own
engine + technique), **harvests the images the page already loaded**, and writes
Web-Clipper-quality notes into a vault inbox. For each page it renders *and*, when
the render looks thin or like a cookie/paywall shell, also raw-fetches and keeps
the better of the two — so it never does worse than before. The work is a
deterministic Node CLI; this skill is the thin operator that health-checks it,
lists the genuinely-new bookmarks, walks them with you one-by-one (keep/skip),
imports the ones you keep, summarizes the JSON report, files every note in the
Inbox by Topic, and shuts the whole stack down when the session is finished. A
"just import everything" bulk escape remains for when you don't want to choose.

## When to use

- "import my AI bookmarks", "sync bookmarks to obsidian", "pull new bookmarks into the vault"
- "file my inbox", "file the new notes" → Filing on its own (see Filing).
- "migrate my folders to Topics" → the one-time Migration (see Migration).
- **Not** for editing/searching bookmarks (use `chrome-bookmarks-gateway`) or one-off single-URL clips.

## Prerequisites

The skill brings its own dependency stack up (see Workflow step 1), but four
things cannot be scripted and must exist first — the bootstrap detects each and
tells the user what to do:

- **A built checkout of the gateway.** The gateway is a Node program
  (`dist/index.js` of `JuliusGruber/chrome-bookmarks-gateway`, built with
  `npm ci && npm run build`) that bootstrap starts natively; its path is the
  `gatewayEntry` config key. Bootstrap reports `gateway-not-found` when the key
  is unset or the file is missing.
- **Chrome or Chromium installed.** Bootstrap reports `chrome-not-found` when no
  browser is located. (Set `CBG_CHROME`/`CHROME_PATH` to point at a non-standard
  install.)
- **One-time Google sign-in + bookmark sync** in the dedicated Chrome window the
  bootstrap opens. Until done, `/syncz` returns `503` (`not-synced`). This is the
  single irreducible manual step on every fresh machine.
- **Node 20+**, which also runs the gateway. No Docker is involved.

## Configuration

All per-user values live in `config.json` in an OS config dir **outside** the
skill (`%APPDATA%\bookmarks-to-obsidian\` on Windows; `$XDG_CONFIG_HOME` or
`~/.config/bookmarks-to-obsidian/` on macOS/Linux), so re-copying the skill never
wipes them. Read/write it via the bundled CLI, run from the skill folder:

- `node scripts/src/bootstrap/config.mjs --get` — print the full config.
- `node scripts/src/bootstrap/config.mjs --set vault=<path>` — set the vault.
- `node scripts/src/bootstrap/config.mjs --consent` — record consent (stamps `consentedAt`).

Fields: `vault` (Obsidian vault root), `folder` (default `Mobile Lesezeichen/AI`),
`inbox` (default `Clippings`), `filed` (the folder for filed notes, default
`Articles`), `gatewayEntry` (path to the gateway's built `dist/index.js`),
`chromeProfileDir` (profile folder of the dedicated Chrome; default
`chrome-profile` in the config dir), `consentedAt`. `inbox` and `filed` are
vault-relative; when one is set, pass it to the scripts as `--inbox` / `--filed`.

**First use:** if `vault` is unset, ask the user for their Obsidian vault path and
validate it — the directory **must exist** (reject and re-ask if not); a missing
`.obsidian/` folder is a soft warning that does not block. On success,
`--set vault=<path>`. Tool paths are skill-relative: invoke `node scripts/import.mjs` and
`node scripts/bootstrap.mjs` from the skill's own folder — never a hardcoded absolute path.

## Rendering & images

- Rendering uses the **same dedicated Chrome the gateway already runs** (CDP on
  `http://localhost:9222`) — no extra browser. Each article is opened in a fresh
  tab, consent banners are dismissed (EN+DE, precision-targeted), the page is
  rendered and extracted with in-page Defuddle, and the tab is closed.
  `render.mjs` leaves the gateway's Chrome running *during* the import
  (connect/disconnect only); the skill explicitly tears the whole stack down —
  the gateway process and that Chrome — as its final step (Workflow step 9).
- **Pick-the-better:** if the render is missing, below `--min-words`, or looks
  like a consent/paywall/JS shell, the importer also raw-fetches and keeps the
  better extraction. Each `imported` item reports `path`: `rendered` or
  `fetched-fallback`.
- **Images** are harvested from the render's own network responses (authenticated,
  defeats hotlink/cookie/CORS); anything not captured is node-fetched, and
  anything still unreachable keeps its remote URL (counted as `imagesRemote`).
  They are saved to the Inbox's `_attachments/` folder
  (`Clippings/_attachments/` by default) and referenced as Obsidian embeds
  (`![[name]]`), so they still resolve after Filing moves a note to the folder
  for filed notes. Tracking pixels (< 33px) are dropped.
- A full backfill renders ~3 pages at a time; budget roughly **15–30 minutes for
  ~200 links** (slower than the old fetch-only path). Per-item progress is printed
  to **stderr**. `--dry-run` **does** render (capped to `--limit`, or 10 if no
  limit) for an honest preview, but writes no notes and downloads no images — so
  dry-run notes still show remote image URLs; do a small throwaway-inbox import to
  verify the downloaded-image experience.

## Workflow

1. **Health-check, then self-bootstrap if down.** Run all commands from the
   skill's own folder.
   - Health check: `curl -sS http://localhost:3222/syncz` → expect `{"ok":true}`.
   - **If it answers `{"ok":true}`** → the stack is up; go to step 2.
   - **If it is unreachable or returns `503`** → bring the stack up:
     1. **Consent.** Read `node scripts/src/bootstrap/config.mjs --get`. If `consentedAt`
        is absent, explain once — bootstrap will *launch a dedicated Chrome and a
        local gateway process, on loopback ports 3222 and 9222* — and ask
        permission. On **yes**:
        `node scripts/src/bootstrap/config.mjs --consent`. On no, stop.
     2. **Bootstrap:** `node scripts/bootstrap.mjs`. It prints one JSON object; parse its
        `status` and branch:
        - `needs-consent` → consent was not recorded; do the consent step, retry.
        - `gateway-not-found` → no built gateway is configured. Tell the user to
          clone and build `JuliusGruber/chrome-bookmarks-gateway`, then
          `node scripts/src/bootstrap/config.mjs --set gatewayEntry=<path to dist/index.js>`; stop.
        - `chrome-not-found` → tell the user to install Chrome/Chromium (or set
          `CBG_CHROME`); stop.
        - `not-synced` → tell the user to sign into Google **and enable bookmark
          sync** in the dedicated Chrome window the bootstrap opened (the one
          manual step); re-check `/syncz` after they confirm.
        - `down` → the stack did not come up; surface the JSON and stop.
        - `ready` → proceed.
2. **List the new bookmarks.** Read `vault`/`folder` from config (`--get`) and classify:
   ```
   node scripts/import.mjs --list --vault "<config.vault>" --folder "<config.folder, default Mobile Lesezeichen/AI>"
   ```
   Parse the JSON: `meta.counts` (`new` / `existing` / `declined`) and `new[]`
   (each `{ id, title, url, domain }`, in bookmark order). `--list` is read-only —
   no notes, no manifest writes.
3. **Nothing new?** If `new` is empty, tell the user "No new bookmarks" (and
   mention `meta.counts.declined` if it is > 0). Still **file the Inbox
   (step 8)** — it may hold leftovers — then **tear down the stack (step 9) and
   stop**.
4. **Announce the count and offer a cap.** Say "N new bookmarks." Then one
   `AskUserQuestion`:
   - **Walk all N** → step 5 over every id.
   - **Walk the first 20** (or another cap) → step 5 over the first cap ids; the
     rest stay new for next time.
   - **Just import all N** → skip the walk; every id goes into the keep set; go to
     step 6.
5. **Walk one bookmark at a time.** For each new bookmark up to the cap, one
   `AskUserQuestion` showing `Title — domain — full URL` with three options:
   - **Import** → add the id to the keep set.
   - **Skip** → add the id to the decline set.
   - **Stop & finish now** → end the walk immediately; import the keep set so far.
     Undecided bookmarks are left untouched — they reappear next sync and are
     **not** declined.
6. **Execute the selection** in one call (either list may be empty):
   ```
   node scripts/import.mjs --import-ids <keep,csv> --decline-ids <skip,csv> --vault "<config.vault>" --folder "<config.folder>"
   ```
   Add `--dry-run` first if the user wants a quality preview of the kept ones.
7. **Summarize the report** in prose (never paste raw JSON):
   - Imported N → inbox, with `meta.render` (rendered vs. fetch-fallback, images
     saved vs. left remote).
   - **Kept ≠ imported:** a kept bookmark can still settle as `skipped-duplicate`
     because content dedup runs *after* render. Surface `meta.dedup` (exact/near,
     each with `duplicateOf`) and any imported note carrying `possibleDuplicateOf`.
   - `failed` / `skipped-thin` items to triage.
   - **`meta.declined`** — "M declined (hidden next time)." Any `meta.notes`
     (e.g. an id deleted between list and import) are surfaced here too.
   - Offer next: `--retry-failed`, open the inbox, or `--reset-declined` to
     un-hide every declined bookmark.
8. **File the Inbox.** Run Filing (see Filing below) over everything in
   the Inbox, not only the notes of this run, and add its summary to the report.
   Do not ask first. Skip it when step 6 ran with `--dry-run`: no note was
   written.
9. **Tear down the stack (session finished).** Once the work for this session is
   done, shut the whole stack down — symmetric to the bootstrap in step 1. Run
   from the skill's own folder:
   ```
   node scripts/teardown.mjs
   ```
   It prints one JSON object — `status` (`down` | `partial`) plus `gateway`,
   `chrome`. Report it in one line, e.g. "Stack shut down." On
   `status: "partial"`, name the component(s) reporting `error` (e.g. "the gateway
   did not stop"). This runs on **every** finish path: after an import, after the
   "No new bookmarks" stop (step 3), and after the user defers or declines
   everything without importing — the skill brought (or found) the stack up and is
   now done with it.
   - **Skip after a `--dry-run` preview.** If step 6 ran with `--dry-run`, do
     **not** tear down — a real import is expected to follow, so keep the stack
     warm.
   - **No consent needed.** Teardown only touches the skill's own isolated stack
     (the gateway process on `:3222`, the dedicated Chrome on `:9222`),
     never the user's everyday browser or data. Sign-in is preserved (Chrome is
     closed, not wiped), so the next `node scripts/bootstrap.mjs` relaunches a
     signed-in Chrome with no re-sync.

## Filing

Filing gives every note in the Inbox its **Topics** and moves it to the folder
for filed notes. A Topic is a tag under `topic/`; a Subtopic is a nested tag
(`topic/mcp/apps`). Folders only say whether a note is still in the Inbox or has
been filed, so a note can carry several Topics. You make every decision;
`scripts/organize.mjs` reports facts and carries out your plan. It works on the
files directly: no gateway, no Chrome and no running Obsidian are needed.

Filing runs as step 8 of every import. **On its own** ("file my inbox"): read
`vault`, `inbox` and `filed` from the config, then do the steps below — skip the
bootstrap, the import and the teardown.

Every `organize.mjs` command in this file takes `--vault "<config.vault>"`,
plus `--inbox` / `--filed` when the config sets them, and prints one JSON
object.

1. **Learn the Taxonomy.** `node scripts/organize.mjs taxonomy --vault "<vault>"`
   lists every Topic in the vault: `topics[]` with `topic`, `count` (Subtopic
   notes included), `direct` and `sampleTitles`. Run it every time; the vault is
   the only list of Topics, and the maintainer may have changed it by hand.
2. **Read the Inbox digest.** `node scripts/organize.mjs digest --vault "<vault>"`
   returns `notes[]`, one per note in the Inbox: `file`, `title`, `description`,
   `source`, `headings`, `excerpt` (the first words), `wordCount` and `tooShort`.
   If `notes` is empty, say "Inbox is empty" and go on with step 6: there is
   nothing to file, but the Base and the Taxonomy review are still due (for
   example after a Migration in which every folder was inherited).
3. **Decide the Topics of each note** from its digest. Open the full note only
   when the digest leaves you undecided.
   - **Prefer an existing Topic.** Create a new Topic or Subtopic only when none
     fits, even for a single note; never force a note into a wrong Topic.
   - **One to three Topics per note**: every subject the note is really about.
   - **Subject only.** No Topic for quality, author or form (`good`, `news`,
     `papers`), and no catch-all such as `misc`.
   - **Names** are lowercase kebab-case under the prefix: `topic/agent-loops`.
   - **At most two levels**: `topic/mcp` and `topic/mcp/apps`, never deeper.
   - **A Subtopic note carries no parent tag**: `topic/mcp/apps` alone, not
     `topic/mcp` next to it. The Subtopic already counts under its parent.
   - **Too thin to judge → leave it in the Inbox.** A paywall stub or an empty
     shell gets no Topics; leave it out of the plan. `tooShort` marks the
     candidates, but you decide: a short note with a clear subject is filed.
4. **Write the Filing plan** as JSON, with only the notes you file:
   ```json
   { "notes": [ { "file": "Some Note.md", "topics": ["topic/mcp/apps", "topic/evals"] } ] }
   ```
   `file` is the `file` value from the digest. Save the plan to a temporary file
   outside the vault.
5. **Apply the plan.** `node scripts/organize.mjs file --vault "<vault>" --plan <plan.json>`.
   Add `--dry-run` to preview: same output, nothing changes. The command adds the
   Topics to each note's `tags` (the other tags stay), moves the note to the
   folder for filed notes and leaves its images where they are.
   - `error: "plan-refused"` (exit code 2): nothing changed. `problems[]` names
     each note and Topic at fault (`wrong-prefix`, `not-kebab-case`, `too-deep`,
     `parent-of-subtopic`, `no-topics`, `not-in-inbox`, `not-a-note-name`,
     `listed-twice`). Fix the plan and apply it again.
   - `collisions[]`: the folder for filed notes already holds a note of that
     name (`existing`; names that differ only in case count as the same). The
     note stayed in the Inbox, untouched. Report it; do not rename or overwrite
     anything yourself.
   - `notEdited[]`: a note whose `tags` are written in a way the command cannot
     edit safely (`tags-not-editable`). It stayed in the Inbox, untouched.
     Report it so the maintainer can tidy its frontmatter by hand.
   - `alreadyFiled[]`: notes of the plan that are no longer in the Inbox because
     an earlier run filed them. They are left as they are. Applying a plan twice
     is safe.
6. **Create the Base for filed notes.**
   `node scripts/organize.mjs base --vault "<vault>"` creates an Obsidian Base at
   the vault root, named after the folder for filed notes (`Articles.base`),
   with two views: all filed notes, newest first, with title, Topics, author,
   source and creation date, and the notes still in the Inbox. `--dry-run`
   previews it and creates nothing.
   - The Base is created once. `created: false` means it already exists and was
     left untouched.
   - From then on it is **the maintainer's to edit**: never overwrite,
     regenerate or delete it, also when its content differs from what the
     command would write.
7. **Summarize the run** in prose:
   - each filed note with its Topics (`filed[]`: `title`, `topics`);
   - **newly created Topics**, called out separately (`newTopics[]`);
   - the notes left in the Inbox, each with the reason: too thin to judge, a
     name collision, or tags that could not be edited;
   - the Base, only when step 6 reported `created: true`.
8. **Review the Taxonomy** and offer Reorganization suggestions (see below).
   Do this after every Filing run, also when the Inbox was empty.

## Reorganization suggestions

After Filing, look at the Taxonomy as a whole and offer zero or more changes to
it. There are five kinds of suggestion. Four are each one tag rewrite:

| kind | what it does | rewrite |
|---|---|---|
| `merge` | two Topics become one | `topic/looping` → `topic/agent-loops` |
| `rename` | a Topic gets a better name | `topic/mcp` → `topic/model-context-protocol` |
| `nest` | a Topic becomes a Subtopic of another | `topic/apps` → `topic/mcp/apps` |
| `lift` | a Subtopic becomes a top-level Topic | `topic/agents/evals` → `topic/evals` |

The fifth, `split`, divides one Topic into several. No tag rewrite can do that:
its notes are re-filed one by one (see Splitting a Topic below).

**Nothing changes without the maintainer's approval**, and each suggestion is
approved or declined on its own.

1. **Get the facts.** Run `taxonomy` again (Filing changed the counts) and
   `node scripts/organize.mjs declined --vault "<vault>"`, which lists the
   suggestions declined earlier: `declined[]` with `kind`, `topics[]` (`topic`,
   `count` when it was declined, `countNow`) and `declinedAt`.
2. **Look for candidates.** Guidelines, not hard limits:
   - a Topic with **fewer than 3 notes** is a candidate for a merge into a
     neighbouring Topic, or for nesting under a broader one;
   - **near-duplicates** (`looping` and `agent-loops`, singular and plural, an
     abbreviation and its long form) are a candidate for a merge or a nesting;
   - a misspelled or unclear name is a candidate for a rename;
   - a Subtopic that has outgrown or no longer fits its parent is a candidate
     for a lift;
   - a Topic **past about 25 notes** (`count`) whose notes fall into clear
     groups is a candidate for a split.
   A small Topic that stands on its own is fine. **"Nothing to suggest" is a
   normal outcome**: say so in one line and stop; do not invent a change.
3. **Skip what was declined.** Drop a candidate whose kind and Topics match an
   entry in `declined[]`, unless the counts have changed markedly since (as a
   rule of thumb a `countNow` at least double the `count`, or a Topic declined at
   5 notes that now has 40). When you bring one back, say that it was declined
   before and what has changed.
4. **Preview each remaining suggestion** to learn which notes it affects. For a
   split, read the Topic digest (Splitting a Topic, step 1). For the other four
   kinds:
   `node scripts/organize.mjs rewrite --vault "<vault>" --from <topic> --to <topic> --dry-run`.
   `changed[]` lists each affected note (`file`, `title`, its Topics `before`
   and `after`). Subtopics of `--from` move along with it.
   - `notEdited[]`: notes that carry the Topic but whose `tags` the command
     cannot edit safely (`tags-not-editable`). They will keep the old Topic;
     name them in the suggestion.
   - `error: "rewrite-refused"` (exit code 2): the suggestion cannot be applied
     as it stands; `problems[]` says why (`not-kebab-case`, `wrong-prefix`,
     `too-deep` when a carried Subtopic would land on a third level,
     `same-topic`, `target-inside-source`). Change it or drop it.
5. **Present the suggestions**, numbered, each with its kind, the rewrite (for
   a split: the proposed new Topics), the reason and the affected notes by title
   (for a long list the count and a few titles). Ask the maintainer to approve
   or decline each one separately.
6. **Apply each approved suggestion**, one at a time. An approved split is
   applied by re-filing its notes (Splitting a Topic, steps 2 to 5). For the
   other four kinds run the `rewrite` command without `--dry-run`. It rewrites
   the tag on every note that carries it, in the Inbox and among the filed
   notes; a note that already has the target keeps it once, and nothing else in
   a note changes. Running it twice is safe. After an approved suggestion,
   preview the later ones again if they involve the same Topics.
7. **Record each declined suggestion**:
   `node scripts/organize.mjs decline --vault "<vault>" --kind <merge|rename|nest|lift|split> --topics "<from>,<to>"`.
   Give the Topics in the order of the rewrite; for a split, the one Topic
   (`--topics "<topic>"`). The command stores the kind, the Topics and their
   note counts as of now in `.declined-suggestions.json`, next to the import
   manifest in the Inbox. A suggestion the maintainer did not answer is neither
   applied nor recorded.
8. **Report** what was applied (kind, rewrite or new Topics, number of notes)
   and what was declined.

### Splitting a Topic

A `split` is found, presented, approved, declined and skipped in the steps
above, like the other kinds. Only the way it is applied differs: each note of
the Topic is judged again.

- **Guideline, not a hard limit:** a Topic past about 25 notes (`count` in the
  Taxonomy report) is a candidate. Suggest a split only when the notes fall into
  clear groups; a large Topic about one subject stays whole.
- **The suggestion names the proposed new Topics** and the reason, with the
  number of notes in the Topic. The new Topics may be Subtopics of the split
  Topic (`topic/agents` → `topic/agents/loops`, `topic/agents/subagents`) or
  separate Topics. To propose them, read the Topic digest (step 1 below); it
  changes nothing.

When the maintainer approves a split:

1. **Read the Topic digest.**
   `node scripts/organize.mjs digest --vault "<vault>" --topic <topic>` returns
   the Inbox digest's fields for every note that carries the Topic or one of its
   Subtopics, in any folder. `file` is the vault-relative path
   (`Articles/Some Note.md`) and `tags` shows the Topics the note has now.
2. **Decide for each note** which of the new Topics it belongs to, by the rules
   of Filing step 3. Give only the Topics that take the place of the split
   Topic; the note's other Topics stay without being listed. A note that fits
   none of the new Topics may keep the split Topic: leave it out of the plan.
3. **Write the re-filing plan** in the format of the Filing plan, with `file`
   taken from the Topic digest:
   ```json
   { "notes": [ { "file": "Articles/Some Note.md", "topics": ["topic/agents/loops"] } ] }
   ```
4. **Apply it.**
   `node scripts/organize.mjs file --vault "<vault>" --topic <topic> --plan <plan.json>`,
   first with `--dry-run` to preview. On each note the split Topic (and any
   Subtopic of it the note carried) is replaced by the note's new Topics. The
   note stays in its folder and nothing else in it changes. Applying the plan
   twice is safe.
   - `refiled[]`: each changed note with its Topics `before` and `after`.
   - `kept[]`: notes of the Topic that the plan left out. They keep the old
     Topic; report them.
   - `unchanged[]`: notes that already had this outcome.
   - `notEdited[]`: notes whose `tags` the command cannot edit safely
     (`tags-not-editable`). They are untouched and keep the old Topic; report
     them.
   - `newTopics[]`: Topics the vault did not have before.
   - `error: "plan-refused"` (exit code 2): nothing changed. `problems[]` uses
     the names of Filing step 5, plus `not-found` (no note at that path) and
     `not-in-topic` (the note does not carry the split Topic).
5. **Report** the notes per new Topic, the newly created Topics and the notes
   that kept the old Topic.

## Migration

A one-time task for a vault whose notes were filed by hand into subject folders
below the folder for filed notes ("migrate my folders to Topics"). It turns each
folder into a Topic, moves every note into the one flat folder and removes the
emptied folders. Like Filing it needs no gateway, no Chrome and no running
Obsidian: read `vault`, `inbox` and `filed` from the config and skip the
bootstrap, the import and the teardown. Both commands take `--vault`, plus
`--inbox` / `--filed` when the config sets them.

1. **Read the folders.** `node scripts/organize.mjs folders --vault "<vault>"`
   returns `folders[]`: `folder`, `notes`, `otherFiles` and `sampleTitles`. Also
   run `taxonomy`, so the mapping reuses Topics the vault already has.
2. **Propose a mapping.** Every folder of the report gets exactly one treatment:
   - **Inherit**: the folder names a subject. Give it a Topic, following the
     rules for Topics under Filing. Correct the spelling instead of carrying it
     over (`PromtEngineering` → `topic/prompt-engineering`). Overlapping folders
     may share one Topic, and a folder may become a Subtopic.
   - **File individually**: the folder names a verdict, an author or a form
     (`GoodStuff`, `News`, `Papers`), or mixes subjects. Its notes go to the
     Inbox without a Topic; a Topic tag such a note already carries is removed.
3. **Get the maintainer's approval.** Show the mapping as a table (folder, note
   count, treatment, Topic) and change it until the maintainer approves it.
   Nothing moves before that.
4. **Write the mapping** as JSON to a temporary file outside the vault. `folder`
   is the `folder` value from the report, spelled exactly as it is:
   ```json
   { "folders": [ { "folder": "PromtEngineering", "topic": "topic/prompt-engineering" },
                  { "folder": "GoodStuff", "fileIndividually": true } ] }
   ```
5. **Dry-run, then apply.**
   `node scripts/organize.mjs migrate --vault "<vault>" --mapping <mapping.json> --dry-run`
   prints every move and tag and changes nothing. Summarize it (notes per
   treatment, `collisions`, `notEdited`, `keptFolders`), then run it again
   without `--dry-run`. The notes are not re-read: an inherit note gets the
   Topic added to its `tags`, unless it already carries that Topic or one of its
   Subtopics, and moves to the flat folder; images stay where they are.
   - `error: "mapping-refused"` (exit code 2): nothing changed. `problems[]`
     names each folder at fault: `not-mapped` (the mapping omits it),
     `no-such-folder`, `no-treatment`, `two-treatments`, `listed-twice`,
     `not-a-folder-name`, or a malformed Topic (`wrong-prefix`,
     `not-kebab-case`, `too-deep`). Fix the mapping and apply it again.
   - `inherited[]` and `toInbox[]`: the moved notes, each with `from` and `to`.
   - `collisions[]`: a note whose name is already taken in the flat folder or
     the Inbox (`existing` is the note that holds it), or whose move failed. It
     stayed in its folder, untouched. Report it; do not rename or overwrite
     anything yourself.
   - `notEdited[]`: a note whose `tags` would have to change but cannot be
     edited safely (`tags-not-editable`). It stayed in its folder, untouched.
     Report it so the maintainer can tidy its frontmatter by hand.
   - `removedFolders[]` and `keptFolders[]`: only an empty folder is removed. A
     kept folder lists what it still holds (`remaining`), such as a collision or
     a file that is not a note.
   - **After an interruption, apply the same mapping again.** Moved notes are
     skipped and no tag is added twice. Folders an earlier run removed come back
     as `alreadyRemoved[]`; the command remembers them in
     `.migration-state.json` in the Inbox.
6. **File the Inbox.** Run Filing (above) for the notes that were moved there.
   Run it also when every folder was inherited and the Inbox is empty: its Base
   and Taxonomy review steps are still due.
7. **Summarize**: notes per Topic, notes sent to the Inbox, folders removed, and
   every collision, note that was not edited and kept folder with its reason.

## Report statuses

| status | meaning |
|---|---|
| `imported` | new note written to the inbox |
| `skipped-existing` | URL already in the vault or import manifest |
| `skipped-thin` | wordCount below `--min-words` (video / SPA / paywall) |
| `skipped-binary` | non-HTML content type (PDF, image) |
| `skipped-duplicate` | a new note whose content matches one already in the vault/run; not written (`duplicateOf` points at the canonical note) |
| `failed` | fetch error (HTTP/DNS/timeout); retry with `--retry-failed` |
| `skipped-limit` | a new bookmark held back by `--limit` this run |

Each `imported` item also reports `path` (`rendered` or `fetched-fallback`) and an
`images` count (`downloaded` / `remote` / `dropped`). The report `meta.render`
block summarizes how many were rendered vs. fell back, and total images
downloaded vs. left remote — surface this in your summary (e.g. "42 imported
(40 rendered, 2 fetch-fallback), 130 images saved, 4 left remote").

## Flags

`--vault`, `--folder`, `--inbox`, `--dry-run`, `--limit N`, `--retry-failed`,
`--min-words N`, `--concurrency N`, `--rpc-url`, `--gateway`, `--no-render`,
`--cdp-url`, `--render-concurrency N`, `--no-dismiss-consent`, `--dup-distance N`,
`--no-content-dedup`, `--list`, `--import-ids <ids>`, `--decline-ids <ids>`,
`--reset-declined`. Run the CLI with `--help` for the full list.
`--list` classifies and prints `{ new[], counts }` without writing anything;
`--import-ids`/`--decline-ids` act on a comma-separated id set from a prior
`--list` (import wins if an id appears in both); `--reset-declined` clears every
declined entry so those bookmarks reappear as new.
`--dup-distance N` tunes the near-duplicate SimHash threshold (default 6);
`--no-content-dedup` turns the content layer off, leaving URL dedup only.

## Common mistakes

- Running with the gateway down → the CLI exits 2 with `{"error":"gateway-unreachable"|"gateway-not-synced"}`. Bring the stack up first via Workflow step 1 (`node scripts/bootstrap.mjs`); don't fabricate results.
- A bare `--folder "AI"` is **ambiguous** (an AI folder exists on the bar *and* under Mobile bookmarks) — the CLI errors with both paths. Use the full path `Mobile Lesezeichen/AI`.
- A real import mutates the vault. For an unfamiliar vault state, add `--dry-run` to the import (step 6) for a quality preview before writing.
- Transient `failed` (e.g. HTTP 429) is normal for rate-limited hosts; re-run later with `--retry-failed`.
