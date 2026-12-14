# Performance: show the last answer at once, update behind it

Goal: a page of Zeff shows what it showed last at once and updates itself in the background (stale-while-revalidate) — never a
waterfall where each step waits for the one before. Nothing here knows any plugin; Learn is only the case we measured first.

## What was slow (measured before)

Measured in `next dev` on a copy of the data (so cold numbers include compiling; the warm numbers are the honest ones), Learn as the case.

| What | Before |
| --- | --- |
| `/learn` (reads the plugin's status, then redirects to the Courses page) | 1.4 s – 2.4 s per visit, every visit |
| `<data>` of a page = server actions | one browser's server actions run **one after the other**: `pendingAsksAction` waited 2.2 s behind `syncOverviewAction` (3–9 s, it computes every source's health) |
| first flow after a server start (`learn.courses`) | 2.3 – 5.3 s (loading the flow engine, lambda runner, plugin scan) |
| the flows themselves, warm | `learn.courses` 130–210 ms, `learn.map` 250–380 ms, `learn.progress` ~350 ms, `learn.lesson` 30–130 ms, `learn.dashboard` 200–250 ms |
| a `<data>` depending on another (`cardchat` needs `progress.dueCards`) | a real dependency: it can't start earlier |

So the time was not in the flows but around them: the status read on every `/learn`, the shell's slow sync-menu action blocking
the queue of server actions, the cold start, and a first view in a fresh browser with nothing kept.

## What is cached or parallel now

1. **`<data>` through a route, not a server action** — `POST /api/workspace/data` (src/app/api/workspace/data/route.ts). Requests to a
   route run side by side, so the `<data>` of a page no longer queue behind each other or behind the shell's actions. Same checks,
   same answer shape; if the route can't be reached the old server action runs (ui/view-flows.tsx `askData`).
2. **Last known answer, kept by the server** — `src/lib/data-cache.ts` (`answerKey`, `peekAnswer`, `rememberAnswer`): every finished
   flow / lambda answer is kept per account in memory and in the account's database (table `data_cache`, survives a restart). Where a
   browser has kept nothing (new browser, new device, cleared storage) a `<data>` asks `peek` (≈ 50 ms, nothing computed) at the same
   time as the real run and shows the kept answer (`data.x_status` = `stale`) until the fresh one replaces it. Where the browser has
   its own copy (localStorage, as before) that shows first. A kept answer is never trusted: the fresh run always follows, so after
   your own changes you never keep seeing old data for longer than the run takes. `do` sources (they may change things) are never kept.
3. **One run per thing at a time** — the same flow with the same inputs asked twice at once is computed once (`inflight`).
4. **Slow reads: stale-while-revalidate** — `swr(key, ttl, load)` in the same file: the last value at once, a newer one loaded behind
   it. Used for Learn's status on `/learn` (`learn:status`, 30 s; after the setup click it is read fresh) and for the sync menu's
   source health (`sourceHealth({ stale: true })`), which no longer holds up the shell's actions.
5. **Warm-up at server start** — instrumentation.ts loads the flow engine, lambda runner, the workspace actions and scans the plugins
   (per account) 1.5 s after the start, in the background, so the first page doesn't pay for it.
6. **Quiet sign that it reloads** — a view whose `<data>` shows a kept answer gets a 2 px line at its top edge (absolute, no layout
   shift, off for reduced motion and print).

## After

Same machine, same copy of the data, warm:

| What | Before | After |
| --- | --- | --- |
| `/learn` | 1.4 – 2.4 s | 0.15 – 0.17 s (first visit after a start ≈ 0.5 s) |
| kept answer of a `<data>` (new browser) | none — empty until the flow ran (0.15–0.4 s + queue) | ≈ 50 ms (`peek`) |
| `<data>` of a page | queued one behind the other | side by side (two POSTs seen in parallel on the Courses page) |
| shell's sync-menu action | 3 – 9 s, blocked the queue | not in the way of the `<data>` any more; health from the last read |

The flows' own run time (30 – 380 ms warm) is unchanged; what changed is how long the page waits for them.

## Answers per input: switching tabs (`<data>` in the browser)

A `<data>` keeps every answer per **page, source and resolved inputs** (src/plugins/workspace/ui/data-kept.ts: in memory for the
session — no size limit, 80 answers — and in localStorage as before, now keyed by the parsed inputs). What templates see:

