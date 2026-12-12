<p align="center">
  <img src="site/favicon.svg" width="88" alt="">
</p>

<h1 align="center">Zeff</h1>

<p align="center">
  <b>Everything that reaches you becomes one todo list.<br>
  Mail, chats, tickets, comments, appointments, letters and bank statements flow in —<br>
  Zeff derives what is yours to do, tells you why, and puts the button that finishes it right beside it.<br>
  Locally, on your machine. Nothing leaves it unless you say so.</b>
</p>

<p align="center">
  <a href="https://github.com/269652/zeff/stargazers"><img src="https://img.shields.io/github/stars/269652/zeff?style=flat&color=gold" alt="GitHub stars"></a>
  <a href="https://github.com/269652/zeff-alpha/releases"><img src="https://img.shields.io/github/v/release/269652/zeff-alpha?label=release" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/269652/zeff" alt="Licence"></a>
  <img src="https://img.shields.io/badge/platform-Windows%20%C2%B7%20Linux%20%C2%B7%20macOS-blue" alt="Platforms">
  <img src="https://img.shields.io/badge/local-first-100%25-success" alt="Local first">
</p>

<p align="center">
  <a href="https://getzeff.com">Website</a> ·
  <a href="https://github.com/269652/zeff-alpha/releases">Download (alpha)</a> ·
  <a href="EXTENSIONS.md">Features & screenshots</a> ·
  <a href="https://github.com/269652/zeff-plugins">Plugins</a> ·
  <a href="docs/plugins/README.md">Write a plugin</a>
</p>

<p align="center">
  <img src="docs/screenshots/todos.png" width="900" alt="Zeff's todo list: each todo with where it came from, its kind, when it's due, its context and a ready action — one opened to show the mail it came from">
</p>

## Everything becomes a todo

Your day is spread over a dozen channels: mail, chats, tickets, review comments, calendars, letters, bank statements.
Somewhere in there is the message you should answer today, and the promise you made last Tuesday.

**Zeff reads them all and derives your todos from what actually comes in:** who asked you for what, by when, in which
message. When you reply, the ticket moves or the payment arrives, the todo settles itself. What's left is one calm
list, each item with its reason and a ready-made action.

```
  Mail · chats ───────────┐
  Tickets · code reviews ─┤    read and understood     ┌────────────────────────────────────┐
  Calendars ──────────────┼──────────────────────────► │  Your todos                        │
  Documents · bank ───────┤                            │  why · from where · by when · next │
  Notes · voice messages ─┘                            └────────────────────────────────────┘
```

- 🏠 **Local first.** It runs on your computer, in one database file per account. No cloud account, no API keys to
  create: Zeff reads what you are already signed in to.
- ✋ **Nothing behind your back.** Automatic steps only read and propose. Every message, comment or booking is sent on
  your click.
- 🤖 **Todos that get done.** Hand one to an AI agent, which works on it and asks you when it needs a decision.

## Everything can be a plugin

