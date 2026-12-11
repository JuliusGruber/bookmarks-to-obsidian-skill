#!/usr/bin/env node
// Organize the vault by Topic (deterministic CLI).
//
// Reports facts as JSON and carries out a plan that Claude hands it as JSON.
// It makes no decisions and calls no model, and it works through the file
// system, so Obsidian may be closed.
//
// Usage:
//   node organize.mjs <command> --vault <path> [options]
//
// See --help for the commands and flags.

import { readFile, stat } from 'node:fs/promises';
import { taxonomyReport, inboxDigest, topicDigest, applyFilingPlan } from './src/filing.mjs';
import { DEFAULT_INBOX, DEFAULT_FILED, absPath } from './src/vault.mjs';
import { DIGEST_MIN_WORDS, DIGEST_WORDS } from './src/digest.mjs';
import { applyRefilingPlan, rewriteTopic, readDeclined, declineSuggestion, SUGGESTION_KINDS } from './src/reorganize.mjs';
import { createBase } from './src/base.mjs';
import { folderReport, applyMigration } from './src/migration.mjs';

const HELP = `organize — file the notes of an Obsidian vault by Topic.

Commands:
  taxonomy               Taxonomy report: every Topic (tag under topic/) with its
                         note count and sample titles. Read-only.
  digest                 Inbox digest: title, description, source, headings and the
                         first words of every note in the Inbox. Read-only.
  file                   Apply a Filing plan: add the Topic tags and move each note
                         from the Inbox to the folder for filed notes.
  rewrite                Apply a tag rewrite (merge, rename, nest, lift): replace the
                         Topic --from by --to on every note, Subtopics included.
  declined               List the declined Reorganization suggestions. Read-only.
  decline                Record a declined Reorganization suggestion (--kind, --topics).
  base                   Create the Base for filed notes at the vault root
                         (<filed>.base) unless it exists. Never overwrites it.
  folders                Folder report for the migration: every folder below the
                         folder for filed notes with its note count and sample
                         titles. Read-only.
  migrate                Apply a migration mapping: per folder, either tag its notes
                         with a Topic and move them to the flat folder for filed
                         notes, or move them to the Inbox. Removes emptied folders.

Required:
  --vault <path>         Absolute path to the Obsidian vault root.

Options:
  --inbox <subpath>      Vault-relative Inbox folder (default: ${DEFAULT_INBOX}).
  --filed <subpath>      Vault-relative folder for filed notes (default: ${DEFAULT_FILED}).
  --plan <file|->        file: the plan as a JSON file, or - for stdin.
                         { "notes": [ { "file": "Note.md", "topics": ["topic/mcp"] } ] }
  --topic <topic>        digest, file: split a Topic. digest covers the notes of that
                         Topic (Subtopics included) instead of the Inbox; file replaces
                         it by the plan's Topics on each note, which stays in its folder.
                         The plan's "file" is then the vault-relative path from the digest.
  --dry-run              file, rewrite, decline, base, migrate: print what would happen,
                         change nothing.
  --from <topic>         rewrite: the Topic to replace, e.g. topic/looping.
  --to <topic>           rewrite: the Topic that replaces it.
  --kind <kind>          decline: ${SUGGESTION_KINDS.join(' | ')}.
  --topics <a,b>         decline: the Topics involved, comma-separated.
  --mapping <file|->     migrate: the mapping as a JSON file, or - for stdin.
                         { "folders": [ { "folder": "RalpLoop", "topic": "topic/agent-loops" },
                                        { "folder": "GoodStuff", "fileIndividually": true } ] }
  --words <N>            digest: words in each excerpt (default: ${DIGEST_WORDS}).
  --min-words <N>        digest: below this a note is marked tooShort (default: ${DIGEST_MIN_WORDS}).
  -h, --help             Show this help.

Output: one JSON object on stdout. Exit code 2 on an error or a refused plan.`;

