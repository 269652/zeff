# The manifest: `zeff-plugin.json`

Every plugin folder has one. Zeff checks it when it looks at the plugins folder; what's wrong with it is shown
on the Plugins page (*Not loaded: …*). A manifest is JSON (a BOM is fine). The machine-readable definition is
[`zeff-plugin.schema.json`](zeff-plugin.schema.json), generated from the code that validates it
(`npm run plugin:schema`).

```json
{
  "$schema": "http://127.0.0.1:9333/ext/sdk/zeff-plugin.schema.json",
  "id": "run-dashboard",
  "name": "Run dashboard",
  "version": "1.0.0",
  "description": "Recent runs at a glance",
  "author": "You",
  "homepage": "https://example.com",
  "apiVersion": 1,
  "permissions": ["work.read", "work.write", "prompt"],
  "contributes": { }
}
```

## Top-level fields

| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| `id` | string | yes | `a`–`z`, digits and `-`, starting with a letter, 2–40 characters. **Also the folder's name** (`plugins/<id>/`). Not `sdk`, `docs`, `view` or `raw` (Zeff's own paths). |
| `name` | string | yes | What the Plugins page shows, up to 60 characters. |
| `apiVersion` | integer | yes | The extension API version the plugin was written for. This Zeff speaks **1**. A higher number is refused. |
| `version` | string | no | Free text (`1.2.0`), shown on the Plugins page. Default `0.0.0`. |
| `description` | string | no | One to three sentences, up to 600 characters (the marketplace shows the start on its card). |
| `author`, `homepage` | string | no | Shown / informational. `homepage` must be a URL. |
| `keywords` | string[] | no | Up to 20 words the marketplace (**Plugins → Browse**, the header's search) finds it by. |
| `category` | string | no | Where the marketplace files it: `app`, `connector`, `communication`, `ai`, `time`, `finance`, `knowledge`, `language`, `developer` or `system`. |
| `icon` | string | no | An emoji, or the path of a small image in the folder (png, svg, jpg, webp; up to 32 kB) — the marketplace's card. |
| `screenshots` | string[] | no | Up to 8 images in the folder, shown in the marketplace's details. |
| `requires` | object | no | `{ "plugins": ["other-plugin"] }` — other plugins it needs (shown in the marketplace). The extension API it needs is `apiVersion`. |
| `exports` | object | no | `{ "lambdas": [...], "flows": [...], "blocks": [...] }` — the **building blocks** it offers other plugins (a plugin that other plugins are built on). What is listed is its contract: a change that breaks one is a new major version. See [the building-block layer](../rsi.md#the-building-block-layer). |
| `uses` | object | no | `{ "kit-core": "^1.0.0" }` — the building-block plugins it is built on, each with the versions it works with. Not installed (or none that fits): it isn't installed. An update of a building block that it doesn't fit **waits** until it is adapted (Zeff offers that). |
| `tests` | string | no | A JSON file of its tests — **a plugin that offers or uses building blocks, or names this file, needs a test for each of its functions, flows and blocks, or it isn't installed**: `[{ "name": "…", "part": { "kind": "lambda" \| "flow" \| "block", "name": "…" }, "event" \| "input" \| "params", "data": {…}, "database": 12, "use": "<list…>", "secrets": {…made up…}, "tape": {…}, "expect": { "contains": ["…"], "notContains": ["…"], "ok": true, "result": {…}, "error": "…", "maxMs": 500, "maxCalls": { "ai.": 1 } } }]`. Taken up when it is installed or updated and **run on every change of what it uses**; one that is red where it was installed is offered to be fixed. A function is played from `tape` (no network, nothing done), a flow runs dry. |
| `repository` | object | no | Where newer versions are: `{ "url": "https://github.com/owner/repo", "path": "apps/notes", "branch": "main" }` — a GitHub repository, the plugin's folder in it (empty: its top), the branch (default: the repository's). Plugins → *Sources* then checks it and updates on a click. |
| `permissions` | string[] | no | What the plugin may do, see below. Default none. |
| `contributes` | object | no | What it adds, see below. |
| `$schema` | string | no | For editors. Ignored by Zeff. |

Unknown fields are ignored.

## Versions and updates from GitHub

One GitHub repository can hold many plugins and apps — each in a folder with its own `zeff-plugin.json`, whose `version` (semver,
`1.4.2`) is the one that counts:

```
zeff-apps/
  apps/notes/zeff-plugin.json      { "id": "notes", "version": "1.1.0", … }
  apps/notes/app.json              (its Workspace app: contributes.workspacePackages)
  tools/calc/zeff-plugin.json      { "id": "calc", "version": "2.0.0", … }
```

In Zeff, **Plugins → Sources → Add a repository** (a private one with a token you enter there). Zeff reads the repository's tree and
its `catalog.json` (or, without one, every manifest in it, up to four folders deep — see [the marketplace](repository.md#the-marketplace-and-catalogjson)), shows each plugin with the version there against the one installed, and offers
**Install** or **Update to x.y.z** (and *Update all*). A click fetches exactly that folder at the commit it read and writes it into the
plugins folder (the folder is named by the `id`). What happens then:

- A plugin installed from a source starts **switched off**; permissions an update adds are held back until you switch it on again.
- A function you (or the AI) changed in Zeff — its versions are in `.versions/` — **stays as you made it**; files the new version no
  longer has go (only files the source brought).
- Its Workspace app, when installed, is **updated in place** the usual way (what you changed there stays; a save point is kept first).
- Zeff remembers where each came from (repository, folder, branch, commit). A plugin can also name its repository itself (`repository`
  above): it then shows up under Sources without being added. Nothing is checked or updated by itself — *Check now* reads again (the
  answer is kept ten minutes).

To publish a new version: change the folder, raise `version` in its `zeff-plugin.json`, push. (`Save as plugin` on a page writes such a
folder — commit it into your repository.)

### Changed in Zeff: kept states and Undo

A plugin can be written in Zeff itself: by the assistant (`workspace_save_plugin`: the manifest and the files by their path —
`i18n/de.json`, a package, rules; with `keep` only the files sent change) or by a flow (`plugin.save`, `plugin.delete`, with
`meta:plugins`). Before each change the folder as it was is kept as a state (the newest 30 per plugin, up to 20 MB a state; `node_modules`
and `.git` are not kept — [plugin-versions.ts](../../src/plugins/workspace/plugin-versions.ts)). A change made in an assistant's answer
belongs to that answer's Undo: a changed plugin comes back as it was, a new one goes again, a deleted one comes back.
`workspace_plugin_source` reads a plugin with its states (`version`: one of them), `workspace_restore_plugin` brings one back.

What the assistant writes is checked like any plugin folder (nothing is written when it doesn't pass) and **switched off** — one that was
on too — until you switch it on under Menu → Plugins, where its permissions are granted. A plugin asking for `exec` is not the
assistant's to write.

## Permissions

You grant them when you turn the plugin on (the confirmation lists them). A permission the manifest doesn't name
is never granted, and a method or contribution that needs one fails or is skipped without it.

| Permission | Allows | Needed by |
| --- | --- | --- |
| `work.read` | Read Work sessions, their logs and results | `work.runs.list`, `work.runs.get`, `work.runs.log` |
| `work.write` | Start, continue and stop Work sessions | `work.sessions.start`, `work.sessions.send`, `work.runs.cancel` |
| `todos.read` | Read your todos | `todos.list` |
| `todos.write` | Add todos | `todos.add` |
| `llm.read` | Read the instructions and numbers of the AI steps | `llm.steps.list` |
| `llm.write` | Change the instructions and numbers of the AI steps | `llm.steps.update` |
| `timeline.read` | Read the timeline: what happened with people, tickets, pages and projects | `timeline.for`, `timeline.since` |
| `workspace.write` | Add and change pages and rows of the Workspace | `workspace.rows.add`, `workspace.rows.update`, `workspace.pages.create`, `workspace.pages.append` |
| `calendar.read` | Read your appointments | `calendar.events` |
| `calendar.write` | Add and remove appointments in Zeff's own calendars | `calendar.event.add`, `calendar.event.delete` |
| `prompt` | Add rules to what Work's workers are told | `contributes.workerRules` |
| `exec` | Run programs on this computer — **with your rights** | `contributes.hooks`, stdio entries of `contributes.workerMcpServers` |
| `network` | Let the plugin's panels contact other websites; allow http MCP servers | http entries of `contributes.workerMcpServers` |

The storage methods (`storage.*`) and `hello` need no permission. The manifest is **rejected** when a
contribution needs a permission it doesn't declare (for example `hooks` without `exec`).

## `contributes`

All parts are optional.

### `workerRules`

A path, or a list of up to ten paths, of text files **inside the plugin folder** (relative, no `..`). Their
content is added — under a heading naming the plugin — to the rules of **every** Work worker (Claude one-shot and
live sessions, Codex, Copilot), up to 8000 characters per file. Needs `prompt`. Read when a worker starts, so an
edit counts for the next run.

```json
"workerRules": ["rules.md", "rules/testing.md"]
```

### `workCommands`

Entries of the message box's `/` menu. Picking one puts its `template` into the box — you can edit it before
sending.

| Field | Meaning |
| --- | --- |
| `id` | `a`–`z`, digits, `-` (unique in the plugin) |
| `label` | What the menu shows after the `/` (up to 40 characters) |
| `description` | A line under it (optional, up to 200) |
| `template` | The text (up to 8000 characters, line breaks allowed) |

```json
"workCommands": [
  { "id": "review", "label": "review", "description": "Review this branch", "template": "Review the changes on this branch. Don't change code." }
]
```

### `workPanels`

Views of your own, shown in a sandboxed frame (see [panels](panels.md)).

| Field | Meaning |
| --- | --- |
| `id` | unique in the plugin |
| `title` | up to 40 characters |
| `entry` | the HTML page, **relative to the plugin's `ui/` folder** |
| `placement` | `"tab"` (default): a link in Work's sidebar opening a page of its own. `"session"`: an extra tab next to *Conversation / Changes / Preview* of every session; the panel is told which session. |

### `apps`

Entries in Zeff's menu (*Apps*) that open a page of their own, not tied to Work: one of the plugin's panels, or a page its
package brings (an app made of the kit). You can move the entry into the header with *Menu → Customize*, like a built-in
app's. Its words are translated by the plugin's own `locales`.

| Field | Meaning |
| --- | --- |
| `panel` | the `id` of a panel in `workPanels` (any `placement`), or: |
| `page` | a page one of its `workspacePackages` brings, as `"@<package id>.i<n>"`: opened in the Workspace. The entry shows once the package is installed — switching the plugin on installs it. |
| `label` | its name in the menu (up to 30 characters) |
| `short` | its name in the header (up to 12) |
| `hint` | a line under the name (optional, up to 80) |

Each entry has a `panel` or a `page`, never both.

```json
"workPanels": [{ "id": "board", "title": "Team board", "entry": "board.html" }],
"apps": [{ "panel": "board", "label": "Team board", "short": "Team", "hint": "Who works on what" }]
```

```json
"workspacePackages": ["introspection.package.json"],
"apps": [{ "page": "@introspection-ext.i1", "label": "Self Improvement", "short": "Improve", "hint": "Ideas from the AI and yours" }]
```

### `setupSteps` and `todayCards`

Steps of the setup assistant and cards in Today's side column, each a **block of the plugin's packages** (so it needs
`workspacePackages`): what it shows and what its buttons do is the view language — buttons do the actions a view may do
(`<button do="…">`, `<data do="…">`; each action says so itself, its `view`: the one check is `src/os/rights.ts`). A setup template names the steps it
wants in its `guide`. Whether a step is done, where the last one leads on and whether a card shows are **checks**: a kernel
action a view may read by itself, and where in its answer it holds (`is`: a dotted path — true, a text, a number other than 0,
a list with something —, `!path` its opposite, several joined by `&&` (all of them) or `||` (one of them; `&&` binds closer:
`a || b && c` is `a || (b && c)`)).

```json
"setupSteps": [
  {
    "id": "agents-board",
    "label": "Agents board",
    "intro": "Where your team's daily work with the agents happens.",
    "block": "team-setup.agents-board",
    "start": { "do": "workspace.make-agents-board" },
    "done": { "do": "workspace.agents-board", "is": "board" },
    "next": { "label": "Open the agents board", "from": { "do": "workspace.agents-board", "is": "board.href" } }
  }
],
"todayCards": [
  { "id": "agents-board", "block": "team-setup.agents-board-card", "show": { "do": "workspace.agents-board", "is": "team && !seen" } }
]
```

`start` runs when a template naming the step is taken (before anyone sees it); `next` leads on from the last step, to an
`href` inside Zeff or to the address in an answer (`from`). Label, intro and next's label are translated with the plugin's
`locales`. The Team setup plugin (zeff-plugins `plugins/team-setup`) is the example: five steps, a card and seven probes.

### `ticketPanels`

Panels in a ticket's detail view (its workbench and its focus view), right under its next step: each a **block of the plugin's packages**,
given the ticket as the block's params `ticket` (its key, PROJ-12) and `row` (the id of the row it is opened from — its
Jira board's row or its job). The block reads what it has about the ticket itself (`<data lambda=… with="ticket={{ props.ticket }}"/>`)
and shows nothing when there is nothing; its buttons do what a view may do, as everywhere.

```json
"ticketPanels": [{ "id": "news", "block": "todos-ext.ticket-news" }]
```

The Todos plugin (zeff-plugins `plugins/todos-ext`) is the example: the Todos page's Tickets box for that one ticket — what the briefing
made of it (its lead, the questions, what happened, the changes it suggests, a merge ready), its comments and mails, asking about it,
and its open todos (on the briefing's list or not) with their actions — a reply drafted to read, change and send, a merge … — and the
todo's panel. Its data: the lambda `todos.lage` with `ticket`, which reads the kernel's `todos.rows` with `ticket`. A block may be as
long as a view (200 000 characters), so a part of a plugin's screen can be shown elsewhere as it is.

### `headerItems`

Buttons at the header's right end, before the communications circle (at most 3): an emoji (`icon`) that opens a **block of the plugin's packages** under it —
a popover, drawn by the view language like any block, read when it opens. `show` is a check as above (none: always there);
while `alert` holds, a red dot sits on the button (something there needs you). Both are asked each time the header is drawn,
so keep them quick. The label is the button's name and tooltip, translated with the plugin's `locales`. The Compliance plugin
(zeff-plugins `plugins/compliance`) is the example: a shield while it is on, its rules gathered from Confluence by a flow of its
package (`confluence.search` → `ai.json` → `compliance.save`) or read from compliance.yaml beside Zeff, with a dot while one
isn't kept or waits for your tick.

The popover's block gets the param `path`: the page you are at (drawn again when you go elsewhere). A `status` (`{ "flow": … }` of its
package, or `{ "do": … }` a view action) is asked in the browser with `{ path }` when the page changes and every two minutes; of its
answer only `icon` (an emoji, instead of the button's own), `dot` (true: the dot) and `tip` (the tooltip, 160 characters) are taken
(`os/header-status.ts`). The Mind plugin (`plugins/mind-ext`) is the example: 🧠, 💡 with a dot when it has a thought about what you do.

```json
"headerItems": [
  {
    "id": "rules",
    "icon": "🛡️",
    "label": "Compliance",
    "block": "compliance.panel",
    "alert": { "do": "compliance.rules", "is": "failing || open" }
  }
]
```

### `bars`

A thin strip under the header **on every page** (at most 2 per plugin): a block of its package, drawn with the param `path` — the
address you are at — and drawn again when you go elsewhere. Shown while its `show` check holds; the person closes it for a day with ×.
Meant for what helps right where you are: quick buttons for what you usually do next (the view action `trail.next` says it from what
you did — names and numbers, no AI), a hint for this page. Example: `plugins/proactive-ext`.

```json
"bars": [{ "id": "next", "block": "proactive.bar" }]
```

### `offers`

Offers in the header's 🔔 (at most 5): something the plugin does for you **on one click** — switch to a better way of reaching a
service, finish a setup. Each has an emoji (`icon`, default 💡), a `title`, a `body` (why, and what the click does) and its
button's words (`label`), all translated with the plugin's `locales`. The button does `do` with `with`: an action a view's button
may do (`<button do="…">` names the same; it says so itself, its `view`), done as your click — the one rights check is
`src/os/rights.ts`; what its answer's `what` says is shown after it. The offer is there while `show` holds, a check as above, asked
each time the header is drawn (keep it quick) and once more before the click is done — so once it is done it should no longer hold.
**Not now** puts it away for the account (kept by its id: a later offer needs another id). `href`, if given: where it is set up by
hand (a *View* link beside the button). The GitLab plugin (zeff-plugins `plugins/gitlab-ext`) is the example: while GitLab is in use
through the automation Chrome it offers to switch to GitLab's API — its token made in the signed-in GitLab on the click.

```json
"offers": [
  {
    "id": "api",
    "icon": "🦊",
    "title": "Reach GitLab through its API",
    "body": "Faster, and the automation Chrome isn't needed for GitLab any more: Zeff makes itself a token in the GitLab you are signed in to.",
    "label": "Switch to the API",
    "do": "gitlab.make-token",
    "show": { "do": "gitlab.setup", "is": "saved && !api" }
  }
]
```

### `rowActions`

Buttons in the bar over a database's **ticked rows** — ticked in a table, or as cards on a board (each card's tick box, top left) —
(beside *Set a field*, *Move to*, *Delete*): each opens a
**block of the plugin's packages** in a dialog, given the rows — its parameters `rows` (their ids, `"12,13"`) and `db` (the database's id). What is done with
them is the block's: it reads them (`<data do="db.query" with="database={{ props.db }}, ids={{ props.rows }}"/>`, or a lambda of the
plugin), shows a form, and its buttons do actions or run its package's flows — nothing happens before a click in the dialog. `source`
puts it only on the databases a source keeps (`jira`: Jira's boards, `keep`: Google Keep); none: on every database. `min` / `max`: how
many rows must be ticked (the button is greyed out otherwise; `min` default 1). Label and tip are translated with the plugin's
`locales`. When the dialog closes the table is read again. The Jira merge plugin (zeff-plugins `plugins/jira-merge`) is the example:
tickets ticked on a Jira board become one collective ticket with a sub-task per ticket.

```json
"rowActions": [
  { "id": "merge", "icon": "🧩", "label": "Merge into one ticket", "block": "jira-merge.merge", "source": "jira", "min": 2, "max": 50 }
]
```

### `slotItems`

Candidates for adaptive slots (docs/adaptive-slots.md): blocks of the plugin's package that offer themselves to a named place on
a page. A slot shows a candidate while its `when` holds (an expression of the view language over the page's data), in its hours
(`at`) and days (`days`), and where the slot's `about` is the candidate's. The slot ranks the candidates by `weight` and by what
it learned from use; the person's pins and hides always win. `why` is what "ⓘ Why here?" says (a text of the plugin's
translations).

Zeff's own pages have two slots: `today.cards` (Today's side column) and `ticket.panels` (a ticket's detail view; its block
gets the params `ticket` and `row`). Their candidates are asked on the server, so they use `show` instead of `when`: a kernel
action a view may do by itself, and the candidate shows while its answer holds (`{ "do": "workspace.agents-board", "is": "team && !seen" }`).
`todayCards` and `ticketPanels` still work and are the same as `slotItems` for these two slots.

```json
"slotItems": [
  { "slot": "today.cards", "id": "agents-board", "block": "team-setup.agents-board-card", "show": { "do": "workspace.agents-board", "is": "team && !seen" }, "weight": 2, "why": "Your team has an agents board you haven't looked at yet" },
  { "slot": "ticket.top", "id": "deploy", "block": "deploy-state", "when": "data.deploy.running", "about": "ticket", "why": "A deploy is running" },
  { "slot": "today.side", "id": "standup", "block": "standup-notes", "at": "08:30-10:00", "days": "mon-fri" }
]
```

### `rules`

Rules for self-improvement in the RSI language (docs/rsi.md), one a line. They say what Zeff does when one of the plugin's parts
fails, is slow, or is used in a way worth changing. They come after the person's own rules and before Zeff's defaults. A line that
doesn't compile is left out; `rsi.rules` lists it with its line and column.

```json
"rules": [
  "when flow:*:my-sync fails 2 times in 1 days => repair",
  "when tool:my-plugin/* doesnt-work => make-it-work",
  "goal flow:*:my-sync fails < 5%"
]
```

A view shows what can be done about a part with `<improve subject="…"/>`. A flow runs a step that may fail with `rsi.attempt`.

### `probes`

Checks Zeff's clock runs again and again, so what a plugin set up once is seen to break later — a token expired, a board renamed,
a folder moved — before anyone trips over it. A probe is a **check** as above (`do`, `with`, `is`), how often it runs
(`every`: minutes, 5–1440, default 60) and the `fix`: what to do when it fails, in words for a person and for the AI repair.

```json
"probes": [
  {
    "id": "jira-connected",
    "label": "Jira answers with Zeff's token",
    "check": { "do": "jira.health", "is": "ok || !configured" },
    "every": 60,
    "fix": "Sign in to Jira in the automation Chrome and make the tokens again (the setup's Jira & Confluence step).",
    "href": "/settings/connections#jira"
  }
]
```

A probe that doesn't hold — or whose action throws — records a problem of kind `probe` (Problems page, owned by the plugin), with
the paths it checked, what came (redacted), the fix and `href` as the place to look; the next time it holds, the problem closes
by itself. Its action must be one a view may read by itself (one whose `view` is `"auto"`: `src/os/rights.ts`, `viewMay(name, "view")`;
for health checks: `jira.health`, `gitlab.health`, `sync.step`, `mcp.servers`, `workspace.agents-board`). Label and fix are
translated with the plugin's `locales`. At most 20 per plugin.

### `workerMcpServers`

MCP servers every worker gets, by name. The worker sees them as `ext-<plugin id>-<name>`. Two shapes:

```json
"workerMcpServers": {
  "tools": { "command": "node", "args": ["./server.mjs"], "env": { "MODE": "fast" } },
  "remote": { "url": "https://mcp.example.com/mcp", "headers": { "Authorization": "Bearer …" } }
}
```

- **stdio** (`command`, `args`, `env`) needs `exec`. `"node"` means the Node that runs Zeff (it is always there,
  also in the packaged app, where there is no Node on the PATH). An argument or command starting with `./` is
  relative to the plugin folder. The process gets `ZEFF_API_URL`, `ZEFF_EXT_ID`, `ZEFF_EXT_TOKEN`, `ZEFF_ACCOUNT`
  so it can call the [API](api.md), `ZEFF_PLUGIN_DIR`, and `ZEFF_NODE_MODULES` — Zeff's own packages (`playwright-core` …):
  a program of the plugin uses them with `NODE_PATH` set to it, instead of bringing its own. It also gets the worker's
  environment — in a step on a test system the QA browser (`ZEFF_BROWSER_CDP`) and the CMS's address (`ZEFF_CMS_URL`).
  Example: zeff-plugins `plugins/typo3-mcp` (TYPO3 pages and content through the signed-in QA browser).
- **http** (`url`, `headers`) needs `network`.

They reach Claude workers (one-shot and live sessions) and Copilot workers. Codex workers don't get them yet.

Some names mean a job Zeff otherwise tells the agent to do its own way. A server by such a name turns that part of what the agent is
told into "use these tools":

- `browser` — the QA browser of a step on a test system: the agent is told to use its tools (`browser_open`, `browser_text`,
  `browser_click`, `browser_screenshot` …) instead of writing Playwright scripts, and screenshots go through `browser_screenshot`.
  Example: zeff-plugins `plugins/browser-mcp`.
- `typo3` — a TYPO3 backend's pages and content (the `typo3_*` tools) instead of Zeff's own helper script. Example:
  `plugins/typo3-mcp`.

**Tools the agents write themselves.** The AI may write a plugin asking for `exec` only when that is for this slot: stdio
servers here and no `hooks` (`workspace_save_plugin`). Every worker is told so (System → Prompts, "Worker tools"): a system it keeps
working on by hand gets a tool. Like everything the AI writes, the plugin is saved switched off; the 🔔 asks the person to switch it
on (Menu → Plugins, where its permissions are shown), and only then does it run, for every agent. A plugin's tool that fails again and
again in an agent's run (two failed calls or more) is recorded as a problem of kind `tool`, with what it was given and what it
answered, and the 🔔 offers to repair it (🩹 on the Problems page). The repair changes the plugin, which is then switched off again
until the person switches it on.

### `hooks`

Programs to run when an event happens, by event name. Needs `exec`.

```json
"hooks": {
  "work.run.finished": { "command": ["node", "./on-finished.mjs"], "timeoutMs": 5000 }
}
```

`command` is the program and its arguments (no shell); `timeoutMs` is 200–30000 (default 5000). The events and
what a hook receives are in [hooks](hooks.md).

### `workspacePackages`

Workspace apps the plugin brings: package files (JSON, relative to the plugin folder) — a page with its sub-pages,
databases (and their rows, if exported with them), widgets, flows and the values its widgets share. While the plugin
is on, each is offered under **New → templates** in the Workspace and made with one click. No permission needed: what
an app's widgets and flows may do is asked of whoever installs it.

```json
"workspacePackages": ["app.json"]
```

A package that is only the plumbing of a feature shown elsewhere — the flow behind a `rowActions` dialog, a sync's flow — says
`"place": "system"`: it goes under the Workspace's System folder, not beside the person's apps (Jira merge, the Jira reader). An
update moves an older install from the top level there once.

The easiest way to make one: open the page in the Workspace, **⋯ → Save as plugin** — Zeff writes the folder
(`app-<name>/zeff-plugin.json` and `app.json`) into the plugins folder, with the lambdas of yours it calls (`lambdas/`) and a `README.md`; saved again, its version goes
one up and the version before is kept in `.versions/`. Copy
the folder to hand the app on.

### `locales`

The plugin's texts in other languages — per language code a JSON file (relative to the plugin folder) mapping the English text to
its translation, like Zeff's own bundles. They count for everything the plugin draws through Zeff: its views, blocks and pages
(the view language translates their words) and its packages' page titles. (Texts a function returns are not translated yet — a
`zeff.t()` in functions is still to come.)
English needs no file — it is the text itself. Where Zeff's own bundle has the same text, Zeff's translation wins.

```json
"locales": { "de": "i18n/de.json", "es": "i18n/es.json" }
```

On the server the files are read from the plugins folder (again when one changes); the browser gets them as one script per language
(`/api/i18n/<lang>?v=<version>`, cached until a text changes). A plugin that used to be built in takes its texts out of Zeff's bundles
with `npx tsx scripts/i18n-extract-plugin.mts <plugin folder>` (the ones Zeff itself still uses stay there too).

### `language`

A language pack: the language its `locales` file for that code makes Zeff speak. Settings → Language offers it while the plugin is
installed.

```json
"language": { "code": "es", "name": "Spanish", "native": "Español", "locale": "es-ES" },
"locales": { "es": "es.json" }
```

Zeff's own German and Spanish are such packs (zeff-plugins: `plugins/lang-de`, `plugins/lang-es`); without them Zeff speaks
English. Today the codes Zeff can speak are en, de and es. A pack's texts come before every other plugin's own.

## Rules the validator applies

- the folder is named like `id`; ids are unique among plugins
- `workerRules`, `entry` and all other paths stay inside the plugin folder
- command and panel ids are unique within the plugin
- a contribution needs its permission: `workerRules` → `prompt`; `hooks` → `exec`; a stdio MCP server → `exec`;
  an http MCP server → `network`
- only known permissions and events

## Checking a manifest

In a checkout: `npm run plugin:check -- path/to/plugin` validates the manifest and that the files it names exist
(rules, panel pages, hook and server scripts). In the app, the Plugins page shows the same errors.

## `contributes.functions` — server functions of your own

A plugin can bring **functions**: code (Python or Node.js) that runs in the [Notebook](../extensions/notebook.md)'s sessions — in a Docker
container by default — and is called by name. This is a plugin's own server side.

```json
"contributes": {
  "functions": [{
    "name": "summarize",
    "title": "Summarize a text",
    "runtime": "python",
    "file": "fn/summarize.py",
    "input": { "text": "the text to summarize" },
    "needs": ["metrics", "write:outputs"],
    "timeoutSeconds": 60
  }]
}
```

- **The code** gets its arguments as `inputs["text"]` (and as variables) and gives back what it **returns** — its last expression, or a
  top-level `return` — as JSON. It has the whole `zeff.*` of a Notebook cell (`zeff.metrics()`, `zeff.meta.…`, `zeff.call(plugin, name, **args)`).
- **`needs`** lists what of Zeff it reads or changes (the Notebook's permission keys: `metrics`, `outputs`, `databases`, `database:<id>`,
  `write:outputs`, `write:database:<id>`, `delete:database:<id>`, `meta:…`, `call:<plugin>.<name>`). There is nobody to ask when a function runs
  (an HTTP call, a job), so the user allows them **in advance**: *Settings → Notebook → Functions → Allow what they need*. What is not
  allowed is refused. A function has no page, so it reads no page tables.
- **Called** over HTTP — `POST /api/ext/fn/<plugin>/<name>` with the arguments as a JSON object (the plugin's own programs send
  `Authorization: Bearer $ZEFF_EXT_TOKEN`; Zeff's own pages call it same-origin) — answering `{ "ok": true, "result": …, "log": "…" }` — and
  from Notebook cells with `zeff.call("my-plugin", "summarize", text=…)` (a permission of its own, `call:<plugin>.<name>`). Functions
  calling functions go at most 4 deep.
- Also called **from widgets** (`zeff.fn.call("my-plugin", "summarize", { text })` — the widget asks, you allow that function for its code, like
  any permission of a widget), **from flows** (the action `fn.call`; the flow's permissions, *Zeff's structure → Functions it may call*) and
  **by agents** over MCP (`workspace_functions`, `workspace_call_function`) — in every case the function only does what it was granted.
- A function of a plugin that brings its own **package** names that package's databases by their place in it: `"needs": ["database:@my-pkg.i2", "write:database:@my-pkg.i2"]` (the package's `id` and the item's number). Once the package is installed, *Allow what they need* grants them for the database it made.
- **`image`** (optional): the container image it runs in instead of the Notebook's for its language — one with the tools it needs
  (`"image": "python:3.12"` has git, curl and a compiler; the Notebook's `python:3.12-slim` has none). Such a function runs
  **only in a container**, whatever the Notebook's mode (without Docker it fails), sealed off like every Notebook container (no rights, a memory
  limit, network as the Notebook allows), in a session of its own whose folder (`/work`) is kept between calls and restarts: a toolchain
  it installs there stays.
- **`volume`** (optional, with `image`): a folder of its container under `/opt` (`"volume": "/opt/lean"`) kept in a Docker volume of
  the plugin's own, `zeff-fn.<plugin>.<name>`; functions of the plugin naming the same folder share it. The session's folder is shared
  from this computer, which is slow for many small files on Windows and macOS; a volume is fast everywhere — the place for a toolchain or
  cache the function installs. It is not in Zeff's data folder (not in a backup); `docker volume rm` it to start again. Example:
  `plugins/research-ext` (`fn/lean.py` installs Lean 4 and Mathlib in `/opt/lean`).
- Needs the Notebook plugin installed and *Let code blocks run* switched on; the plugin must be on in the account.

## `contributes.workspacePackages` — apps that live

Each file is a package (JSON). With an `id` and a `version` the install is remembered and a newer version of the same `id` — shipped in a
newer version of your plugin — updates the installed pages **in place**, migrating data by the `migrations` you declare, checking
`requires` / `plugins`, running your `tests`, and keeping what the user changed. The format and an example are in
[Packages that live](../extensions/workspace.md).

## `contributes.flowActions` — actions for flows

The built-in `kit.health` flow action also returns `repairs` (null on failure). Use this aggregate rather than passing
findings with error text to a metrics view. See [repair measurements](../self-improvement.md#repair-measurements).

When the kit cannot express a feature, call the assistant tool `workspace_kit_gap` with `tried` (a minimal
reproduction using made-up data), `missing` (a short stable capability name), and `suggestion` (the smallest
generic addition). Repeated reports count against the same problem. `repairs.openKitGaps` counts unresolved
reports, not occurrences. The developer handles them; do not change kernel or OS code.

A plugin can bring **actions for flows** — blocks of the Studio's catalog (and of the AI's, when it builds a flow) — each done by one of its
`functions`:

```json
"flowActions": [{
  "name": "summarize", "label": "Summarize a text", "summary": "Boils a text down to a few sentences.",
  "function": "summarize",
  "input": [{ "name": "text", "type": "text", "required": true }],
  "output": "{ summary }",
  "writes": false
}]
```

The action is called `<plugin id>.<name>` (`my-plugin.summarize`). Its input is the function's arguments, its output the function's result.
`"view": "auto"` lets the plugin's views do it by themselves (`<data do="my-plugin.summarize">`, a setup step's check, a probe),
`"view": "click"` only on a click (`<button do=…>`); either way as you, calling only that function. An action that writes takes a
click. Without `view`, only flows granted it may.
A flow that uses it needs the permission to call that function (*Zeff's structure → Functions it may call: `my-plugin.summarize`*); the
function itself only does what it was granted in Settings → Notebook → Functions. `writes: true`: a dry run does not call it.

### A host's merge requests reviewed on the agents board

A plugin of a code host (GitHub, …) sends a merge request or pull request to the agents board as a **review** with the kernel's
`workspace.review-mr` — a click may do it, a flow when it names it in its permissions
(`"requested": { "commands": ["workspace.review-mr"] }`, not `api`). No one implements: the job starts in the board's first checker's column (Code Review;
`start=qa`: the last one's, QA — a colleague reviewed the code already, the comment says who), the checkers work in a worktree at its
newest commit (`refs/pull/<n>/head` or `refs/merge-requests/<n>/head`, fetched into the user's clone of the repository as Code → Repos
knows it), a checker's "changes needed" goes on to the next one, and once all are through the comment is drafted on the card. Input:
`host` (gitlab | github), `url`, `project` (owner/repo), `iid` (its number), `title`, `author`, `source`, `target`, `sha`,
`description`, `approvedBy` (names), `start`, and `post`: `{ flow, input }` — the plugin's flow that posts the comment, run on the
user's click on *Post* with `{ …input, body, files }` (`files`: QA's screenshots, absolute paths) and returning `{ url }`. GitLab's is
Zeff's own (with the pictures uploaded). Sent again, a job resting is checked again at the newest commit; one at work stays.

`workspace.review-jobs` (a view may: `<data name="jobs" do="workspace.review-jobs"/>`) says where each one sent stands, by its link —
`{ state: { <url>: column }, href: { <url>: card } }`, so a list shows it beside each: `{{ data.jobs.state | get(url) }}`. GitHub's page
(`plugins/github-ext`: the flows `github.review` and `github.pr-comment`) is the example.

A **ticket** goes to the agents board with `workspace.send-ticket` (`ticket`: its key — a click may do it): its row on a Jira board as a
linked job, once. `start: true` starts its agent too, as "▶ Hand it to the agents" (planned first where the board plans first) — what
"🤖 Send to agent" on a Jira board's card and on a ticket's card does while the switch "🤖 Send-to-agent button" is on (on by default);
only a job still waiting is started. `{ ok, what, existing, row, href, board, started }` (`started`: the worker's run, W-12).

## `contributes.lookups` and `contributes.sources` — search and data, done by functions

A plugin can bring a **lookup** (what a view's `<lookup>` searches: a film, a book, a bird) and a **data source** (records a database can
follow, which filters, joins and views then work on) — each read by one of its `functions`:

```json
"lookups": [{ "id": "birds", "label": "Birds", "what": "Finds birds by name.",
  "fields": { "title": "name", "wings": "wing span in cm" },
  "search": "find", "details": "one" }],
"sources": [{ "id": "birds", "label": "Birds", "hint": "The birds in my notebook", "read": "all" }]
```

- Lookup `search` gets `{ query, language }` and returns `[{ id, title, subtitle?, image? }]`; `details` gets `{ id, language }` and returns
  the fields by name. The lookup is called `<plugin id>.<id>`.
- Source `read` returns `[{ ref, title, key?, fields?, text?, url?, updatedAt? }]` (`ref` identifies the record). Its id is `<plugin id>.<id>`;
  by default its records are read-only (`noNewRows`).
- The functions only do what the user granted them (Settings → Notebook → Functions). Both appear only while the plugin is on.

## Webhooks — a function called from outside

A function with `"webhook": true` can be called by a program outside Zeff: `POST /api/ext/hook/<plugin>/<name>` (add `?account=<id>` for
another account). You switch this on yourself in *Settings → Notebook → Functions of plugins* — that makes a **secret** for the plugin; the
caller sends it as `Authorization: Bearer <secret>`. Without a secret nobody can call; *Make a new secret* ends the old one. The body is the
function's arguments (JSON; any other body arrives as `{ "body": "…" }`). The function does only what it was granted, like any call.
(Zeff listens on this computer only; to reach it from the internet you need a tunnel of your own.)

## `contributes.fieldTypes` — field types without code

A plugin can add **field types** to the Workspace's databases (a ticket key, a country, a score). No function is needed: an entry is checked
by what the type says and drawn the way it says.

```json
"fieldTypes": [
  { "id": "ticket", "label": "Ticket", "kind": "text", "pattern": "^[A-Z]+-\\d+$", "display": "link", "href": "https://tracker.example/{value}" },
  { "id": "score", "label": "Score", "kind": "number", "min": 0, "maxValue": 10, "display": "progress" },
  { "id": "mood", "label": "Mood", "kind": "choice", "options": ["good", "ok", "bad"], "display": "badge" }
]
```

`kind`: `text` (any text, optionally matching `pattern`), `number` (between `min` and `maxValue`) or `choice` (one of `options`, offered while
typing). `display`: `text`, `rating` (stars, up to `max`), `progress` (a bar, 0–100), `badge` or `link`. Its id is `<plugin id>.<id>`.

Functions can also use Zeff's plugin methods (`"needs": ["api:todos.add", "api:calendar.event.add"]`, `zeff.api(…)` in the code) and the AI (`"needs": ["ai"]`, `zeff.ai(…)`); a package's databases are named `@my-pkg.i3` in `needs`, in code, in flows (`db.query`) — see [Packages that live](../extensions/workspace.md).

A complete example that uses most of this: [src/plugins/learn/bundled](../../src/plugins/learn/bundled) — Zeff's Learn as an external plugin.

## `contributes.chats` — a live agent of your own

A plugin can bring a **kind of chat**: a live Claude session in Zeff (like the chat, or Work) with rules, tools and a conversation of its
own — a teacher, a coach, a reviewer. The rules are a text file of the plugin; `{{name}}` places in it are filled by one of its functions
(the *context*, called with `{ key }` each time a session starts, so the rules always say how things stand now). The agent works only
inside Zeff, like every chat; its tools are the chat's own plus the Zeff MCP tools you list — `workspace_call_function` calls the plugin's
functions, which do what the user granted them.

```json
"chats": [{
  "id": "lesson", "rules": "teacher.md", "context": "lesson-context",
  "tools": ["workspace_call_function", "workspace_functions"],
  "conversation": { "database": "@my-pkg.i9", "text": "Text", "role": "Role", "key": "Step", "kind": "Kind", "run": "Run", "order": "Order", "at": "At",
                    "watch": [{ "function": "exercise", "kind": "exercise", "field": "title" }, { "function": "master", "kind": "mastered" }] },
  "only": false,
  "autopilot": { "function": "next", "message": "Go on with the most promising next step." }
}]
```

- A chat is one conversation **per key** (a step, a ticket, a customer). The view tag `<chat chat="my-plugin.lesson" key="{{ state.step }}"/>`
  shows the box: *Begin* the first time, the live session while the agent speaks, the message box otherwise.
- `conversation` keeps the conversation in a **database you can edit**, one row per message (yours, the agent's, an exercise made, a step
  mastered — `watch` names the plugin functions whose calls are messages of their own). The view shows the conversation from there. What you
  change or delete in the database is what the chat goes on with: the next message starts a fresh session with the stored conversation.
- `home` (a page id or `@pkg.iN`): where what the chat makes goes when it names no place — the databases, pages and flows its agent
  makes (`workspace_create_database`, `workspace_create_page`, `workspace_save_flow` get it as their `parent`). The Chat app's is its
  *Apps* page, so what it builds stays together instead of at the top of the Workspace.
- `conversation.shown` (a text field) keeps **what Zeff's tools showed** in the chat as messages of their own, where they were said: a
  widget the agent built (`workspace_widget`), a board, a mod or a lambda waiting to be switched on — kind `widget`, `tickets`, `mod` or
  `lambda`, its whole content as JSON in that field. The view draws it with `<embed value="{{ Shown }}" keep="@my-pkg.i1"/>`: the
  widget runs right there (what it writes is asked once) and *Keep as app* makes it a page of its own under `keep`. Example:
  `plugins/chat-ext`.
- `only: true` gives the agent **only the tools listed** — none of the chat's own (todos, mail, the knowledge …) — and
  `workspace_call_function` only for this plugin's functions; Zeff refuses any other call (the MCP tool guard asks `toolRefusal` in
  `src/lib/work/ext-chat.ts`). Use it for an agent that reads the web (`web_search`, `web_fetch`): what a page says can't make it reach the
  person's data.
- `autopilot` lets a conversation **go on by itself**, switched on per conversation with a **budget of tokens per hour** (new input, cache
  written and output of its runs; cache read again is not counted). When the agent's turn is over, the next message is sent for you: what
  the plugin's `function` gives — called with `{ key, used, budget }`, it answers `{ message, title? }` (`title`: the todo of a conversation
  it begins) or `{ stop: true, why }` — else the fixed `message`. Once the hour's tokens reach the budget it waits until enough of them are
  an hour old, and a turn running far past it (a quarter more) is interrupted; a permission the agent asks for waits for the person; three
  failed runs in a row switch it off. The view reads and switches it with two kernel actions:
  `<data name="ap" do="chat.autopilot" with="chat=my-plugin.lesson, key={{ state.step }}" every=15/>` (its answer: on, tokensPerHour,
  usedLastHour, usedTotal, state, note, nextAt — state: off, starting, working, waiting, asking, budget, stopped, failed) and
  `<button do="chat.autopilot-set" with="chat=my-plugin.lesson, key={{ state.step }}, on=true, tokensPerHour=200000"/>` (on=false switches
  it off). It runs every minute and right after a session's change (`src/lib/work/chat-autopilot.ts`). Example: `plugins/research-ext`.

## `contributes.formulaFunctions`, `metrics`, `rowBadges`, `tabMenus` — extension points without TypeScript

What Zeff's own plugins bring to these extension points in TypeScript, a plugin declares here ([the kernel contract](../kernel-contract.md)).
They are there while the plugin is on, gone when it is off or Zeff is in safe mode, and changed when the plugin changes, with no restart.

```json
"formulaFunctions": [
  { "name": "withVat", "args": ["net", "rate"], "value": "prop(\"net\") * (1 + prop(\"rate\") / 100)", "what": "A price with VAT.", "unit": "€" }
],
"metrics": [
  { "id": "watched", "label": "Films watched", "unit": "films", "function": "count", "everyMinutes": 15 }
],
"rowBadges": [
  { "prefix": "film:", "function": "badges" }
],
"tabMenus": [
  { "tab": "/films", "function": "menu" }
]
```

- **`formulaFunctions`**: a formula of its own, no code and nothing it can change. Its arguments are read in `value` as `prop("name")`.
  It is called like Zeff's own functions, `withVat(100, 19)`, in views, formula fields and tables. A name the formula language already
  has, its other names included (`wenn`, `gross` …), is left out.
- **`metrics`**: a Kennzahl (`kennzahl("Films watched")` in formulas, the Kennzahlen widgets). The function is called with `{}` and gives
  a number; instead of a `function` a metric may name a `lambda` (kind function) with fixed `args` — one lambda answers several Kennzahlen
  (`{ "lambda": "finances.metric", "args": { "which": "owe-open" } }`). The Kennzahl shows its last answer and asks again in the background once that is older than `everyMinutes` (1–1440, default
  15), so a formula never waits for it.
- **`rowBadges`**: badges on the rows a plugin's source brought, by their record's ref. The function gives
  `{ "film:12": [{ "label": "2 new", "tone": "unread", "count": 2 }] }`. Only refs starting with `prefix` count. `tone` is `important`,
  `unread`, `activity` (default) or `messages`.
- **`tabMenus`**: the menu of a tab, by its address. The function gives `[{ "href": "/films/1", "label": "Alien", "hint": "1979" }]`.
  Only addresses inside Zeff count.

The functions are the plugin's own (`contributes.functions`) and do only what you granted them.

### `personFormulas` and a widget's `actFlow`

- **`personFormulas`**: formulas of a contact or a circle (`Schulden(@Chris)`, `SUMME(Schulden(@Freunde))`): a contact gives one number, a circle one per
  contact who has any, no argument the total. Each reads a **snapshot** a lambda keeps — `{ "total": 0, "byId": { "<contact id>": 0 }, "byName": { "<lower-case name>": 0 } }` —
  asked again in the background after `everyMinutes` (the formula language evaluates at once; a lambda is a process, so it never waits for one).
- **A widget's `actFlow`**: the flow of the plugin's package a button runs, with `{ action, payload, config }`. The flow may write what its package was allowed — where
  `act` / `actLambda` only read.

## `contributes.widgets`, `pageNav`, `reviewSources`, `reviewLinks` — more extension points from functions

```json
"widgets": [
  { "id": "latest", "label": "Latest films", "icon": "🎬", "size": "half", "ttl": 60, "function": "latest", "act": "press",
    "settings": [{ "key": "max", "label": "How many", "kind": "number", "default": 5, "min": 1, "max": 20 }] }
],
"pageNav": [{ "function": "places" }],
"reviewSources": [{ "id": "ratings", "label": "Ratings to confirm", "list": "ratings", "act": "rate" }],
"reviewLinks": [{ "id": "inbox", "label": "New films", "href": "/films/inbox", "count": "inbox-count" }]
```

- **`widgets`**: a widget for pages and the dashboard, among Zeff's own (New block → widget), with the id `<plugin id>.<id>`. `function`
  is called with `{ config }` (the settings as set) and gives one of:
  - `{ "kind": "list", "items": [{ "id", "text", "detail"?, "icon"?, "meta"?, "badge"?, "href"?, "tone"?, "done"?, "actions"?: [{ "id", "label" }] }], "title"?, "count"?, "empty"?, "footer"?: { "text", "href" } }`;
  - `{ "kind": "stats", "tiles": [{ "label", "value", "detail"?, "tone"?, "href"?, "bar"?: { "value", "max" } }] }`;
  - `{ "kind": "figure", "value", "caption", "detail"?, "href"? }`.

  `tone` is `good`, `warn` or `bad`. Links go inside Zeff or to a web address. A button runs `act` with `{ action, payload, config }`.
  What it gives (data as above) is shown; otherwise the data is read again. The data is kept for `ttl` seconds (default 60). Anything
  else the function gives shows as an error line in the widget.
- **`pageNav`**: entries under pages in the Workspace tree. The function gives
  `[{ "pageId": 12, "entries": [{ "id", "label", "icon"?, "n"?, "group"?, "href"? }] }]`, with the page ids of its own pages (its package's). An entry without `href` opens the page with
  `?nav=<id>`.
- **`reviewSources`**: things that wait for your word in the review queue, under `label`. Instead of `list` / `act` a source may name a lambda (`listLambda`, it only reads) and a flow of its package (`actFlow`, called with `{ item, action }`, giving `{ message }`; it may write what its package was allowed). `list` gives
  `[{ "id", "title", "detail"?, "confidence"?, "href"?, "actions": [{ "id", "label", "primary"? }] }]`. An entry without buttons isn't
  shown. A button runs `act` with
  `{ item, action }`, and what it gives (a text) is said.
- **`reviewLinks`**: things waiting on a page of their own. The queue shows how many (`count` gives a number) and links to `href` (inside
  Zeff).

## `contributes.tools` and `contributes.settings` — tools for the AI, settings with secrets

```json
"tools": [
  { "name": "film_find", "title": "Find a film", "description": "Find a film by its title — use it when …", "function": "find",
    "input": [{ "name": "title", "type": "text", "description": "Its title", "required": true }, { "name": "year", "type": "number" }],
    "readOnly": true }
],
"settings": [
  { "key": "apiKey", "label": "API key", "kind": "secret", "required": true, "help": "From your account at …" },
  { "key": "language", "label": "Language", "kind": "select", "options": ["de", "en"], "default": "en" }
]
```

- **`tools`**: each one is a function of the plugin that the AI calls by `name`. It shows beside Zeff's own tools in Zeff's MCP, the
  Workspace chat and agents. `input` types: `text`, `number`, `boolean`, `json`, `list`. The function gets the arguments, and what it
  returns is the answer (text as it is, anything else as JSON). A name Zeff or another plugin already has is left out: Zeff's own come
  first. The tool is there only while the plugin is on, so safe mode has none. `readOnly` marks a tool that only reads.
- **`settings`**: what the user sets on the plugin's card on the Plugins page (⚙️ Settings). Kinds: `text`, `number`, `checkbox`,
  `select` (with `options`) and `secret`.
  - A secret is kept encrypted (AES-256-GCM, with a key file beside the data, never in the database) and never shown again: the form
    says only that one is set, and leaving it empty keeps it.
  - The plugin's own functions get every value as `inputs.zeffSettings` (secrets in clear). No other plugin sees them, and they are not
    kept with the run.
  - `required` settings not set yet show as *needs setting up* on the card.
  - `try`: a button beside a setting once it is set — `{ label, do, with, is, ok, no }`. A click does the action `do` (one a
    click may do: os/rights.ts) with `with` and says what came of it: `ok` where `is` holds in the answer (or without `is`), else
    `no` — each a text with `{{ … }}` read from the answer (the flows' expressions); an error says itself. The Lookups plugin's
    TMDB key:

    ```json
    { "label": "Try TMDB", "do": "lookup.search", "with": { "source": "tmdb.movies", "query": "Dune" }, "is": "hits",
      "ok": "It works: {{ hits | pluck('title') | take(3) | join(' · ') }}", "no": "No results — the key works, the search found nothing." }
    ```

  - **From the plugin's own page**, so nobody has to find the card: a setup wizard asks `plugin.settings-state`
    (`with="plugin=<id>"`, a view may: `{ set: { KEY: true|false }, missing, complete }`, never a value) and keeps what is pasted
    with `plugin.save-setting` (`plugin`, `key`, `value`, or `clear=true`; a click only). Only a key the manifest declares is kept,
    as it would be from the card (a secret sealed); the answer never says the value back. With `<input type=password>` the pasted
    token is not shown either. GitHub's page (`plugins/github-ext`) is a wizard while no token is set and its dashboard once one
    is (it asks its own lambda, which also says who the token signs in as); its Disconnect is `plugin.save-setting` with `clear=true`.
  - **A list kept one per line** (links, addresses): `plugin.save-setting` with `add=true` puts the value to it as one more line (once;
    a line break in it becomes a space), with `drop=n` takes line n away (1 the first: the non-empty lines, as the plugin's lambda numbers
    them). The last line taken away clears the setting. `plugin.settings-state` says how many lines each holds (`lines: { KEY: n }`),
    never which, so the page needs no value back: its lambda lists the lines (a host, a name) for it. The calendar subscriptions
    (`plugins/ical-ext`) keep their private iCal links so: *Add calendar* is `add=true`, each calendar's *Remove* `drop={{ n }}`.

## `contributes.oauth` — signing in to a service

```json
"settings": [
  { "key": "clientId", "label": "OAuth client ID", "kind": "text", "required": true },
  { "key": "clientSecret", "label": "OAuth client secret", "kind": "secret", "required": true }
],
"oauth": [{
  "id": "drive", "label": "Google Drive",
  "authUrl": "https://accounts.google.com/o/oauth2/v2/auth", "tokenUrl": "https://oauth2.googleapis.com/token",
  "scopes": ["openid", "email", "https://www.googleapis.com/auth/drive.file"],
  "scopeSets": { "full": ["openid", "email", "https://www.googleapis.com/auth/drive"] },
  "clientId": "clientId", "clientSecret": "clientSecret",
  "authParams": { "access_type": "offline", "prompt": "consent select_account" },
  "identity": "id_token"
}]
```

A plugin that works with a service the user signs in to — with an OAuth client **of their own**, so nothing runs through anyone else's
account — declares it here. The kernel (`src/lib/ext/oauth.ts`) does the rest, the authorization-code flow with PKCE; the plugin never
handles the redirect, the refresh token or the client secret.

- **The client** is two of the plugin's `settings` (`clientId`, `clientSecret`: the keys named in the declaration; the secret as a `secret`,
  encrypted and never shown again).
- **The way there and back** is the kernel's: `GET /api/ext/oauth/<plugin>/<id>/connect[?with=<set>]` sends the user to `authUrl` (the pending
  sign-in — state, verifier — lives in a cookie for ten minutes; the state is checked), `GET …/callback` exchanges the code. The user lands
  where the click came from (the Referer, inside Zeff), else on the Plugins page, with `?connected=1` or `?error=…`. The address the service must
  send the user back to (`<origin>/api/ext/oauth/<plugin>/<id>/callback`) is in the answer of `oauth.status` (`redirectUri`) — a page shows it
  for the user to register with the client. `scopes` is what it asks for; connecting `with` a name of `scopeSets` asks for that set instead (a
  narrow and a wide access). `identity: "id_token"` reads the e-mail address out of the id token, to show who is connected.
- **The tokens** are kept encrypted per plugin and account (`v1:…` in a preference, the same key file as the plugin's secrets), and refreshed by
  the kernel when they are about to run out (or after the service said 401).
- **A port takes over the sign-in its built-in had** (`OAUTH_ADOPTS` in `lib/ext/oauth.ts`, only what the kernel allows): the built-in's row of
  tokens and settings is imported once, when the port first asks — the tokens sealed, the settings written where the port has none yet — and
  the built-in's row stays as it is. A sign-in that worked keeps working through the switch.

What a plugin does with it — the actions (`group: oauth`), with the permission `"oauth": ["<plugin>.<id>"]` (a flow's, which a package asks for
and you allow when installing; a plugin's lambdas get their own plugin's) and the domains the flow's `web` / the lambda's `web` allow:

| Action | Who | What |
| --- | --- | --- |
| `oauth.token` | a lambda (read; `"zeff": ["oauth.token"]`) | `{ accessToken, expiresAt }`, refreshed when due (`force`: after a 401). The lambda calls the service itself with `fetch` (its `web` names the domain). |
| `oauth.status` | a lambda, a view (`<data do>`) | `{ connected, email, scope, scopes, connectedAt, hasClient, redirectUri, sets }` — never a token. |
| `oauth.connect-url` | a view button (`<button do>`) | `{ href }` — the page opens it in a tab of its own. |
| `oauth.disconnect` | a view button | the tokens forgotten (what the plugin put at the service stays there). |
| `oauth.fetch` | a flow (writes) | a request to the service with the token (401 → a fresh token once; 429/5xx and rate limits tried again); an error answer throws with the service's own words, except `okStatus`; gives `{ status, json, text, location }`. |
| `oauth.upload` | a flow (writes) | a backup (`source: { kind: "backup", name }`) or a document (`{ kind: "document", id }`) up in a resumable upload — the request that starts it (`start`), then the bytes in chunks, resumed where it stopped after a hiccup; gives the service's last answer. |
| `oauth.download` | a flow (writes) | a file of the service kept among the documents (`name`, `mime`); gives `{ id, size, fresh }`. |

Beside them two reads of what the kernel keeps for everyone, which a sync plans from: `backup.files` (the backup ZIPs: name, size, encrypted?)
and `documents.list` (the documents that have a file). A lambda only **reads**: it works out the plan (what goes up, what comes in, which
folders must be made); the flow that calls it does the writing. Google Drive is built this way
([zeff-plugins/plugins/google-drive-ext](../../../zeff-plugins/plugins/google-drive-ext), generated by `scripts/port-google-drive.mts`).

## `contributes.lambdas` — code that runs without the Notebook

```json
"lambdas": "lambdas",
"tools": [{ "name": "film_find", "description": "…", "lambda": "films.find", "input": [{ "name": "title", "type": "text", "required": true }] }]
```

A folder of lambdas: `<name>/lambda.json` with its code (`index.mjs`, exporting `handler`), and `_lib.mjs` beside them, which each
lambda gets as its `lib.mjs`. These are the same as the Studio's lambdas: lookups (`kind: "lookup"`) and functions
(`kind: "function"`).

- **The sandbox.** Each lambda runs in a Node process of its own. It may read only its folder, it may reach only the domains its
  `lambda.json` names (never a private address), and it may call only the Zeff functions it names. There is a memory and a time limit.
  No Notebook or Docker is needed.
- **Secrets.** Its secrets (`"secrets": ["TMDB_KEY"]`) come from the plugin's settings of that key, and from the Studio's secrets.
  Only its own plugin's settings are used, and only the keys it names.
- **Your changes.** A change you make to one in the Studio wins over the plugin's until you reset it.
- **Tools.** A tool can name a lambda (kind `function`) instead of a function: `"lambda": "<name>"`.

Lookups is built this way ([zeff-plugins/plugins/lookups-ext](../../../zeff-plugins/plugins/lookups-ext)).

### Connectors: todos from another service, each showing where it came from

A connector reads a service and turns what needs you into todos that settle by themselves. It needs no code of the kernel:

1. **A lambda reads.** It names the one domain it calls (`"web": ["api.example.com"]`) and the setting with the token
   (`"secrets": ["EXAMPLE_TOKEN"]`, a `kind: "secret"` setting the person fills in). It returns what is open now, each with a
   stable `ref` (`"example:issue:owner/repo#7"`). A 401 is said as such, so the flow can ask the person to sign in again:
   `login.notice` with `how: "token"` (the notice says the token was refused and *Sign in* opens the page where a new one is made),
   `"oauth"` (connect again) or `"browser"` (sign in in the automation Chrome, the default).
2. **A flow writes todos** with `todos.add-by-ref` (a command: granted by name in `requested.commands`, or with `api`):
   `items: [{ text, ref, source, due?, url, title, author, at, excerpt, state, site }]`. A todo is made once per ref. The item's other fields are kept as the todo's source: its card shows
   where the thing lives, its title, who, when, its first lines, its state there and a link to open it. They are said anew on every run.
3. **The same flow settles them** with `todos.settle-by-ref` (`items: [{ ref, status: done|dismissed, state? }]`, `source`): only
   open todos whose source line starts with `source` (the flow's own), never one the person made. `todos.dismiss-by-ref` takes
   them away instead. Done runs what ticking it off runs.
4. **Reading only.** A connector reads by default. What would change the service (a comment, an approval) waits for the person's
   click, and AI that reads the incoming text gets no action tools.

Test it against a fake of the service (replace `globalThis.fetch` in the test; the lambda's web calls go through it) with made-up
data, never a live account. Example: [zeff-plugins/plugins/github-ext](../../../zeff-plugins/plugins/github-ext).

### Boards from another service: a mirrored board whose cards move there

Anything kept as cards in columns — a GitHub project, a Trello board, a Jira board — can be a board in Zeff's Workspace, with no code
of the kernel. The service stays where the cards change; Zeff shows them and moves one when the person drops it in another column.

1. **A lambda reads the board** and returns what `db.mirror` keeps: the database's `setup` (title, icon, `properties` with a select
   for the column, `views` with a board `groupBy` that select's id, `locked: true`, `source`), the `records` (each with the key
   property, the service's id of the card) and the column names in the service's order.
2. **A flow mirrors it** with `db.mirror` (permission `store` with the mirror's name):
   `{ name: "<plugin>.<name>", part, setup, key, records, columns: { <select id>: ["Todo", "Doing", "Done"] } }`. `part` makes one database per board under one name (its link, its
   id). `columns` puts the select's options in that order and adds the missing ones; options no card uses and the service no longer
   has go, a card in a column the list doesn't name keeps its option. A card that left the board leaves the database.
3. **Moving a card**: the setup's `move: { flow, prop }` names the flow the board view runs when a card is dropped in another column
   of the select `prop`. It gets `{ key, column, from, row, part }` (the card's key, the column's and the old column's names) and does
   the move on the service — the plugin's write, done by the person's drag. The flow must keep the mirror (its `store` permission names
   it), else the drop is refused. It answers `{ message }` (shown to the person) and mirrors the board again, so the card lands where
   the service put it. Without `move` the board stays read only (the database is locked). `mirrorMeta(databaseId)` tells which mirror a
   database is.

Example: GitHub's project boards in [github-ext](../../../zeff-plugins/plugins/github-ext) (`github.boards`, `github.sync-boards`,
`github.move-card`), Trello's in [trello-ext](../../../zeff-plugins/plugins/trello-ext).

### Calendars from another service: `events.save`

A connector's appointments (CalDAV, an iCal feed, a calendar API) go into Zeff's calendars — the calendar app, the free-time search and
the day's todos read them — with no code of the kernel: a lambda reads a range of days, and the sync flow hands it to `events.save`
(the flow's `sync` permission names the source: one of Zeff's, or a connector plugin's own id — `ical-ext` keeps its calendars as
`ical-ext`; any name ending in `-ext` is accepted):

```json
{ "action": "events.save", "input": { "source": "my-cal", "from": "2026-12-14", "to": "2027-03-15",
  "calendars": [{ "id": "work", "name": "Work", "color": "#3366ff" }, { "id": "bdays", "name": "Birthdays", "busy": false }],
  "events": [{ "calendar": "work", "id": "abc", "title": "Standup", "start": "2026-12-14T09:00", "end": "2026-12-14T09:15" }] } }
```

- **Each calendar is one of Zeff's, made once** (key `ext:<source>:<id>`, listed under *Other calendars*); its name follows the service.
  It is read only in Zeff, like Google's: nothing is written back.
- **The days read are replaced**: what Zeff has of `from`…`to` (to not included) in these calendars goes, and what was read comes in,
  so a moved or deleted appointment goes. Other days stay. A calendar with `shown: false` keeps what it had.
- **Times** are local `YYYY-MM-DDTHH:MM`, or `YYYY-MM-DD` for a whole day (the end not included). A time with its zone (`…Z`,
  `…+01:00`) is turned into this computer's local time. An appointment without a listed calendar, an id or a readable start is
  skipped and counted (`skipped`).
- Fields kept besides: `allDay`, `location`, `description`, `showAs` (busy, free, tentative, oof, workingElsewhere), `cancelled`,
  `response`, `organizer`, `attendees`, `url` (where it opens). At most 50 calendars, 5000 appointments and 800 days a call.
- **`known`** (optional): the ids of all the calendars the source still has, those handed over and those it couldn't read this
  time. The source's other calendars in Zeff (gone at the service, or unsubscribed) are deleted with their appointments (`dropped`).
  Without `known` none is deleted. A calendar that failed to read is left out of `calendars` but named in `known`: it keeps what it had.
- A connector's calendar can also be deleted by hand in the calendar settings; while its plugin still reads it, it comes back.
- Google Calendar's port uses it with the source `gcalendar` and keeps the calendars Zeff made of Google before. The calendar
  subscriptions (`plugins/ical-ext`: any iCal link, read every 30 minutes) are the example of a connector of its own.

## `contributes.services` — filling a place of the kernel

```json
"services": [{ "name": "web.search", "lambda": "web.search.run" }]
```

Some things the rest of Zeff calls have a fixed shape in the kernel: a **service** (`KERNEL_SERVICES` in `src/lib/kernel/contract.ts`).
A plugin fills one with a lambda of its own (kind `function`). Everything that calls the service keeps calling it the same way,
whichever plugin answers: a built-in, or a port of it. The answer is checked against the shape.

| Service | Called with | Answers |
| --- | --- | --- |
| `web.search` | `{ query, count?, site?, language? }` | `{ hits: [{ title, url, snippet }] }` (only http(s) addresses) |
| `bank.statement` | `{ csv, name? }` | `{ account, bookings: [{ date, amount, currency?, text, counterparty?, iban?, reference? }] }` (each booking checked; throws when the CSV is no statement) |
| `data.ask` | `{ question, history: [{ role, text }], via: chat \| mcp }` | `{ kind: "text", why? }` (not a question about the data) or `{ kind: "structured", answer: { answer, sources: [{ n, title, url, heading, excerpt }], queries, model, durationMs } }` (links held to Zeff's pages or the web) |

`web.search` is used by flows, by the lookups' web source and by Learn's research. While the built-in Web search is installed, it
answers; otherwise the first plugin that is on and fills the service does. `bank.statement` is how the kernel reads a bank statement
(`src/lib/bank/statements.ts`: an import — the action `bank.import` —, a statement among the documents and the note it is kept as); a
plugin that fills it answers, else the built-in Revolut while it is on. `data.ask` is a question in words about the person's own
data: the knowledge chat asks it first (`data.answer`) and agents through the MCP tool `ask_structured` — the Questions plugin fills
it, planning queries over `data.views` and running them with `data.query`. An answer in another shape is a problem of the lambda.

Lambdas also reach the kernel's own actions (name them in `lambda.json`'s `"zeff"`). These include `web.read` (a page as text, never
the machine's own network) and `ai.websearch` (a search through the Claude login, no key needed).

### The `browser` permission

`"permissions": ["browser"]` lets the plugin's lambdas open public pages in Zeff's automated Chrome
(`context.zeff.call("web.browse", { url, steps?, maxChars? })`, with `"zeff": ["web.browse"]` in `lambda.json`). The Chrome is a driver
of the kernel
(`src/lib/web/browser.ts`): an empty profile, no logins, and never the machine's own network, also for what a page loads. You grant the
permission when you switch the plugin on. The address must be one the lambda's `"web"` allows. The answer is
`{ url, status, title, text, truncated, mainImage, images: [{ src, alt, width, height }], links: [{ href, text }] }`.

### A driver and the account's Chrome

A lambda of kind `driver` (a scraper of a web app; only through `driver.call`, a plugin's only while granted `exec`) reaches the
account's automation Chrome through Zeff's helper — imported as `zeff:chrome`, or `context.chrome`.
`evaluateInTab(cdp, { origin, skip }, fn, arg)` (`context.chrome.inTab({ origin, skip }, fn, arg)`) runs a self-contained `fn(arg)` in an open tab of `origin`, with that site's
session — the way to call a web app's own API as the person: one tab's socket, no other tab touched, no lock, milliseconds. It answers
`{ value, url }`, or null when no tab of the site is open and answering: then `connectToChrome(cdp, { launchUrls })` (Playwright, every tab
attached — seconds) opens one, inside `withTabLock(app, tool, fn)`, which keeps what navigates or clicks in a site's tabs one at a time.
Keep the lock for that; a call that only runs `fn` in a tab needs none.

### Porting a built-in's pure code

Code of a built-in that reads nothing of Zeff (computing, wording) doesn't have to be written twice. Pull it into a pure module whose
translator and data come as arguments (Correlations: `src/plugins/correlations/core.ts`), let the built-in use it, and bundle it into
the port's lambdas with esbuild (`scripts/port-correlations.mts` writes `lambdas/_lib.mjs`, with the German and Spanish texts it says).
The built-in and its port then say the same, word for word. A lambda knows the user's language as `context.language`; data comes
through the kernel's reads (`series.read`, `series.catalog`, `web.read` …).

Widgets can name a lambda too (`"lambda"` and `"actLambda"` instead of `"function"` and `"act"`). A select setting can take its options
from Zeff (`"optionsFrom": "series"`). A port's widget takes over the id of the built-in it replaces (`"replaces": "correlations.findings"`),
so the widgets on your pages keep working after the switch.

## `contributes.compute` and `appViews` — screens without React

```json
"compute": "compute.js",
"appViews": [{ "id": "mail", "dataType": "mail", "label": "Mail", "icon": "✉", "template": "views/mail.html" }]
```

- **`appViews`**: a screen for the databases of a type (mails, messages, the combined inbox …). Each is a template of the view
  language in a file of the plugin. Zeff gives a new database of that type this screen as its first view, and offers it in the
  database's View menu. Its words are shown in the user's language where Zeff's bundles know them.
- **`compute`**: a script of pure functions a view runs in the browser: `<data name="app" compute="my-plugin.fn"/>`. The function is
  called with `{ rows, props, state, extras, with, now }` and its answer is `data.app`. It runs again at once whenever one of those
  changes, as fast as the built-in views' own code. The script runs in a sandboxed frame of its own: an opaque origin, no network, no
  access to Zeff. It sees only what the view hands it. It must define `ZeffCompute` with the functions (esbuild:
  `format: "iife", globalName: "ZeffCompute"`).
- **Doing things.** A view's button does one of the kernel's actions as you: `<button do="row.op" with='…' confirm="…"/>`, with
  `fill="state=field"` (fields of the answer into the view's state), `into=`, `done=`, `then="a=1; b="`. A `<data do="…">` does one by
  itself, but only those that read or mark read (an action whose `view` is `"auto"`); `reload=true` reads
  the rows again after it. Which actions a button may do each action says itself (its `view`: `"click"` or `"auto"`; the one check: `src/os/rights.ts`): a conversation read, a reply drafted
  by the AI, a row's action (a reply sent, kept as a draft or opened in Outlook), mails archived or marked read, a field set on rows,
  Gmail's archive and unread, a new inbox.
- **Text inputs** keep what you type per row when their state's name holds the row (`bind="reply{{ data.app.current.id }}"`).
  `enter="event"` sends an event on Enter (a chat line), `rows=` sets a text area's height.

Mail & Chat is built this way ([zeff-plugins/plugins/mail-client-ext](../../../zeff-plugins/plugins/mail-client-ext)): its compute
script is the built-in's `view-data.ts`, bundled by `scripts/port-mail-client.mts`, and its screens are the built-in's templates
turned into view language (`src/plugins/mail-client/port.meta.ts`).

## `contributes.stores` — data of its own

```json
"stores": [{ "name": "messages", "key": "id", "columns": [{ "name": "id" }, { "name": "chat" }, { "name": "at" }, { "name": "data", "type": "json" }], "indexes": [["chat", "at"]] }]
```

Data beyond Workspace databases: many rows, looked up by key (a connector's messages, a case's sources). The kernel keeps each store in a
table of its own (`ext_<plugin>_<name>`) in the account's database. A column added in a newer version is added to the table; none is
ever dropped.

- **Reading and writing.** Through the flow actions `store.query` (where, order, limit), `store.put` (rows by their key: added, or
  changed in the columns they name) and `store.delete` (where must name something). A flow needs the permission
  `"store": ["<plugin>.<name>"]`; a package's flow asks for it and you allow it when installing. The plugin's lambdas read its own
  stores (they never write).
- **Types.** `text`, `integer`, `real`, `json` (any value, read back as it was).
- **A port keeps the built-in's data.** `"adopts": "cases"` makes the store the built-in's own table — only one the kernel lets that
  port adopt (`ADOPTABLE` in `src/lib/ext/stores.ts`). Nothing is copied: the built-in and its port see the same rows while you switch.

### `knowledgeDocs`

Pages a plugin gives the knowledge server (Zeff's export, space of your choice): `{ id, lambda, args, everyMinutes, replaces? }`. The lambda returns
`[{ id ("zeff:…"), space, title, version, updatedAt, author, body }]`; its last answer is kept and asked for again in the background after `everyMinutes`.
`replaces` names the built-in whose pages these are: given only while that one is not installed. Example: `finances-ext`'s bank statements (`finances.bank-docs`).

### `aiTasks` (named AI tasks, capability H)

The AI tasks a plugin has Zeff run: `[{ id, label, what, idempotent? }]`. Each is a row in Settings → AI (its own backend and model; "Runs with now" shows what it uses) and is asked for
as `<plugin id>.<id>` — the flow action `ai.json` with `task=…` (a lambda asks through a flow). A task nobody declared counts as the general one. `small: true` (short and frequent — a status, a
suggestion): when Settings → AI names no model for it, a small one of its backend is used (Claude: Haiku; Copilot: claude-haiku-4.5). Example: `{ "id": "summary", "label": "What you should know", "what": "…" }` of the plugin `know-ext` → task `know-ext.summary`.

### `prompts` (your AI prompts as pages you can change)

```json
"prompts": [{ "key": "questions-plan", "group": "Knowledge", "title": "Structured questions: the query", "uses": "The query over your data", "file": "prompts/questions-plan.md", "vars": [] }]
```

Each is a page under System → Prompts → its group (one of Zeff's groups), made the first time the Workspace looks, with the text of
the plugin's file (Markdown). The page is where you change the prompt; reset puts the file's text back. An untouched page follows the
file when the plugin's update changes it. The plugin's code reads the prompt with the flow action `prompts.fill` (`key`, `vars` for
the `{{name}}` placeholders, no `template`): the page's text when you changed it, else the file's. The key must
be one Zeff's own prompts don't have (a key Zeff has stays Zeff's); the pages are there while the plugin is on.

### SQL over a plugin's stores (`sql.query`, `sql.exec` — capability J)

What code needs when it works on many rows at once — a join, a count, an update of every row that matches — and a key-by-key store (`store.query` / `store.put`) can't do.
`sql.query` (a plugin's lambdas read, a flow too): one `SELECT`/`WITH` over the tables of the plugin's stores — tables of its own (`contributes.stores`) or the built-in's it adopted (`adopts`) —,
values bound with `?` (`params`), at most `limit` rows (500; 2000 at most). `sql.exec` (a flow only, with the permission `store`): `INSERT`/`UPDATE`/`DELETE`/`REPLACE`
statements in one transaction. The check is SQLite's own: the statement is EXPLAINed and every table or index it opens must belong to those stores — another table, the master table, a virtual table or
another database is refused. Declare a store for every table the SQL touches (an adopted one lists the columns the plugin uses).
