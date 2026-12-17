# Zeff in Zeff

**Goal:** the whole Zeff — its extensions (plugins), connectors, syncs, AI tasks, actions, pages and settings, not one app — can be
built and run *inside* Zeff, with the building blocks Zeff itself offers. Today the built-in plugins are TypeScript in `src/plugins/`
that needs a rebuild; an external plugin can only bring rules, commands, panels, apps, hooks and MCP servers. This page is the plan and
where it stands.

## Where Zeff is (a survey)

- **Turing-complete pockets**: flows (branches, `foreach`, sub-flows, a script node — with deliberate limits: depth 5, 500 steps),
  widgets (full JavaScript in a locked frame), Notebook cells (Python, Node.js, Rust). The view template language is declarative on purpose.
- **What blocks it:** no user-defined backend (server functions, endpoints, MCP tools), no way for code to change Zeff's structure, no
  plugin layer that reaches the extension points the built-ins use (actions, AI tasks, sync steps, board providers, server actions,
  routes, nav, settings), a view language without functions that return values, no package versions or migrations, no auth model for
  apps, no tests or source control for user-made parts.

## The stages

1. **Meta API** — code makes and changes Zeff's structure, behind permissions. *Done: `zeff.meta` in Notebook cells (Python, Node.js),
   widgets and flows (`meta.read` / `meta.run`): pages, databases with fields and views, blocks, flows, plugins — reading the structure,
   writing, deleting; each kind a permission of its own, what code makes inert. Still to do: the plugin parts beyond rules, commands and
   apps (stage 2) and Rust cells.*
2. **A plugin runtime for external plugins** — everything a built-in plugin contributes through `extensionPoint`s (actions, LLM tasks,
   sync steps, board providers, server actions, API endpoints, MCP tools, settings pages, routes and nav) becomes available to an external
   plugin, run in a sandbox with declared permissions. *Started: **server functions** — `contributes.functions` in the manifest: Python or
   Node.js code that runs in the Notebook's containers, called over HTTP (`/api/ext/fn/<plugin>/<name>`) and from Notebook cells
   (`zeff.call`), with the permissions the user grants the function in advance ([manifest](plugins/manifest.md)). Also called from widgets, flows and over MCP. Also **flow actions** (`contributes.flowActions`, done by a function). Also **lookups** and **data sources** (`contributes.lookups`/`sources`, read by functions). Also **webhooks** (`webhook: true`, with a secret). Also **field types** (`contributes.fieldTypes`, no code) and **AI for functions and cells** (`zeff.ai`, its own permission). Menu entries and pages come from the panels/apps. *Stage 2 is done;* what is left (views calling functions, widgets as plugin parts) belongs to stage 3, the view language.*
3. **A general view language** — functions that return values, lists and objects as state, own events, bounded recursion; the
   missing UI elements (rich text, upload, drag and drop, shortcuts, theming) and an app shell with routes, navigation, settings panels.
   *Started: **`<def>` functions** (values, recursion within a budget of calls and depth, as formula and as filter), `map` / `keep` /
   `reduce` / `range`, lists and objects in the state as JSON text (`fromjson`, `push`, `put` …). Views reach plugin functions through flows
   (`run=`, `<data flow=>` and `contributes.flowActions`). Also `<markdown>` (rich text), `<upload>`, own events (`emit` / `<on>`) and keyboard shortcuts, `<drag>` / `<drop>`, `<theme>`, app settings (`<setting>` / `<settings/>`). *Stage 3 is done;* the rest of an app shell (routes, navigation) is `<nav>`, `<tabset>` and the settings form.*
4. **Packages that live** *(done: ids and versions, requirements, update in place that keeps what is yours, declared migrations, permission list, shipped tests, history with roll-back; settings page and `workspace_package_*` tools)* — versions, dependencies, data migrations, update in place, permission manifests, tests that ship with a
   package, history across a whole package.