| | |
| --- | --- |
| inputs seen before (Done → Open → Done) | the kept answer at once (`data.x_status` = `stale`), the fresh one replaces it |
| new inputs, nothing kept | `data.x` empty, `data.x_loading` true — never the answer for the other inputs; the server's kept answer (`peek`) if it has one |
| `{{#if data.x…}}…{{#else}}…{{/if}}`, `{{#each data.x…}}` while `x_loading` | the kit's loader (LoadingScreen, block size) in their place — by itself; `<loading/>` to place one |
| `data.x_last` | the last answer whatever it was asked with — for counts and headings that may show the one before meanwhile (a condition that reads `x_last` / `x_loading` decides by itself) |
| `hold="filter, chips, limit"` | when only these inputs change, the answer on screen stays while the new one loads (a search narrowing, "Show more"); a text typed on or taken back by a few letters counts as held by itself |
| `preload="scope=open\|done\|worker"` | once the current answer is in, the other values' answers are asked quietly (idle time, one at a time for the page, not while the tab is hidden, each at most every 30 s, through the same coalescing) — the first switch shows at once |

Rows keep their DOM across a newer answer: an `{{#each}}` item with an `id` (else `key`, `name`, `label`, `group`) is keyed by it,
the other blocks of a level by tag + look/tone + how many came before (card-template.tsx `siblingKeys`) — a callout shown above a
list doesn't redraw it. Measured on a test server (`next dev`, Todos with e2e/todos-parity-seed.mts, in-page per animation frame):

| Switch | Before | After |
| --- | --- | --- |
| Open → Done, first time | the open list's shape: Done empty, no indicator, ~0.7 s | loader in the first frame, the list at ~0.7 s; after the idle preload (~3 s on the page): the list in the first frame (35 ms) |
| Done again / Open again | reloaded from scratch | kept list in the first frame (32–85 ms Done, 110–280 ms Open — dev-mode render of the view), refreshed behind |
| a todo ticked | the list below a new callout drawn anew | the other rows keep their DOM nodes (5 of 5), no loader |
| Report Week ↔ Month (scripts/parity-seed-time.mts) | — | first Week: loader, content at ~0.66 s; then each switch shows the kept view in the first frame (~0.2 s) |

## Measuring

- `ZEFF_PERF=1` — every flow / lambda run of a view logs `[perf] flow learn.courses 130ms` (src/plugins/workspace/perf.ts).
- `scripts/perf-flows.mts` — runs flows three times and prints the time of each run:
  `PERF_ACCOUNT=privat npx tsx scripts/perf-flows.mts "learn.courses n=0, learn.map course=Französisch von A1 bis B2"`
  (set `DATABASE_PATH` and `ZEFF_PLUGINS_DIR` to a **copy** of the data).

## Still slow / next

- The very first flow of a lambda-backed screen after a start (a lambda starts a Node process, 100 – 300 ms; the module load part is warmed up now).
- `learn.map` and `learn.progress` recompute everything on each fresh run (they are 16 – 27 KB of output); materialising them in a
  table that the writes keep up to date would make the fresh run itself cheap. Needs a generic "this flow reads these databases"
  declaration for invalidation — not done.
- A `<data>` that needs another's answer (`cardchat` after `progress`) stays sequential by nature.
- Other plugin screens (Todos, Time tracking, Work sessions, People, Documents) get the route, the kept answers and the status line
  automatically where they use `<data>`; screens that load by server actions of their own (not `<data>`) are not touched yet.
- Prefetch of the next pages and bundle size (dev mode hides them) were not measured; measure on `next build` before touching them.

## Compiling (`next dev`)

The pages are only as quick as the dev server compiles them. Measured with `node scripts/perf-dev.mjs` (a disposable test server
— scripts/test-server.mjs — cold, its own dist dir removed first; headless Chrome; the API routes the pages call; an edit and the
recompile; the server's memory and what it wrote; `--trace` for Turbopack's own trace, `--warm-cache` for a restart).

What made it slow, and what keeps it fast:

1. **Dynamic imports on the server.** The server code has ~3 400 `await import()`. Turbopack makes each of them a chunk group, and
   by default (in `next dev`) a group carries *everything* its import reaches — also what the page loading it already has. As Zeff
   grew this got quadratic: 1.4 GB of server chunks for eight pages, the instrumentation alone ~52 000 copies of ~1 900 modules.
   `experimental.turbopackServerSideNestedAsyncChunking` (next.config.ts) makes a group carry only what isn't loaded yet.
