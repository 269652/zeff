# Kernel and OS: how Zeff is layered, and how it repairs itself

Status (2026-12-13): **phases 0, 1 and 2 are done** (see [phases 0 and 1](#done-phases-0-and-1) and
[phase 2](#done-phase-2-the-kernel-extracted)); phases 3 to 5 follow.

Two goals:

1. **Zeff notices and repairs what breaks in the work it does.** For example, a team's process changes: Jira renames a board,
   a token runs out, GitLab moves, a repository folder is gone, an API answers in a new shape. Each of these becomes a problem
   with an owner. Zeff repairs what is written in its own language, tries the repair on trial, checks it and keeps it or rolls it back.
2. **A small, fast kernel under a flexible OS.** The kernel does the low-level work (storage, events, the clock, sandboxes,
   connections, secrets) and is optimized for speed. The OS above it holds policy and flexibility: rights, compiling and caching,
   running apps, AI, repair. Apps (plugins) sit on top and are composed from the kit.

This page builds on [the line](zeff-kernel.md#the-line): everything that page calls "kernel" stays below the plugins. This page splits
that part in two.

## Where things stand

As found before phase 1. The figures marked ✓ were checked in the code; the rest come from a map of the code and are checked when
their phase starts.

- **Dependencies point the wrong way.** ✓ 126 of the 556 files in `src/lib` and `src/db` import from `@/plugins` (statically or
  with `import()`; `tests/layers.allow.json` lists them). `db/index.ts` imports the Workspace's tables, `lib/ai` imports plugins,
  `db/accounts.ts` holds ports, and the start-up sequence runs plugin code.
- **A layering exists already, in the flows.** `flows/declare.ts` gives each action a kind: `primitive`, `read`, `command` or
  `vendor` (39 / 29 / 14 / 33 of the 115 declared).
- **Hot paths do work again and again.**
  - ✓ `getPref` makes one SQL query per call, with no cache.
  - A mod proxy wraps every exported `src/` function except `lib/kernel` and `lib/mods`.
  - `evalFormula` and `evalExpr` parse again on every call.
  - A flow's journal is rewritten whole after each step.
  - `flowAction` rebuilds about 400 actions per step.
  - Row events scan `listFlows()`.
  - Lambdas are hashed again on every run.
  - The view interpreter redraws the whole view.
- **Failures that are not recorded as problems**, so Zeff can't see them:
  - ✓ scheduled tasks only write to the console (`sync-scheduler.ts`);
  - sync steps that record themselves, and the scheduler's direct jobs;
  - a sync flow that ends "done" with `ok: false`;
  - pipelines, agents-board jobs, the Jira outbox;
  - setup checks (`checkHolds` only logs);
  - extension-point providers, plugin hooks and schedules, plugin server functions;
  - widget errors, view errors on the server, driver failures.

  Self Improvement reads `kit.health`, not `lib/problems`.
- **Rights are decided in five places:** a flow's `PERMISSIONS`, a lambda's manifest (`web`, `zeff`, `sql`, `secrets`), the
  plugin grants pref, the widget grants, and the `AUTO_ACTIONS` / `USER_ACTIONS` lists. Those two lists name plugin actions
  in the kernel.

## The layers

```
Apps       ../zeff-plugins — packages, blocks, flows, lambdas, manifests (and, over time, the vendor drivers)
  ↓ may use
OS         src/os — rights, compilers and caches, the app runtime, AI, i18n, repair
  ↓ may use
Kernel     src/kernel — storage, events, clock, sandboxes, connections, secrets, the problem sink
```

A layer uses only the layers below it. A test (`tests/layers.test.ts`) checks this. It starts with an allowlist of today's
exceptions, and the list may only get shorter.

### Kernel (`src/kernel`): small, fast, and knows no feature

- **Storage:** accounts, database handles, migrations (each layer registers its own tables), prefs with a cache that is
  cleared when a pref changes.
- **Events:** one bus for a row changed, a pref changed, a plugin switched, a problem recorded.
- **Clock:** run a job at a time, in an account. Every failure goes to the problem sink.
- **Sandboxes:** the QuickJS and worker pool, its limits, its warm pool.
- **Connections:** HTTP, MCP, the browser (CDP), git. Raw, each with a timeout.
- **Secrets:** an encrypted store. A view never gets a secret back.
- **Problem sink:** `recordProblem` and `partWentWell`, with the owner of each problem (see below).

The kernel imports nothing from `src/os` or a plugin. Speed work happens here: fewer queries, no repeated work, caches cleared by
events.

### OS (`src/os`): policy, compiling, running apps

- **One rights gate.** Every action says who may call it (a view by itself, a click, a flow, a lambda, MCP) and what it needs
  (`web`, `write`, `ai`, `send`, `secrets`). One check, `may(caller, action)`, replaces the five places above. Then a plugin's
  action declares that a view may read it, and the kernel needs no list of names.
- **Compilers and caches ("JIT").** These run on first use and are cached by a hash of what they compile:
  - view templates become node trees;
  - formulas and expressions become closures, without `eval`;
  - flows become plans;
  - the action table is built once for each set of plugins.

  A change event clears the matching entry.
- **The app runtime:** manifests, packages, versions, install, undo and trial, lambdas, widgets, blocks, and the manifest slots
  (setup steps, Today cards, probes).
- **AI, languages, and the repair shell:** problems, fix sessions on trial, safe mode.

### Apps: plugins composed from the kit

As AGENTS.md says. The flow actions of kind `vendor` (Jira, GitLab, mail drivers) move into their plugins over time. The rule in
[runtime conversion](plugins/runtime-conversion.md) still holds: 1:1 before the built-in goes.

The flows' kinds map onto the layers: `primitive` → kernel, `read` and `command` → OS, `vendor` → apps.

## How Zeff notices and repairs

1. **Close the gaps.** Every failure listed above records a problem. Logging to the console alone is not enough.
2. **Each problem has an owner:** its layer (kernel, OS, app), the plugin and its version, the part (block, flow, lambda, driver,
   step) and its ref. The owner decides who repairs it:
   - a part in Zeff's language goes to the assistant, on trial;
   - kernel code goes to the developer queue (status `developer`).
3. **Probes: a new manifest slot, `contributes.probes`.** A probe uses the same check as a setup step's `done` (`{ do, with, is }`)
   plus `every` (minutes) and an optional `fix` (a hint or a flow). The OS runs probes on the clock:
   - a probe that stops holding records a problem;
   - when it holds again, the problem is over.

   Team setup brings these probes:
   - Jira is connected;
   - each followed board can be read and has its database;
   - GitLab is signed in;
   - the cloned repositories are where Repos says;
   - the agents board is there;
   - the last Jira sync is no older than twice its interval.
4. **Drift: an answer in a new shape.** A driver or lambda that reads an outside answer records a problem with a short, redacted
   sample of what it got (tokens and e-mail addresses removed). The Jira boards step's "d.map is not a function" would have
   arrived with the envelope it could not read.
5. **The repair loop:**
   1. The assistant gets the part's source, the error and the sample.
   2. It changes the part on trial (Self Improvement's trial and undo).
   3. The probe runs again.
   4. If it holds, the repair is kept and noted. If not, it is rolled back and you are asked.
6. **Self Improvement reads `lib/problems`**, not only `kit.health`.

## Done: phases 0 and 1

**Phase 0, the guardrails.**

- `src/kernel/index.ts` and `src/os/index.ts` are the two layers' surfaces. They re-export from where the code lives today.
- `tests/layers.test.ts` checks three things:
  - the kernel imports nothing of the OS or a plugin;
  - the OS imports only the kernel and the Workspace's runtime (`@/plugins/workspace/…`, `@/plugins/state`);
  - the files in `src/lib` and `src/db` that still reach up are exactly those in `tests/layers.allow.json`.

  A new file reaching up fails the test. A file that stops reaching up must be taken off the list. `npx tsx tests/layers.scan.ts
  --write` writes the list again.

**Phase 1, self-repair coverage.**

- **Gaps closed:**
  - ✓ a scheduled task that throws (a plugin's or Zeff's own) records a problem of kind `task`;
  - ✓ the scheduler's direct jobs record a `sync` problem;
  - ✓ a sync flow that ends done with `ok: false` records a `sync` problem (ref `flow:<name>`);
  - ✓ a setup step's or Today card's check whose action throws records a `probe` problem.

  Each closes by itself when the part runs well again.
- **Owners.** Each problem carries `owner: { layer, plugin, version, part }`. Where the caller doesn't say, `src/os/owners.ts` works
  it out. The Problems page and the developer report show it.
- **Probes.** The `contributes.probes` slot ([manifest](plugins/manifest.md#probes)) is run by the clock (`src/os/probes.ts`,
  the scheduled task `probes`). Team setup 1.0.1 brings the seven listed above. Checks may now join with `||` as well as `&&`.
- **Drift.** `noteDrift` records a problem of kind `drift` with a sample of what came. The sample is redacted: e-mail addresses,
  tokens, values under secret-like keys and long runs of characters are removed. Jira's board list and GitLab's project list
  record it.
- **Self Improvement** reads the problems: `kit.health` lists open ones, and those waiting for a developer, as findings.
- **Repairs on trial** (`src/os/auto-fix.ts`, the scheduled task `auto-fix`, at most every 5 minutes per account):
  - only problems an app owns: a plugin's flow, lambda, view, widget or probe, and drift. Kernel code stays with the developer;
  - at most 3 a day. A problem tried in the last 24 hours is not tried again, nor one an automatic repair failed on;
  - the change is held in the undo history. A note in Today and in the header's bell says what changed, with *Keep it* and
    *Roll back*;
  - a probe's repair is checked at once: the probe runs again, and if it fails the change is rolled back. If the problem comes
    back later, it is rolled back too. After 7 quiet days it is kept;
  - a switch on the Problems page turns it off. Safe mode stops it too.
- **Rights, a first step.** The header's bell lists the flows that ask for permissions they don't have. *Grant all* gives each
  what it asks for, in one step that can be undone.

**Still open:** pipelines, agents-board jobs and the Jira outbox; extension-point providers, plugin hooks and plugin server
functions; sync steps that record themselves; widget and view errors on the server; the other drivers' reads. The five places
that decide rights stay until phase 4.

## Done: phase 2, the kernel extracted

**The code moved to `src/kernel`.** Each old path re-exports the new one, so nothing that imports it had to change:

| Part | Now | Was |
|---|---|---|
| Storage | `storage/db.ts`, `storage/accounts.ts`, `storage/prefs.ts`, `storage/engine/*` (SQLite / PostgreSQL) | `src/db/index.ts`, `src/db/accounts.ts`, `src/lib/prefs.ts`, `src/lib/kernel/db/*` |
| Events | `events.ts` | `src/lib/events.ts` |
| Secrets | `secrets.ts`, `seal.ts` (the key beside the data) | `src/lib/secrets/store.ts`, `seal`/`unseal` in `src/lib/ext/plugin-settings.ts` |
| Clock | `clock.ts` (new) | the loops in `src/lib/sync-scheduler.ts` |
| Sandboxes | `sandbox/quickjs.ts` | `src/plugins/workspace/flows/sandbox.ts` |
| Connections | `connections/mcp-stdio.ts`, `chrome.ts` (the automation Chrome), `git.ts`, `exec.ts` | `src/lib/mcp/stdio.ts`, part of `src/plugins/drivers.ts`, `src/lib/git.ts`, `src/lib/exec.ts` |
| Problem sink | `problems.ts` | `src/lib/problems/index.ts` |
| Texts | `words.ts` (new: the kernel's `t`, told the language by `lib/i18n/server`) | `t` from `src/lib/i18n/server.ts` |
| Safe mode, start guard, contract, release, keep-awake | `safe-mode.ts`, `boot-guard.ts`, `contract.ts`, `release.ts`, `keep-awake.ts` | `src/lib/kernel/*`, `src/lib/keep-awake.ts` |

**The kernel no longer reaches up.**

- **Tables:** the database knows no plugin. A layer registers its own tables (`registerTables`), and every database that opens gets
  them, also one already open. The Workspace registers its tables in `plugins/workspace/ddl.ts`. The old path `@/db` loads that
  registration, so everything that opens the database through it has them, as before.
- **The clock** (`kernel/clock.ts`) knows no feature. `every(id, { ms, firstAfterMs }, run)` runs turns one after the other. A turn
  that throws is a problem (`clock:<id>`), and the next turn comes all the same. Before, one exception could stop the minute's
  loop for good.
- **The scheduler is the OS's** (`os/scheduler.ts`): once a minute the plugins' tasks, then the syncs due, then the sources' health
  every 5 minutes; every 5 seconds the fast tasks.
- **The plugins register their jobs.** Each brings its periodic sync in a `sync-job.ts` (the point `core.syncJobs`), in the order
  the scheduler had them, gated by the same `stepAvailable`. Outlook, WhatsApp, Signal, Google Calendar and Google Drive got a
  `server.ts` for it. The Workspace's flow watches are its fast scheduled task. Zeff's own jobs (the news, the mounted
  integrations' steps, reminders, calendar todos) are contributed under `core:`.
- **Mods don't hook the kernel** (`scripts/mods/analyze.cjs`), as `lib/kernel/` before; this is also the speed item "the kernel is
  exempt". No installed mod hooked a moved function.
- **The kernel loads from the bottom up.** No import cycle may pass through `src/kernel` or an old path that re-exports it
  (`tests/layers.test.ts`). The first build of phase 2 failed on one: the accounts imported `lib/i18n/server`, which imports the
  accounts and the prefs back through their old paths, and a module above read `currentAccountId` before it was there ("Cannot
  access … before initialization"). The kernel's texts now come from `kernel/words.ts`: `t("…")` as everywhere, in the account's
  language once `lib/i18n/server` has loaded and told it how (`setTranslator`), English before that.

`src/lib/sync-scheduler.ts` is gone (only the start imported it), so the list in `tests/layers.allow.json` is down to 125.
`tests/kernel-clock.test.ts` checks the clock, the fast lane, the sync jobs and their order, the table registry, and that the
old paths answer with the kernel's code.

## Speed

First a benchmark harness, so every change is measured. It times:
- `/todos` rendered;
- one flow step;
- a thousand `getPref` calls;
- the Team setup blocks drawn;
- a lambda, cold and warm.

Then the items in order of their measured gain:

- **Prefs:** a cache per account, cleared by `setPref` and by the event.
- **Actions:** the action table built once for each set of plugins.
- **Formulas and expressions:** an AST cache (LRU, by their text).
- **Flows:**
  - the journal appended to, one row per step, not rewritten whole;
  - flows indexed by trigger, so a row event looks them up by its database.
- **Mod proxy:** the kernel is exempt; the proxy sits only where the OS and apps meet.
- **Lambdas:** the hash taken at install, not on every run.
- **Views:** drawn again only in part. This is the biggest change, so it comes last.

## Phases

Each phase ships on its own: tests green, deployed, nothing lost (the 1:1 rule).

| Phase | What | Changes behaviour |
|---|---|---|
| 0 ✓ | Guardrails: `src/kernel` and `src/os` with re-exports, the layer test with its allowlist, this page, the map confirmed | no |
| 1 ✓ | Self-repair coverage: the gaps closed, owners on problems, the `probes` slot and its clock, Team setup's probes, drift samples in the Jira and GitLab drivers, Self Improvement reading problems, repairs on trial | yes — more is seen |
| 2 ✓ | The kernel extracted: storage, events, clock, sandboxes, connections, secrets, problems moved to `src/kernel` (old paths re-export); plugins register their jobs, and the scheduler no longer calls into them | no |
| 3 | Speed: the harness, then the items above | no |
| 4 | OS: one rights table (actions declare their callers), the compilers and caches, the app runtime in one place | small |
| 5 | Runtime conversion continued: built-ins become plugins | per plugin |

## Decisions

1. **Where to start.** Decided: phases 0 and 1 together. They make problems visible before the code is moved. The other order
   was phase 2 first, which tidies up but repairs nothing yet.
2. **How repairs happen.** Decided: automatically on trial, with a note in Today and one click to roll back. The other way was to
   ask first for every repair: with the Problems page's switch off, each repair is started by hand.
