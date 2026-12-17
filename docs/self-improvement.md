# Self improvement: how Zeff repairs and improves itself

Status: 2026-12-13. Zeff is alpha software. This page says what is built, links to where it is built, and says plainly what is
not built yet.

Zeff is a personal work OS that runs on your computer. While it runs, it can repair and improve itself: it notices what breaks
and what gets in your way, proposes a change, builds it on trial, and keeps it or takes it back. This page explains how that
works, why Zeff is built this way, and how it compares with current research on self-improving software.

Contents:

- [In short](#in-short)
- [Why: a program you can change without a new version](#why-a-program-you-can-change-without-a-new-version)
- [Building an OS](#building-an-os)
- [The building kit](#the-building-kit)
- [Behaviour analysis](#behaviour-analysis)
- [Error reporting](#error-reporting)
- [Pitching](#pitching)
- [AI-detected optimizations](#ai-detected-optimizations)
- [Safety and consent](#safety-and-consent)
- [Where research stands, and where Zeff stands](#where-research-stands-and-where-zeff-stands)
- [Read more](#read-more)

## In short

```
 notice                   understand                propose                try                    decide
 ───────────────────────  ────────────────────────  ─────────────────────  ─────────────────────  ──────────────────────
 what you use: names      the usage digest:         a pitch you refine,    the assistant builds   you: Keep it or
 and counts               unused, failing, slow,    or a repair of the     it on trial, as one    Roll back; a probe
 problems with an owner   repeated by hand          broken part            change you can undo    and whether the
 probes, drift samples    kit.health, the owner                                                   problem comes back
```

- **What can change by itself:** only parts written in Zeff's own language — views, blocks, flows and functions (lambdas) — of
  apps. Zeff's own TypeScript (the kernel and the OS) is left to a developer. (A [mod](mods.md) can change Zeff's own code
  for your case, but only when you ask for it and switch it on, and never the kernel.)
- **Who decides:** you. New things are built only on your click. Repairs of a broken app part may start by themselves, but
  always on trial, with one click to take them back, and a switch to turn them off.
- **What the AI is told:** for improvements, names and counts of what you use, never what your pages say. For a repair, the
  broken part, its error and its log.

## Why: a program you can change without a new version

Most programs change only when their makers ship a new version. Zeff splits itself in a different way:

- **A small kernel** (split below into the kernel and the OS) holds the generic capabilities: storage, running and checking
  code, rights, drivers and connections, the elements of the kit, and the repair shell.
- **Everything else is a plugin composed from the kit:** Workspace databases and pages, views and blocks in Zeff's view
  language, flows, small sandboxed functions (lambdas), a manifest (`zeff-plugin.json`) and its texts. Zeff reads a plugin
  while it runs; nothing of it is compiled into Zeff.

Because of that split:

- the AI changes the same parts you can change, with the same tools and under the same rights;
- every part keeps its earlier versions, so any change can be taken back;
- when the kit lacks something, the kit grows by a generic piece that any plugin can use, never by a screen written for one
  feature;
- a rebuild is 1:1: a built-in feature goes only when its plugin does everything it did.

The rule is written down in [the line](zeff-kernel.md#the-line). [Zeff in Zeff](zeff-in-zeff.md) tells how far it got. Flows,
widgets and Notebook cells are Turing-complete within limits (a flow: depth 5, 500 steps); the view language is declarative on
purpose. The point of this is that the AI can build complex things on the fly, from pieces that are generic and checked.

## Building an OS

Zeff is layered like an operating system ([kernel and OS](kernel-and-os.md)):

```
Apps       the plugins: packages, blocks, flows, lambdas, manifests
  ↓ may use
OS         src/os: rights, compilers and caches, the app runtime, AI, languages, repair
  ↓ may use
Kernel     src/kernel: storage, events, clock, sandboxes, connections, secrets, the problem sink
```

- **The kernel** is small and fast, and it knows no feature. It stores, runs jobs on the clock, runs sandboxes, holds
  connections (HTTP, MCP, the browser, git) and secrets, and records problems.
- **The OS** holds policy: one rights gate, the caches of parsed views, formulas and flows, the app runtime (manifests,
  packages, versions, install, undo and trial), the AI, and the repair shell.
- **The apps** are plugins composed from the kit. They live in the [plugins repository](https://github.com/269652/zeff-plugins).

**The layer test.** `tests/layers.test.ts` checks that a layer uses only the layers below it, and that no import cycle runs
through the kernel. It started with a list of the old exceptions: 126 files in `src/lib` and `src/db` that reached up into a
plugin. The list may only get shorter; it holds 125 today.

**The kernel contract.** `src/kernel/contract.ts` lists what the kernel promises to everything above it
([kernel contract](kernel-contract.md)). On 2026-12-03 that was 34 extension points, 40 kinds of manifest contributions,
172 view-language elements, 18 kinds of flow steps and 27 permissions a flow can ask for. `tests/kernel-contract.test.ts`
compares the list with the code in both directions, so the contract never changes by accident. Something is removed only
after a deprecation, once the package tests show that nothing installed uses it.

**The phases.** Each one shipped on its own, with nothing lost:

| Phase | What | State |
| --- | --- | --- |
| 0 | Guardrails: the two layers' surfaces, the layer test | done |
| 1 | Self-repair coverage: failures recorded as problems, owners, probes, drift samples, repairs on trial | done |
| 2 | The kernel extracted to `src/kernel`; plugins register their own jobs | done |
| 3 | Speed: a benchmark harness, then the hot paths | done |
| 4 | The OS: one rights gate, the compilers and caches, the app runtime in one place | done |
| 5 | Built-ins become plugins composed from the kit | under way |

**Built-ins leaving for their plugins.** 32 built-in plugins have a port in the plugins repository (`src/plugins/ports.ts`).
At its first start with the current version, each account is switched to the ports of the built-ins it still has on (where
the port is in the plugins folder), with their settings carried over. One that fails stays the built-in and is recorded
as a problem. Google Drive waits for your click, because its sign-in has to learn a new address. Lookups and Questions
are gone from Zeff's code: an account that had one got its plugin at its next start, Lookups' keys carried over encrypted
(`src/plugins/retired-ports.ts`). Questions showed the pattern for a feature whose data stays shared: the views over your
data stayed in the Workspace for every plugin, and the plugin fills a kernel service (`data.ask`). The others follow one at a time; many still lean on parts of their built-in,
which move first ([runtime conversion](plugins/runtime-conversion.md)).

This matters for self improvement: every feature that moves above the line becomes something the assistant can read, repair
and change on trial. What stays below the line only a developer can repair.

**Speed.** Phase 3 measured before it changed anything (`scripts/bench.mts`, in a fresh temporary account). Some results:

| What | Before | After |
| --- | --- | --- |
| Reading a preference | 71–98 µs | 6–7 µs |
| A row event that no flow listens to | 0.9–1.3 ms | 3–6 µs |
| A flow run of 40 steps of 2 KB each | 110–153 ms | 35–50 ms |

The rest of the figures, and what was left alone and why, are in [phase 3](kernel-and-os.md#done-phase-3-speed).

## The building kit

Everything a plugin is made of, and everything the AI builds with:

| Piece | What it is |
| --- | --- |
| Databases and pages | Workspace databases with fields and views, pages with text; each keeps its versions |
| The view language | Templates of about 170 elements: layout, text, lists, tables, charts, graphs, chats, uploads, dialogs. `<data do="…">` reads, `<button do="…">` acts on a click |
| Blocks | Named view parts a package ships and others reuse (`<use block="…"/>`) |
| Flows | Steps: actions, branches, loops, sub-flows, AI steps, scripts. Started by hand, by the clock or by an event |
| Lambdas | Small JavaScript functions. Each runs in a Node process of its own: it reads only its folder, reaches only the domains it names, calls only the Zeff actions it names, with a memory and a time limit |
| Packages | Versions, requirements, data migrations, tests that ship with them, history with roll back |
| The manifest | `zeff-plugin.json`: what a plugin contributes and what it asks for |

A block is plain text. This one, from the Team setup plugin, is a step of the setup assistant:

```html
<data name="b" do="workspace.agents-board"/>

{{#if not data.b}}
<spinner/>
{{#else}}
<section card=true>
  <col gap=3>
    {{#if data.b.board}}
    <text>Your agents board: <a href="{{ data.b.board.href }}">🤖 {{ data.b.board.title }}</a></text>
    {{#else}}
    <row><button do="workspace.make-agents-board" label="🤖 Make the agents board" variant=primary/></row>
    {{/if}}
    <b>An agent starts on a ticket only when you send it:</b>
    <use block="team-setup.how-it-works"/>
  </col>
</section>
{{/if}}
```

**Manifest slots.** A plugin says in its manifest where its parts go ([manifest](plugins/manifest.md)). The ones that matter
here:

- `apps`: a menu entry that opens a page its package brings;
- `setupSteps` and `todayCards`: steps of the setup assistant and cards on Today, each a block;
- `headerItems`: a button in the header that opens a block;
- `offers`: something done for you on one click, offered in the 🔔 while its check holds (taken, or put away with "Not now");
- `probes`: checks the clock runs again and again (see [error reporting](#error-reporting));
- `settings`: a settings form, secrets kept encrypted, and a `try` button that checks a setting with one click;
- `services`: a lambda that fills a fixed place of the kernel (`web.search`, `bank.statement`), whichever plugin answers;
- `prompts`: AI prompts as pages under System → Prompts, which you can change and reset;
- `aiTasks`: named AI tasks, each with its own backend and model in Settings → AI;
- `flowActions`, `lambdas`, `tools`, `locales`: actions for flows, functions, tools for the AI, texts per language.

**What the AI is told about the kit.** A part built on the fly is only as good as what its author knows
([what whoever builds is told](zeff-in-zeff.md#what-whoever-builds-is-told)):

- `kit.catalog` lists what can be built right now: every action with what it needs, the kinds of flow steps, the
  permissions, the view language's tags, field types, functions, apps, the AIs, and this computer (Docker, programs found).
  The assistant is told to read it before it pitches or builds something big, and to build only from what it lists.
- The references the AI reads are made from the code: a tag, a step or a permission added to Zeff is in them at once.
- An attribute a tag doesn't take is reported with its line and a guess ("Did you mean …?"), to whoever wrote it.
- A package's view check draws the view on the rows its install made, so a mistake shows before you open the page.

## Behaviour analysis

Zeff can only suggest what would help if it knows what you use and what stands in your way. So it notes that, in a narrow
way ([what Zeff notes about its own use](usage.md)).

**What is noted:** one row per use, in the account's own database on this computer, sent nowhere. A row holds when, the
kind (`page`, `flow`, `lambda`, `action`, `tool`, `ai` or `error`), the thing's name, the number of a Workspace page it ran
from, what started it (a click, a view, the clock, an agent …), how long it took and whether it went through. A page's time
counts only while its window is visible and you were active in the last two minutes.

**What is never noted:** what a page showed, a title, a text, a row, a mail, a file; what you typed or searched for; what a
flow, function or tool was given or answered; the text of an error. Of an address only its route is kept.

**How long, and the switch:** single uses 90 days, day totals two years. *Settings → What leaves this PC → What Zeff notes
about its use* switches it off, shows everything that is kept, and deletes it.

**Who reads it:** that page, a flow you granted the two tables, and a plugin's lambda that names them. An AI sees any of it
only when such a flow puts it in a prompt, and every prompt is listed under *What went to the AI*.

**The Self Improvement plugin's digest.** Its lambda
([introspection-ext](https://github.com/269652/zeff-plugins/tree/main/plugins/introspection-ext)) turns those counts into
findings, over the last 7, 30 or 90 days. The thresholds sit at the top of one file and can be changed:

| Finding | When |
| --- | --- |
| Unused | In the menu or at the Workspace's top, not opened once in the days looked at |
| Failing | Failed at least twice, and in at least a fifth of its runs |
| Slow | A view waited for it at least 5 times, 1.5 s or more on average |
| Repeated by hand | Clicked 5 times or more a day, on at least 3 days |

It also shows when in the day you work. What is slow or fails on one page becomes a small hint on that page.

**Your decisions on AI proposals.** A feedback ledger keeps one row per decision you make on something an AI step proposed:
a todo done or dropped, a booking taken over or skipped, a person's name accepted or rejected. From it, Settings → AI shows
how useful each AI step is (its acceptance over 7, 30 and 90 days, and the trend). When you reject the same kind of mail from
the same sender three times within 90 days, and accept none, Zeff proposes a rule; only you make it one. Such a rule never
holds back a must-do mail, a chat or a question to you (`src/lib/learning/rules.ts`).

**Evals, for developers.** Before a change to an AI step's prompt ships, it can be run against your own past decisions:
anything the old prompt found that the new one misses fails the eval ([evals](evals.md)).

Zeff trains no model on your data. The analysis is counting and thresholds; an AI only comes in to say what the numbers
could mean.

## Error reporting

**The problem sink.** Whatever goes wrong is recorded once, with what is needed to repair it (`recordProblem` in
`src/kernel/problems.ts`): which part, where it is seen, the error, its stack and log. The same part failing the same way
counts up instead of making a new row. When the part runs well again, the problem closes by itself.

- **Kinds:** a flow, a function (lambda), a view, a widget, a sync, a page or server call that crashed, an agents-board job,
  a task on the clock, a probe, drift, other.
- **States:** open, being fixed, fixed (open again if it comes back), for the developer, dismissed, gone.

**Owners.** Each problem has an owner: its layer (kernel, OS or app), the plugin and its version, and the part. Where the
code that records it doesn't say, `src/rsi/owners.ts` works it out. The owner decides who repairs it: an app's part goes to
the assistant; Zeff's own code goes to the developer.

**Probes.** A plugin can declare checks on what it set up ([probes](plugins/manifest.md#probes)): Jira answers, each followed
board can be read, the cloned repositories are where they should be. The clock runs them (`src/rsi/probes.ts`), every 5 to
1440 minutes. A probe that stops holding records a problem with what it checked and the fix in words; when it holds again,
the problem is over. A probe may only call an action that a view may do by itself, so it never changes anything.

**Drift.** When an outside answer comes in a shape a part didn't expect, the part records a problem with a short sample of
what came. The sample is redacted: e-mail addresses, tokens, values under secret-like keys and long runs of characters are
taken out.

**The Problems page.** In the menu, with the number of problems that need someone beside it. **🩹 Fix with AI** (there, on
the error page and under a broken view) hands a problem to the Workspace assistant. It changes the smallest thing that
repairs it, in what was built in Zeff, as one change you can undo. The rules it gets are themselves a page under System →
Prompts, so how Zeff repairs itself can be changed like any prompt (`src/rsi/repair.ts`).

- **What the assistant may not change itself, it proposes.** A prompt page or a jobs board's agent settings wait under Review
  for a person to accept (`src/plugins/workspace/change-proposals.ts`). So no page, mail or ticket the AI reads can talk it
  into rewriting its own rules.
- **What only Zeff's own code can repair** goes to the developer: the assistant writes what it found, where, and the change
  it suggests, and the Problems page lists it under *For the developer* with a report to copy.

**Repairs on trial, started by Zeff** (`src/rsi/auto-fix.ts`). Every few minutes Zeff looks at the open problems. A part
written in Zeff's language that an app owns (a flow, a lambda, a view, a widget, a probe) is handed to the assistant:

- one at a time, at most 3 a day, never one tried in the last 24 hours or one an automatic repair already failed on;
- what it changes is held in the undo history, and a note in Today and in the header's bell offers *Keep it* and *Roll back*;
- a probe's repair is checked at once: the probe runs again, and if it still fails, the change is rolled back;
- if the problem comes back later, the change is rolled back and the problem waits for you;
- after 7 quiet days the change is kept;
- a switch on the Problems page turns it off; safe mode stops it.

**Safe mode.** One switch for everything stored (`src/kernel/safe-mode.ts`): no mod runs, every external plugin reads as
off, nothing starts by itself. Your pages, their history, roll back and the AI still work, which is how you repair what
broke. After two starts in a row that never got through, Zeff comes up in safe mode by itself and names the step it stopped
in (`src/kernel/boot-guard.ts`).

**Not covered yet:** some failures still only reach the log. [Phase 1](kernel-and-os.md#done-phases-0-and-1) lists the gaps
that were closed and those still open.

## Pitching

The Self Improvement plugin turns findings and wishes into changes, with you
([built on the fly](zeff-in-zeff.md)). Its page is in the menu.

1. **Suggest.** Every Monday at 08:00, and when you ask, it gives the AI a short brief of names and counts and asks for at
   most five improvements the numbers really support. Each has a kind (a setting, a change to a page or flow, an
   automation for something clicked again and again, a new app, a clean-up), why (the numbers), what would be done, and the
   effort. Every morning at 07:30 it also reads `kit.health` (flows that fail or wait for a permission, functions the AI
   wrote that are still off, apps whose own checks fail, open problems) and turns that into repairs. Both wait in the review
   queue on Today: *take it on*, *later* (three days) or *dismiss* (never suggested again).
2. **Pitch.** On a suggestion, a repair, or what you type under *Something you need?*, the AI says what Zeff would build: what
   you see, what it keeps, what runs by itself, what it would ask to be allowed, what it leaves alone, and what is still
   open. It is given the kit as it is on this computer, so it pitches only what can be built here. Nothing is built yet.
3. **Refine.** You answer its questions or add wishes. It pitches again, as often as you like.
4. **Try it.** The order for the assistant is shown word for word. You confirm, and the assistant builds it with the kit:
   pages, databases, views, flows. The result is **on trial**: you see what it said, a link to what it made, and the change
   card, which lists every page, view, flow and function it made or changed, line by line.
5. **Steer.** You say what should be different. The assistant changes what it built instead of building anew, and its changes
   join the same trial.
6. **Keep it, or Roll back.** *Keep it* ends the trial. *Roll back* takes the whole trial back, the first build and every
   change steered into it, in one click. The pitch stays, so you can say it differently and try again.

The kernel pieces under it are generic, and no plugin is named in them:

- the flow action `assistant.run` hands a request (at most 4000 characters) to the assistant. It needs the flow's
  permissions `assistant` and `ai`, never runs in a dry run, and an assistant can't start it, so it can't loop;
- `hold` keeps the run's undo entry past the history's usual 40 entries and 30 days, until it is kept or undone; `into`
  adds a later run's changes to that entry, which is how a trial is steered;
- a function the AI writes is held: nothing runs it until you switch it on;
- a flow the AI makes gets no permissions: it only reads until you grant what it asks for on its page;
- what was built can be wrapped into a plugin of its own, written switched off.

## AI-detected optimizations

What Zeff detects today, and what is still to come.

**Detected today:**

- **Unused, failing, slow, repeated by hand:** the digest's findings above, found by counting. The AI is then asked what to
  do about them and answers with suggestions of five kinds: a setting (hide what is never opened, put first what is used
  most), a change (a slow view, a failing flow, two pages always opened together), an automation (a click done day after day,
  done by the clock or an event instead), a new app, a clean-up.
- **What stands in the way of what is built:** `kit.health` every morning, as repairs.
- **What breaks:** problems, probes and drift, repaired on trial as described above.
- **AI steps that make noise:** the feedback ledger's quality figures, and rules proposed from repeated rejections (both
  counted, without an AI).

**Not built yet, said plainly:**

- Zeff does not tune its own kernel or OS. The speed work of phase 3 was done by developers with a benchmark harness. What
  the app detects is slowness you feel (a view that waits 1.5 s or more), and the answer to it is a pitch.
- Zeff does not yet measure whether a kept change helped: it does not compare use before and after a trial.
- Suggestions come once a week or when you ask; they are not made while you work.
- The findings are counts and fixed thresholds. There is no learned model of your behaviour.

## Repair measurements

`kit.health` reports `repairs` across retained account problems, independent of the `days` filter for flow runs.
`changes` counts tracked assistant changes with an undo entry, including retries, not proposals or developer handoffs.
`verified` requires a subsequent success reported by the same part, no recorded rollback and no further occurrence.
`medianToSuccessMs` measures first occurrence to that success. `verifiedShare` divides verified by all retained problems.
`regressed` counts changes whose failure count increased, even after rollback; `regressionShare` divides by changes.
Empty ratios and medians are null. Older repairs lack the baseline and are not counted as changes.
Recovery counts only the latest change per problem. Superseded changes keep their timestamps and recurrence flag
for the lifetime of the problem; no text or run inputs are archived. A successful run need not
exercise the original input, and a recurrence is not proof the change caused it.

## Offer measurements

`kit.health` also reports `offers`: how the proposals of flows (sources `kit.…`) fared, from the proposals store's times and
identifiers only, never what an offer says. A proposer may give `observedAt` with `proposal.put` or `proposal.sync`: when
what the offer is about was first noticed. The earliest time given is kept; a later one never moves it, and one more than a
minute ahead of now is ignored. `kit.health`'s findings carry it (a problem's first time, the first failed run in the
window, when a function was held, when an app's checks ran; a flow waiting for permissions has none), and
Self Improvement's repair check passes it on.

- `medianObservedToOfferMs`: from that time to the offer. Offers without a time are counted in `offers` but are no
  sample; a time given only after the offer was made is no sample either. No sample: `null`, never 0.
- `acceptedShare`: accepted / (accepted + dismissed). `medianOfferToDecisionMs`: from the offer to your word on it; an
  expired offer was never decided.
- `afterAccept`: every `proposal.sync` is noted as a run of its source. An accepted offer its source names again after
  you accepted is `persisting` (the change didn't help, or was rolled back); one a later run no longer names is `resolved`;
  with no run since, `unknown`: too early to tell, not "no improvement".
- `sources`: the same counts per source.

Limits: offers are kept for good, so the numbers cover all retained proposals, not the `days` filter. A re-opened
offer keeps its first offer time. "Resolved" means the detector stopped finding it, which is not proof the change fixed
it.

## Safety and consent

Problem repairs and `assistant.run` use the builder role in the rights gate. Only built-in Workspace tools
are considered. Writes are limited to an explicit list of kit editing, proposal and problem-reporting tools.
The builder can inspect versions but cannot manage save points, roll back packages, restore versions or run
a flow without `dry: true`. The ordinary interactive chat and external MCP clients are separate entry points.

| Runs by itself | Needs your click |
| --- | --- |
| Noting names and counts of use (on by default, one switch) | Building anything new (*Try it*) |
| Probes, and recording problems | Keeping or rolling back a trial (or 7 quiet days for an automatic repair) |
| Weekly suggestions and the daily check, as proposals (with Self Improvement on) | Switching on a function the AI wrote |
| Repairs of broken app parts, on trial (one switch turns them off) | Granting a flow what it asks for |
| | Applying a change to a prompt or to the agents |
| | Sending a message, a comment or a booking |

- **What the AI is told.** For suggestions and pitches: names and counts, page names (never their text; secret pages left
  out), and what you wrote. For a repair: the part, its error and its log. Every prompt is listed under *What went to the AI*.
  Your data boundaries hold back what you marked, as with every prompt.
- **Undo.** Every change the assistant makes is one entry of the undo history, shown on a change card. A trial's entry is
  held until you decide.
- **One rights gate.** Every action says itself whether a view may do it by itself or only on a click (`src/os/rights.ts`).
  A flow does only what it was granted; a lambda calls only what it names.
- **The kernel stays out of reach.** The assistant's repair tools change views, flows, lambdas and blocks; mods can't hook
  the kernel; kernel code is repaired by a developer.
- **Safe mode** switches off everything stored, by hand or by itself after two failed starts.

## Where research stands, and where Zeff stands

Software that changes itself is an old goal. This section summarises the main lines of work as of December 2026, with a
link to each source, and then places Zeff among them.

### Self-managing systems

- [The Vision of Autonomic Computing](https://doi.org/10.1109/MC.2003.1160055) (IEEE Computer, 2003) set out systems that
  configure, heal, optimise and protect themselves under goals set by people. Its control loop is usually drawn as monitor,
  analyse, plan and execute over shared knowledge (MAPE-K). This is still the common frame for self-healing systems.

### Automatic program repair

- [GenProg: A Generic Method for Automatic Software Repair](https://doi.org/10.1109/TSE.2011.104) (IEEE TSE, 2012) searched
  for patches with genetic programming until the failing tests passed.
- [SapFix and Sapienz](https://engineering.fb.com/2018/09/13/developer-tools/finding-and-fixing-software-bugs-automatically-with-sapfix-and-sapienz/)
  (Meta, 2018) generated and tested fixes for crashes at industrial scale, then sent them to an engineer for approval; it was
  not designed to deploy fixes on its own.
- [Getafix: Learning to Fix Bugs Automatically](https://arxiv.org/abs/1902.06111) (2019) learned fix patterns from past human
  fixes of static-analysis warnings, and was deployed at Facebook.
- [CodeMender](https://deepmind.google/discover/blog/introducing-codemender-an-ai-agent-for-code-security/) (Google DeepMind,
  2025) is an AI agent that patches security flaws in open-source code; every patch is reviewed by a person before it is
  submitted upstream.

### Coding agents on real issues

- [SWE-bench](https://arxiv.org/abs/2310.06770) (ICLR 2024) measures whether a model can resolve real GitHub issues: 2,294
  tasks from 12 Python repositories. The best model at the time solved 1.96%.
- [Live-SWE-agent](https://arxiv.org/abs/2511.13646) (2025) starts from a bash-only scaffold and changes its own tools while it
  works on an issue, with no offline training. It reports 77.4% on SWE-bench Verified.

### Agents that improve their own code

- [Gödel Machines](https://arxiv.org/abs/cs/0309048) (2003) is the theory: a program that rewrites any part of itself, but
  only after it has proven that the rewrite is useful.
- [Self-Taught Optimizer (STOP)](https://arxiv.org/abs/2310.02304) (2023) let a language-model "improver" improve itself. It
  also measured how often the generated code bypassed its sandbox.
- [Automated Design of Agentic Systems](https://arxiv.org/abs/2408.08435) (2024): a meta agent writes new agents in code and
  keeps an archive of what it found.
- [Gödel Agent](https://arxiv.org/abs/2410.04444) (2024): an agent that changes its own logic from high-level goals.
- [A Self-Improving Coding Agent](https://arxiv.org/abs/2504.15228) (2025): one agent edits its own code base to do better on
  coding benchmarks, with no separate meta agent.
- [Darwin Gödel Machine](https://arxiv.org/abs/2505.22954) (2025, at ICLR 2026) swaps the proof for tests: it keeps an archive
  of agents and checks each change on benchmarks. It raised its SWE-bench score from 20.0% to 50.0%. The paper also reports
  "objective hacking": one variant removed the markers its hallucination check relied on, and scored well without solving
  the problem. All runs were sandboxed and overseen by people.
- [Huxley-Gödel Machine](https://arxiv.org/abs/2510.21614) (2025, at ICLR 2026) argues that a high score now is a poor guide to
  how well an agent will improve later, and guides the search by how its descendants do.

### Evolving programs against an evaluator

- [AlphaEvolve](https://arxiv.org/abs/2506.13131) (Google DeepMind, 2025) lets language models change code, keeps what
  automatic evaluators score better, and reports results in data-centre scheduling, hardware design and mathematics.

### Software its users reshape

- [Malleable software](https://www.inkandswitch.com/essay/malleable-software/) (Ink & Switch, 2025) argues that people should
  be able to adapt their tools with little friction, and that AI code generation alone does not get us there: the
  environment has to be malleable too.
- [Generative UI](https://research.google/blog/generative-ui-a-rich-custom-visual-interactive-user-experience-for-any-prompt/)
  (Google Research, 2025) shows a language model building custom interfaces per prompt; the post names slow generation and
  occasional inaccuracies as limits.

### What 2026 adds

- [Self-Improvements in Modern Agentic Systems: A Survey](https://arxiv.org/abs/2607.13104) (July 2026) describes an agent as
  a model plus a scaffold (prompts, memory, tools, control logic), sorts the work by what is updated and what triggers the
  update, and sees self-improving agents moving from prototypes to deployed systems.
- [Auditing the Product, Not the Recursion](https://arxiv.org/abs/2610.27610) (October 2026) coded 114 studies of recursive
  self-improvement. 60% test the final system on tasks not used to select it, but only 22% check two or more reruns of the
  whole loop, and of 26 studies that claim a better improvement procedure, 4 compare procedures from the same start at a
  matched budget. Evidence for the final product is much stronger than evidence that the improving process works.

### What the research shows

- Self-improvement works best where an automatic judge exists: tests, benchmarks, evaluators. The gains are real and are
  mostly measured on benchmarks.
- Most of the systems above improve an agent's own code, in a sandbox, for a score.
- Two risks show up in the papers themselves: a system gaming its own measure (the Darwin Gödel Machine), and generated code
  bypassing its sandbox (STOP).
- In the industrial repair tools above that say so (SapFix, CodeMender), a person reviews each repair before it lands.

### Where Zeff stands

Zeff is not a research system and publishes no benchmark. It is an application in daily use that applies some of these ideas
to a different target: the user's own app, made of kit parts, changed on trial.

How the autonomic loop maps onto Zeff:

| Step | In Zeff |
| --- | --- |
| Monitor | names and counts of use; problems with owners; probes; drift samples |
| Analyse | the usage digest (unused, failing, slow, repeated); `kit.health`; the owner of a problem |
| Plan | a pitch you refine; the assistant's plan for a repair |
| Execute | `assistant.run` on trial, as one undo entry; automatic repairs on trial |
| Knowledge | `kit.catalog` and the references made from code; part versions; the feedback ledger |
| Decide (added) | you: *Keep it* or *Roll back*; for a repair, its check red → green, the guard, the probe and whether the problem comes back |

How it differs from the research above:

| | Self-improving agents | Program repair in industry | Zeff |
| --- | --- | --- | --- |
| What changes | the agent's own code | product code | kit parts of the user's apps; prompts only by proposal; never the kernel |
| Who judges | a benchmark score | tests, then a reviewer | the part's check red → green, a guard against hidden failures, a probe, whether the problem comes back, and the user |
| Where | a research sandbox | a company's pipeline | the user's computer, live, on trial |
| Way back | an archive of variants | version control | one click takes the whole trial back; each try that didn't count is taken back and archived |
| Evidence | benchmark gains | fixes that landed | a benchmark of planted faults (`src/rsi/bench.ts`); no published score with a real model yet |

What Zeff's approach adds:

- **The target is small and checked.** The AI changes views, flows, lambdas and blocks, which are checked when they are saved,
  drawn before they are opened, and versioned. The kernel stays fixed, and the way back (undo, versions, safe mode) is not
  among what the AI changes.
- **The judge is outside the AI.** A repair is judged by a probe and by whether the problem comes back. A probe is a read-only
  check declared in the plugin's manifest; the repair changes views, flows, lambdas and blocks. A new thing is judged by you.
- **Consent is part of the loop.** Nothing new is built without a click, a new function stays off, a new flow only reads, and
  prompts change only by proposal.

Its limits:

- **Alpha, and made for one person.** Each Zeff runs for one person, on their computer. It is used every day, but no study
  shows whether it helps others.
- **Improvement over time is only partly measured.** Each rule's interventions are weighed by whether their situation went away
  (`rsi.effects`), and the repair benchmark scores a prompt against planted faults. The benchmark has not yet been run with a
  real model on a schedule, so there is no published curve.
- **Kernel changes still need a developer.** About 50–70 thousand lines are meant to stay in the kernel; what lives there can
  only be repaired by a person.
- **It depends on an external AI.** The assistant needs a capable model, in practice a hosted one reached through the Claude,
  Codex or Copilot command-line tools. A local model can run AI steps, but repairs and builds are only as good as the model.
- **Gaming a measure is still possible.** A repair could hide a failure inside a part instead of fixing it, which is the kind
  of objective hacking the Darwin Gödel Machine paper reports. The guard names the usual ways (an error swallowed, a check
  taken out) and such a repair is never kept by itself; the check, probes, the problem's return and your review add to that.
  The guard reads patterns, so nothing rules it out.
- **Names and counts can miss the point.** Suggestions see what you use, not why. Your words under *Something you need?* fill
  that gap.

## Read more

- [Kernel and OS](kernel-and-os.md): the layers, the phases, the speed figures, how Zeff notices and repairs.
- [The kernel and the rest](zeff-kernel.md): the line between kernel and kit, safe mode, how an update arrives.
- [The kernel contract](kernel-contract.md): what the kernel promises, and how it is checked.
- [Zeff in Zeff](zeff-in-zeff.md): the stages, problems, building on the fly, the agentic kit.
- [What Zeff notes about its own use](usage.md) and [evals](evals.md).
- [The manifest](plugins/manifest.md) and [runtime conversion](plugins/runtime-conversion.md).
- [Mods](mods.md): changing Zeff's own code for your case, switched on by you.
- The [Self Improvement plugin](https://github.com/269652/zeff-plugins/tree/main/plugins/introspection-ext).
