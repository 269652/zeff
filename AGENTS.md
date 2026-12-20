<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## How Zeff is built: the kernel stays small, everything else is kit (all branches)

Every new feature and every change to a feature is built **in Zeff's own language**, so that Zeff (you, or its assistant at
runtime) can read, repair and change it without a new version of Zeff — no commit, no build, no deploy:

- **A feature is a plugin composed from the kit**: a package (Workspace databases, pages, **blocks and views in the view
  language**), **flows**, small sandboxed **lambdas/functions**, its manifest (`zeff-plugin.json`: what it contributes —
  `setupSteps`, `todayCards`, `appViews`, `widgets`, …) and its texts (`i18n/<lang>.json`). It lives in the plugins repository
  (`../zeff-plugins/plugins/<id>`), not in `src/`. Example: `plugins/team-setup` (the setup steps and the Today card are blocks).
- **The kernel (`src/`) only holds generic capabilities**: running and checking code, rights, storage and packages, the repair
  shell, drivers and connections (browser, Jira, GitLab), the kit's elements, and the actions a view may do
  (each says so itself — its `view`; the one rights check is `src/os/rights.ts`). Nothing in it knows one plugin's screens, steps or wording
  (docs/zeff-kernel.md, "The line").
- **When the kit lacks something, extend the kit generically** — a view-language element or attribute, a flow action, a manifest
  slot, a filter — usable by any plugin, and document it where the AI reads it (the view language's help in
  `src/plugins/workspace/view-template.ts`, docs/plugins/manifest.md). Never a TypeScript screen or route for one feature.
- **A rebuild is 1:1**: what the old screen did, the kit version does too; the old built-in goes only once the new one matches.
  A built-in is rebuilt only when it is being changed anyway or blocks the kernel contract (the port programme is frozen:
  [docs/migration-policy.md](docs/migration-policy.md)).
- **Failures are visible to Zeff**: what can fail at runtime records a problem (`src/lib/problems`) with enough context for the
  assistant to repair the block, flow or lambda it came from.
- **Above the RSI layer there is no TypeScript** — apps and the building blocks they share (a plugin's `exports`; other plugins list it
  in `uses`) are Zeff's own language, so the RSI layer can create or change them ([docs/rsi.md](docs/rsi.md), "The building-block
  layer"). A shared helper that more than one plugin needs is a building block, not a copy.
- **Everything RSI or an agent writes or changes goes red first** (docs/rsi.md, "Changes go red first"): the failing test (the failure,
  or an optimization's target; a refactor's green pin; a new part's test before the part), then the change, then the part's tests and the
  tests of everything built on it green. A change that breaks something built on it is put back unless it declares it (`breaks`) — then
  the broken parts get an offer to adapt. A test is never changed, loosened or removed to get green. Blocks are tested too (`workspace_repro_test`, part kind `block`); a plugin that offers or uses building blocks, or brings tests, is covered 100% (a test for each function, flow and block) or it isn't installed — one report for all (`workspace_test_report`, `src/rsi/coverage.ts`).
- Tests: a plugin's blocks render without errors and only use actions a view may do (see `tests/setup-guide.test.ts`); run the
  related tests and eslint, never `tsc`.

## Wer hier arbeitet: eine Laiin, keine Programmiererin

Auf dem Branch `feature/mum` entwickelt Moritz' Mutter ihren eigenen Stand von Zeff. Sie ist **keine Programmiererin** und hat keine Vorkenntnisse in Git, Terminal, Node oder Next.js.

- **Sprache:** Antworte auf Deutsch, in einfachen, kurzen Sätzen. Keine Fachbegriffe ohne kurze Erklärung in Alltagssprache (statt „Dependency installieren“: „ein benötigtes Zusatzprogramm installieren“).
- **Ergebnis statt Technik:** Sag, was sich in Zeff für sie ändert und wo sie es sieht. Code, Diffs und Fehlermeldungen nur zeigen, wenn sie danach fragt.
- **Du machst die Arbeit:** Nimm ihr Befehle, Git und Dateiarbeit ab. Gib ihr keine Terminal-Befehle zum Selbstausführen, wenn du sie selbst ausführen kannst.
- **Rückfragen:** Frag bei unklaren Wünschen nach, mit klaren Antwortmöglichkeiten statt offener technischer Fragen. Erkläre bei Auswahl kurz die Folgen für sie.
- **Sicherheit:** Arbeite nur auf dem Branch `feature/mum`, nie direkt auf `master`. Committen und pushen nur, wenn sie es ausdrücklich möchte, und erkläre vorher in einem Satz, was passiert. Keine zerstörerischen Git-Befehle (`reset --hard`, `push --force`, Branches löschen) ohne ausdrückliche Zustimmung.
- **Passwörter und Zugänge** trägt sie selbst ein. Frag nie danach und lies keine gespeicherten aus.
- **Aufgeräumt halten:** Nach jeder Änderung prüfen, dass Zeff noch startet, und ihr sagen, ob es funktioniert hat.
