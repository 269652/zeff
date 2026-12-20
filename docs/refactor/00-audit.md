# Refactor audit (step 0) — 2026-12-20

Read-only. Measured on `work/repair-evidence` at 0d01b6d2 and the plugin marketplace (`zeff-plugins` main at 5f24eb8, 55 plugins).
Every number below comes from a command run against these trees; the commands are at the end.

**In one paragraph.** The brief is right that an author must learn too much: 48 manifest slots, 179 view elements, 109 view
filters plus 77 flow filters plus 43 formula functions, 18 flow node kinds, 477 flow actions, and five places code runs. A builder AI
is given ~13k tokens of view-language reference alone. But several phases describe things that already exist (one rights gate, the
measured repair loop with its 3-a-day limit, an event log), and two rest on premises that are wrong here: most tables are not in
drizzle, and the event log is deliberately a log of pointers, not the truth. Phase 3 also reverses a rule this repo states twice
(AGENTS.md: "Above the RSI layer there is no TypeScript"). My recommendation: eval first, as the brief says; then decide phase 3 by
a pilot measured against a cheaper alternative (a smaller view language with a 3k-token guide); defer phase 4.

## 1. What a plugin author must know

### Concepts, and how many of the 55 marketplace plugins use each

| Concept | Plugins | Where it is defined |
|---|---|---|
| Plugin manifest (`zeff-plugin.json`) | 55 | `src/lib/ext/manifest.ts`; guide `docs/plugins/manifest.md` (1,079 lines) |
| Code files of their own (ts/js/mjs/py, not build scripts) | 45 | — |
| Package (`*.package.json`: pages, databases, rows, blocks, flows) | 43 | `src/plugins/workspace/packages.ts`, `package-life.ts` |
| Lambda (Node process; `lambdas/<name>/lambda.json`) | 40 | `src/plugins/workspace/lambdas/run.ts` (490 lines) |
| Flow (JSON node graph, in a package page) | 39 | `src/plugins/workspace/flows/engine.ts` (874), `actions.ts` (895) |
| Locales (`i18n/<lang>.json`) | 18 | — |
| Package databases | 15 | `workspace/store.ts` |
| View templates (the view language) | 15 | `workspace/view-template.ts` (2,327) + `ui/view-template.tsx` (2,069) |
| Manifest `permissions` | 13 | — |
| Blocks (reusable view-language pieces) | 12 | `workspace/blocks.ts`, `block-store.ts` |
| `aiTasks` | 12 | `plugins/llm/plugin-tasks.ts` |
| `stores` (plugin SQL tables) | 12 | `lib/ext/stores.ts` |
| `settings` | 11 | `lib/ext/plugin-settings.ts` |
| `appViews` | 8 | — |
| Flow `script` nodes (QuickJS) | 6 | `kernel/sandbox/quickjs.ts` |
| `sources`, `apps`, `widgets` | 4 each | — |
| `tools`, `chats`, `services` | 3 each | — |
| 23 more manifest slots (`headerItems`, `probes`, `functions`, `flowActions`, `slotItems`, `bars`, `offers`, `setupSteps`, …) | 1–2 each | — |

The manifest offers **48 `contributes` slots** (`src/kernel/contract.ts` `manifestContributes`). 23 of them are used by one or two
plugins, and 12 by none. That long tail is the cheapest place to cut concepts.

### The volume in the marketplace

- **227 flows** (147k characters of node JSON).
- **199 lambdas**.
- **5,395 lines of view templates**, most of them in three plugins:
  - `todos-ext` 1,362;
  - `zeiterfassung-ext` 1,219;
  - `work-ext` 688.
- **Copy-paste instead of sharing:** `todos-ext` carries the same two helper files, `rows.mjs` and `lib.mjs`, in all 10 of its
  lambdas (identical md5). The `exports`/`uses` building-block mechanism exists, but this plugin doesn't use it.

### The three sample plugins

| | Kind | Files / lines | What it uses |
|---|---|---|---|
| `keep-ext` | simple | 1,350 lines | 4 lambdas plus a `_lib.mjs`, one package, a store, settings, `exec` permission |
| `gmail-ext` | connector | 843 lines | one driver lambda (`kind: driver`, 512 MB, 10 min) answering the scraper's MCP tools; one package with the sync flow |
| `todos-ext` | heavy views | 5,454 lines | 44 package items (42 flows), 10 lambdas, 1 block; a 1,362-line view using 65 distinct elements, 3,814 `{{ }}` expressions |