5. **The benchmark: Learn** *(done — Learn in Zeff IS this plugin now: the old built-in Learn is removed, its data brought over by the setup page ([docs](extensions/learn.md)); started: [src/plugins/learn/bundled](../src/plugins/learn/bundled) — skill tree, spaced repetition, experience, levels and streak as an external plugin with a package, views, flows and server functions; written with a test, `tests/learn-external.test.ts`, which has not been run yet. Found missing and built on the way: databases of a plugin's own package named by their place in it (`@pkg.i3`) in `needs` and in code, choice fields written by option name, "install and allow what it asks". Closed after that: the teacher (a conversation per lesson that leaves cards, builds quiz widgets and masters the step), research with sources (`web.search` → plan), study times in the calendar (a new Calendar API, `zeff.api`), lesson todos, and the course/lesson screens as one app view. What differs from the built-in Learn: the teacher is one AI call per message, not a live session with the Claude CLI's tools.)* — — rebuild the Learn extension (plan, skill map, lessons with the teacher, game mechanics, flashcards) as an
   external plugin on the new layers; whatever it cannot yet express is the next thing to build. Then the rest of the built-ins, one by one.

## Rules that hold on every stage

- **Behind permissions you grant**, asked when the code first needs it, kept, revocable. Writes and structure changes have sets of
  their own, apart from reading.
- **What code makes is inert until you switch it on**: flows get no permissions, plugins are written switched off, deletions go to the trash.
  A flow without permissions only reads: every action that changes something names what it needs, and that is asked in one place
  before its code runs — the commands of Zeff's apps each by their name ([Studio](extensions/studio.md), *Commands are granted by name*).
- **Everything is tested and documented** before the next stage starts.

## Tidied up after stage 5

Checked afterwards: the tests of packages, views, meta/functions and the Learn benchmark (6 of 6) pass, and 571 of 573 in the wider workspace set. Fixed on the way: functions that call functions of their own plugin waited for themselves (one session per nesting level now); `award` finds a course from a relation's text. One test fails for a reason of its own: `routineView` in `tests/workspace-routines.test.ts` expects a finished agent run to count as done, but `syncAgentRuns` now marks a run failed when the worker never reached Zeff's MCP, and the test does not say it did.

- One way to run a plugin's function from flows, widgets, lookups and sources (`workspace/plugin-fn.ts`) instead of four copies.
- One place that knows where a package's parts are (`workspace/package-refs.ts`: `@pkg.iN`), used by code, flows and grants.
- One place that grants and checks what a plugin's functions need (`notebook/grants.ts`: `needsGranted`, `grantNeeds`).
- One way to apply a filter in a view (`applyFilter` / `applyFilters`) for `{{ }}` in text and in attributes.
- A guard for the assistant's tools (`guarded`), one rule for dotted ids in the manifest (`dotId`).
- `package-life.ts` split by what it does: `semver.ts` (versions), `package-registry.ts` (what is remembered), `package-tests.ts`,
  `package-migrations.ts`; an update applies each kind of page through a small function (add a kind = add one).

## Learn must be 1:1 before it replaces the old one

The built-in Learn stays until Learn can do everything it does; what cannot be said yet is a building block Zeff gets.
Done so far: the skill map as a generic graph element (`<graph>`), widgets talking to a plugin chat (`zeff.chat`), exercises as free-form widgets and exercise sets (`<codewidget>`, `workspace.widgets.check`, `workspace.widgets.guide`), the live teacher
(`contributes.chats`: the plugin's rules, a context function, Zeff's tools; the conversation kept in an editable database; `<chat>`; the
result of an exercise and a widget's error told to the teacher). To do: plugin schedules (the hourly
upkeep, study times four weeks ahead), several learning spaces, interests, update planning and planning anew, removing a course, the research
over OpenAlex / Semantic Scholar / arXiv with the plan check, the timeline with snapshots, the phone layout, the lock of unopened steps.

## Learn: replaced