function parseArgs(argv) {
  const opts = {
    command: null,
    vault: null,
    inbox: DEFAULT_INBOX,
    filed: DEFAULT_FILED,
    plan: null,
    mapping: null,
    dryRun: false,
    words: DIGEST_WORDS,
    minWords: DIGEST_MIN_WORDS,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => argv[(i += 1)];
    switch (a) {
      case '--vault': opts.vault = next(); break;
      case '--inbox': opts.inbox = next(); break;
      case '--filed': opts.filed = next(); break;
      case '--plan': opts.plan = next(); break;
      case '--mapping': opts.mapping = next(); break;
      case '--dry-run': opts.dryRun = true; break;
      case '--from': opts.from = next(); break;
      case '--to': opts.to = next(); break;
      case '--topic': opts.topic = next(); break;
      case '--kind': opts.kind = next(); break;
      case '--topics': opts.topics = next(); break;
      case '--words': opts.words = Number(next()); break;
      case '--min-words': opts.minWords = Number(next()); break;
      case '-h': case '--help': opts.help = true; break;
      default:
        if (a.startsWith('-') || opts.command) throw new Error(`Unknown argument: ${a}`);
        opts.command = a;
    }
  }
  return opts;
}

function print(obj) {
  process.stdout.write(`${JSON.stringify(obj, null, 2)}\n`);
}

function fail(error, detail) {
  print({ error, detail });
  process.exit(2);
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

/** Read the JSON a flag names: a file, or - for stdin. `what` is 'plan' or 'mapping'. */
async function readJsonInput(spec, what) {
  let raw;
  try {
    raw = spec === '-' ? await readStdin() : await readFile(spec, 'utf8');
  } catch (e) {
    return fail(`${what}-unreadable`, e.message);
  }
  try {
    return JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch (e) {
    return fail(`invalid-${what}`, `The ${what} is not valid JSON: ${e.message}`);
  }
}

const COMMANDS = {
  taxonomy: (vault) => taxonomyReport(vault),
  digest: (vault, opts) => (opts.topic
    ? topicDigest(vault, opts.topic, { words: opts.words, minWords: opts.minWords })
    : inboxDigest(vault, { inbox: opts.inbox, words: opts.words, minWords: opts.minWords })),
  file: async (vault, opts) => {
    if (!opts.plan) return fail('missing-plan', 'Pass --plan <file> or --plan - for stdin.');
    const plan = await readJsonInput(opts.plan, 'plan');
    if (opts.topic) return applyRefilingPlan(vault, opts.topic, plan, { dryRun: opts.dryRun });
    return applyFilingPlan(vault, plan, { inbox: opts.inbox, filed: opts.filed, dryRun: opts.dryRun });
  },
  rewrite: (vault, opts) => {
    if (!opts.from || !opts.to) return fail('missing-topics', 'Pass --from <topic> and --to <topic>.');
    return rewriteTopic(vault, { from: opts.from, to: opts.to }, { dryRun: opts.dryRun });
  },
  declined: (vault, opts) => readDeclined(vault, { inbox: opts.inbox }),
  decline: (vault, opts) => {
    const topics = (opts.topics || '').split(',').map((t) => t.trim()).filter(Boolean);
    return declineSuggestion(vault, { kind: opts.kind, topics }, { inbox: opts.inbox, dryRun: opts.dryRun });
  },
  base: (vault, opts) => createBase(vault, { inbox: opts.inbox, filed: opts.filed, dryRun: opts.dryRun }),
  folders: (vault, opts) => folderReport(vault, { inbox: opts.inbox, filed: opts.filed }),
  migrate: async (vault, opts) => {
    if (!opts.mapping) return fail('missing-mapping', 'Pass --mapping <file> or --mapping - for stdin.');
    const mapping = await readJsonInput(opts.mapping, 'mapping');
    return applyMigration(vault, mapping, { inbox: opts.inbox, filed: opts.filed, dryRun: opts.dryRun });
  },
};

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    return fail('bad-arguments', e.message);
  }
  if (opts.help || (!opts.command && !opts.vault)) {
    process.stdout.write(`${HELP}\n`);
    return;
  }
  const command = COMMANDS[opts.command];
  if (!command) return fail('unknown-command', `Expected one of: ${Object.keys(COMMANDS).join(', ')}.`);
  if (!opts.vault) return fail('missing-vault', 'Pass --vault <path>.');

  const vault = absPath(opts.vault);
  const isDir = await stat(vault).then((s) => s.isDirectory(), () => false);
  if (!isDir) return fail('vault-not-found', `No folder at ${vault}.`);

  const result = await command(vault, opts);
  print(result);
  if (result && result.ok === false) process.exitCode = 2;
}

main().catch((e) => {
  process.stderr.write(`${e.stack || e}\n`);
  fail('unexpected', e.message || String(e));
});
