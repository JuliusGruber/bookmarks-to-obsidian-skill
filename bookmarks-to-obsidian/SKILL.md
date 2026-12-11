---
name: bookmarks-to-obsidian
description: Use when the user wants to import, sync, or pull their Chrome bookmarks into an Obsidian vault as full-article markdown notes — e.g. "import my AI bookmarks", "sync bookmarks to obsidian", "pull new bookmarks into the vault", "clip my bookmarked articles". Covers the AI reading folder in synced Chrome bookmarks.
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
imports the ones you keep, summarizes the JSON report, and shuts the whole stack
down when the session is finished. A "just import everything" bulk escape remains
for when you don't want to choose.

## When to use

- "import my AI bookmarks", "sync bookmarks to obsidian", "pull new bookmarks into the vault"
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
`inbox` (default `Clippings`), `gatewayEntry` (path to the gateway's built
`dist/index.js`), `chromeProfileDir` (profile folder of the dedicated Chrome;
default `chrome-profile` in the config dir), `consentedAt`.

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
  the gateway process and that Chrome — as its final step (Workflow step 8).
- **Pick-the-better:** if the render is missing, below `--min-words`, or looks
  like a consent/paywall/JS shell, the importer also raw-fetches and keeps the
  better extraction. Each `imported` item reports `path`: `rendered` or
  `fetched-fallback`.
- **Images** are harvested from the render's own network responses (authenticated,
  defeats hotlink/cookie/CORS); anything not captured is node-fetched, and
  anything still unreachable keeps its remote URL (counted as `imagesRemote`).
  They are saved to `Clippings/_attachments/` and referenced as Obsidian embeds
  (`![[name]]`) so links survive when you move notes into `Articles/…`. Tracking
  pixels (< 33px) are dropped.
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
   mention `meta.counts.declined` if it is > 0), then **tear down the stack
   (step 8) and stop**.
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
8. **Tear down the stack (session finished).** Once the work for this session is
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
