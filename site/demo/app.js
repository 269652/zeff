/** The demo's screens: each view is HTML from the state, every click one operation of engine.js, then drawn again. */
import * as Z from "./engine.js";

const KEY = "zeff-demo";
const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (s?.v === Z.VERSION) return s;
  } catch {
    // no storage, or broken: a fresh demo
  }
  return Z.seed();
}

let s = load();
const save = () => {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // private mode: the demo works, it just isn't remembered
  }
};

const ui = { tab: "open", open: new Set(), contextView: "list", replying: null, channel: "All", query: "", syncing: false, chat: false, run: null };

const dayLabel = (iso) => {
  if (!iso) return "";
  const today = Z.isoDay(new Date());
  if (iso === today) return "today";
  if (iso === Z.addDays(new Date(), 1)) return "tomorrow";
  return new Date(`${iso}T12:00`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
};
const when = (iso) => new Date(iso).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" });
const euro = (n) => n.toLocaleString("en-GB", { style: "currency", currency: "EUR" });
const btn = (act, label, extra = "", cls = "") => `<button type="button" class="btn ${cls}" data-act="${act}" ${extra}>${label}</button>`;
const card = (title, body, cls = "") => `<section class="card ${cls}">${title ? `<h2>${title}</h2>` : ""}${body}</section>`;
const empty = (text) => `<p class="muted">${text}</p>`;
const head = (title, sub) => `<div class="page-head"><h1>${title}</h1><p class="muted">${sub}</p></div>`;

// ---- todos

function contextHtml(t) {
  const msgs = t.context.map((id) => Z.msgById(s, id)).filter(Boolean);
  const items = [...t.notes.map((n) => ({ from: "Your note", icon: "📝", body: n, href: null })), ...msgs.map((m) => ({ from: m.mine ? `You → ${m.to}` : `${m.from}: ${m.subject}`, icon: m.channel === "WhatsApp" ? "💬" : m.channel === "Teams" ? "👥" : "✉️", body: m.body, href: `#inbox/${m.id}` }))];
  const toggle = `<div class="seg">${["cards", "list"].map((v) => `<button type="button" data-act="context-view" data-v="${v}" aria-pressed="${ui.contextView === v}">${v === "list" ? "List" : "Cards"}</button>`).join("")}</div>`;
  if (!items.length) return empty("No context yet.");
  const row = (i) => `<${i.href ? `a href="${i.href}"` : "div"} class="ctx"><span>${i.icon}</span><b>${esc(i.from)}</b><span class="ctx-body">${esc(i.body)}</span></${i.href ? "a" : "div"}>`;
  return `${toggle}<div class="ctxs ${ui.contextView}">${items.map(row).join("")}</div>`;
}

function actionHtml(t, a, i) {
  if (a.done) return `<div class="action done">✓ ${esc(a.label)}</div>`;
  const key = `${t.id}:${i}`;
  let form = "";
  if (ui.replying === key && a.type === "reply")
    form = `<form data-form="reply" data-id="${t.id}" data-i="${i}"><label class="muted">To ${esc(a.to)} via ${esc(a.channel)} — drafted by the (simulated) AI, edit as you like</label><textarea name="text" rows="5">${esc(a.draft)}</textarea><div class="row"><button class="btn primary">Send</button>${btn("close-action", "Cancel")}</div></form>`;
  if (ui.replying === key && a.type === "pay")
    form = `<div class="pay"><dl><dt>Payee</dt><dd>${esc(a.payee)}</dd><dt>IBAN (example)</dt><dd>${esc(a.iban)}</dd><dt>Amount</dt><dd>${euro(a.amount)}</dd><dt>Reference</dt><dd>${esc(a.ref)}</dd></dl><div class="row">${btn("do", "Confirm transfer", `data-id="${t.id}" data-i="${i}"`, "primary")}${btn("close-action", "Cancel")}</div></div>`;
  const click = a.type === "reply" || a.type === "pay" ? btn("open-action", `✨ ${esc(a.label)}`, `data-key="${key}"`, "ai") : btn("do", `✨ ${esc(a.label)}`, `data-id="${t.id}" data-i="${i}"`, "ai");
  return `<div class="action">${form ? "" : click}${form}</div>`;
}

function todoHtml(t) {
  const isOpen = (part) => ui.open.has(`${t.id}:${part}`);
  const toggle = (part, label, n) => `<button type="button" class="chip" data-act="toggle" data-key="${t.id}:${part}" aria-expanded="${isOpen(part)}">${label}${n ? ` (${n})` : ""}</button>`;
  const done = t.status === "done";
  const nContext = t.context.length + t.notes.length;
  return `<li class="todo ${done ? "is-done" : ""}" id="${t.id}">
    <button type="button" class="tick" data-act="${done ? "reopen" : "done"}" data-id="${t.id}" aria-label="${done ? "Open again" : "Done"}: ${esc(t.text)}">${done ? "✓" : ""}</button>
    <div class="todo-main">
      <div class="todo-title">${t.flagged ? "🚩 " : ""}${esc(t.text)}</div>
      <div class="meta">${t.id} · from ${esc(t.from)}${t.ticket ? ` · ${esc(t.ticket)}` : ""}${t.due && !done ? ` · <span class="due ${t.due < Z.isoDay(new Date()) ? "late" : ""}">due ${dayLabel(t.due)}</span>` : ""}</div>
      ${t.why ? `<div class="meta">Why: ${esc(t.why)}</div>` : ""}
      <div class="chips">${toggle("context", "Context", nContext)}${t.actions.length && !done ? toggle("actions", "Actions ✨", t.actions.length) : ""}${t.plan.length ? toggle("plan", "Plan", t.plan.length) : ""}</div>
      ${isOpen("context") ? contextHtml(t) : ""}
      ${isOpen("actions") && !done ? t.actions.map((a, i) => actionHtml(t, a, i)).join("") : ""}
      ${isOpen("plan") ? `<ol class="plan">${t.plan.map((p) => `<li>${esc(p)}</li>`).join("")}</ol>` : ""}
    </div>
    ${done ? "" : `<div class="tools">${btn("flag", "🚩", `data-id="${t.id}" title="Important" aria-label="Important"`, "icon")}${btn("snooze", "🕒", `data-id="${t.id}" title="Tomorrow" aria-label="Set aside until tomorrow"`, "icon")}${btn("dismiss", "✕", `data-id="${t.id}" title="Dismiss" aria-label="Dismiss"`, "icon")}</div>`}
  </li>`;
}

function todosView() {
  const today = Z.isoDay(new Date());
  const week = Z.addDays(new Date(), 7);
  const open = Z.openTodos(s);
  const groups = [
    ["Important", (t) => t.flagged],
    ["Overdue", (t) => t.due && t.due < today],
    ["Today", (t) => t.due === today],
    ["This week", (t) => t.due && t.due > today && t.due <= week],
    ["Later", (t) => t.due && t.due > week],
    ["No due date", (t) => !t.due],
  ];
  const seen = new Set();
  let body = "";
  if (ui.tab === "open") {
    body = `<form data-form="add" class="addbar"><input name="text" placeholder="Add a todo — try “pay Jonas 20 € on Friday”" aria-label="Add a todo"><button class="btn primary">Add</button></form>`;
    for (const [label, test] of groups) {
      const list = open.filter((t) => !seen.has(t.id) && test(t));
      list.forEach((t) => seen.add(t.id));
      if (list.length) body += `<h3 class="group">${label} <span>${list.length}</span></h3><ul class="todos">${list.map(todoHtml).join("")}</ul>`;
    }
    if (!open.length) body += empty("All done. Press Sync to see what comes in next.");
  } else if (ui.tab === "done") body = `<ul class="todos">${s.todos.filter((t) => t.status === "done").sort((a, b) => b.doneAt.localeCompare(a.doneAt)).map(todoHtml).join("")}</ul>`;
  else body = `<ul class="activity">${s.activity.map((a) => `<li class="${a.kind}"><time>${when(a.at)}</time><span>${esc(a.text)}</span></li>`).join("")}</ul>`;
  const tabs = [["open", "Your todos", open.length], ["done", "Done", s.todos.length - open.length], ["activity", "Activity", ""]];
  return `${head("Todos", "Derived from what comes in. Each with its reason, its context and a ready action.")}
    <div class="tabs" role="tablist">${tabs.map(([id, label, n]) => `<button type="button" role="tab" aria-selected="${ui.tab === id}" data-act="tab" data-v="${id}">${label} <span>${n}</span></button>`).join("")}</div>${body}`;
}

// ---- the other screens

function billsWidget() {
  return card("💶 Bills due", `<ul class="plain">${s.debts.filter((d) => d.open).map((d) => `<li><span>${esc(d.name)}</span><b>${euro(d.open)}</b><span class="muted">${dayLabel(d.due)}</span></li>`).join("") || "<li>Nothing open.</li>"}</ul>${btn("widget", "Undo this widget", 'data-v="none"')}`, "built");
}

function todayView() {
  const open = Z.openTodos(s);
  const events = s.events.filter((e) => e.day === Z.isoDay(new Date())).sort((a, b) => a.time.localeCompare(b.time));
  const waiting = Z.people(s).filter((p) => p.owe.length);
  const offer =
    s.widget === "none" && Z.on(s, "money")
      ? card("✨ Zeff suggests", `<p>You have bills coming up. Shall I build a “Bills due” widget for this page? It is made from the same blocks you can use yourself, and one click undoes it.</p><div class="row">${btn("widget", "Build it", 'data-v="on"', "primary")}${btn("widget", "No thanks", 'data-v="declined"')}</div>`, "offer")
      : "";
  return `${head("Today", new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" }))}
    ${card("Briefing", `<p class="lede">${esc(Z.briefing(s))}</p>`)}
    ${offer}
    <div class="grid">
      ${card("Start here", `<ul class="plain">${open.slice(0, 4).map((t) => `<li><a href="#todos/${t.id}">${esc(t.text)}</a><span class="muted">${dayLabel(t.due)}</span></li>`).join("") || "<li>Nothing.</li>"}</ul>`)}
      ${Z.on(s, "calendar") ? card("📅 Appointments", `<ul class="plain">${events.map((e) => `<li><b>${e.time}</b><span>${esc(e.title)}</span></li>`).join("") || "<li>None today.</li>"}</ul>`) : ""}
      ${card("Waiting for you", `<ul class="plain">${waiting.map((p) => `<li><b>${esc(p.name)}</b><span class="muted">${p.owe.length} open</span></li>`).join("") || "<li>Nobody.</li>"}</ul>`)}
      ${s.widget === "on" && Z.on(s, "money") ? billsWidget() : ""}
    </div>`;
}

function inboxView(id) {
  const all = Z.messages(s);
  const channels = ["All", ...new Set(all.map((m) => m.channel))];
  const list = all.filter((m) => ui.channel === "All" || m.channel === ui.channel);
  const picked = id ? Z.msgById(s, id) : list[0];
  if (picked) picked.unread = false;
  const todo = picked && s.todos.find((t) => t.context.includes(picked.id));
  return `${head("Inbox", "Mail and chats in one list. Reading here marks nothing as read anywhere else.")}
    <div class="seg">${channels.map((c) => `<button type="button" data-act="channel" data-v="${c}" aria-pressed="${ui.channel === c}">${c}</button>`).join("")}</div>
    <div class="split">
      <ul class="msgs">${list.map((m) => `<li><a href="#inbox/${m.id}" class="${m === picked ? "on" : ""} ${m.unread ? "unread" : ""}"><b>${esc(m.mine ? `You → ${m.to}` : m.from)}</b><span class="muted">${esc(m.channel)} · ${when(m.at)}</span><span class="ctx-body">${esc(m.body)}</span></a></li>`).join("")}</ul>
      ${picked ? card(esc(picked.subject), `<p class="muted">${esc(picked.mine ? "You" : picked.from)} · ${esc(picked.channel)} · ${when(picked.at)}</p><p class="body">${esc(picked.body)}</p><div class="row">${todo ? `<a class="btn" href="#todos/${todo.id}">Its todo: ${esc(todo.text)}</a>` : picked.mine ? "" : btn("msg-todo", "✨ Make a todo of this", `data-id="${picked.id}"`, "ai")}</div>`) : empty("Nothing here.")}
    </div>`;
}

function calendarView() {
  const days = Array.from({ length: 7 }, (_, i) => Z.addDays(new Date(), i));
  return `${head("Calendar", "The next seven days. Actions and messages add and move appointments here.")}
    <div class="week">${days.map((d) => `<div class="day"><h3>${dayLabel(d)}</h3>${s.events.filter((e) => e.day === d).sort((a, b) => a.time.localeCompare(b.time)).map((e) => `<div class="event"><b>${e.time}</b> ${esc(e.title)}</div>`).join("") || `<span class="muted">free</span>`}</div>`).join("")}</div>`;
}

const COLUMNS = ["To do", "In progress", "Review", "Done"];
function ticketsView() {
  return `${head("Tickets", "Drag a card, or use its menu. Moving one to Done settles its todos — that's an automation.")}
    <div class="board">${COLUMNS.map((col) => `<div class="column" data-col="${col}"><h3>${col} <span>${s.tickets.filter((t) => t.status === col).length}</span></h3>${s.tickets.filter((t) => t.status === col).map((t) => `<article class="ticket" draggable="true" data-key="${t.key}"><b>${t.key}</b><span>${esc(t.title)}</span><span class="muted">${t.type} · ${t.who}</span><select data-change="move" data-key="${t.key}" aria-label="Move ${t.key}">${COLUMNS.map((c) => `<option ${c === col ? "selected" : ""}>${c}</option>`).join("")}</select></article>`).join("")}</div>`).join("")}</div>`;
}

function codeView() {
  const run = s.runs.find((r) => r.id === ui.run) ?? s.runs[0];
  if (!run) return `${head("Code", "Agents work on a todo and ask you when they need a decision.")}${card("No session yet", `<p>Open a todo about a ticket and press <b>Hand to an agent</b>.</p><a class="btn primary" href="#todos">Go to the todos</a>`)}`;
  const status = { running: "working …", asking: "waiting for you", done: "finished", delivered: "merge request open" }[run.status];
  return `${head("Code", "A simulated session: no code is run.")}
    <div class="split">
      <ul class="msgs">${s.runs.map((r) => `<li><button type="button" class="session ${r === run ? "on" : ""}" data-act="run" data-id="${r.id}"><b>${esc(r.task)}</b><span class="muted">${r.status}</span></button></li>`).join("")}</ul>
      ${card(esc(run.task), `<p class="muted">${status}</p><pre class="log" aria-live="polite">${run.log.map(esc).join("\n")}</pre>
        ${run.status === "asking" ? `<div class="ask"><p><b>${esc(run.question.ask)}</b></p><div class="row">${run.question.options.map((o) => btn("answer", esc(o), `data-id="${run.id}" data-v="${esc(o)}"`, "primary")).join("")}</div></div>` : ""}
        ${run.status === "done" ? `<p>${esc(run.summary)}</p>${btn("deliver", "Create merge request", `data-id="${run.id}"`, "primary")}` : ""}`)}
    </div>`;
}

function documentsView() {
  return `${head("Documents", "Drop a file in. Try one with “invoice” in its name. Your file is not read or uploaded, only its name is used.")}
    <label class="drop" data-drop><input type="file" data-change="file" hidden>Drop a file here, or click to choose one</label>
    <div class="row">${btn("sample-doc", "Add a sample invoice", "", "primary")}</div>
    <ul class="docs">${s.docs.map((d) => `<li><span class="icon-big">📄</span><b>${esc(d.name)}</b><span class="muted">${esc(d.summary)}</span></li>`).join("")}</ul>`;
}

function moneyView() {
  const waiting = (d) => s.outbox.some((o) => o.kind === "pay" && o.payee === d.party);
  return `${head("Money", "Bills and instalments. Zeff never sends money: you confirm each transfer.")}
    ${card("Open", `<table><thead><tr><th>What</th><th>Open</th><th>Due</th><th></th></tr></thead><tbody>${s.debts.map((d) => `<tr><td>${esc(d.name)}<br><span class="muted">${esc(d.party)}</span></td><td>${euro(d.open)}</td><td>${d.open ? dayLabel(d.due) : "paid"}</td><td>${!d.open ? "✓" : waiting(d) ? `<span class="muted">sent — press Sync</span>` : btn("pay-debt", `Pay ${euro(Math.min(d.rate ?? d.open, d.open))}`, `data-id="${d.id}"`)}</td></tr>`).join("")}</tbody></table>`)}
    ${card("Bank statement", `<ul class="plain">${s.bank.map((b) => `<li><span class="muted">${dayLabel(b.date)}</span><span>${esc(b.text)}</span><b class="${b.amount > 0 ? "plus" : ""}">${euro(b.amount)}</b></li>`).join("")}</ul>`)}`;
}

function timeView() {
  const total = s.booked.reduce((n, r) => n + r.hours, 0);
  return `${head("Time tracking", "The day drafted from your meetings, tickets and agent runs. Tick and book.")}
    ${card("Suggested for today", s.suggestions.length ? `<form data-form="book">${s.suggestions.map((r) => `<label class="check"><input type="checkbox" name="id" value="${r.id}" checked> <b>${r.hours} h</b> ${esc(r.text)} <span class="muted">${esc(r.on)}</span></label>`).join("")}<button class="btn primary">Book the ticked rows</button></form>` : empty("Nothing left to book."))}
    ${card(`Booked today: ${total} h of 8 h`, `<div class="meter"><span style="width:${Math.min(100, (total / 8) * 100)}%"></span></div><ul class="plain">${s.booked.map((r) => `<li><b>${r.hours} h</b><span>${esc(r.text)}</span></li>`).join("")}</ul>`)}`;
}

function peopleView() {
  return `${head("People", "Built from your messages: who you talk to and what you owe them.")}
    <div class="grid">${Z.people(s).map((p) => card(esc(p.name), `<p class="muted">${p.count} message(s) · last ${when(p.last.at)} via ${esc(p.last.channel)}</p><p class="ctx-body">${esc(p.last.body)}</p>${p.owe.length ? `<p><b>You owe:</b></p><ul>${p.owe.map((t) => `<li><a href="#todos/${t.id}">${esc(t.text)}</a></li>`).join("")}</ul>` : `<p class="muted">Nothing open.</p>`}`)).join("")}</div>`;
}

function journalView() {
  const today = s.journal.find((r) => r.day === Z.isoDay(new Date()));
  return `${head("Journal", "A line a day. What goes with what is computed from your entries, not guessed.")}
    ${card("Today", `<form data-form="journal"><textarea name="text" rows="3" placeholder="How was your day? (mention sport, yoga or a run)">${esc(today?.text ?? "")}</textarea><label>Energy <input type="range" name="energy" min="1" max="10" value="${today?.energy ?? 7}"></label><button class="btn primary">Save</button></form>`)}
    ${card("What goes with your energy", `<ul class="plain">${Z.correlations(s).map((c) => `<li><span>Days ${c.label}</span><b>${c.with}</b><span class="muted">vs ${c.without} otherwise (${c.days} vs ${c.other} days)</span></li>`).join("")}</ul><p class="muted">Correlations, not causes.</p>`)}
    ${card("Energy, last days", `<div class="bars">${s.journal.slice(-28).map((r) => `<span style="height:${r.energy * 10}%" title="${r.day}: ${r.energy}"></span>`).join("")}</div>`)}`;
}

function newsView() {
  const list = s.news.filter((n) => !n.hidden).sort((a, b) => b.score - a.score);
  return `${head("News", "Scored for you. Vote, and the order changes.")}
    ${list.map((n) => card(esc(n.title), `<p class="muted">${esc(n.source)} · why: ${esc(n.why)} · score ${n.score}</p><p>${esc(n.summary)}</p><div class="row">${btn("vote", "👍 More", `data-id="${n.id}" data-v="up" aria-pressed="${n.vote === 1}"`)}${btn("vote", "👎 Less", `data-id="${n.id}" data-v="down" aria-pressed="${n.vote === -1}"`)}${btn("vote", "Hide", `data-id="${n.id}" data-v="hide"`)}</div>`)).join("") || empty("Nothing left.")}`;
}

const RULES = [
  ["derive", "Make todos from incoming messages", "On sync"],
  ["settle", "Settle a todo when its payment arrives", "On a bank booking"],
  ["review", "Move the ticket to Review when a merge request opens", "On delivery"],
  ["ticket", "Settle a ticket's todos when it is done", "On a ticket change"],
];
function automationsView() {
  return `${head("Automations", "Switch a rule off and see the difference. In Zeff you build your own, or ask the AI to.")}
    ${card("", RULES.map(([id, label, trigger]) => `<label class="check"><input type="checkbox" data-change="rule" data-id="${id}" ${s.rules[id] ? "checked" : ""}> <b>${label}</b> <span class="muted">${trigger}</span></label>`).join(""))}`;
}

function pluginsView() {
  return `${head("Plugins", "Everything is a plugin. Switch one off and its screen and messages go.")}
    <div class="grid">${Z.PLUGINS.map((p) => card(`${p.icon} ${p.name}`, `<p class="muted">${p.what}</p><label class="check"><input type="checkbox" data-change="plugin" data-id="${p.id}" ${Z.on(s, p.id) ? "checked" : ""}> On</label>`)).join("")}</div>`;
}

const PAGES = [
  ["today", "Today", "☀️", todayView],
  ["todos", "Todos", "✅", todosView],
  ["inbox", "Inbox", "📥", inboxView],
  ["calendar", "Calendar", "📅", calendarView, "calendar"],
  ["tickets", "Tickets", "🎫", ticketsView, "jira"],
  ["code", "Code", "🛠️", codeView, "code"],
  ["documents", "Documents", "📄", documentsView, "documents"],
  ["money", "Money", "💶", moneyView, "money"],
  ["time", "Time", "⏱️", timeView, "time"],
  ["people", "People", "🧑", peopleView, "people"],
  ["journal", "Journal", "📓", journalView, "journal"],
  ["news", "News", "📰", newsView, "news"],
  ["automations", "Automations", "⚙️", automationsView],
  ["plugins", "Plugins", "🧩", pluginsView],
];

// ---- drawing

const route = () => {
  const [page, id] = location.hash.slice(1).split("/");
  return { page: page || "today", id };
};

function render() {
  const { page, id } = route();
  const shown = PAGES.filter((p) => !p[4] || Z.on(s, p[4]));
  const current = shown.find((p) => p[0] === page) ?? shown[0];
  $("nav").innerHTML = shown.map(([key, label, icon]) => `<a href="#${key}" ${key === current[0] ? 'aria-current="page"' : ""}><span aria-hidden="true">${icon}</span> ${label}${key === "todos" ? ` <span class="badge">${Z.openTodos(s).length}</span>` : ""}</a>`).join("");
  $("main").innerHTML = current[3](id);
  $("chat").hidden = !ui.chat;
  $("chat-log").innerHTML = s.chat.map((c) => `<p class="${c.who}">${esc(c.text)}</p>`).join("") || `<p class="zeff">Ask me something, or pick one below. I'm simulated: I only know a few sentences.</p>`;
  $("chat-log").scrollTop = $("chat-log").scrollHeight;
  $("sync").disabled = ui.syncing;
  $("sync").textContent = ui.syncing ? "Syncing …" : "⟳ Sync";
  save();
}

let toastTimer;
function toast(text) {
  const el = $("toast");
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 6000);
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function doSync() {
  if (ui.syncing) return;
  ui.syncing = true;
  render();
  for (const step of ["Reading mail and chats …", "The (simulated) AI is reading what is new …", "Updating your todos …"]) {
    toast(step);
    await wait(600);
  }
  const news = Z.sync(s);
  ui.syncing = false;
  render();
  toast(news.map((a) => a.text).reverse().join("\n"));
}

/** Agent runs go on by themselves, one line at a time, until they ask or finish. */
setInterval(() => {
  const running = s.runs.filter((r) => r.status === "running");
  if (!running.length) return;
  for (const r of running) Z.stepRun(s, r.id);
  if (route().page === "code") render();
  else save();
}, 900);

const ACTIONS = {
  tab: (d) => (ui.tab = d.v),
  done: (d) => Z.completeTodo(s, d.id),
  reopen: (d) => Z.reopenTodo(s, d.id),
  flag: (d) => {
    const t = Z.todoById(s, d.id);
    t.flagged = !t.flagged;
  },
  snooze: (d) => Z.snoozeTodo(s, d.id),
  dismiss: (d) => Z.dismissTodo(s, d.id),
  toggle: (d) => (ui.open.has(d.key) ? ui.open.delete(d.key) : ui.open.add(d.key)),
  "context-view": (d) => (ui.contextView = d.v),
  "open-action": (d) => (ui.replying = d.key),
  "close-action": () => (ui.replying = null),
  do: (d) => runAndTell(d.id, Number(d.i)),
  channel: (d) => {
    ui.channel = d.v;
    location.hash = "#inbox";
  },
  "msg-todo": (d) => {
    const m = Z.msgById(s, d.id);
    const t = Z.addTodo(s, `Answer ${m.from.split(" ")[0]} about “${m.subject}”`);
    if (t && !t.context.includes(m.id)) t.context.push(m.id);
    toast("Todo made, with the message as its context.");
  },
  run: (d) => (ui.run = d.id),
  answer: (d) => Z.stepRun(s, d.id, d.v),
  deliver: (d) => Z.deliverRun(s, d.id),
  "sample-doc": () => addDoc(`Invoice internet provider ${s.docs.length}.pdf`),
  "pay-debt": (d) => Z.payDebt(s, d.id) && toast("Transfer confirmed. Press Sync for the bank booking."),
  vote: (d) => Z.vote(s, d.id, d.v),
  widget: (d) => Z.setWidget(s, d.v),
};

function runAndTell(id, i, input) {
  const result = Z.runAction(s, id, i, input);
  if (!result) return;
  ui.replying = null;
  if (result.run) ui.run = result.run;
  toast(result.text);
}

function addDoc(name) {
  Z.addDocument(s, name);
  toast(`Read “${name}”.`);
}

document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-act]");
  if (!el) return;
  ACTIONS[el.dataset.act]?.(el.dataset);
  render();
});