## 2. The view language

| | Count | Source |
|---|---|---|
| Elements | 179 | `contract.ts` `viewElements` |
| Elements actually used in the marketplace | 140 | measured over all package templates |
| View filters (after `\|`) | 109 | `viewFilters` |
| Flow filters (similar, not the same set) | 77 | `flowFilters`, `flows/expr.ts` |
| Formula functions | 43 | `formulaFunctions`, `workspace/formula.ts` |
| Reference text a builder AI gets (`workspace_view_template_docs`, no `tags`) | 48,410 chars ≈ 13.4k tokens | `viewReference()` |

**Where it lives:**
- The parser, checker and renderer to a node tree are in `src/plugins/workspace/view-template.ts` (2,327 lines). It is pure and runs
  on both server and client.
- The client renderer is `ui/view-template.tsx` (2,069 lines), plus `ui/view-blocks*.tsx` and about 40 more `view-*`/`template*`
  modules.
- Data loading is in `ui/view-flows.tsx` (372 lines). The answer cache is `ui/data-kept.ts`, in memory plus localStorage,
  stale-while-revalidate.

**Most used in the marketplace** (uses / plugins): button 728/25, small 543/22, row 458/22, col 388/20, muted 382/24, text 376/23,
state 265/20, input 260/17, b 172/21, section 164/19, box 117/14, data 93/25, on 66/15, select 63/7, grid 58/10. Layout, text,
buttons and data account for most of it.

**What a TSX port would lose:**
1. **Server-side render for tests and repair.** `renderView` draws a template to a node tree in Node. Tests (`tests/setup-guide.test.ts`
   and the plugin tests) and the repair's red/green check (`rsi/verify.ts`) use it without a browser. A TSX view in an iframe or Worker
   needs a headless browser, or a separate serialisable UI tree, to be checked.
2. **Static rights.** The rights check reads every `do="…"` straight out of the template (`os/rights.ts` `whyNot` per action), before
   anything runs. With TSX, `useAction("x")` calls must be found by a type-level or AST pass. This is doable, but it is new.
3. **Per-use state and slots of blocks** (`<state>`, `<slot>`, `<fill>`), and `localize: true` packages renaming fields in templates
   (`packages.ts` `localizePackage`). These have React equivalents, but the renaming then has to go through code.
4. **The repair loop's knowledge.** `rsi/bench.ts` plants faults such as "a view with an element the language doesn't have". All of
   that would be redone for TSX.

**What already exists like phase 3:** widgets.
- They are HTML and JS in a sandboxed iframe (`components/widgets/WidgetFrame.tsx`, `sandbox="allow-scripts"`).
- They reach Zeff over a bridge of 25 calls (`lib/widgets/bridge.ts`, `contract.widgetCalls`), and writes are asked once.
- That is the brief's runtime in all but the typed SDK and React. An ADR should start from it rather than from nothing.

## 3. Duplicated mechanisms

**Five places plugin code runs:**