The Learn that was built into Zeff is gone; Learn is now this plugin ([docs](extensions/learn.md)): its code is the bundled external plugin
(`src/plugins/learn/bundled`), set up on one click on `/learn`, with the old data brought over. Building it added to Zeff's kit, all of it
general: `<codewidget>`, `<chat>` and plugin chats, `<graph>`, `zeff.api` / `zeff.ai` for code, plugin schedules, a calendar API,
package references (`@pkg.iN`), widgets reaching plugin chats. A copy of the removed code is kept next to the project (`Zeff-learn-alt`).

## Versions and repair for every part

Every part an app is built of keeps its earlier states and can be brought back by you or the assistant — a page's text, a view's template, a database's fields, a flow, a routine, a form, a widget, a block, a plugin's function, a whole package ([table](extensions/workspace.md#versions-of-everything-you-build)); a whole app keeps versions and save points of every page below its top page (its *History* → *Whole app*), each brought back at once or made a new app or a template. *Repair with the AI* is one click for views, widgets, flows, functions and installed apps. Tested in `tests/part-versions.test.ts`.

## Problems: one 🩹 for anything that went wrong

What goes wrong is kept by itself on the **Problems** page (in the menu, with the number that need someone; `/problems`), once per part and error, counted, with what
the AI needs to repair it: a failed flow run (the step, its log), a function (lambda) that threw (its stack and log), a sync step, a page
or server call that crashed (its stack, the id the error page shows), a view template that doesn't render. A run that goes well since ends
it; one that comes back after a repair is marked so. **🩹 Fix with AI** — on the Problems page, on the error page, under a broken view — hands
it to the Workspace assistant with the tools for that kind of part; what it changed is one undo entry, shown as a card under its answer.
Anyone on the team can press it: nothing needs code.

What the assistant may not change itself it **proposes**: a prompt (System → Prompts) or a jobs board's agents (`workspace_propose_change`);
a person applies it under Review, and the problem is repaired then. When only Zeff's own TypeScript can repair it, the assistant hands it
to the developer instead (`workspace_problem_for_developer`) — the Problems page shows it under *For the developer*, with a report to copy.
How the assistant repairs is itself a prompt page (*Repairing a problem*). Tested in `tests/problems.test.ts`.

## The agents board works by pages, not code

How a jobs board's agents work is in prompt pages of the group **Agents board** (System → Prompts): the implementer's rules, a round
from the job's chat, the planning step, every checker's rules, the last checker's test guide, the steps on the test system after the
merge, testing with a CMS, the Jira draft, the session that repairs a job's setup, reading colleagues' feedback and new comments.
What the code reads back from an agent stays in the code beside them, so a changed page can't break the board: the verdict's exact
words, `Testlink:`, `Zugang fehlt/falsch:`, the field a report goes into. The pieces several rules share (setting up the environment,
targeted checks) are pages of their own, named in the rules as `{{environment}}` and `{{checks}}`. The board's own settings (team,
planning, stages after the merge) the assistant reads with `workspace_board_agents` and proposes changes to. Tested in
`tests/agent-board-prompts.test.ts`. Each step may run on its own AI and model (the board's *AI per step* for planning and the
work, the team's and the stages' forms for each agent): one model plans, another implements, the checkers another again — a model
chosen on a job's card goes first (`tests/job-step-models.test.ts`).

## Changes you ask for, at runtime

Zeff changes for your case when you say so — not by itself. You point at a piece of the screen (👆 in the Workspace assistant), say what
would work better, and the assistant changes the smallest thing that does it: what you built, a plugin's app or function, or — when Zeff
itself must change — a [mod](mods.md#for-your-case-point-say-try-keep-or-undo). A mod comes as a card under the answer to switch on and try,
is for the account you are in, and *Undo* takes back everything the answer changed (pages, part versions, functions, blocks, mods). A mod
an update of Zeff held back is adapted with one click. Tested in `tests/mods.test.ts`.

## Built on the fly: pitched, refined, built — and yours to take back

An app that suits your case can be made while you watch, and tried before you keep it. The kernel brings five generic pieces for it;
the Self Improvement plugin (`zeff-plugins/plugins/introspection-ext`, called Introspection before 0.4) is composed from them and
from the kit, with nothing of its own in the kernel. Its page is in the menu: a plugin's `apps` entry may open a page its package
brings (`"page": "@introspection-ext.i1"`).

- **A flow may hand a request to the assistant — when you allowed it.** The flow action `assistant.run` gives a request (at most 4000
  characters) to the Workspace assistant, who works it through with all its tools and answers
  `{ reply, changed, undo, steps, failed, made: [{ title, kind, href }] }` ([agent-run.ts](../src/plugins/workspace/agent-run.ts),
  [flows/assistant-actions.ts](../src/plugins/workspace/flows/assistant-actions.ts)). It needs the flow's permissions `assistant` and
  `ai`, never runs in a dry run, and an assistant can't start it (no loops). A view's button still can't hand a row's text to the
  assistant (`action="assistant"` is refused in a row): that guard stays — what a row says becomes a request only through a flow you
  granted `assistant`, and the plugin shows you the exact text first.
- **The change card.** What an action that can be undone changed can be read before you keep it
  ([undo-changes.ts](../src/plugins/workspace/undo-changes.ts)): every page, database, view, flow, function, block it made or
  changed, what it was and what it is line by line, what a new flow asks to be allowed, and the code that is still switched off with
  its switch — and one button takes all of it back. It stands under every answer of the assistant, and a view draws it with
  `<changes undo="…"/>` (the number is `undo` of `assistant.run`, or `data.<into>.undo` of a `<button action="assistant" into=…>`);
  `label="Roll back"` names its button.
- **A change on trial.** `assistant.run` with `hold: true` keeps its entry of the undo history past the history's last 40 entries
  and 30 days, until it is undone or kept (the action `assistant.keep` lets it go). `into: <undo>` adds a later run's changes to that
  entry, which is how a trial is steered: one Undo takes the first build and every change steered into it back
  ([undo.ts](../src/plugins/workspace/undo.ts): `hold`, `into`, `releaseUndo`). An entry already undone takes nothing more; a later
  run then gets an entry of its own.
- **A function the AI writes is switched off.** The assistant reads and writes lambdas now (`workspace_lambdas`,
  `workspace_lambda_docs`, `workspace_lambda_source`, `workspace_save_lambda`, `workspace_restore_lambda`). What it saves must parse
  and export `handler`; it is kept with a version of what was there before and belongs to the answer's Undo — and it is **held**:
  nothing runs it (no flow, no view, no lookup) until you switch it on, on the card under the answer or in the Studio, where a banner
  says what it may reach. Saved by you in the Studio it is on: you looked at it. The AI writes no driver.
- **A plugin the AI writes is switched off too.** `workspace_plugin_source`, `workspace_save_plugin` and `workspace_restore_plugin`
  read and write a plugin of the plugins folder — its manifest, its translations, its packages — so a feature can be made or changed as a
  plugin while you watch. It is checked like any plugin folder; one asking for `exec` is not written; the state before is kept as a
  version ([plugin-versions.ts](../src/plugins/workspace/plugin-versions.ts)) and belongs to the answer's Undo; and it is switched off
  until you switch it on under Menu → Plugins, where its permissions are granted. A builder may save a plugin; bringing an earlier state
  back is not a builder's (versions stay out of its hands, [rights.ts](../src/os/rights.ts)).
- **A view's mistakes are seen.** A view whose template has mistakes records them as a problem when it is drawn — the assistant finds it
  on the Problems page, with the view it came from, without anyone pressing Repair.
- **What is built can be seen.** A database the assistant makes under a still empty page is shown on that page
  (`workspace_create_database`; a page with text of its own is left as it is, and the assistant is told how to show it there). A
  field that "title" or the title column's name would mean is refused — it could never be addressed. And a flow's order says nothing
  about your language, so the assistant answers a flow in the language you have Zeff in.
- **An app wraps into a plugin.** `workspace_app_as_plugin` (and *Save as plugin* in a page's menu) writes the app's package, the
  lambdas of yours that its flows and views call, and a README of what it is and what it asks for into Zeff's plugins folder
  ([app-plugin.ts](../src/plugins/workspace/app-plugin.ts)). The folder is checked as a plugin is — one that doesn't pass is not kept;
  saved again it is the same plugin one version up with the version before kept in `.versions/`; a new one is switched off until you
  switch it on under Menu → Plugins.

How Self Improvement uses them — its page (Menu → Self Improvement), *Something you need?* or *Pitch it* on a suggestion:

1. **Pitch.** The flow `introspection.pitch` asks the AI what Zeff would build: what you see, what it keeps, what runs by itself,
   what it would ask to be allowed, what it leaves alone — plus the questions still open, and the order for the assistant. It is given
   the suggestion (or your wish, in your words) and the names and counts of what you use, never what is in your pages.
2. **Refine.** What you answer is kept with the suggestion and goes back with the pitch so far; it pitches again. As often as you like.
   Nothing is built.
3. **Try.** *Try it* shows the order word for word, asks, and hands it to the assistant through `introspection.build`
   (`assistant.run` with `hold`). The suggestion is then **on trial**: it shows what the assistant said, *Try it out* (what it made),
   and the change card. The page lists what is on trial at its top.
4. **Steer.** What should be different goes back to the assistant through the same flow (`steer`), with the order and what it said
   before; it changes what it built instead of building anew, and its changes join the trial's entry (`into`). As often as you like.
5. **Keep or roll back.** *Keep it* (`introspection.keep`: `assistant.keep`) ends the trial and the change stays. *Roll back* on the
   change card takes the whole trial back, and the suggestion is pitched again, ready to be said differently.

Tested in `tests/build-on-the-fly.test.ts` (the kernel's pieces) and `tests/introspection-ext.test.ts` (the plugin, with a stand-in AI).

## Towards an agentic Zeff: the computer, proposals, and the kit read off

Zeff is meant to take whole errands off your hands: on this computer, with its programs and Docker, and on its own initiative
where that helps, but always under your word. Four generic pieces bring the kit there. None of them knows a plugin, and the
Introspection plugin is again composed from them.

- **One table of permissions** ([flows/permissions.ts](../src/plugins/workspace/flows/permissions.ts)). Each permission a flow
  can ask for is declared once there: its shape (a switch, a list of names, a number), the note the AI reads, the label and help
  you read, and where it stands on the Permissions tab. The cleaning of what is stored, the refusal ("it may not …"), the
  reference and the Studio's Permissions tab ([FlowPermissions.tsx](../src/plugins/studio/ui/FlowPermissions.tsx)) all follow
  from it. A new permission is one entry. What was stored before is read exactly as before. Three are new: `programs`,
  `docker` and `proposals`.
- **This computer** ([lib/machine.ts](../src/lib/machine.ts), [flows/machine-actions.ts](../src/plugins/workspace/flows/machine-actions.ts)).
  `cli.run` starts a program granted by name (`programs`). It runs without a shell, so an argument is never a command, and only
  in a folder of the flow's `fs`. Without a folder it gets a scratch folder that is removed afterwards. It runs with a time limit
  that kills the whole process tree, with capped output, and without Zeff's secrets in its environment. `docker.run` runs an
  image granted by name (`docker`, `python:*` for every tag) in a container that is removed afterwards. It mounts only folders of
  `fs`, read-only unless granted, and runs without capabilities and without network unless the step asks for it and the flow may
  reach the whole web. `machine.status` says what is there. A dry run runs nothing.
- **Proposals from flows** ([kit-proposals.ts](../src/plugins/workspace/kit-proposals.ts), [flows/proposal-actions.ts](../src/plugins/workspace/flows/proposal-actions.ts)).
  `proposal.put` lets anything built from the kit suggest something, in the same store and review queue as everything else Zeff
  proposes. The same key is the same proposal, and a dismissed one is never proposed again. *Later* puts it off for three days.
  Every decision goes to the learning ledger. With a page it is also a hint there.
  `proposal.sync` is a detector's whole current set: what went away goes away. `proposal.list` and `proposal.decide` give an
  app's own view the same buttons. Accepting runs a flow **of the same app** with the proposal as its input (and its row);
  what that flow says is the answer, and a row it names comes back. That rule keeps a click in the queue from running another
  app's flow.
- **The kit read off** ([kit-catalog.ts](../src/plugins/workspace/kit-catalog.ts), [kit-health.ts](../src/plugins/workspace/kit-health.ts)).
  `kit.catalog` (and the assistant's `workspace_kit`) list what can be built from now: every action by group, the kinds of steps,
  the permissions, the view language's tags, the field types, the functions, the apps, the AIs, and this computer (Docker, the
  programs found, the Notebook's languages). `kit.health` lists what stands in the way of what is built: flows that fail or wait
  for a permission, functions the AI wrote that are still off, apps whose own checks fail. It gives names and numbers, never
  what a run handled, and each finding has a stable key, ready for `proposal.sync`. The assistant is told to read `workspace_kit`
  before it pitches or builds something big, and to build only from what it lists.

A view's button keeps what a flow answered: `fill="selected=row"` puts fields of the answer into states. A `do=` button already
could, and now a `run=`, the assistant and `state=` do the same (`settleButton` in `ui/view-flows.tsx`). That is how *Pitch it …*
on a proposal opens the row that accepting it made.

How Introspection (0.3.0) uses them: its suggestions are proposals now, on its page and in the review queue alike (take it on,
later, dismiss), and the AI is told what was proposed before, decided or not. Every morning, and with each look,
`introspection.check` turns `kit.health` into **repairs**. Taken on, a suggestion or a repair is a row to pitch and build as
before. The pitch is given `kit.catalog`'s text instead of a description of the kit kept by hand, so it promises only what can be
built on this computer. Its own review-queue source (a function and a flow) is gone. Suggestions that 0.2 kept as rows are
carried over at the next look.

Tested in `tests/agentic-kit.test.ts` and `tests/introspection-ext.test.ts`.

**Still to do on the way** (from the survey that led here):

- one registry per kind of part, as permissions have now: the view language's tags (their attributes, notes and drawing), the
  kinds of flow steps, the filters;
- one table of what each sandbox may reach (flows, server functions and Notebook cells, widgets, meta): today each surface keeps
  its own list;
- the assistant's MCP tools as an extension point, so that a plugin can add a tool without TypeScript;
- routines (`core.scheduledTasks`) merged into flows. This needs the owner's agreement first.

## One pipe for views and flows

`value | filter | filter(…)` is written the same way in a card, a view and a flow, and each had grown its own filters: a view
couldn't `trim` or take the first three of a list, and eleven names meant one thing in a view and another in a flow — which
whoever builds (the AI first of all) could only find out by getting it wrong.

- **One cut.** `workspace/pipes.ts` splits a pipe for all three. (A flow still lets a backslash keep a quote; a view's quotes end
  at the next one, as before.)
- **A view takes the flows' filters** it has no name of its own for: `{{ state.q | trim | capitalize }}`,
  `{{ data.hits | take(3) | concat(app.pinned) }}`, `{{ Due | addDays(7) | date }}`, `includes`, `has`, `pick`, `merge`, `split`,
  `replace` … An empty value is no mistake there (a list filter gets an empty list, one that reads a text or a number gives
  nothing). A view's own filters and functions come first, so nothing written before changes. Not on rows (a view has
  `where`, `sort`, `limit`, `groupby` for them), and not in a view at all: the regular-expression filters and `repeat` (a view
  draws by itself — one bad pattern would freeze the page) and `groupBy` (`view-filters.ts`: `NOT_IN_VIEWS`).
- **What differs is written down** (`view-filters.ts`: `FILTER_DIFFERENCES`): `clamp count date drop get keys number pluck sort
  truncate where`. Both references tell it, and a test fails when a shared name answers differently without being listed. None
  was changed in meaning under what is already written.
- **Two traps closed.** A flow's `where('age', '>', 10)` used to read the `>` as the value and give nothing; it now compares, as a
  view does. A view's `where('city')` keeps the items where the field is **empty** (a flow keeps the filled ones): it still does,
  and is now named as a warning when the view is saved.
- **In the contract.** The filters of views and of flows are listed in [the kernel contract](kernel-contract.md).

Tested in `tests/pipes.test.ts`.

## What whoever builds is told

A part built on the fly is only as good as what its author — most of the time the AI — knows about the kit, and what it hears back
when it gets something wrong. Both come from the code now, not from a text kept beside it:

- **The references are made from the code.** The view language's reference (`workspace_view_template_docs`, the editor's help) ends
  with every tag by name and — for each tag its paragraphs don't show — how it is written and what it is for
  (`view-reference.ts`: `tagsSection`, read off `VIEW_TAGS`; the notes in `TAG_NOTES`). Asked for some tags
  (`tags: ["button", "segmented"]`) the tool gives just those, each with every attribute it takes. The flow reference
  (`workspace_flow_docs`) lists every kind of step, every permission a flow can ask for and every event a trigger can wait for
  (`flows/reference.ts`: `NODE_NOTES` and `PERMISSION_NOTES` have one entry per kind and per permission, or the code doesn't
  compile). A tag, a step or a permission added to Zeff is in what the AI reads from that moment on.
- **What it reads, it reads whole.** The Workspace assistant takes a docs answer up to a limit and what is past it is not there
  for it. Both big references had outgrown theirs — the view docs lost every tag after the paragraphs and the lookup sources,
  the flow docs two thirds of the actions. Now the view docs have a limit they fit under, and `workspace_flow_docs` answers in
  two steps (`flows/docs.ts`): the language, the actions every app is built from in full and **every other action by name**;
  asked with `actions: ["time.*", "mail.send"]`, those in full. Tests hold both under what is read (`tests/ai-docs.test.ts`).
- **An attribute a tag doesn't take is said, with its line.** It used to be dropped in silence — the view looked almost right and
  nobody knew why not quite. Now: `line 2: <button> has no attribute “lok” — it is ignored. Did you mean “lock”? <button> takes: …`,
  and for a value written out that doesn't fit: `<grid cols="many">: “cols” takes a whole number (0–999)`. These are **warnings**:
  the view is drawn and saved all the same (a view you have keeps working), and they are told to whoever wrote it — the tools that
  save a view or a block answer with them ("DRAWN, BUT NOT AS WRITTEN — put it right"), the editor's AI step fixes them in its
  second go, the code editor lists them in amber under the errors. A value worked out (`{{ … }}`) is not checked this way: what the
  data holds is not the template's mistake. (`card-template.ts`: `attrWarnings`; `parseTemplate` and `renderView` return `warnings`
  beside `errors`.)
- **A package's view check draws the view.** `{ "check": "view", "db": "i2" }` in a package's `tests` used to parse the template;
  it now draws it on the database's rows as the install made them (`view-check.ts`) — so a property that doesn't exist, a filter
  there is none of and an ignored attribute fail the check with their line, before you open the page.

Found by the new check in views that shipped, and put right in the kit: a button's `lock` (documented and drawn, never let
through), a pill's `tone=violet|emerald`, `<row justify=center>`, a picture's `alt`, `tip` on a badge, a chip and a link. A flow's
`switch` takes its expression in `{{ }}` as well as bare, as `foreach` and `if` do. Tested in `tests/view-reference.test.ts`.