document.addEventListener("submit", (e) => {
  e.preventDefault();
  const form = e.target;
  const data = new FormData(form);
  if (form.dataset.form === "add") Z.addTodo(s, data.get("text"));
  if (form.dataset.form === "reply") runAndTell(form.dataset.id, Number(form.dataset.i), { text: data.get("text") });
  if (form.dataset.form === "book") toast(`Booked ${Z.bookDay(s, data.getAll("id"))} hours.`);
  if (form.dataset.form === "journal") Z.writeJournal(s, data.get("text"), Number(data.get("energy")));
  if (form.dataset.form === "ask") {
    Z.ask(s, data.get("text"));
    form.reset();
  }
  render();
});

document.addEventListener("change", (e) => {
  const el = e.target.closest("[data-change]");
  if (!el) return;
  if (el.dataset.change === "move") Z.moveTicket(s, el.dataset.key, el.value);
  if (el.dataset.change === "rule") s.rules[el.dataset.id] = el.checked;
  if (el.dataset.change === "plugin") s.plugins[el.dataset.id] = el.checked;
  if (el.dataset.change === "file" && el.files[0]) addDoc(el.files[0].name);
  render();
});

let dragged = null;
document.addEventListener("dragstart", (e) => (dragged = e.target.closest?.("[data-key]")?.dataset.key ?? null));
document.addEventListener("dragover", (e) => {
  if (e.target.closest?.("[data-col], [data-drop]")) e.preventDefault();
});
document.addEventListener("drop", (e) => {
  const col = e.target.closest?.("[data-col]");
  const drop = e.target.closest?.("[data-drop]");
  if (!col && !drop) return;
  e.preventDefault();
  if (col && dragged) Z.moveTicket(s, dragged, col.dataset.col);
  if (drop && e.dataTransfer.files[0]) addDoc(e.dataTransfer.files[0].name);
  dragged = null;
  render();
});

