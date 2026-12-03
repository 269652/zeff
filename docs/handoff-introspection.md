# Handoff: introspection, build-on-the-fly and the refactors (state of 2026-12-03)

For whoever continues this work (Copilot or another agent). Delete this file before merging.

## Where it is

| What | Repository | Branch |
| --- | --- | --- |
| Kernel | this one | `feat/introspection` |
| Plugins | `zeff-plugins` | `feat/introspection` |

Both start from `master` (kernel base: `81fd2a3c`). Everything is committed and the two branches are pushed. **Nothing is merged.**
Work on both branches together: tests and several features need the plugins checkout of the same branch.

On the owner's PC they are two worktrees (kernel: `.claude/worktrees/introspection` inside the main checkout; plugins:
`zeff-plugins-introspection` next to it). The main checkout and the running Zeff were not touched.

## The task, as the owner asked it

> "Can you do a major overhaul and refactor and add an introspection module which observes how the user uses the application by
> collecting metrics and activity and the AI can suggest improvements or changes to plugins or configuration. It should also be able
> to produce a whole new plugin or app on the fly which suits the users need and you can pitch your idea refine it with the user and
> build it using the baukasten on the fly ... refactor the plugin system, baukasten, DSL and whatever needs improvement to bring this
> to the next level"

Decisions the owner made — keep to them:

- Recording is **names and counts only** (which page, app, view, flow or tool; when; how long; whether it failed). No content, no
  typed text. On by default with a visible switch, always local, per account.
- Suggestions also appear as **hints in place**. Nothing is changed without the user's click.
- Order: feature first, then the deeper refactors.
- Work in own worktrees and branches; one commit per slice; the owner merges.

## Done

| Commit (kernel) | What |
| --- | --- |
| `9d6d51a2` | Usage recording: names and counts, with a switch |
| `37fd8c2f` | Hints on pages (introspection plugin v1 in zeff-plugins `7eb8df6`) |
| `3d41bbf2` | References made from the code; ignored attributes named with their line; package view checks draw |
| `e558b43b` | Whole apps built by the assistant: change card, Undo (zeff-plugins `a500069`: pitch, refine, build) |
| `64a1b3bf` | A flow without permissions only reads; commands granted by name (zeff-plugins `6a3ab44`) |
| `77c017b9` | One pipe: views take the flows' filters; differing names written down |
| `5ad120ee` | The view and flow docs fit what the assistant reads |

Each is described in `docs/zeff-in-zeff.md`, `docs/extensions/studio.md` or `docs/extensions/workspace.md`, and tested.

## Left to do (refactors, one at a time, each tested, documented and committed)

1. **One tag registry**, the two big view files split per tag group (`workspace/view-template.ts`, `workspace/ui/view-template.tsx`,
   about 2000 lines each). Adding a tag today touches several places.
2. **Routines merged into flows** (`workspace/routines.ts`, `routine-*.ts`, about 25 test files). The owner has live automations and
   agents: a migration with 1:1 parity, the old built-in kept until parity is proven. Agree the plan with the owner first.
3. **One filter dialect** — partly done by the pipe commit. Open: row filters of databases, views and pipelines (`model/filters.ts`,
   `FilterRule`, a view's `where`).
4. **One versioning service** (part versions, app savepoints, package versions).
5. **Plugin names out of the kit**, mostly `SYNC_SOURCES` (`workspace/flows/types.ts`), the vendor list in `flows/declare.ts` and the
   connector step in `flows/connector-actions.ts`.

## Rules of this project

- `AGENTS.md`: this Next.js differs from what you know — read `node_modules/next/dist/docs/` before writing Next code. Its German
  lay-person section applies only to the branch `feature/mum`, not here.
- Nothing plugin-specific in the kernel; kit pieces are generic; plugins are composed from the kit (package, views, flows, functions).
- Rebuilds are 1:1: extend the kit instead of dropping a feature, keep the old built-in until parity.
- The live Zeff is a production build from the main checkout: do not build or restart it unasked. Do not push or merge unasked.
- `data/` of the main checkout is live data: do not read its content.

## Checking

Put the plugins checkout (branch `feat/introspection`) next to this repository and name it in `ZEFF_PLUGINS_REPO`. In a fresh clone
run `npm ci` and `node scripts/integrations.mjs` first (in the owner's worktree `node_modules` resolves from the main checkout).

```sh
export ZEFF_PLUGINS_REPO=../zeff-plugins          # PowerShell: $env:ZEFF_PLUGINS_REPO = "..\zeff-plugins-introspection"
node --import tsx --test tests/<file>.test.ts
npx tsc --noEmit -p tsconfig.json                 # slow; run it alone. One known error: tests/adpworld-ext.test.ts
npx eslint <files>                                # 2 known errors in workspace/ui/view-template.tsx
```

After changing plugins: `node scripts/catalog.mjs` and `--check` in the plugins folder. UI texts go into
`plugins/lang-de/bundle.json` and `lang-es/bundle.json` (never run `scripts/i18n.mts --write`).

## Test failures

**Failing before this work** (checked against `81fd2a3c`, or in files this branch never touched): one test each in `agenda-ext`,
`explorer-ext`, `finances-ext`, `google-calendar-ext`, `people-screens-ext`, `todos-ext`, `plugin-packages`, `workspace-board`
("detailModules…") and `workspace-row-view` ("ensureRowView…"); three in `zeiterfassung-ext`; in `safety` the two "only called from
where a click runs it" (`jira_transition_issue` from `jira-lage/move.ts`, `runGmailCompose` from `lib/todos/workflow.ts` — worth the
owner's attention, they are safety guards); in `ext` the manifest's JSON schema is out of date (`npm run plugin:schema`). The
i18n test "every UI text is in the German and the Spanish pack" fails because the packs lag the kernel.

**Also failing the same way on `81fd2a3c`** (compared in a temporary worktree): "mail attachments: fetched once, the rules
applied…" (a `zeff-attach-*` folder left in the system's temp folder), three "identity: …" tests (people: an import cycle,
`IDENTITY_SOURCE` before initialization — worth fixing), "“worked on it”: a suggestion for a todo…" (0.75 h instead of 0.25),
"a Codex session's next message resumes its thread…" (fails and then keeps the process alive: run with `--test-force-exit`).
A full run (`npm test`) to the end has not been made.

## Open points

- The migration `0110_usage` may need a new number when merged.
- Checked in a browser with a real AI (suggest, wish, pitch, refine, build, change card, Undo, hint). Not yet in a browser: the new
  permissions tab. Try it: `node scripts/test-server.mjs --seed e2e/seed-introspection.mts --real-ai --ttl 480 --port 9460`
  (made-up data in a temp folder), then `/workspace/introspection`.
- The seed leaves the interface in English although it brings the German pack.
- Two template findings left in plugins: `work-ext` `<scroller top=true>`, `zeiterfassung-ext` `<badge color=teal>`.
- A build by the assistant runs as a flow the browser waits for; AI-written functions stay off until switched on and the AI can't
  test-run them.
- Since `64a1b3bf`: flows that existed keep the commands they used (written into their permissions once); new or updated flows must
  be granted the commands they name.
- Importing `flows/declare` first in a fresh process fails on an import cycle (`flowActionsPoint` before initialization); the app and
  the tests load other modules first.
