<p align="center">
  <img src="site/favicon.svg" width="88" alt="">
</p>

<h1 align="center">Zeff</h1>

<p align="center">
  <b>Everything that reaches you becomes one todo list.<br>
  Mail, chats, tickets, comments, appointments, letters and bank statements flow in —<br>
  Zeff derives what is yours to do, tells you why, and puts the button that finishes it right beside it.<br>
  On your computer, in your own database, with the AI you choose. Nothing is sent without your click.</b>
</p>

<p align="center">
  <a href="https://github.com/269652/zeff/stargazers"><img src="https://img.shields.io/github/stars/269652/zeff?style=flat&color=gold" alt="GitHub stars"></a>
  <a href="https://github.com/269652/zeff/releases"><img src="https://img.shields.io/github/v/release/269652/zeff?label=release" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/269652/zeff" alt="Licence"></a>
  <img src="https://img.shields.io/badge/platform-Windows%20%C2%B7%20Linux-blue" alt="Platforms">
  <img src="https://img.shields.io/badge/local-first-100%25-success" alt="Local first">
</p>

<p align="center">
  <a href="https://getzeff.com/demo/"><b>Try the demo in your browser</b></a> ·
  <a href="https://github.com/269652/zeff/releases">Download (alpha)</a> ·
  <a href="https://getzeff.com">Website</a> ·
  <a href="EXTENSIONS.md">Features & screenshots</a> ·
  <a href="https://github.com/269652/zeff-plugins">Plugins</a> ·
  <a href="docs/plugins/README.md">Write a plugin</a>
</p>

<p align="center">
  <img src="docs/screenshots/demo.gif" width="900" alt="A todo with its reason and the mail it came from, a reply the AI drafted, sent on a click; the todo settles, and a sync brings a new one">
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
- 🧠 **Your AI, your choice.** Claude Code, Codex or Copilot with your own sign-in, or a local model (Ollama, LM Studio).
  With a cloud model, what the AI reads goes to that provider; every prompt is listed under *What went to the AI*.

<p align="center">
  <img src="docs/screenshots/todos.png" width="900" alt="Zeff's todo list: each todo with where it came from, its kind, when it's due, its context and a ready action — one opened to show the mail it came from">
</p>

## Everything can be a plugin

