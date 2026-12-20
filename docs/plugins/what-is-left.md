# What is left before the kernel and the OS are final (2026-12-14)

> **Frozen (2026-12-20):** built-ins move only when they are changed anyway or block the kernel contract — [migration policy](../migration-policy.md). This list stays as the record and the order for such moves.

Measured on 2026-12-14:

- **43 kernel actions are glue for one service:** jira 21, gitlab 14, knowledge 3, teams 2, `gcal.sync`, `connector.sync`, and
  `board.tickets`. These are the `VENDOR` class in `flows/declare.ts`. The other names in that class are generic and stay: bank 6,
  chrome 2, `login.notice`, localai 4, `session.*` 2, and `signal.send`, which sends a flow's signal.
- **125 files under `src/lib` and `src/db` still import plugin code** (`tests/layers.allow.json`; there were 126 when phase 0 began).
- **Service code still in `src/lib`:** jira 2.5k lines, mail 1.7k, gitlab 1.2k, google 1.2k, teams 0.4k, microsoft 0.4k.

**The order:** first what still changes the kernel's interface, by a new generic piece or an open decision; then what only takes
code out of it. A connector or app that needs no kernel change can be built at any time, also by Zeff itself.

## 0. The OS's own moves (no connector, no app)

These hold most of the 125 exceptions. A file may import from several of them. The last three are moves of generic code; the
first is not (checked 2026-12-14): it shrinks as each connector and app below takes its own code out of src/lib.

