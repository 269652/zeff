# Developing Zeff

## Requirements per plugin

**What your PC still needs** depends on the plugins you turn on — the **Plugins** and **Setup** pages show ✓ / ✗ with
a hint for each:

| For | Needs |
| --- | --- |
| Connectors that read web apps (Outlook, Teams, GitLab, Gmail, WhatsApp, Keep, Google Calendar) | a Chromium browser — Chrome, Edge, Brave or Chromium (`CHROME_PATH` overrides) |
| Work tab, Repos | `git` |
| Jira sync | `uvx` (uv) for `mcp-atlassian`, or any Jira MCP server via `JIRA_MCP_COMMAND` |
| AI | the Claude CLI, Codex CLI or Copilot CLI, signed in once |
| Scanned PDFs, audio | Poppler's `pdftoppm`; a transcriber such as Whisper |

## Connect an agent (MCP)

Every account has its own MCP endpoint; the `/mcp` page lists them with ready-to-paste config.

```bash
claude mcp add --transport http --scope user zeff http://127.0.0.1:9333/api/mcp
```

Agents can book time (`report_time`, `list_time_entries` …), work on todos (`list_todos`, `start_todo`,
`todo_context`, `finish_todo` …) and search knowledge (`search_knowledge`). Each endpoint takes the token of its
account (`Authorization: Bearer …`, Menu → MCP).

## How it works

```
 Web apps you're signed in to          Zeff (Next.js 16, 127.0.0.1)                You
 ─────────────────────────────         ───────────────────────────────            ─────
 Outlook · Teams · Gmail · Keep  ──►   drivers (MCP over stdio, CDP)  ──►  SQLite  ──►  Today · Todos · Mail
 WhatsApp · GitLab · Calendar           syncs ─► Lage (AI) ─► todos      per          Workspace · People
 Signal Desktop · Jira (MCP)            knowledge server · agents        account      Work (agents) · MCP
```

- **Drivers.** Each connector is a small MCP stdio server (`src/plugins/<id>/driver.mjs`) that attaches over CDP to
  the account's automation browser and reads the web app like you would. Sign-ins are yours — Zeff asks, never
  signs in itself. Signal is read from Signal Desktop's own objects, without opening chats or marking them read.
- **The Lage.** Syncs feed an AI pass that turns new activity into todos, loops and reviews. Prompt changes are
  checked with before/after evals on your own past decisions (`npm run eval`, [docs/evals.md](evals.md)).
- **Knowledge.** A Next app of its own per account (`knowledge/`) compiles each page once per version — summary,
  concepts, entities, relations — and answers searches and questions.
- **The launcher.** Electron supervises Zeff and the knowledge servers, serves them as `https://zeff` and
  `https://knowledge.zeff`, restarts them after a crash, and starts with the OS.

Stack: Next.js 16 (App Router, Turbopack), React 19, Tailwind CSS 4, Drizzle ORM + better-sqlite3, MCP SDK v2,
Playwright over CDP, Electron.

### The database

SQLite, one file per account — or PostgreSQL, one schema per account (`ZEFF_DB=postgres`, [docker/team](../docker/team/README.md)).
All code is written for SQLite, synchronous (`getDb()`, `getSqlite()`); what plugins and flows keep is SQLite's SQL too. On PostgreSQL
`src/kernel/storage/engine` stands in for better-sqlite3: `wire.ts` (a synchronous connection: made in a thread,
the socket then used by the main thread itself — `ZEFF_PG_DIRECT=off`: by the thread, as on Windows and with TLS), `dialect.ts`
(each statement translated), `ddl.ts` (tables: run in an empty SQLite first, what changed there is done in PostgreSQL),
`compat-sql.ts` (SQLite's functions), `transfer.ts` (the move, both ways). Each query is a round trip there (a fraction of a
millisecond, not microseconds): ask for many rows at once rather than one by one.

```bash
npm run db -- status                          # which one Zeff is set to, where the data are
npm run db -- move --to postgres              # every account moved (Zeff stopped); --to sqlite: back
# the test suite on PostgreSQL (a throwaway one; from Linux — from Windows into a container each query takes milliseconds):
ZEFF_DB=postgres ZEFF_PG_HOST=… ZEFF_PG_PASSWORD=… ZEFF_PG_PREFIX='t{data}' npm test
```

## Develop

```bash
npm install
npm run dev                    # on a free port
npm test                       # each test file on its own temporary database
npm run test:server            # a disposable server: fresh database, free port, TTL
npm run e2e                    # the browser smoke suite
npm run deploy                 # typecheck, lint, tests, build, restart through the launcher, page probes
```

- **Migrations** are written by hand: `drizzle/00NN_name.sql` (statements separated by `--> statement-breakpoint`)
  plus an entry in `drizzle/meta/_journal.json` with a `when` greater than every earlier one. Don't run
  `db:generate` — its snapshots are long out of date.
- **Risky writes** are tested on a snapshot (`better-sqlite3` `backup()`, `DATABASE_PATH`), never on the live
  database.
- **Writes only on a click** is a test: `tests/safety.test.ts` fails when an automatic step reaches a write.
- **A release** is `npm run release` on the system it is for (native modules): it builds a commit from
  `git archive`, packs the archive with its `.sha256`, then unpacks and starts it with a bare `PATH` and checks
  pages, drivers, work hosts and migrations. `npm run release:check -- <archive>` runs that check alone.

```
src/app/          pages, API routes (api/mcp, api/ext/v1), server actions
src/plugins/<id>/ a built-in plugin: manifest, driver.mjs, server actions, UI
src/lib/          the core: entries, schedule, boards (the Lage), work, sync, mail, ext (external plugins)
src/db/           Drizzle schema, connections, accounts
knowledge/        the knowledge server
launcher/         the Electron launcher
docs/             documentation; docs/plugins is shipped with Zeff (/ext/docs)
examples/plugins/ plugins to copy
tests/  e2e/      node:test + tsx; Playwright smoke suite
```

## Plugins

Start with the [plugin overview](plugins/README.md) and the examples in [`examples/plugins/`](../examples/plugins).
Reference: [marketplace & updates](plugins/repository.md) · [manifest](plugins/manifest.md) ·
[API](plugins/api.md) · [panels](plugins/panels.md) · [hooks](plugins/hooks.md) ·
[trust model](plugins/security.md). `npm run plugin:check -- <folder>` validates a plugin. Integrations that must
not live in a public repo can be mounted as a git submodule under `integrations/`
([docs/integrations.md](integrations.md)).