2. **An entry that loads nothing statically.** Nested chunking only helps when the entry (a page, a route handler, the
   instrumentation) already has most of what its dynamic imports reach: an entry of a few modules with a dozen sibling
   `await import()`s of big subgraphs still costs one chunk group per path. The instrumentation imports its
   parts statically from one file (instrumentation-node.ts). Check with
   perf-dev: an entry whose cold compile is far above its neighbours' is usually this.
3. **Big server-only libraries bundled per layer.** Instrumentation, pages and route handlers are separate layers that each compile
   what they use; drizzle, zod and the mail libraries were a quarter of the modules. They are `serverExternalPackages` now (Node
   loads them from node_modules). Add a new big server-side dependency there too.
4. **The mods' catalog** (next.config.ts writes zeff-hooks.json at every start): parsed all of src/ — 6–9 s before anything
   compiled; now only the changed files (cache in `<dist dir>/cache/zeff-hooks.json`).
5. **The mods' build loader** (scripts/mods/hook-loader.cjs) ran on every file once per layer, parsing it each time: ~20 % of a
   cold compile (A/B with `ZEFF_MOD_HOOKS=0`). It keeps its answer per file and text now, and next.config.ts hands it only files
   it would hook (an exported function or const, no "use server") — on par with hooks off.

6. **Reading an extension point used to compile every plugin's server.** The points now live on globalThis
   (lib/plugin-kit/extension-point.ts) and the server's start registers everything once (instrumentation-node.ts imports
   `@/plugins/contributions` statically, before anything serves). Pages and route handlers read the points without importing
   the contributions — **never import `@/plugins/contributions` from src/**, or that entry compiles all ~620 modules of the
   plugins' servers again. Only the instrumentation layer still compiles them, once, at the start. Tests and scripts (no
   server start) import it themselves where they read a point.
7. **One convenience import gluing a cluster into every page.** The root layout went from ~760 statically reached src modules
   to ~300, the Todos page from ~640 to ~36, by cutting single edges, each visible with a graph walk (what a module statically
   imports, recursively): the all-actions barrel `@/app/actions` (SiteHeader took one menu action through it and with it the
   sync world and the mounted integrations — import the action from its own `@/app/actions/<domain>` file; same for the
   workspace's `../actions` barrel); `actions/services.ts`'s static imports of the sync actions (now inside the actions that
   use them); and two store cycles, broken with a slot each instead of a static import — the jira store's own-ticket cards
   (lib/jira/ticket-card-shared.ts, registered by lib/items/tickets.ts) and the work store's live sessions (lib/work/shared.ts,
   registered by lib/work/live-driver.ts). The slot pattern: the light shared module holds a globalThis field with a
   `provide…()` setter; the heavy module registers itself when it loads (the server's start loads it); the store reads
   through the slot and does without when nothing registered.

Still costly: the server's start compiles the instrumentation layer with every plugin's server (~20 s cold), and the first
page and the first route handler each compile their own layer of what they statically reach. A restart reuses Turbopack's
cache (`--warm-cache`: pages 0.3–3 s). Compiling the route handlers in the background after the start was tried: it made the
first page that much slower (both compile at once), so it is not done.

Not causes (measured): source maps (off: no faster), a storm of file writes elsewhere under Turbopack's root (no recompiles).

## Compiling (`next build`, Webpack)

The same dynamic imports were the production build's memory problem: Webpack made one chunk group per
`await import()` (3 500+ in src/), each carrying everything it reaches — most of it shared with the page
importing it, so the chunk graph grew quadratically and the build ran out of memory (16+ GB on a 32 GB
machine, never finishing). On the server a split buys nothing — the chunks sit in the same folder and load
with require — so next.config.ts parses Zeff's own modules with `dynamicImportMode: "eager"` for the server
compilers only: no chunk groups, and a module still runs when its `await import()` line runs. The browser
keeps its code splitting. Measured on the same checkout, cold, type check off (scripts/build.mjs path):

| | before | after |
| --- | --- | --- |
| server chunk files | 1 134 written in the first 70 s, still compiling | **43** |
| peak memory of the whole build | 3.3 GB after 70 s and rising (16+ GB on the reporter's machine) | **3.7 GB, build done** |
| time | never finished there | **≈ 2 min** (≈ 2.5 min with mods) |

`experimental.webpackMemoryOptimizations` is on too (Next shares repeated strings between modules).
Keep server-side `await import()` for runtime laziness if you like — it no longer costs build memory.

**The file tracer was the other half** — the half that still never finished on a developer's Windows machine.
After the server's modules are built, Next's trace plugin reads Zeff's sources for file paths (for the
`.nft.json` of `output: "standalone"`, which Zeff doesn't use). A path it can only half work out —
`path.join(process.cwd(), dir, file)`, a file under `os.tmpdir()` or the home folder — becomes a search: of the
whole checkout (the worktrees under .claude/, data/, every .next*), and on Windows, where the tracing root is
the home folder (it follows `turbopack.root`), of `AppData\Local`, `Desktop`, `Downloads` and `Pictures` too.
Every file found is then noted on every module that reaches that line. A clean checkout only paid memory for
it; here the step was still running after 7 minutes at 4.7 GB. `outputFileTracingExcludes` doesn't reach
that plugin in a webpack build, so next.config.ts (`noTraceSearches`) hands it one ignore pattern, `[*]`:
every search (a path with a `*` in it) is skipped, a file the code names outright is traced as before.
The same rule now also knows a mounted integration by its real folder (integrations/booking is a link to
a checkout beside Zeff's: webpack sees it as `…/Zeff-booking/…`, which the `integrations/` pattern missed).

Measured on that Windows machine (32 GB, cold): the tracing step 6 s instead of never; the server compile
done after 98 s; the whole build **3.3 min** (`npm run build`), **4.3 min** as the deploy builds it (mods
on, the dev server running beside it; the server compile's process peaks at ≈ 4.1 GB there).

### A deploy from a warm cache: 285 s → 66 s

By December the deploy's build took 4.5–5 minutes again, every time — webpack's own cache (`.next-build/cache/webpack`, 4 GB)
didn't help. `ZEFF_BUILD_PROFILE=1` (scripts/build-profile.cjs) shows per compiler how many modules came from the cache and how long
make, seal and emit took, how many imports were resolved again, and what the cache restored or found invalid;
`ZEFF_BUILD_CPU_PROFILE=<folder>` writes the CPU profile of each compiler's make step besides. What it found:

- **The cache was thrown away.** It is keyed by the checkout's path — `c:\…` when the deploy was started from VS Code's terminal,
  `C:\…` from elsewhere — and by next.config.ts's text (any edit there: a cold build). The deploy and `npm run build` now spell the
  drive letter in capitals. The profiler lives in its own file so that switching it on doesn't cost a cold build. Bonus: the
  booking integration's imports no longer appear under both spellings ("multiple modules with names that only differ in casing",
  220 modules built twice).
- **Collecting build traces: 40–80 s for files nothing reads.** After the compile Next parsed every server chunk once more for the
  `.nft.json` files (`output: "standalone"` and hosting platforms; `next start` never opens them). The tracer now follows nothing and
  that step gets no chunks (next.config.ts, `noTraceSearches`; `ZEFF_BUILD_TRACES=1` brings full traces back): 2 s.
- **Every import resolved again, outside the cache.** For each import of the server's code Next asks whether it is a package to keep
  out of the bundle, and resolves it up to four times to know. Zeff's own imports (`@/…`, and relative ones from outside
  node_modules) are always bundled, so they get that answer at once (`ownImportsBundled`): 340 000 resolves → 175 000, the server's
  make from a warm cache 69 s → 31–38 s, a cold one 115–167 s → 49 s.
- **The server's code is neither minified nor scope-hoisted** (`serverMinification: false`, `concatenateModules: false` on the server
  only): nobody downloads it.
- **Node had one thread for file access** (`UV_THREADPOOL_SIZE=1`): every module read and the cache's write waited in line. Four now.
- **The deploy copied the live database (1 GB) before every build: 11 s.** The build opens a new, empty one now — nothing it writes
  holds data (every page renders on demand; prerendered are only the icons, the manifest and Next's error page).

Measured on the same machine (32 GB, the live server running beside it):

| | build | server compile (make) | client compile |
| --- | --- | --- | --- |
| before, every deploy | 285 s | 130 s | 24 s |
| after, cold (next.config.ts changed) | 171 s | 63 s (49 s) | 58 s |
| after, warm (the usual deploy) | **66–70 s** | 41 s (31 s) | 6 s |

What is left of a warm build: the server's make (Next's client-component scan ≈ 9 s, checking 175 000 cached resolves), the cache's
write after each compiler (≈ 7 s), collecting the pages' data with one worker (≈ 6 s).