Zeff has a **construction kit**: pages, databases, views, flows, functions and widgets. Apps, connectors and screens
are put together from it and packaged as plugins. You switch on what you use, get more from the
[marketplace](https://github.com/269652/zeff-plugins), or build what is missing, by hand or by asking the AI.

Zeff's own features are moving there too. 32 built-ins have a plugin that replaces them, and an account is switched to
those plugins when it starts, its settings carried over (Google Drive waits for your click). A built-in leaves Zeff's
code once its plugin does everything it did; Lookups and Questions have left already. A plugin can bring its own setup steps, cards on
Today, header buttons, settings, AI prompts you can edit as pages, and checks that notice when something it set up
breaks.

Because Zeff's AI builds with the same blocks, **Zeff can repair and improve itself**, as
[Self improvement](#self-improvement) shows.

**➡️ [See every plugin with its features and screenshots](EXTENSIONS.md)**

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/today.png" alt="Today: where to start, who waits for your answer, what waits for your yes or no, and suggested actions with one click each"><br><b>Today</b>: where to start and who's waiting for you.</td>
    <td width="50%"><img src="docs/screenshots/inbox.png" alt="The inbox: Gmail and WhatsApp in one list, a tab per channel"><br><b>Every inbox, one place</b>: mail and chats in one list.</td>
  </tr>
</table>

## Architecture and design

Zeff is layered like an operating system. A layer uses only the layers below it, and a test checks that.

```
Apps       plugins: packages, blocks, flows, lambdas, manifests
  ↓ may use
OS         src/os: rights, compilers and caches, the app runtime, AI, languages, repair
  ↓ may use
Kernel     src/kernel: storage, events, clock, sandboxes, connections, secrets, the problem sink
```

- **The kernel** is small and fast, and knows no feature. What it promises to everything above it is a versioned
  [contract](docs/kernel-contract.md), checked against the code, so it never changes by accident.
- **The OS** holds policy. One rights gate: every action says itself whether a view may do it by itself or only on a
  click, a flow does only what it was granted, a lambda calls only what it names. View templates and formulas are parsed
  once and cached. Plugins are installed, updated, rolled back and tried out in one place.
- **Apps are plugins composed from the kit.** A plugin is a folder: a manifest (`zeff-plugin.json`) that says what it
  adds and what it asks for, a package of databases and pages, views and blocks in Zeff's view language, flows, and
  lambdas (small JavaScript functions, each in a sandbox of its own: its own folder, the domains and Zeff actions it
  names, a memory and a time limit). Zeff reads them while it runs: no build, no restart.
- **Built-ins become plugins.** Each built-in gets a port composed from the kit and leaves Zeff's code once the port is
  1:1. When the kit lacks something, it grows by a generic piece any plugin can use, never by a screen for one feature.
- **Problems and repair.** A failure is recorded once as a problem, with its owner: the layer, the plugin and its
  version, the part. A part made of the kit can be repaired by the AI, on trial; Zeff's own code goes to a developer.
  Safe mode switches off everything stored with one switch, and Zeff starts in it by itself after two failed starts.

Phases 0 to 4 (guardrails, self-repair coverage, the kernel extracted, measured speed work, the OS) are done; phase 5,
built-ins becoming plugins, is frozen: a built-in moves only when it is changed anyway or blocks the kernel contract
([migration policy](docs/migration-policy.md)). [Kernel and OS](docs/kernel-and-os.md) ·
[The line between kernel and kit](docs/zeff-kernel.md#the-line) · [The manifest](docs/plugins/manifest.md)

## Self improvement

Zeff repairs and improves itself while it runs, and you decide what stays. Two pages in the menu, **Problems** and
**Self Improvement**, are for everyone who uses Zeff, not only for developers. Six pieces make it work:

- 🧱 **An OS.** A small, fixed kernel under an OS, with apps on top. The AI changes the apps' kit parts; what gives you
  the way back (undo, versions, safe mode) is not among them.
- 🧩 **A building kit.** Views, blocks, flows and lambdas are checked when they are saved and keep their versions. The AI
  is told what the kit offers on this computer, and to build only from that.
- 📊 **Behaviour analysis.** Zeff notes names and counts of what you use, on your PC, never what your pages say. From
  them, the Self Improvement plugin finds what you never open, what fails, what is slow and what you click again and again.
- 🩹 **Error reporting.** Whatever goes wrong is kept once on **Problems**, with what is needed to repair it; plugins add
  checks that notice when what they set up breaks. **Fix with AI** repairs what is made of the kit as one change you can
  undo. A change to a prompt or to how the agents board works waits as a proposal for a person; what only Zeff's own code
  can fix is written up for the developer. Broken kit parts are also repaired by themselves, on trial: at most three a
  day, rolled back if the problem comes back, kept after a quiet week. A switch on the Problems page turns that off.
- 🌱 **Pitching.** The AI pitches ideas from those findings, and you add your own in your words. Refine a pitch
  together, then **Try it**: Zeff's assistant builds it **on trial**, right in your Zeff. **Steer** it with what should
  be different, then **Keep it**, or **Roll back**, which takes the build and every change steered into it back in one
  click.
- 🔎 **AI-detected optimizations.** Once a week, and when you ask, the AI turns the findings into at most five
  suggestions: a setting, a change to a page or flow, an automation for a repeated click, a new app, a clean-up. Every
  morning Self Improvement also turns what stands in the way of what is built (a failing flow, a missing permission, a
  function still off) into repairs. Not yet: Zeff doesn't tune its own kernel, and doesn't yet measure whether a kept
  change helped.

Nothing new is built without your click. A repair hands the AI the error and its log; Self Improvement tells it only
names and counts of what you use, never what your pages say. Every prompt is listed under *What went to the AI*.

**Where this stands.** Research on self-improving software mostly lets an agent rewrite its own code for a benchmark
score, in a sandbox; industrial repair tools such as SapFix and CodeMender have a person review each fix before it lands.
Zeff applies these ideas to a user-facing app: the AI changes kit parts on trial, you judge, and a small kernel stays
fixed. It is alpha, made for one person, depends on an external AI, and publishes no benchmark.

**➡️ [How self improvement works, in depth, and how it compares with research](docs/self-improvement.md)**

## Get it

Download the archive for your system from the
**[releases](https://github.com/269652/zeff/releases)** — it brings the launcher, its own Node and Zeff,
built. No Node, npm or checkout needed.

| System | Archive | Start |
| --- | --- | --- |
| Windows 10/11 x64 | `Zeff-<version>-windows-x64.zip` | `Zeff\Zeff.exe` |
| Ubuntu 22.04+ x64 | `Zeff-<version>-linux-x64.tar.gz` | `Zeff/zeff` |
| macOS | not built yet | run it from source, see [For developers](#for-developers) |

1. Unpack it anywhere (on Windows not into `Program Files` — Zeff keeps its data next to `Zeff.exe`). Windows may warn
   about an unknown publisher: *More info* → *Run anyway*.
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

[Develop](docs/develop.md) · [Kernel and OS](docs/kernel-and-os.md) · [Self improvement](docs/self-improvement.md) ·
[Write a plugin](docs/plugins/README.md) · [Connect an agent over MCP](docs/develop.md#connect-an-agent-mcp)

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
