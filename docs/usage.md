# What Zeff notes about its own use

Zeff can only help you shape it to your day if it knows what you use and what stands in your way. So it notes that —
**names and counts only**, in the account's own database on this PC, sent nowhere. This page says exactly what is noted, what
never is, how long it is kept, who can read it and how to switch it off.

It is a kernel capability (`src/lib/usage`): no plugin is needed for it, and no plugin is named in it. What reads it — an
overview of your habits, suggestions for improvements — is a plugin built from the kit like any other.

## What is noted

One row per use, in `usage_events`:

| Column | What it holds |
| --- | --- |
| `at`, `day`, `hour` | When: the time, and the local day and hour it fell in |
| `kind` | `page`, `flow`, `lambda`, `action`, `tool`, `ai`, `error` or `undo` |
| `name` | The thing's name — see below |
| `ref` | Which one of several: a Workspace page's number — the page opened, or the page a flow, function or action was run from. A number or empty, never a text |
| `via` | What started it: `click`, `view`, `schedule`, `event`, `manual`, `mcp`, `agent`, `session` … |
| `ms` | How long it took — a page: how long it was in view |
| `ok` | Whether it went through |

| Kind | Name | Noted where |
| --- | --- | --- |
| `page` | The page's route: `/todos`, `/workspace/[id]` with the page's number as `ref`, `/todos?part=tickets` | The page itself (`components/UsageBeacon.tsx` → `POST /api/usage`) |
| `flow` | The flow's name | `runFlow` — every way a flow starts |
| `lambda` | The function's name | `runLambda` |
| `action` | The name of one of Zeff's own actions a view did (`do=`) | `runUserAction` |
| `tool` | The MCP tool's name | The tool guard of the MCP server |
| `ai` | The AI step's task name (`via`: which AI) | `llm()` |
| `error` | The route that failed (`via`: `page`, `render`, `route`, `action`) | The error page; `onRequestError` |
| `undo` | `undo` — that you took a change back, not which or what it was | The Undo button (`undoAction`) |

A button on a job's stage step (Again, Skip, Fix …) is an `action` named `stage-step.<button>`, with the job's row as `ref`.

**The trail.** The uses one after another are what a reader can see more in than in the counts: the same steps by hand day after
day, going back and forth between two pages, a change taken back right after it was made, something started again after it
failed. Self Improvement (zeff-plugins `introspection-ext`, its function's `trail.mjs`) reads that from `usage_events` in order
— still names and numbers only — and hands it to its suggestions.

A day's totals per thing are kept beside it, in `usage_days` (`day`, `kind`, `name`, `ref`, `via` → `n`, `fails`, `ms`).

## What is never noted

- What a page showed, a title, a text, a row, a mail, a file.
- What you typed or searched for. Of an address only the route is kept: `/personen/anna-b` is noted as
  `/personen/[...slug]`, a query is dropped (except the one part that names a page of its own, like `?part=tickets`). The
  rule is in `src/lib/usage/shared.ts` (`routeName`, `cleanRoute`): a part of an address stays only when it names a part of
  Zeff — a plugin, a settings tab — and the server cleans what the page sent once more.
- What a flow, a function or a tool was given or answered, and the text of an error.
- Anything of a demo account.

How long a page was in view counts only while its window is visible and you did something in it in the last two minutes
(a pointer or a key — that it happened, not what), and four hours at most.

## How long

- Single uses (`usage_events`): 90 days.
- Day totals (`usage_days`): two years.
- Removed once a day, on the first use noted that day. **Delete everything noted** on the page removes both at once.

## The switch

*Settings → What leaves this PC → What Zeff notes about its use* (`/privacy/usage`). On unless you switch it off (the
preference `usage.recording`). Off: nothing more is noted and the page's reporter isn't even loaded; what was noted stays
until you delete it. The page also shows everything that is kept — the most used things of the last 30 days and the last
uses exactly as they were noted.

## Who reads it

- That page.
- A flow you granted the tables: `permissions.sql: ["usage_events", "usage_days"]`, read with `core.sql.query`. Without
  the grant a flow gets "may not read the table". The switch itself is readable as the preference `usage.recording`
  (`permissions.pref`).
- A plugin's function (lambda) that names the tables in its `lambda.json` (`"sql": ["usage_days", "usage_events"]`) — it
  comes with the plugin you switched on, and only reads.
- Nothing else. An AI sees any of it only when such a flow hands it over in a prompt — which then shows up under *What went
  to the AI* like every other prompt.

Two reads go with it, so that names can be put to the numbers without reading what a page says (both read-only, for flows
and functions):

- `apps.list` → `{ apps: [{ href, label, plugin }] }`: the pages Zeff's menu offers — to tell what is there from what is used.
- `pages.titles` with `ids` (page numbers) or `top: true` → `{ pages: [{ id, title, icon, kind, db?, dbTitle?, top, href }] }`:
  the names of Workspace pages, never their text; a page marked secret is left out. A row says which database it is of
  (`dbTitle`), so a reader can name the database instead of the row.

A flow that counts the pages of the last 30 days:

```json
{
  "name": "habits.pages",
  "permissions": { "sql": ["usage_days"] },
  "nodes": [
    { "id": "q", "kind": "action", "action": "core.sql.query",
      "input": { "sql": "select name, ref, sum(n) n, sum(ms) ms, max(day) last from usage_days where kind = 'page' and day >= date('now', 'localtime', '-30 days') group by name, ref order by n desc" } }
  ],
  "output": "{{ steps.q.rows }}"
}
```

## For code

```ts
import { noted, recordUse } from "@/lib/usage";

recordUse({ kind: "flow", name: "mail.sync", via: "schedule", ms: 420, ok: true });
const answer = await noted({ kind: "lambda", name: l.manifest.name }, () => run(l), (r) => !r.ok);
```

Noting never gets in the way of what is noted: `recordUse` never throws and returns `null` when nothing is noted (the switch
is off, a demo account, a name that is none). Give it a **name** — an identifier of a part of Zeff — never something a user
wrote. A new kind goes into `USE_KINDS` and into the table above.

## Flow runs: the full record is short-lived

A flow's run keeps its whole record in `ws_flow_runs`: the definition it ran and every step's input and output. A flow that
runs by the clock fills hundreds of megabytes that way within weeks. So the old records go, once an hour
(`pruneFlowRuns` in `src/plugins/workspace/flows/store.ts`):

- every flow's **last 20 runs** are always kept (what its page shows),
- beyond those a run that went through is kept **3 days**, one that failed or was stopped **14 days**,
- a run that still runs or waits is never removed.

That a flow ran, when, how long and whether it failed stays for 90 days in `usage_events` — the small record. (SQLite reuses
the freed space; the database file itself only gets smaller when it is compacted.)