Zeff has a **construction kit**: pages, databases, views, flows, functions and widgets. Apps, connectors and screens
are put together from it and packaged as plugins. You switch on what you use, get more from the
[marketplace](https://github.com/269652/zeff-plugins), or build what is missing, by hand or by asking the AI.

Because Zeff's AI builds with the same blocks, **Zeff can repair and improve itself**, as the next section shows.

**➡️ [See every plugin with its features and screenshots](EXTENSIONS.md)**

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/today.png" alt="Today: where to start, who waits for your answer, what waits for your yes or no, and suggested actions with one click each"><br><b>Today</b>: where to start and who's waiting for you.</td>
    <td width="50%"><img src="docs/screenshots/inbox.png" alt="The inbox: Gmail and WhatsApp in one list, a tab per channel"><br><b>Every inbox, one place</b>: mail and chats in one list.</td>
  </tr>
</table>

## Zeff repairs and improves itself

Two pages in the menu, for everyone who uses Zeff, not only for developers:

- 🩹 **Problems.** Whatever went wrong is kept there once, with what is needed to repair it: a flow or function that failed, a
  sync that broke, a page that crashed, a view that doesn't render. **Fix with AI** hands it to Zeff's assistant, which repairs what is
  made of the kit (views, flows, functions) as one change you can undo. A change to a prompt or to how the agents board works waits
  as a proposal for a person to apply; what only Zeff's own code can fix is written up for the developer. The number beside
  *Problems* in the menu says how many need someone.
- 🌱 **Self Improvement.** Ideas for what could be better: the AI pitches them from how you use Zeff (what you never open, what
  fails, what is slow, what you click again and again), and you add your own in your words. Refine a pitch together, then
  **Try it**: Zeff's assistant builds it **on trial**, right in your Zeff. Use it, **Steer** it with what should be different, then
  **Keep it**, or **Roll back**, which takes the build and every change steered into it back in one click. It comes with the Self
  Improvement plugin.

Nothing is changed without your click. A repair hands the AI the error and its log; Self Improvement tells it only names and counts
of what you use, never what your pages say.
[How far that goes today](docs/zeff-in-zeff.md).

## Get it

Download the archive for your system from the
**[releases](https://github.com/269652/zeff-alpha/releases)** — it brings the launcher, its own Node and Zeff,
built. No Node, npm or checkout needed.

| System | Archive | Start |
| --- | --- | --- |
| Windows 10/11 x64 | `Zeff-<version>-windows-x64.zip` | `Zeff\Zeff.exe` |
| Ubuntu 22.04+ x64 | `Zeff-<version>-linux-x64.tar.gz` | `Zeff/zeff` |
| macOS | `Zeff-<version>-macos-*.zip` (when built) | `Zeff.app` (unsigned: "Open Anyway" once) |

1. Unpack it anywhere (on Windows not into `Program Files` — Zeff keeps its data next to `Zeff.exe`).
2. Start it and say yes to the one-time setup of `https://zeff` (a hosts entry and Zeff's own certificate; without it
   Zeff runs on `https://127.0.0.1:1337`).
3. Follow **Setup** in the app: plugins, sign-ins, first data.

A team starts from its company's template (Accounts → New account → *Start from*, or the setup's first question): it
switches on what the team uses and guides through signing in to Jira and Confluence (Zeff makes its own tokens there),
the team's Jira boards and GitLab projects, to the agents board. The addresses come from `.env`, or from a new `.env` made
from `.env.example`. See [setup-templates](setup-templates/README.md).

An update replaces the program and keeps the data (Windows `app\data`, macOS `~/Library/Application Support/Zeff`,
Linux `~/.local/share/zeff`). Every archive has a `.sha256` next to it and a `README.txt` inside.

What else your PC needs depends on the plugins you turn on: the **Plugins** and **Setup** pages tell you. On your
phone, Zeff is at [app.getzeff.com](https://app.getzeff.com), straight from your PC over an encrypted peer-to-peer
connection.

## For developers

```bash
npm install
npm run dev     # on a free port
npm test        # each test file on its own temporary database
```

[Develop and architecture](docs/develop.md) · [Write a plugin](docs/plugins/README.md) ·
[Connect an agent over MCP](docs/develop.md#connect-an-agent-mcp)

## Status

Zeff is **alpha**, and **used every day**, on Windows first. Expect rough edges and the occasional breaking change.
If it sounds like the tool you wished existed, a ⭐ helps others find it. Open an issue with the channel you miss.

## Disclaimer

**Zeff is provided "as is", without any warranty and without any liability.** You use it entirely at your own risk.
It can contain errors, lose or corrupt data, send or fail to send messages, miss or misread a todo, a deadline or a
payment, and stop working when a service it reads changes. Zeff is no substitute for your own checks: what it derives,
summarises or suggests — including anything the AI writes — may be wrong. Connectors that read third-party services
(WhatsApp, Signal, Teams, Outlook and others) may break those services' terms of use and can lead to your account being
restricted; using them, and getting the permission of your employer or IT department where needed, is your
responsibility. Keep backups.

To the extent permitted by applicable law, the author accepts no liability whatsoever for any damage arising from the
use of or the inability to use Zeff. Mandatory liability that cannot be excluded by law (under German law: for intent,
gross negligence and injury to life, body or health) remains unaffected. See sections 15 and 16 of the [AGPL](LICENSE).

## Licence

Zeff is free software under the [GNU AGPL-3.0](LICENSE): use it, at home or at work, change it and share it, as long
as what you pass on (or offer over a network) stays under the AGPL with its source. If that doesn't fit, for a closed
product, a hosted service without publishing your changes or a company that can't use AGPL software, there is a
[commercial licence](COMMERCIAL-LICENSE.md). How the two fit together is in [LICENSING.md](LICENSING.md);
contributions need the short agreement in [CONTRIBUTING.md](CONTRIBUTING.md). Commercial licences and questions:
[info@getzeff.com](mailto:info@getzeff.com). The landing page lives in [site/](site) and is published to
[getzeff.com](https://getzeff.com).
