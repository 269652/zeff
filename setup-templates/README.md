# Setup templates

A `*.json` file here is offered in the setup assistant's first step (work or private). Example:

```json
{
  "zeffSetupTemplate": 1,
  "id": "acme",
  "name": "ACME GmbH",
  "kind": "work",
  "description": "ACME's standard setup",
  "welcome": "Sign in with your ACME account; Jira is jira.acme.example.",
  "plugins": { "install": ["outlook-mail", "teams", "jira"], "remove": ["gmail"] },
  "prefs": { "plugin:jira": { "baseUrl": "https://jira.acme.example" } },
  "syncEvery": { "mail": 15 },
  "language": "de",
  "skipSteps": ["plugins", "sync"]
}
```

`kind`: `work`, `private` or `any`. `skipSteps` may name `start`, `plugins`, `configure`, `sync`, `logins`. A file with the id `work` or `private` replaces that standard.
Also read from `<data>/setup-templates/` and from the folder in `ZEFF_SETUP_TEMPLATES`. No secrets in a template.

`"install": ["*"]` turns on every plugin a person can choose — except the ones `remove` names.

## A team's start: guided steps

```json
"extPlugins": ["introspection-ext", "todos-ext", "team-setup"],
"guide": ["jira-connect", "jira-boards", "gitlab-projects", "mcp-connect", "agents-board"]
```

- `extPlugins`: plugins from the plugin sources (Self Improvement is `introspection-ext`, the team's steps `team-setup`),
  installed and switched on with their apps. A built-in whose screen is its plugin's now needs that plugin named here — Todos'
  page is `todos-ext` (`"install": ["*"]` turns on the built-ins only; src/plugins/ports.ts lists the ports).
- `guide`: steps the plugins bring (`contributes.setupSteps` in their manifest — each a block of their package, docs/plugins/manifest.md),
  shown right after the first question, in this order. The Team setup plugin (zeff-plugins `plugins/team-setup`) brings:
  - `jira-connect` — Jira's and Confluence's addresses (filled in from `.env`; with no `.env` it offers to make one from
    `.env.example`), the sign-in in Zeff's browser (watched for three minutes after *Open Jira*: ✓ once you are in), then a
    Personal Access Token made there for each — kept in the account's Secrets, for Zeff and for the agents' Jira MCP;
  - `jira-boards` — the team's boards to follow (each a database in the Workspace at once, their tickets read right after);
  - `gitlab-projects` — GitLab's address (`GITLAB_URL` in `.env` is used as it is) and the sign-in (checked as the step opens,
    and for three minutes after *Open GitLab to sign in*), then the team's projects: each cloned next to Zeff and added to
    Repos with its Jira board;
  - `mcp-connect` — the agents' MCP servers: Figma given to the agent programs here (Copilot, Claude) and signed in (the
    program opens Figma's sign-in; you confirm there), and Jira's server checked — Zeff gives it to the agents itself, with the
    token `jira-connect` made (it needs uv: Plugins → This PC installs it);
  - `agents-board` — the agents board, made as soon as the template is chosen, and how a ticket gets there. Today shows a
    card with the same until it is dismissed (`contributes.todayCards`).

  The plugin also keeps an eye on what it set up (`contributes.probes`): Jira's token and the followed boards, their databases,
  GitLab's sign-in, the cloned projects, the agents board and Jira's sync are checked by the clock; one that stops holding is a
  problem (the Problems page, the 🔔), repaired by Zeff on trial where it can be.

  A step is changed where it is kept — its block, in Zeff (Workspace → Blocks) or in the plugin — never in Zeff's code.

A company's own template can use all of it.

## A company's own plugins

Two more fields bring a company's code along:

```json
"pluginSources": [{ "url": "git@git.example.com:corp/zeff-plugins.git", "branch": "main" }],
"integrations": [{ "name": "booking", "url": "git@git.example.com:corp/zeff-plugins.git", "branch": "main" }]
```

- `pluginSources`: repositories added as plugin sources — **Plugins → Browse** lists their plugins.
- `integrations`: repositories cloned into `integrations/<name>/` and mounted (see docs/integrations.md). That is code compiled into
  Zeff, so it is only done for a template in this folder (shipped with Zeff) — never for one imported or dropped into the data folder.
  Zeff has to start again once to load it. The clone uses the person's own git/SSH access.
