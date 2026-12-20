# Kernel and OS: how Zeff is layered, and how it repairs itself

Status (2026-12-13): **phases 0 to 4 are done** (see [phases 0 and 1](#done-phases-0-and-1),
[phase 2](#done-phase-2-the-kernel-extracted), [phase 3](#done-phase-3-speed) and [phase 4](#done-phase-4-the-os)); **phase 5 is
frozen** ([where it stands](#phase-5-where-it-stands)): a built-in moves only when it is changed anyway or blocks the kernel
contract ([migration policy](migration-policy.md)).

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
  ↓ may use          (the building blocks — plugins others are built on, `exports`/`uses`, docs/rsi.md — sit between the apps and RSI)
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
- **Owners.** Each problem carries `owner: { layer, plugin, version, part }`. Where the caller doesn't say, `src/rsi/owners.ts` works
  it out. The Problems page and the developer report show it.
- **Probes.** The `contributes.probes` slot ([manifest](plugins/manifest.md#probes)) is run by the clock (`src/rsi/probes.ts`,
  the scheduled task `probes`). Team setup 1.0.1 brings the seven listed above. Checks may now join with `||` as well as `&&`.
- **Drift.** `noteDrift` records a problem of kind `drift` with a sample of what came. The sample is redacted: e-mail addresses,
  tokens, values under secret-like keys and long runs of characters are removed. Jira's board list and GitLab's project list
  record it.
- **Self Improvement** reads the problems: `kit.health` lists open ones, and those waiting for a developer, as findings.
- **Repairs on trial** (`src/rsi/auto-fix.ts`, the scheduled task `auto-fix`, at most every 5 minutes per account):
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

## Done: phase 3, speed

**The harness:** `scripts/bench.mts` times the hot paths in a fresh temporary account (none of your data is read); `--live` also
asks the running Zeff for `/todos` and `/heute`. The figures below come from the code before and after, run in turns on the same
computer (one run each; the computer was busy, so compare within a row, not with other days).

| What | Before | After |
|---|---|---|
| `getPref` (set / not set) | 71–98 / 44–90 µs | 6–7 / 5–9 µs |
| `setPref` | 103–312 µs | 40–51 µs |
| `evalFormula` | 14–24 µs | 5 µs |
| `flowAction(name)` (306 actions) | 44–95 µs | 0.3 µs |
| A flow run, 40 small steps | 16–21 ms | 17–20 ms |
| A flow run, 40 steps of 2 KB | 110–153 ms | 35–50 ms |
| A row event no flow listens to (150 flows) | 0.9–1.3 ms | 3–6 µs |
| The same with your data (183 flows, a copy of the live database) | 8.6 ms | 0.03 ms |

What changed:

- **Prefs** (`kernel/storage/prefs.ts`): two statements prepared once per open database, not a query built on every call. No cache
  of values: a value written by another process (the sync host) is read as it is.
- **Formulas** (`workspace/formula.ts`): a formula's tree is parsed once and kept (the last 2000 formulas). Working a formula out never
  changes its tree. A formula that doesn't parse isn't kept. Expressions in flows (`evalExpr`) take 3–5 µs; they stay as they are.
- **Actions** (`flows/actions.ts`): `flowAction(name)` finds one action without making all of them: Zeff's own by name, then the
  installed plugins', then only the external plugin whose id the name starts with. The order is that of `flowActions()`, so the
  same action wins.
- **The journal** (`flows/store.ts`): a step adds only what is new: its journal entry and its log lines, one row each in
  `ws_flow_run_steps`. A run read back (resumed, shown, cut off) gets them merged in. When the run is saved (it waits, ends or
  fails), it is written whole and its step rows are cleared. The first step a process keeps of a run, or of a run read anew, is
  written whole too.
- **Flows by event** (`flowsMayHear`): which events any flow listens to, and for which databases. An event that no flow listens
  to goes no further, which covers most of the rows a sync writes. The list is made again when a flow is made, changed or removed,
  and at least every 30 seconds (a flow written by another process). Flows that are off, archived or in a template count too, so
  nothing that listens is missed; the full check is unchanged.
- **The People review** (`people/review.ts`): the people's pages are read once per list (`personHrefs`), at its first item. Before,
  each item read every row of the people database; that was 630–740 ms of each `/heute`.
- **Mod proxy:** nothing to do; the kernel was already exempt (phase 2).

What was left, and why:

- **Lambdas' hash:** 0.16 ms for the largest driver (Outlook, 52 KB), whose runs take seconds. A cache by the files would run old
  code if they were changed in place.
- **Views drawn only in part:** React already redraws only what changed (keyed `{{#each}}` items keep their place), and working out
  all 7 Team setup blocks takes 0.4–1.5 ms. Not worth the risk now; measured again when a view is slow.

## Done: phase 4, the OS

**One rights gate** (`src/os/rights.ts`). `whyNot(caller, action)` answers for a view by itself, a click, a flow and a lambda, with
the sentence the caller sees; `may` and `viewMay` are its yes/no.

- **Actions say who may call them from a view.** An action's `view` is `"auto"` (a view by itself: `<data do>`, a setup step's or
  a Today card's check, a probe) or `"click"` (only on a click: `<button do>`, `<on do>`). Without it, only flows and lambdas
  that were granted the action may call it.
- **The kernel's two lists are gone.** `AUTO_ACTIONS` and `USER_ACTIONS` named 63 actions of the Workspace, Jira, GitLab, Todos
  and Work in `flows/user-actions.ts`. Each of those actions now says it itself. `tests/os-rights.test.ts` keeps the old lists
  and checks that exactly the same actions are allowed, by themselves and on a click.
- **External plugins** may declare it too: a manifest's `flowActions` entry takes `view`. A view then does it as you, calling only
  that plugin function (`asYou`: the `call:<plugin>.<function>` right, for that call). An action that writes takes a click; the
  manifest check refuses `"auto"` for it.
- **Callers.** `doViewAction` (views, setup steps, Today cards, probes) and a lambda's `zeff.call` ask the gate. A flow's step
  still runs `demand` before the action (`runAction`, synchronous and on every step); the gate's `flow` answer is that same
  check, so the rule lives in one place (`flows/needs.ts`).
- **Left as they are:** a widget's grants (which databases and functions its code may reach) and Settings → Functions (what a
  plugin function may do). They are rights on data and functions, not on actions.

**The app runtime in one place** (`src/os/apps.ts`): one door to plugins and manifests, packages (install, update, roll back,
save points), part versions and undo, lambdas, flows and their actions, view actions, blocks, widgets, and the manifest slots the
OS runs (setup steps, Today cards; probes are `rsi/probes.ts`). The code stays where it grew and is re-exported, as the kernel's old
paths are. The OS's own modules (probes, automatic repairs) load the runtime through it.

**Compilers and caches.** What phase 3 made is the "JIT" this page planned: each cache is keyed by the text it compiled (a hash
of the text in effect), so a change makes a new entry and nothing has to be cleared.

| Cache | Where | Key | Cleared |
|---|---|---|---|
| View templates → node trees | `parseView` (`view-template.ts`) | the template's text | all at once past 30 |
| Formulas → trees | `parsedFormula` (`formula.ts`) | the formula's text | the oldest when full (2000) |
| A flow's row → its definition | `toFlowKept` (`flows/store.ts`) | the row as stored | all at once past 2000 |
| Which events flows hear | `flowsMayHear` (`flows/store.ts`) | the database | a flow saved or removed; every 30 s |
| Zeff's own actions by name | `flowAction` (`flows/actions.ts`) | the name | never (they don't change while Zeff runs) |
| Prefs' statements | `prefs.ts` | the database | a new connection |

Expressions in flows (`evalExpr`, 3–5 µs) and flows as plans are not compiled: measured, they cost too little to be worth it.

## Phase 5: where it stands

Built-ins become plugins composed from the kit ([runtime conversion](plugins/runtime-conversion.md)); a built-in leaves Zeff's code
once its port is 1:1 and the accounts are on it.

- **New things are built as plugins from the start.** The Compliance header (zeff-plugins/plugins/compliance): a shield in the
  header (manifest `headerItems`), its rules gathered from Confluence by a flow and the AI, Zeff's own checks of them (which AI does
  the work, that no credential reaches an AI or is written into code, that no AI agent reaches the company's systems or gets code in
  without a click, that every agent is told a rule), each with what it verified and, where Zeff can, a fix on a click; checks it
  learns later are matched to the rules by a flow (`compliance.match` → `compliance.attach`) without gathering again.
- **Every account on the ports.** At its first start with this version each account's built-ins that are still on are switched to their
  ports, as *Switch to the plugin* does (`plugins/ports.ts` `switchToPorts`, once); one that fails stays the built-in and is a
  problem. **Google Drive** waits for your click (Plugins → its card): its sign-in has to learn the new address to come back to.
- **Built-ins gone:** Lookups (its sources are the plugin's lambdas, its keys the plugin's settings with *Try TMDB* — a setting's
  `try`, a kit piece; the source list is the Workspace's). An account that still had it got the plugin at its next start, the keys
  carried over (`plugins/retired-ports.ts`, once per built-in) — the way for every built-in that goes. **Questions** (structured
  questions): the plugin fills the kernel's service `data.ask`; the views over your data stay the Workspace's
  (`workspace/data-views`: `data.views`, `data.query` for every plugin's lambdas); its prompts are its own files, pages of
  System → Prompts (manifest `prompts`, a kit piece).
- **Next:** the other built-ins leave one at a time. Most can't simply be deleted: their port still uses parts of them (the
  replies, settings pages, readers — `state.ts` PROVIDED_BY), which move into the kernel (generic) or the plugin first. Those no
  account uses go first (Outlook mail, IMAP mail, Keep, Revolut, Know, Knowledge).
- **People's core** (contacts, claims, links, circles, the graph) stays the kernel's (decided 2026-12-14): other plugins read it
  (Cases, Todos, auto-actions). Its data and reads move into `src/lib/people`; people-ext keeps the screens and the AI steps, so the
  People built-in can go ([what is left](plugins/what-is-left.md), step 5).

## Speed

The plan, as made before phase 3 (what came of it: [above](#done-phase-3-speed)).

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
| 3 ✓ | Speed: the harness, then the items above | no |
| 4 ✓ | OS: one rights table (actions declare their callers), the compilers and caches, the app runtime in one place | small |
| 5 … | Runtime conversion continued: built-ins become plugins — [where it stands](#phase-5-where-it-stands) | per plugin |

## Decisions

1. **Where to start.** Decided: phases 0 and 1 together. They make problems visible before the code is moved. The other order
   was phase 2 first, which tidies up but repairs nothing yet.
2. **How repairs happen.** Decided: automatically on trial, with a note in Today and one click to roll back. The other way was to
   ask first for every repair: with the Problems page's switch off, each repair is started by hand.
