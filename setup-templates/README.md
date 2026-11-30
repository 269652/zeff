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