| Runtime | Where | Isolation |
|---|---|---|
| Lambda | `workspace/lambdas/run.ts`, `runner.mjs` | Node process, permission model, own folder, memory and time limits, empty env |
| Flow `script` node | `kernel/sandbox/quickjs.ts` (76) via `flows/sandbox.ts` | QuickJS |
| Notebook / server function (Node) | `plugins/notebook-node/harness.ts` (`vm`), `plugins/notebook/functions.ts` | `vm` context |
| Widget | `components/widgets/WidgetFrame.tsx` | sandboxed iframe |
| `compute` (a plugin's pure function in the browser) | `ui/compute-data.tsx` | in the page |

**Expression languages:** three overlapping filter and function sets, and they are not one set.
- view filters: 109;
- flow filters: 77;
- formula functions: 43.

**Storage paths:**
- **Drizzle schema:** 59 tables (`src/db/schema.ts`; 118 files in `drizzle/`).
- **Hand-written `create table if not exists`:** 134 tables in 94 files:
  - 28 files in `workspace` alone (`ws_pages`, `ws_flows`, `ws_lambdas`, `ws_versions`, `ws_undo`, …);
  - people 8;
  - the rest in documents, rsi, timeline, teams, keep, ai, kernel storage.
- **Plugin stores** (`lib/ext/stores.ts`).
- **The memo store** (`kernel/storage/memo.ts`).
- **Prefs** (`kernel/storage/prefs.ts`).
- **The timeline** (`tl_events`, `tl_event_refs`).

**Permission checks:**
- **The action gate:** one, `src/os/rights.ts` (81 lines, `whyNot`/`may`, callers: builder, view, click, flow, lambda), plus 32
  `ctx.may()` capability checks inside actions.
- **Separate by design** (the file's own header says so): widget grants, a function's rights (Settings → Functions), and the MCP
  guard (`mcp/tool-guard.ts`).
- **Data boundaries** (`lib/boundaries`, 53 files mention them).

**The MCP surface:** about 120 tools, registered by hand across `mcp/tools/*.ts` and `plugins/workspace/mcp*.ts`. Plugins add tools
through `contributes.tools` (`mcp-plugin-tools.ts`). Nothing generates tools from the 477 flow actions.

## 4. Claims in the brief that are wrong here, or already done

| Claim | Finding |
|---|---|
| 6: merge rights into one gate | **Done for actions** (`os/rights.ts`, "the one rights gate", phase 4). What is left is merging the *declarations* (manifest permissions, flow `requested`, lambda `zeff`, widget grants) into one schema. That is smaller than it reads. |
| 7: build signal → proposal → trial → measured → kept/rolled back | **Largely there.** Problems with owners; repair on trial; checked red then green (`rsi/verify.ts`); the guard against hiding failures; ≤3 tries; `MAX_PER_DAY = 3` (`rsi/auto-fix.ts:22`); the auto-repair switch; rules weighed by outcome after 3 days (`effects.ts`); the anonymous repair ledger and report; pitches (`docs/self-improvement.md` "Pitching"). **Missing:** before/after numbers per kept change (error rate, latency, clicks) as the condition for "kept as improvement". Today "helped" means the situation went away. |
| 1: build an eval harness | **Partly there:** prompt evals against your own past decisions (`npm run eval`, `docs/evals.md`, built from live account data, so not usable in CI or under the no-live-data rule); the repair benchmark with planted faults (`rsi/bench.ts`, `scripts/rsi-bench.mts`, real AI optional); repair-prompt A/B (`rsi/harness.ts`). **Missing:** "build / modify a plugin from a spec". The repair group can reuse `bench.ts`. |
| 4: event-sourced store; reversible drizzle migration | **Premise wrong twice.** Only 59 of ~193 tables are drizzle-managed, and 134 are made by hand on first use, so a drizzle migration can't carry them as is. An event log exists (`docs/timeline.md`), and its design rule is the opposite of the brief's: "The source tables stay the truth". Making events the truth reverses that for every connector. |
| 3: "the view language … caches" | The caches are the client's data answers (`data-kept.ts`) and block lists, not a template compile cache. Templates are parsed per render. |
| 5: "use the existing fixtures/ directory" | `fixtures/` holds one file (`calendar-example.json`). Connector fixtures don't exist yet, and recording them from live accounts is ruled out. They would be synthetic. |
| 2: "one sandbox … per-action folder, memory and time limits, as today" | True for lambdas only. Flow scripts (QuickJS), notebook functions (`vm`), widgets (iframe) and `compute` (in page) each isolate differently. |
| 8: freeze the 1:1 port | It is still the stated rule: AGENTS.md "A rebuild is 1:1", README "phase 5 … under way", `docs/plugins/what-is-left.md`, `port-everything-plan.md`. A freeze changes those four, and my saved working notes, which say the same. |
| 3 vs. AGENTS.md | AGENTS.md says features are composed "in Zeff's own language … blocks and views in the view language", and "Above the RSI layer there is no TypeScript". TSX plugin views reverse this. That can be the right call, but it is a decision about the repo's founding rule, not an implementation detail. |
| Working method: `npm test` + typecheck each phase | My standing instructions for this checkout are: no full suite and no `tsc` unless asked, because the full suite slows the live Zeff on this machine. I need you to confirm that this brief overrides that, or how. For example: the full suite only at a phase's end, with the live server noted. |

## 5. Risks

1. **Phase 4 (data):**
   - The highest risk is ~193 tables, most outside drizzle, moved to a new truth model on real accounts.
   - Data loss and trust loss are both plausible.
   - Reversibility for hand-made tables means writing every down-migration by hand.
2. **Phase 3 (scope):**
   - 5,395 template lines and 140 elements in use.
   - The repair loop, rights scan, server-side render tests, localisation and per-use block state are all built on the view language.
   - A half-finished TSX path doubles what an author must know, the opposite of the goal.
3. **Eval validity:**
   - pass@k with real models costs money and time, and varies.
   - A baseline needs a fixed model and version, a fixed docs snapshot, and enough runs (≥3 per task) to see a 5-point delta.
   - The adapters must run in a throwaway data folder (`setupTempData`), never against the live server.
4. **Trust model:**
   - Merging declarations (phase 6) and generating MCP tools from actions could widen what an agent can call.
   - The generated surface must be read-only by default, with a test that diffs it against today's.
5. **Kernel contract:** the contract is `CONTRACT_VERSION = API_VERSION = 1`, and every plugin declares `apiVersion: 1`. Any break
   means version 2 and a window where both load (`MIN_CONTRACT_VERSION`).
6. **Two repos:** most migration work is in `zeff-plugins`. The approval steps (merge, install, push) multiply.

## 6. Proposed order and effort

| Order | Phase | Effort | Why here |
|---|---|---|---|
| 1 | **8: migration policy: done 2026-12-20** ([docs/migration-policy.md](../migration-policy.md)) | S | A doc change that stops churn at once. Needs your decision on AGENTS.md's "A rebuild is 1:1". |
| 2 | **1: eval harness and baseline** | M–L | Gates everything, as the brief says. Reuse `rsi/bench.ts` for the repair group; headless checks via `renderView`, `checkPluginFolder` and `installTracked` in a temp data dir (as the plugin tests already do). Measure "kit concepts per solution" from the manifest slots, elements and actions a solution uses. |
| 3 | **2 + 6 together: one Action declaration** | L | One schema: capabilities, typed IO, mode `read`/`propose`/`act`. It maps onto what actions already say (`view: auto/click`, `writes`, `needs`) and becomes the capability manifest. Then generate the MCP list from it, behind a test that diffs it with today's. I'd unify the *declaration* first and keep the runtimes (Node lambda vs QuickJS script) behind it. One sandbox for everything would slow flows and isn't needed for the author's mental model. |
| 4 | **3: decided 2026-12-20: no TSX; a smaller view language for RSI** ([plan](03-plan.md)). The text below was the option before the decision. | M (pilot) / XL (all) | Two candidates measured on the same eval: (a) TSX on a typed SDK in the widget iframe; (b) the current language cut to the elements actually used, one filter set for views and flows, and a ≤3k-token guide, with the rest fetched by `tags`. If (b) gets close, it costs a fraction. Port `keep-ext`, `gmail-ext` and `todos-ext`'s main view only after the pilot wins. |
| 5 | **5: connector interface** | L | `pull(since)` / `normalize` / `proposeActions` / click-gated `perform` over today's driver lambda plus sync flow. Synthetic fixtures. Gmail, Calendar, Jira, GitLab first; the rest marked experimental. |
| 6 | **7: improvement loop** | S–M | Mostly naming plus the missing piece: before/after metrics as the condition for "kept as improvement". |
| — | **4: unified store: deferred (decided 2026-12-20)** | XL | I recommend not doing this as written. Instead, a typed entity *read* layer over the existing tables and the timeline, with todos as a projection where that is already true. Revisit after the eval shows that storage concepts are what costs pass@1. |

## 7. Commands behind the numbers

- **Contract counts:** `node --import tsx` on `src/kernel/contract.ts`, printing each list's length:
  - extensionPoints 40;
  - manifestContributes 48;
  - viewElements 179;
  - viewFilters 109;
  - flowFilters 77;
  - formulaFunctions 43;
  - flowNodes 18;
  - flowPermissions 27;
  - widgetCalls 25;
  - metaOps 18.
- **Marketplace usage:** a node script over `zeff-plugins/plugins/*/zeff-plugin.json` and `*.package.json`, counting plugins per
  slot or kind and template lines and elements.
- **Reference size:** `viewReference([], [], [])` gave 48,410 chars; `LAMBDA_DOCS` gave 3,775 chars.
- **Flow actions:** distinct `name: "<x>.<y>"` definitions under `src` gave 477.
- **Tables:** `grep -c sqliteTable( src/db/schema.ts` gave 59; distinct `create table if not exists <name>` under `src` gave 134,
  in 94 files.
- **Line counts:** `wc -l` on the files named above.
