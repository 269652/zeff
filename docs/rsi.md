# RSI: the layer that improves whatever runs on Zeff

Status: 2026-12-17, phase 1 built. This page says what the layer is, how to use it from a plugin, an app, a flow or a view, and
what comes next.

## Where it sits

```
Apps       ../zeff-plugins and src/plugins: packages, blocks, flows, lambdas, manifests
  ↓ may use                                  ⇢ may also report to / ask the RSI layer directly (signals, rules, attempt())
Building   plugins that other plugins are built on (manifest `exports`, `uses`): the shared blocks, flows and
blocks     functions every app composes — written 100% in Zeff's own language, so RSI can change them
  ↓ may use                                  ⇠ RSI changes them (as data, through the gate below), it is not below them
RSI        src/rsi: a superset of the OS (@/rsi re-exports @/os) plus everything that makes Zeff better by itself
  ↓ may use
OS         src/os: rights, the app runtime, AI, the clock, the 🔔's ground
  ↓ may use
Kernel     src/kernel: storage, events, signals, clock, sandboxes, connections, secrets, the problem sink
```

- **Superset.** Code above the OS imports `@/rsi` and gets the whole OS plus the self-improvement API.
- **Decoupled.** Self-improvement mechanisms live only in the RSI layer. Kernel and OS never import it, nor the stores it makes
  something of (`@/lib/usage`, `@/lib/proposals`, `@/lib/learning`, `@/lib/problems`); `tests/layers.test.ts` checks this. They
  only **signal**: `signal({ kind, subject, ok, ms })` in `src/kernel/signals.ts`. The RSI layer listens.
- **What stays below.** The kernel keeps the problem *sink* (`recordProblem`), so a failure is kept even when the layer above is
  broken. Undo, versions and safe mode also stay below, out of the layer's reach.
- **What it may change.** Only what is built in Zeff's language: views, blocks, flows, functions, plugins. It never changes Zeff's
  own code. It never writes to the outside by itself; that stays a draft or a button for a person.

## What moved into it