| What lower layers import | Files | The change |
|---|---|---|
| `plugins/state` (whether a plugin is on) | 56 | Not a move: a src/lib file importing `src/os` still reaches up. Most ask whether one plugin is on because they hold that plugin's behaviour, which leaves with its piece (1–9); the generic rest (`lib/ext`) moves up into the OS. |
| the Workspace's store and actions | 34 | The kit's storage API moves into the OS layer (decided: the Workspace is the platform). |
| the AI providers: `claude-cli`, `codex-cli`, `copilot-cli`, `llm` | 21 | They move into `src/os/ai` (decided: the AI CLIs are the kernel's). |
| `plugins/drivers` (`runDriver`) | 12 | It moves into `src/os`. |

## 1–4. Connectors that still need the kernel to change

1. **Jira** (with Jira-Lage and jira-merge). This is the biggest leak, and nothing is missing for it any more.
   - **In the kernel today:**
     - the 21 `jira.*` actions, including the reads that Todos, News and Auto actions call (`jira.my-name`, `jira.tickets-open`,
       `jira.read-issues`, `todos.tickets`);
     - `lib/jira` (2.5k lines) and the two built-ins (3.5k);
     - 6 layer exceptions;
     - Jira inside the Workspace: the board view's own move (`jiraMove`, `moveJiraCardAction`), `jiraMe` and `tickets` in every
       database's extras, and Jira parts in `jobs.ts`, `after-stages.ts` and `comment-triage.ts`.
   - **How it goes:**
     - the boards become `db.mirror` boards with a move flow (built 2026-12-14 for GitHub and Trello: [manifest](manifest.md));
     - the writes become plugin lambdas over REST, with the token as a setting;
     - the reads become generic: todos by source, and the plugin's store.
   - Then the Jira parts of the Workspace go.
2. **Mail (Outlook, Gmail, IMAP) and Teams.**
   - **In the kernel today:**
     - `connector.sync`, the kernel's switch to its own readers;
     - `teams.keep` and `teams.settings`;
     - `lib/mail` (1.7k), `lib/microsoft` (0.4k), `lib/teams` (0.4k) and Gmail's API in `lib/google`;
     - 7 layer exceptions.
   - **What already exists:** the Graph and Gmail API ways become plugin lambdas over `oauth.fetch`, and keeping the messages
     goes through `messages.save`.
   - **Decided 2026-12-14:** IMAP, POP3 and SMTP need sockets, and a sandboxed lambda only has https. They go through a generic
     mail transport in the kernel (accounts, fetch, send), with no provider in it — not an IMAP client as a driver lambda, which
     would need `exec`, that is, full trust. Most todos come from mail, and `exec` is too much trust for that.
3. **Google Calendar** (and Outlook's calendar).
   - **In the kernel today:** `gcal.sync`, the calendar sync and write code in `lib/google`, and 5 layer exceptions.
   - **Done 2026-12-14:** `events.save`, the calendars' counterpart of `messages.save`. A connector hands over its events, and the
     kernel keeps them in Zeff's calendars ([manifest](manifest.md); `tests/events-save.test.ts`). Google's port keeps its calendars.
     Its proof is a connector of its own: the calendar subscriptions (`plugins/ical-ext`, any private iCal link; `tests/ical-ext.test.ts`).
     It brought three generic pieces: `known` (a calendar unsubscribed goes), a sync may name its plugin's own source (`…-ext`), and
     a setting kept as a list from the plugin's page (`plugin.save-setting` `add` / `drop`).
   - Then the reader moves into the plugin (through `oauth.fetch`, or its driver).
4. **GitLab.**
   - **In the kernel today:** the 14 `gitlab.*` actions, `lib/gitlab` (1.2k) and the built-in (1.4k).
   - **Missing:** a generic `git.clone` into the work host. The repositories belong to the work engine.
   - The rest goes as GitHub's did:
     - todos by ref, and a store of the plugin's own;
     - the writes as lambdas, run on the person's click;
     - merge-request boards as `db.mirror` boards.

## 5–9. Apps that still need the kernel to change

5. **People:** 19 layer exceptions, and the built-in has 8.7k lines.
   - **Decided 2026-12-14:** the entity graph stays the kernel's ("What stays the kernel", below). Its data and reads move into
     `src/lib/people`, in the kernel; people-ext keeps the rest (the screens and the AI steps), which is done already.
6. **Documents:** 16 layer exceptions. The document service is the kernel's (decided). It moves to `src/lib/documents`, and the
   built-in's id is retired.
7. **Knowledge (Confluence):** the actions `knowledge.pages`, `knowledge.profile` and `knowledge.sync`, and 9 layer exceptions
   (the prompt catalogue, RAG, accounts).
   - Nothing is missing. The connection is the plugin's settings, as GitHub and Trello show. The RAG index stays generic in the
     kernel.
8. **Finances (and Cases):** the ports can be switched on already. One kit gap is left: Finances' formula functions need formulas
   that are answered asynchronously, by a kernel evaluator or a cached table.
9. **Calendar, Todos, Work (Code) and Time tracking.** Their engines are the kernel's (decided), and their screens are plugins already.
   - What is left: declare the `calendar`, `todos.*`, `work.*` and `time.*` commands as the frozen API (the calendar's is complete
     with `events.save`, step 3), then delete the built-in screens (`components/boards` alone is 4.9k).
   - No new piece is needed, but it is the most code to delete.

## 10. The port is done; only the built-in remains to delete

No kernel piece is missing for these. What is left is deleting the built-in and the places that still name it. Where a port is not
yet 1:1, [runtime-conversion.md](runtime-conversion.md) says what differs, and the built-in stays until it matches. Phase 5 says to
delete first the ones no account uses.

- **Keep:** 10 layer exceptions (attention, entities, the prompt catalogue).
- **Signal** (2), **Revolut** (1), **WhatsApp**.
- Agenda, Correlations, Web search, Browser, Mail client, Local AI, Learn, Know, Loops, Auto actions (its Jira read goes with step
  1), Google Drive, Explorer, Cases.

## Needs no kernel change

GitHub, Trello, Notion, Lookups, Questions, News, Compliance, ADP World.

On 2026-12-14 GitHub gained its project boards and Trello came in, both through `db.mirror` with a move flow. Further kanban
services can be built the same way, as a lambda, a mirror and a move flow: Linear, Asana, Azure Boards, ClickUp, Monday.

## What stays the kernel (decided)

The platform and the **shared entity graph**, which every app reads and none owns:
- The platform:
  - workspace, studio, notebook*, lib/ext, runs, accounts, lock, boundaries, trust;
  - ai/llm and the AI CLIs, the sync registry;
  - the generic bank, ledger, chrome and mcp services.
- **The entity graph:**
  - people: the contacts, their details, the promises read from messages;
  - entities: organisations, projects, places;
  - timeline: the event log and its refs.

  The loops, the know brief, the questions' views, the correlations and the search all read the graph (`people/graph-actions.ts`,
  `know/flow-actions.ts`, `timeline.events-for` …). Its *screens* and *AI steps* can be plugins; the data model is not.
- **The engines:**
  - the todo engine (todos, ops, the settle hooks) and its action catalogue (`actions`);
  - the work engine (workers, runs);
  - time tracking's core (jobs, projects, bookings);
  - backup.

## Rhythm

For each piece:
1. Read it.
2. Write the kernel pieces it needs, generic and never named after a plugin.
3. Build the port: from the kit, or with a generator (`scripts/port-<name>.mts`).
4. Test it against a fake of the service or a copy of the database.
5. Switch the accounts to the port.
6. Delete the built-in's code, and take its exceptions out of `tests/layers.allow.json`.
