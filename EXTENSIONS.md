# Zeff's extensions

Everything you see in Zeff comes from a plugin: switch on what you use on **Menu → Plugins**, get more from the
**marketplace** (Plugins → Browse), or build your own from the same [building blocks](#studio). This page shows what
each one does. Each name links to its full documentation: setup, settings, limits, what leaves your computer, and a
technical reference.

*Screenshots show sample data made up for the demo.*

**Your day:** [Todos](#todos) · [Mail & Chat](#mail--chat) · [Calendar](#calendar) · [Agenda](#agenda) · [Timeline](#timeline) · [Open loops](#open-loops) · [News](#news)<br>
**People, matters, money:** [People](#people) · [Organisations, projects & places](#organisations-projects--places) · [Cases](#cases) · [Finances](#finances) · [Documents](#documents) · [Explorer](#explorer) · [Time tracking](#time-tracking) · [Correlations](#correlations) · [Knowledge](#knowledge)<br>
**Build and work:** [Workspace](#workspace) · [Notebook](#notebook) · [Studio](#studio) · [Learn](#learn) · [Code](#code) · [Admin sessions](#admin-sessions) · [Jira briefing](#jira-briefing)<br>
**AI:** [LLM](#llm) · [AI backends](#ai-backends) · [Auto actions](#auto-actions) · [Actions](#actions) · [Introspection](#introspection)<br>
**Connectors:** [Mail](#mail-accounts) · [Chats](#chats) · [Google](#google) · [Jira and GitLab](#jira-and-gitlab) · [Web](#web) · [Money, time sheets, other](#money-time-sheets-and-more)<br>
**System:** [Accounts](#accounts) · [Backups](#backups) · [Languages](#languages)

---

## Your day

### Todos

[Documentation](docs/extensions/todos.md) · on by default

- Todos are **derived** from your mails, chats, tickets, comments and appointments, each one sentence, verb first.
- Each says where it came from and when it is due; **Context** unfolds the messages it rests on.
- **Actions** unfolds the step that finishes it (a reply, a meeting, a transfer), run on your click.
- Todos settle themselves when a source shows they are done: a reply sent, a ticket moved, a payment arrived.
- **Today**: where to start, appointments, what is due, promises, who waits for you, what is new, and one review queue
  for everything that needs your yes or no.
- **Tickets**: the same briefing per Jira ticket or Kanban card.

<img src="docs/extensions/img/todos-today.png" width="800" alt="The Today page: where to start, who waits for an answer and what is ready to go">

<img src="docs/extensions/img/todos-context.png" width="800" alt="A todo with its context unfolded: the mail it came from">

### Mail & Chat

[Documentation](docs/extensions/mail-client.md) · on by default

- One **inbox** for all channels, a thread per conversation, a tab per channel, snooze and archive.
- A **mail client** with a reading pane and a **chat view** with bubbles.
- Reply from Zeff; ✨ drafts the answer.
- **What you should know** beside a conversation.
- More inboxes of your own; every view is also a plain table you can filter and sort.

<img src="docs/extensions/img/mail-client-overview.png" width="800" alt="The combined inbox with a WhatsApp chat open">

### Calendar

[Documentation](docs/extensions/calendar.md) · on by default

- Your own calendars, Outlook and Google in one day, week, month or agenda view.
- Finds **free slots** for suggested meetings and time blocks.
- Makes todos from appointments that give you something to do, and links appointments to todos.
- Proposals show dashed until you accept them; meetings can be booked as time entries.

<img src="docs/extensions/img/calendar-overview.png" width="800" alt="The calendar's week view with a proposed appointment">

### Agenda

[Documentation](docs/extensions/agenda.md)

- Notes on a timeline and in projects, each with a date or a range.
- Put on the agenda, pin, tick off, tag, add people; reminders become todos.
- Each note is a page with text, checklists, tables and links.

<img src="docs/extensions/img/agenda-screen.png" width="800" alt="Agenda: notes on a timeline, grouped in projects">

### Timeline

[Documentation](docs/extensions/timeline.md) · on by default

- One time axis across mails, chats, tickets, appointments, time, todos, payments and documents.
- Answers **"What happened with X?"** for a person, ticket, page or project.
- Marks what is new since your last visit. Filled by rules, without AI.

<img src="docs/extensions/img/timeline-overview.png" width="800" alt="The Timeline page with its filters">

### Open loops

[Documentation](docs/extensions/loops.md)

- Promises both ways, unanswered questions, requests, Jira mentions: **who owes whom**.
- Overdue after its day, or after 7 days without one.
- Closes by itself where there is no doubt; otherwise proposes and waits for you.

<img src="docs/extensions/img/loops-list.png" width="800" alt="Open loops: what you owe and what is owed to you">

### News

[Documentation](docs/extensions/news.md)

- Your RSS/Atom feeds and a search per interest, ordered by how well they fit you; each card says why it is there.
- Read, save, hide, like; it learns from that. Muted words and trusted sources.
- With AI: daily overview, an agent as editor, stories, questions about your news, new feeds.

<img src="docs/extensions/img/news-overview.png" width="800" alt="The News page">

---

## People, matters and money

### People

[Documentation](docs/extensions/people.md)

- One profile per person, under every name your sources use.
- Birthdays and dates with reminders; roles, preferences and commitments read from your messages, each with its quote.
- Links, relations, an AI summary, and how often you are in touch.
- Details such as IBAN, address and phone, with their history.

<img src="docs/extensions/img/people-overview.png" width="800" alt="The People overview with dates and open todos">

### Organisations, projects & places

[Documentation](docs/extensions/entities.md)

- Companies, projects and places found in your sources, known under all their names.
- Each page gathers its people, tickets, mails, money, booked hours and appointments.
- Everything is a proposal you confirm.

<img src="docs/extensions/img/entities-review.png" width="800" alt="A proposed organisation waiting for confirmation">

### Cases

[Documentation](docs/extensions/cases.md) · on by default

- File numbers in your mails, letters and todos hold one matter together.
- The AI sums it up: the other side, what is open, instalments, deadlines, where to pay.
- Payments on your bank statement count against it; a late instalment becomes a todo.
- **GiroCode** to pay from your banking app. Zeff never sends money.

<img src="docs/extensions/img/cases-overview.png" width="800" alt="The Cases overview with open amounts and running cases">

### Finances

[Documentation](docs/extensions/finances.md) · on by default

- Whom you owe and who owes you, fed by your cases and your own entries.
- A payment plan per debt, the months ahead, and the day you are debt-free.
- Income and spending read off your bank statements.

<img src="docs/extensions/img/finances-overview.png" width="800" alt="The debts overview">

### Documents

[Documentation](docs/extensions/documents.md)

- Drop text and Office files, PDFs, scans, pictures and audio; Zeff reads their text.
- The AI makes todos of what a document asks of you and attaches documents to todos.
- Watches local folders, takes mail attachments and files from Drive.

<img src="docs/extensions/img/documents-overview.png" width="800" alt="The document inbox">

### Explorer

[Documentation](docs/extensions/explorer.md)

- The files of your computer in the Workspace, laid out like Windows Explorer.
- View text, Markdown, CSV, pictures, PDFs, Office files, audio and video; edit and save text files.
- Import into Documents, or watch a folder so changes come in by themselves.

### Time tracking

[Documentation](docs/extensions/time-tracking.md) · on by default

- Hours on jobs and projects against your working hours and absences.
- Suggested entries from agents, ticked-off todos and meetings; **End of day** drafts the whole day.
- Weekly and monthly report, week close, analysis per ticket.

<img src="docs/extensions/img/time-tracking-week.png" width="800" alt="The weekly report">

### Correlations

[Documentation](docs/extensions/correlations.md) · on by default

- Compares mood, energy or any field of yours with meetings, hours, messages, todos, spending and sleep.
- Shows only findings that hold statistically, as plain sentences. No AI involved.

<img src="docs/extensions/img/correlations-overview.png" width="800" alt="The Correlations page">

### Knowledge

[Documentation](docs/extensions/knowledge.md) · on by default

- **What you should know** before a meeting, beside a mail, a ticket or a person.
- **Questions** about numbers and dates answered from your own data, with the rows behind them.
- **Confluence** compiled into a searchable knowledge graph with a chat that cites its sources.

<img src="docs/extensions/img/knowledge-overview.png" width="800" alt="What you should know beside a person's page">

---

## Build and work

### Workspace

[Documentation](docs/extensions/workspace.md) · on by default

- Pages in a block editor and databases with typed fields, formulas, relations and AI fields.
- Views: table, board, list, gallery, calendar, timeline, chart, to-do list, or an app's own view.
- **Pipelines** fill databases from your sources; the AI filters and fills fields.
- Tables that transform other tables, with the data flow visible.
- Automations, agents, rules, jobs for agents, flows, forms, day lists, repeating rows, quick capture.
- Widgets and views the AI builds from a sentence; blocks of your own.
- An assistant in the sidebar, and "Ask your workspace".
- Packages with versions, updates that keep your changes, and a history of everything you build.

<img src="docs/extensions/img/workspace-overview.png" width="800" alt="The Workspace start page">

<img src="docs/extensions/img/workspace-ai-widget.png" width="800" alt="A widget the AI built from one sentence">

#### Ticket workbench

[Documentation](docs/extensions/workspace.md#the-ticket-workbench-from-ready-to-done) · part of the Workspace's agent boards

One page takes a ticket from *Ready* to *done*, not just to code:

- Merged and deployed to test, checked there by an agent, test instructions drafted for Jira, handed to a colleague,
  feedback watched, accepted. The stages and their steps are yours to set.
- The next step on top, acceptance criteria with the checker's verdict, lights for the tools the agents need.
- A timeline of Jira comments, status changes, agent runs, code changes and reviews.

<img src="docs/screenshots/ticket-workbench.png" width="800" alt="The ticket workbench: a ticket in testing, its merge request merged and the pipeline running, the steps to come and the timeline">

### Notebook

[Documentation](docs/extensions/notebook.md) · on by default, running code is off until you switch it on

- Code cells in any page: **Python, Node.js, Rust**, each language a plugin, in Docker containers by default.
- Cells have inputs and an output that blocks and widgets use; storage shared across languages.
- Read and write Zeff behind permissions you grant; ask the AI from code.
- **`.znb`** files: Jupyter notebooks with Zeff's blocks on top.

### Studio

[Documentation](docs/extensions/studio.md) · beta

- **Flows** on a canvas: fetch, look up, let the AI extract, write rows, branch, loop, wait for your approval, ask you.
- **Automations** on a schedule or on a change.
- **Apps and screens**, lifecycles for status fields, sandboxed Node.js lambdas with a web IDE, secrets.
- Build by hand or with a copilot; every permission is yours to grant.

<img src="docs/extensions/img/studio-overview.png" width="800" alt="The Studio's start page">

### Learn

[Documentation](docs/extensions/learn.md) · beta

A learning platform built entirely from Zeff's building blocks, so you can change all of it.

- The AI researches a topic and plans it as a skill tree.
- Every step is a lesson with the AI as teacher, who builds exercises and cards.
- Cards come back before you forget them; streaks, XP and study times in your calendar.

<img src="docs/screenshots/learn-course.png" width="800" alt="A course in Learn">

<img src="docs/screenshots/learn-exercise.png" width="800" alt="An exercise in a lesson">

### Code

[Documentation](docs/extensions/work.md) · on by default

- Claude Code, Codex or Copilot work on your todos and tickets in your repos.
- Live sessions you can steer; they ask when they need a decision.
- Branches, diffs, commits, pushes and merge requests on your click.
- Reports, follow-up todos and a time booking suggestion after each run.

<img src="docs/extensions/img/work-overview.png" width="800" alt="The Code tab">

### Admin sessions

[Documentation](docs/extensions/work-elevated.md) · beta, Windows

- Claude sessions that run as administrator, with a UAC prompt each time or a scheduled task set up once.

### Jira briefing

[Documentation](docs/extensions/jira-lage.md)

- Your Jira boards as Workspace boards.
- Each card with the AI's view: attention, headline, summary.
- **Meine Lage**: your own tickets with what is urgent, what is next and what you wait for.

---

## AI

### LLM

[Documentation](docs/extensions/llm.md) · on by default

- The one layer every AI task goes through: a backend and model per task, your instructions and context.
- Secret sources are cut out of prompts or kept on the local model.
- Usage and cost, and every text sent kept for 30 days for you to see.

<img src="docs/extensions/img/llm-overview.png" width="800" alt="The AI settings with a backend per task">

### AI backends

[Documentation](docs/extensions/ai-backends.md)

- Claude Code, ChatGPT (Codex CLI) and GitHub Copilot CLI with your own sign-ins.
- Local models through Ollama, LM Studio or any OpenAI-compatible server.

<img src="docs/extensions/img/ai-backends-local-ai.png" width="800" alt="The Local AI settings">

### Auto actions

[Documentation](docs/extensions/auto-actions.md) · on by default

- Every open todo gets a finished action: a message, a comment, a mail draft, a meeting, a hand-over to an agent.
- You check it, edit it, run it with one click.

<img src="docs/extensions/img/auto-actions-suggested.png" width="800" alt="A todo with a suggested reply">

### Actions

[Documentation](docs/extensions/actions.md) · always there

- The one-click buttons on todos and rows, contributed by each plugin and proposed only while it is installed.
- **Do in Zeff** runs a method a plugin offers. Every write happens on your click.

### Repair monitor

[Repair monitor](https://github.com/269652/zeff-plugins/tree/main/plugins/repair-monitor) shows successful repairs,
recurrences, median recovery time and unresolved kit gaps for the local account.

### Introspection

[In the marketplace](https://github.com/269652/zeff-plugins)

- Shows how you use Zeff: what you never open, what fails, what is slow, what you repeat by hand.
- Suggests improvements and repairs. Say what you need: it pitches, you refine, the assistant builds it.
- **Undo** takes a whole build back. It reads names and counts, never content.

---

## Connectors

Connectors read the web apps and programs you are already signed in to, or the service's own API.
Sending and changing happens only on your click.

### Mail accounts

| Plugin | Features |
| --- | --- |
| [Outlook](docs/extensions/outlook.md) | Inbox and meetings, through Outlook Web, Microsoft's API or the installed Outlook · import meetings as time entries · mail drafts and meeting invites |
| [Gmail](docs/extensions/gmail.md) | Inbox through the browser or Google's API · nothing marked read · replies, drafts and archiving if you allow it |
| [E-Mail (IMAP / POP3)](docs/extensions/imap-mail.md) | Any mailbox, several side by side · replies and new mails over your own SMTP |

<img src="docs/extensions/img/gmail-inbox.png" width="800" alt="Gmail in Zeff's inbox">

### Chats

| Plugin | Features |
| --- | --- |
| [WhatsApp](docs/extensions/whatsapp.md) *(experimental)* | Chats read without opening them, no blue ticks · replies on a click |
| [Signal](docs/extensions/signal.md) *(experimental)* | Read from Signal Desktop, no read receipts · replies on a click |
| [Microsoft Teams](docs/extensions/teams.md) | @mentions and 1:1 messages · who waits for your answer · replies on a click |

Voice messages and files sent to you are transcribed into your documents and turned into todos, with their chat as
context.

<img src="docs/extensions/img/whatsapp-chat.png" width="800" alt="A WhatsApp chat in Zeff's inbox">

### Google

| Plugin | Features |
| --- | --- |
| [Google Calendar](docs/extensions/google-calendar.md) | All your calendars in Zeff's calendar · writes only if you allow it |
| [Google Drive](docs/extensions/google-drive.md) *(beta)* | A copy of documents and encrypted backups in your Drive · files from Drive into Zeff |
| [Google Keep](docs/extensions/keep.md) *(experimental)* | Notes and lists as a database · todos from notes |

### Jira and GitLab

| Plugin | Features |
| --- | --- |
| [Jira](docs/extensions/jira.md) | A local copy of tickets and boards · jobs per ticket · status, assignee, comments and new tickets on a click |
| [GitLab](docs/extensions/gitlab.md) | Merge requests, review comments, branches · reply, resolve, open and merge on a click |
| GitHub *([marketplace](https://github.com/269652/zeff-plugins))* | Reviews asked of you, issues and pull requests assigned to you, your failing checks, mentions to answer · todos that open them and tick themselves off · your project boards as Workspace boards; drag a card to move it on GitHub |
| Trello *([marketplace](https://github.com/269652/zeff-plugins))* | Your Trello boards as Workspace boards with Trello's lists · drag a card to move it on Trello |

### Web

| Plugin | Features |
| --- | --- |
| [Web search](docs/extensions/web-search.md) | The AI searches the web and reads pages, through your Claude login or a search API |
| [Browser](docs/extensions/browser.md) *(beta)* | The AI clicks through public pages in a fresh Chrome with no logins |
| [Lookups](docs/extensions/lookups.md) | Type a title, pick a suggestion: films, series, books, Wikipedia, web results become rows |

### Money, time sheets and more

| Plugin | Features |
| --- | --- |
| [Revolut](docs/extensions/revolut.md) | Bank CSV statements settle payments · "Pay with Revolut" |
| [Time-sheet systems](docs/extensions/timesheets.md) *(experimental)* | Export your week to Chrono and Punch, read back approvals |
| Notion *([marketplace](https://github.com/269652/zeff-plugins))* | Pages and databases synced both ways, close to live |
| ADP World *([marketplace](https://github.com/269652/zeff-plugins))* | Your payslips into Documents |

---

## System

### Accounts

[Documentation](docs/extensions/accounts.md)

- Work and private side by side, each with its own data, settings, AI backends, plugins and browser.

### Backups

[Documentation](docs/extensions/backup.md) · on by default

- Encrypted ZIPs on a schedule, daily, weekly and monthly copies, restore in one click, optionally a copy in your Drive.

<img src="docs/extensions/img/backup-overview.png" width="800" alt="The backup settings">

### Languages

[Documentation](docs/extensions/languages.md)

- English, German and Spanish, with dates and numbers in your format, set per account.