$("sync").addEventListener("click", doSync);
$("ask-open").addEventListener("click", () => {
  ui.chat = !ui.chat;
  render();
  if (ui.chat) $("chat-input").focus();
});
$("chat-examples").innerHTML = Z.ASK_EXAMPLES.map((q) => `<button type="button" class="chip" data-act="example" data-v="${esc(q)}">${esc(q)}</button>`).join("");
ACTIONS.example = (d) => Z.ask(s, d.v);

$("search").addEventListener("input", (e) => {
  const hits = Z.search(s, e.target.value);
  const box = $("results");
  box.hidden = e.target.value.trim().length < 2;
  box.innerHTML = hits.slice(0, 8).map((h) => `<a href="${h.href}"><span class="muted">${esc(h.kind)}</span> ${esc(h.text)}</a>`).join("") || `<span class="muted">Nothing found.</span>`;
});
$("results").addEventListener("click", () => {
  $("results").hidden = true;
  $("search").value = "";
});

$("reset").addEventListener("click", () => {
  if (!confirm("Reset the demo? Everything you changed here is thrown away.")) return;
  s = Z.seed();
  Object.assign(ui, { tab: "open", open: new Set(), replying: null, channel: "All", chat: false, run: null });
  location.hash = "#today";
  render();
  toast("The demo is as new.");
});

window.addEventListener("hashchange", () => {
  const { page, id } = route();
  if (page === "todos" && id) {
    ui.tab = Z.todoById(s, id)?.status === "done" ? "done" : "open";
    ui.open.add(`${id}:context`);
  }
  render();
  if (page === "todos" && id) $(id)?.scrollIntoView({ block: "center" });
  else window.scrollTo(0, 0);
});

render();