| Before | Now |
| --- | --- |
| src/os/auto-fix.ts (repairs on trial) | src/rsi/auto-fix.ts |
| src/os/offers.ts (plugins' offers in the 🔔) | src/rsi/offers.ts |
| src/os/probes.ts (checks on what a plugin set up) | src/rsi/probes.ts |
| src/os/owners.ts (whose a problem is) | src/rsi/owners.ts |
| src/os/tools-to-switch-on.ts | src/rsi/tools-to-switch-on.ts |
| src/lib/problems/fix.ts (🩹, the repair assistant) | src/rsi/repair.ts |
| src/lib/work/tool-failures.ts (an agent's tool failing) | src/rsi/tool-failures.ts, on the signal `run.ended` |
| the OS's 🔔: problems, trials, tools, offers | src/rsi/attention.ts, through the OS's `attentionSources` |
| repair and offer server actions | src/rsi/actions.ts |
| Self Improvement's trail patterns | src/rsi/trail.ts |

Still below and next to move (their lower users signal first): the uses (`@/lib/usage`, it signals `use.<kind>` already), the
proposals and the learning ledger.

## The building-block layer

Above the RSI layer there is no TypeScript: apps and the building blocks they share are made of Zeff's own language (packages, view
blocks, flows, functions, manifests). So the RSI layer can **create** new blocks, mechanisms, helpers and server actions, or **change
the business logic** of existing ones — it works on them as stored parts, with the versions, undo and tests every part has.

- **Two kinds of arrow, not one.** *Uses* (a plugin calls a block, a block calls RSI's `attempt()`, an app signals or asks RSI) and
  *changes* (RSI edits a part as data). Only *uses* are layering, and `tests/layers.test.ts` checks only those. RSI changes a block;
  it never imports one.
- **A block is offered and used by name.** A plugin lists what other plugins may build on in `exports` (lambdas, flows, blocks) and what
  it is built on in `uses` ({ "kit-core": "^1.0.0" }, [manifest](plugins/manifest.md)). Installing it needs those there, in a version
  that fits; `src/plugins/workspace/uses.ts` holds the rules (pure).
- **Elements stay in the kernel, blocks are above it.** The kit's *elements* (`<graph>`, tables, flow nodes: TypeScript) are the
  kernel's. A *building block* is stored, composed from them, and changeable. Apps may use both.
- **A block's contract is its `exports`.** A change that breaks one is a new major version. A plugin pinned to `^1` keeps version 1
  until it is adapted: **an update that an installed plugin doesn't fit waits** (nothing that works breaks), and Zeff offers to adapt that
  plugin (the review queue's *Adapt*).
- **Apps may talk to RSI directly** — to report and to ask (signals, rules, `attempt()`, `improve()`). They don't edit each other.

## Changes go red first

Everything the assistant writes or changes — and what an agent that writes plugins writes — is strict TDD (`src/rsi/change.ts`; the
save tools `workspace_save_lambda` and `workspace_save_flow` go through it, the test tool is `workspace_repro_test`):

| The change is | Its first test | It passes |
| --- | --- | --- |
| a **fix** | the failure, red now | green |
| an **optimization** | the target, red now: `expect.maxMs`, `expect.maxCalls` ("ai." → 1) | green, every other test still green |
| a **refactor** | a pin of what the part does now, saved green (`mode: "green"`) | green → green |
| a **new** part | its test, saved before the part exists (red: nothing is there) | green |

No test, no change: the save is refused and says what to save first. Then the **chain** runs — the part's tests and the tests of every
part built on it (flows that run the function or call the flow, functions that call it, the tests a plugin brought), each played through
the block as it is now, not through the answers its own recording kept. What was green and is red now breaks the change: it is **put
back** and refused, naming the parts — unless the change declared it (`breaks: ["flow:x", "plugin:y"]`):

- a **declared break** is kept; each part that goes red is offered an **adapt** — its red test is the failure, the fix turns it green
  (the same loop, one level down);
- an update that breaks plugins **not installed** is not a runtime failure: their tests (the manifest's `tests`) run when they are
  installed, and one that is red is offered to be fixed right then; the plugin keeps working on the version it was built on;
- **tests are never changed** to get green: the same name again is refused (a new test gets a new name), RSI doesn't remove one (a
  person does, on the Problems page), and a guard names a change that takes a test or a check out (`guard.ts`).

A part without tests of its own is *unverified* — the answer says so and asks for tests; it is not a pass.

## Everything above the RSI layer is tested

One mechanism for functions, flows and blocks (`src/rsi/tests.ts`, `coverage.ts`):

- **Tests of a block** draw it (`workspace_repro_test`, part kind `block`): with its `params`, the `data` its view has, a `database`
  whose rows it is drawn on, or the `use` markup that draws it (a block made for a row stands in a list). What must hold: no
  mistakes in the drawing, no action a view may not do (the one rights check, `src/os/rights.ts`), `expect.contains` /
  `notContains` in what is drawn. Functions: `expect.result`, `maxMs`, `maxCalls`, made-up `secrets`; flows run dry.
- **Covered** = the part has a test and all its tests pass (part coverage). The report adds, for flows, how many steps the dry runs
  reached. Lines inside a function aren't counted (it runs in a sandbox process).
- **The report** is one function, used by all: `testReport({ plugin })` (the assistant: `workspace_test_report`; the install; `tests/plugin-coverage.test.ts`
  for every plugin of the plugins repository that offers or uses building blocks or brings tests). It is kept as the last report of its scope.
- **100% is required** of a plugin that offers or uses building blocks, or brings a `tests` file: its install is refused without a test
  for each of its functions, flows and blocks (read from its files, before anything is written), and what it brings is run once it is in.
  Everything the assistant writes needs its test first (the gate above). Other plugins are reported, not refused — until they bring
  tests or become building blocks.
- A test of what is built on a building block meets the block itself (the plugins' `exports` are played, not answered from a recording).

## A refusal by a safety check is asked of you, not given up on

An agent's action that a permission system, a safety classifier or a sandbox refuses (any provider: Claude Code's auto-mode classifier,
Codex, Copilot) isn't worked around and isn't the end of the step. The worker names it in its result (`blocked`: tool, action, why) —
and what the log shows refused is read too (`blockedOf` in after-stages.ts). The step then **waits** with the card asking:
*Approve and continue*. Approving allows exactly these actions for the step: they are told in its task as your explicit approval, and
the tools are handed to the CLI (`approvedTools`); the step runs again from its last report (*incremental*: it proves each point first
and does only what is missing or was blocked). A tool refused again after you approved it isn't asked twice — the report stands.

## What the agents lack is asked of you: set up or built

A worker names in its result what it lacked (`needs`, src/lib/work/shared.ts): `mcp` (a server to read or do something — a Figma link
it couldn't open), `tool` (one it worked around by clicking or guessing), `mirror` (context Zeff should keep from a service), `plugin`,
`app` (a view the person needs), `helper` (a building block several plugins need) — each with what, why and the link. When a run ends,
the RSI layer keeps each once per thing and project (`src/rsi/needs.ts`, counted when it comes again) and asks in the 🔔:

- **a server the presets know** (by its name or the kind of link): *Set up* adds it to the agent's program for the project's folder only
  (scope local — nothing written into the repository), the project needs it from now on, and its sign-in opens;
- **anything else**: *Build it* starts the builder (`rsi-improve`, intent `build-tool (<kind>)`): it builds it in the kit as a plugin,
  saved switched off — the 🔔 asks again to switch it on. *Not now* puts it away.

Without the agent: a ticket whose links a known server reads (a Figma design) while the program has none shows it red on the ticket's
tool lights, with *Set up* — and *Sign in* once it is added (`setUpTool`, src/plugins/work/mcp-tools.ts). The worker is told it is
missing and to name it in `needs` instead of guessing.

## The parts

**Situations** (`situations.ts`). What is going on with a part. They are read from what Zeff keeps; nothing new is recorded:

- `fails`: a part fails. From an open problem, or from the uses (a fifth of them failing, at least 3 times).
- `hangs`: a clock job runs past its limit (scheduled-tasks.ts `waitMs`).
- `slow`: on average 3 s or more.
- `tool-fails`: an agent's tool keeps failing.
- `step-failed`: a job's step failed.
- `obstacle`: an agent was blocked.
- `routine`, `back-and-forth`, `undone`, `retried`: patterns in the trail.
- `off-goal`: a goal is not held.

Each situation names its **subject**: `flow:<page>:<name>`, `lambda:<name>`, `view:<db>:<view>`, `tool:<plugin>/<tool>`,
`action:<name>`, `task:<plugin>:<id>`, `job:<row>`, `routine:…`, `pages:…`.

**Intents and their safety.** Each intent has a fixed limit on how far it may go by itself:

| Intent | What it does | Safety |
| --- | --- | --- |
| `look` | Opens where it is seen | none |
| `notify` | It is in the 🔔 | none |
| `repair` | The repair assistant on its problem (one recorded first if needed); one undo entry | trial |
| `propose`, `automate`, `build-tool`, `learn` | A proposal in the review queue. On Apply, the assistant builds it (one undo entry). A tool is saved switched off. | review |
| `escalate` | The problem goes to the developer | click |
| `retry`, `fallback` | Only inside `attempt()`. A recorded situation is not retried blindly. | click |
| `make-it-work` | retry → fallback → repair | trial |
| `improve` | The intent that fits the situation | review |

**Rules.** They are written in the RSI language (below). The rules in force come in this order: yours first (`rsi.rules.save`),
then the plugins' (`contributes.rules`), then Zeff's defaults (`DEFAULT_RULES` in rules.ts). For each situation and intent, the
first rule that says it counts.

## The RSI language

One rule per line. `#` starts a note. `compile()` turns the text into rules and gives each error with its line and column.
`evaluate()` is the interpreter: it matches the rules against the situations and returns the offers.

```
when <subject>? <situation> [<n> times] [in <n> days] [over <time>] [<n>%] => <intent>[(<arg>)] [, <intent>…]
if   …  (the same as when)
goal <subject> fails < <n>%   |   goal <subject> slow < <time>
```

```
when flow:* fails 3 times in 7 days => repair
if tool:browser-mcp/* doesnt-work => make-it-work
when action:* slow over 3s => look, propose
when facing obstacle => build-tool
when routine 4 times => automate
when undone 2 times => learn
goal flow:* fails < 10%
```

Aliases:

- `doesnt-work` and `broken` mean `fails`.
- `stuck`, `blocked` and `facing obstacle` mean `obstacle`.

The subject defaults to `*` (every part).

## Using it

**From code** (a plugin's server, the app runtime): `import { attempt, makeItWork, improve } from "@/rsi"`.

```ts
// if (doesntWork) makeItWork(): tried twice more, then a problem the rules take up (by default: the repair)
await makeItWork("flow:42:sync", () => runFlow(42));
const page = await attempt("tool:browser-mcp/open", () => open(url), { retries: 2, fallback: () => openPlain(url) });
const offers = await improve("flow:42:*");
```

Every try is signalled as `attempt.ok`, `attempt.failed` or `attempt.fallback`, with how long it took. A part that never worked
becomes a problem. The next time it works, that problem is over.

**From a flow.** Use the action `rsi.attempt` (do, with, retries, fallback, fallbackWith, otherwise, subject).

**From a view.**

- `<improve subject="flow:{{ page.id }}:*"/>` shows the offers with their buttons.
- `<data do="rsi.offers">` reads them by itself; `rsi.act` does one, only on a click.
- `rsi.rules`, `rsi.check` and `rsi.rules.save` show, check and save the rules.

**From a manifest.** Add the rules under `contributes.rules` (docs/plugins/manifest.md).

## Measured, not believed

A repair is judged outside the AI, and what Zeff does about its situations is weighed by what came of it.

- **Checked red, then green** (`verify.ts`). Before a repair, the part is asked again without doing anything for real: a flow's
  failed run again, dry, with its input; a view's template against its database; a probe. That should fail (red). After the
  change it is asked again (green). A function is only checked to load: one the AI changed stays off until you switch it on.
  The result is kept with the repair (`fix.check`).
- **The guard** (`guard.ts`). It reads the change's diffs and names what looks like hiding a failure instead of repairing it: an
  error caught and dropped, going on after an error, a throw or assertion taken out, a check, probe or test taken out, more than
  half of a part taken out. A repair the guard names is never kept by itself after its quiet week (`fix.guard`); it waits for you.
- **Up to three tries, each one archived** (`repair.ts`, `MAX_ATTEMPTS`). On trial, a try whose check still fails, or which the
  guard names, is taken back at once. A try that changes nothing doesn't count either, unless it handed the problem on (to the
  developer, or as a proposal only a person applies). The next try is told what the earlier ones did and why they didn't count. If none
  counts, the last one is taken back too, and the problem waits for someone with all tries in `fix.attempts`.
- **Repair memory** (`memory.ts`). A repair that is kept is remembered by the kind of part and the shape of its error (names and
  numbers taken out), with what the assistant said it changed. The next repair of a similar problem is told the closest ones.
  Kept in the account: the newest 100, never what a page or a message said.
- **What the rules achieved** (`effects.ts`). Each time an intent is acted on (`rsi.act`, an automatic repair), it is noted. After
  three days it counts as having helped if its situation went away, or as persisting if not. A rule's weight is
  (helped + 1) / (decided + 2). Offers of rules that helped come first; a rule decided at least 4 times with a weight under ¼
  is marked weak in `rsi.rules`. `rsi.effects` shows each rule's record; a view reads it by itself.
- **The repair benchmark** (`bench.ts`). Known faults are planted in an account of their own: a view with an element the
  language doesn't have, a function that doesn't load, a flow with an action that isn't there. Each is handed to the repair
  on trial and measured: reproduced, repaired, tries, taken back, flagged by the guard, regressed (a healthy part beside it
  broken), time. With a real AI: `npx tsx scripts/rsi-bench.mts --provider copilot` (or claude, codex, local; `--variant <file>`
  compares a repair prompt). It runs in a throwaway data folder; no AI is required over another.
- **The repairer improves itself** (`harness.ts`). The current repair prompt and a variant repair the same planted faults. If the
  variant does better (more repaired and not regressed, then fewer flagged, then fewer tries), it becomes a proposal to change
  the prompt "problem-fix". Only a person applies it, under Review.

## Benchmarks from real use

The planted faults above measure the repairer on known problems. The real ones are measured too, as Zeff is used:

- **The repair ledger** (`ledger.ts`). Every repair of a real problem, by Zeff on trial or started by a person, is noted as it
  ends: the kind of part, whose layer, a coarse class of its error (syntax, missing, type, validation, permission, timeout,
  network, quota, other), who started it, whether its check was red before and green after, the tries, those taken back or
  changing nothing, whether the guard named it, how it ended, and the time from the first occurrence. Its fate is followed
  while its problem is kept (each round of the automatic repair, on Keep and Roll back): kept, rolled back, verified by a later
  success, come back. A problem that is over is deleted after 30 days; its line stays (the newest 3000), so a report can span
  months. Anonymous by construction: never a name, a title, an error's text or what the AI said.
- **The report** (`report.ts`, the flow action `rsi.report`; a view reads it by itself). Over the last `days` or all: a summary
  (shares of red before and green after, held, came back; median times), the same by kind, error class and who started it, the
  rules' records (yours and the plugins' only numbered; Zeff's default rules with their text), and one numbered line per repair.
  Shares with nothing to divide by are null, not 0. Its field `json` is the whole report.
- **To publish it:** Self Improvement (introspection-ext) shows the report as a card and offers it with
  `<download type=json>`. Look at it, then add it to a benchmarks repository.

## Fixes as patches

Every repair that changed something — 🩹 on one problem, **Fix all** (all open problems in one session: `startProblemsFix`), Zeff's own
on trial — is kept as a **patch** (`src/rsi/patches.ts`), listed on the Problems page's **Fixes** tab with the problems it repairs, the
plugin they belong to and how it came.

- **Switch off / on.** Off undoes the fix's undo entry *inside an action that can be undone itself*: that new entry holds the state the
  fix had made, and switching on undoes it again. Every toggle is such an entry; the patch keeps the newest. For this every restore
  reports to the journal what it is about to change (pages, part versions, plugin folders, stored lambdas, blocks, plugin functions).
- **Remove.** Switched off when on, its entries let go, forgotten.
- **Held.** The entries a patch stands on are held (`holdUndo`): kept beyond the history's 40 entries and 30 days. A trial repair that is
  kept stays held for its patch; one rolled back loses its patch with it.
- **Undone elsewhere.** An entry undone in the history can't be switched on again: the patch says "taken back in the history" and can
  only be removed. The change card on the Fixes tab has no Undo of its own (`viewOnly`), so the switch stays the patch's.
- **From before.** Repairs from before there were patches are taken in once (`backfillPatches`), as far as their entries still exist.

Next (not built yet): sending a patch back to its plugin's source — a commit on a feature branch and a merge into main for a plugin
installed from a local clone or fork, a pull request on GitHub (a fork made first, in a step of its own, when you can't push) — tracked
from creation to merge, with a privacy scan before anything leaves; and a plugin update that contains the patch (or a pull request
closed without it) said as such.

## Reproduced, then repaired

A problem keeps **the situation it happened in** and **the environment** (`src/kernel/situation.ts`, `kernel/problems.ts`), so the
one who repairs it — the assistant, or the developer — reproduces it in a test first.

- **Situation.** Carried along a run (`withSituation`, an AsyncLocalStorage): a problem recorded anywhere inside keeps it. A flow's
  run adds the flow, its input and how it was started; a function's failure its event and the **recording** of what its calls got;
  a sync its job and settings; a scheduled job its id; a plugin tool the agents' failing calls (arguments and answers); a failed page
  or server call the request; what the browser reports the page and what it sent. Values under a secret's name are hidden; it is cut to
  fit (256 KB; `truncated` when anything was cut). The same failure again keeps the earlier situations too (`seen`, the last 5).
- **Environment.** Zeff's version and build, Node, the system, the time zone.
- **Recorded and replayed.** A function's calls out (fetches with their answers, Zeff functions with their values) are recorded in
  order; `runLambda(…, { replay })` answers every call from the recording — no network, nothing done, never a problem — also for a
  function that is switched off; a driver is never replayed.
- **Tests** (`src/rsi/tests.ts`, table `rsi_tests`): a function played from a recording, or a flow run dry, with what must hold.
  `workspace_repro_test` saves one only when it fails now (red — one that passes reproduces nothing); `workspace_run_tests` runs a
  part's tests. Tests stay with their part: every later repair of it runs them all.
- **The check.** `checkPart` runs a problem's tests first (those written for it and those of its part); with none, a function's
  recorded run is played again; then the checks by kind as before. A test proven red during a repair counts as the failure reproduced
  (`withProvenRed`), so a part without a check of its own is judged red → green too.
- **Strict TDD in the instructions.** 🩹 and Fix all tell the assistant: read the situation, save a failing test, repair, every test
  green — and for Zeff's own code, hand the developer the failing unit test with the report (which now carries the environment and the
  redacted situation).

## Later

- Adaptive slots: places on a page that arrange themselves from use (docs/adaptive-slots.md).
- An "✨ Improve" entry on every button, flow, view and app, without `<improve>` written for it.
- `learn` writing rules in the language itself: a rule derived from a correction, proposed for review.
- The benchmark with a real model, on a schedule, its scores kept over time; more kinds of planted faults (blocks, a flow that
  fails at runtime with a given input).
- Variants of the repair prompt written by the assistant itself, from the tries that didn't count.
- Self Improvement (introspection-ext) reads `rsi.offers` and `rsi.rules` instead of its own copy of the trail.
- The uses, the proposals and the learning ledger move into the layer once their lower users only signal.
