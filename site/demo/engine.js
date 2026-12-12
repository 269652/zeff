/**
 * The demo's data and everything that "happens" to it. No server and no AI: each automation and each AI answer is a fixed
 * operation on this state. Pure (no DOM, no storage), so tests/site-demo.test.ts can run it.
 */
export const VERSION = 1;

export const PLUGINS = [
  { id: "gmail", name: "Gmail", icon: "✉️", what: "Reads your mail and drafts replies.", channel: "Gmail" },
  { id: "whatsapp", name: "WhatsApp", icon: "💬", what: "Reads chats and voice messages without opening them.", channel: "WhatsApp" },
  { id: "teams", name: "Teams", icon: "👥", what: "Mentions and private messages.", channel: "Teams" },
  { id: "calendar", name: "Calendar", icon: "📅", what: "Your appointments and free slots.", page: "calendar" },
  { id: "jira", name: "Jira", icon: "🎫", what: "Your tickets as a board.", page: "tickets" },
  { id: "code", name: "Code", icon: "🛠️", what: "Agents that work on a todo and ask when they need you.", page: "code" },
  { id: "documents", name: "Documents", icon: "📄", what: "Letters and files, read and turned into todos.", page: "documents" },
  { id: "money", name: "Finances", icon: "💶", what: "Bills, instalments and payments.", page: "money" },
  { id: "time", name: "Time tracking", icon: "⏱️", what: "Books your day from what you did.", page: "time" },
  { id: "people", name: "People", icon: "🧑", what: "A profile for everyone, and who waits for whom.", page: "people" },
  { id: "journal", name: "Journal", icon: "📓", what: "A line a day, and what goes with what.", page: "journal" },
  { id: "news", name: "News", icon: "📰", what: "Articles scored for you.", page: "news" },
];

const pad = (n) => String(n).padStart(2, "0");
export const isoDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const addDays = (now, n) => {
  const d = new Date(now);
  d.setDate(d.getDate() + n);
  return isoDay(d);
};
const ago = (now, minutes) => new Date(now.getTime() - minutes * 60_000).toISOString();
const nextWeekday = (now, wd) => ((wd - now.getDay() + 7) % 7) || 7;

const nextId = (s, prefix) => `${prefix}${++s.seq}`;
const log = (s, now, text, kind = "info") => s.activity.unshift({ at: now.toISOString(), text, kind });
export const on = (s, plugin) => s.plugins[plugin] !== false;
const pluginOfChannel = (channel) => PLUGINS.find((p) => p.channel === channel)?.id;
export const messages = (s) => s.msgs.filter((m) => on(s, pluginOfChannel(m.channel))).sort((a, b) => b.at.localeCompare(a.at));
export const todoById = (s, id) => s.todos.find((t) => t.id === id);
export const msgById = (s, id) => s.msgs.find((m) => m.id === id);

function addMsg(s, now, m) {
  const msg = { id: nextId(s, "m"), at: ago(now, m.mins ?? 0), unread: true, mine: false, ...m };
  delete msg.mins;
  s.msgs.push(msg);
  return msg;
}

function addTodoRow(s, now, t) {
  const todo = { id: `T-${++s.todoSeq}`, status: "open", due: null, flagged: false, context: [], actions: [], plan: [], why: "", notes: [], created: now.toISOString(), ...t };
  s.todos.push(todo);
  return todo;
}

export function seed(now = new Date()) {
  const s = {
    v: VERSION, seq: 0, todoSeq: 0, wave: 0, plugins: {}, msgs: [], todos: [], events: [], tickets: [], docs: [], debts: [], bank: [], booked: [], suggestions: [], news: [], journal: [], runs: [], activity: [], chat: [], outbox: [],
    rules: { derive: true, settle: true, ticket: true, review: true },
    widget: "none",
  };
  const m = (v) => addMsg(s, now, v);
  const slides = m({ channel: "Gmail", from: "Lena Hoffmann", subject: "Slides for Thursday?", body: "Hi! Could you send me your three slides for Thursday's presentation by tomorrow evening? Then I'll put everything together. Thanks! Lena", mins: 1500, unread: false });
  const meter = m({ channel: "Gmail", from: "Thomas Berger", subject: "Meter reading by Friday", body: "Hello, I need the water meter reading for the utilities statement by Friday. Could you send it to me? Kind regards, Thomas Berger", mins: 1400 });
  const salad = m({ channel: "WhatsApp", from: "Jonas", subject: "Jonas", body: "Coming to the barbecue on Saturday? 6 pm at ours. Could you bring a salad? 😄", mins: 200 });
  const gran = m({ channel: "WhatsApp", from: "Mum", subject: "Mum", body: "Don't forget Grandma's birthday on Sunday! She'd love a call ❤️", mins: 900, unread: false });
  const invoice = m({ channel: "Gmail", from: "Hausrat Direkt", subject: "Invoice no. 2026-4471: €84.20", body: "Your annual home contents insurance premium of €84.20 is due. IBAN DE02 1203 0000 0000 2020 51, reference 2026-4471.", mins: 2000, unread: false });
  const review = m({ channel: "Teams", from: "Tom Krüger", subject: "Webshop › Development", body: "@Alex SHOP-561 is waiting for your review comments to be answered. Can you look today?", mins: 90 });
  const thanks = m({ channel: "Gmail", from: "Paula Neumann", subject: "Thanks for the book!", body: "Already halfway through. I'll bring it back next week.", mins: 3000, unread: false });

  const t = (v) => addTodoRow(s, now, v);
  t({
    text: "Send Lena the three slides for Thursday", from: "Gmail", who: "Lena Hoffmann", due: addDays(now, 1), context: [slides.id],
    why: "Lena asks for them by tomorrow evening.", notes: ["Slides 1 and 2 are done. The third needs last month's numbers."],
    actions: [{ type: "reply", label: "Reply to Lena", channel: "Gmail", to: "Lena Hoffmann", subject: "Re: Slides for Thursday?", draft: "Hi Lena,\n\nhere are my three slides for Thursday. Tell me if anything is missing.\n\nBest\nAlex" }],
    plan: ["Finish slide 3 with last month's numbers", "Export as PDF", "Send to Lena"],
  });
  t({
    text: "Send Thomas Berger the water meter reading", from: "Gmail", who: "Thomas Berger", due: addDays(now, nextWeekday(now, 5)), context: [meter.id],
    why: "Needed for the utilities statement.",
    actions: [{ type: "reply", label: "Reply with the reading", channel: "Gmail", to: "Thomas Berger", subject: "Re: Meter reading by Friday", draft: "Hello Mr Berger,\n\nthe water meter reads 482.7 m³.\n\nKind regards\nAlex" }],
  });
  t({
    text: "Tell Jonas you're coming and bring a salad", from: "WhatsApp", who: "Jonas", context: [salad.id], why: "Jonas asks whether you come.",
    actions: [{ type: "reply", label: "WhatsApp Jonas", channel: "WhatsApp", to: "Jonas", subject: "Jonas", draft: "I'm in! I'll bring a potato salad 🥔" }],
  });
  t({ text: "Call Grandma Ilse on Sunday for her birthday", from: "WhatsApp", who: "Mum", due: addDays(now, nextWeekday(now, 0)), context: [gran.id], actions: [{ type: "event", label: "Put it in the calendar", title: "Call Grandma Ilse", day: addDays(now, nextWeekday(now, 0)), time: "11:00" }] });
  t({
    text: "Pay the home contents insurance: €84.20", from: "Gmail", who: "Hausrat Direkt", due: addDays(now, 5), context: [invoice.id], why: "The invoice names the amount, IBAN and reference.", debt: "d1",
    actions: [{ type: "pay", label: "Pay €84.20", payee: "Hausrat Direkt", iban: "DE02 1203 0000 0000 2020 51", amount: 84.2, ref: "2026-4471" }],
  });
  t({
    text: "Answer the review comments on SHOP-561", from: "Teams", who: "Tom Krüger", due: addDays(now, 0), context: [review.id], ticket: "SHOP-561", why: "Tom is waiting for you.",
    actions: [{ type: "agent", label: "Hand to an agent", task: "Answer the review comments on SHOP-561" }],
  });
  t({ text: "Renew the library card", from: "You", status: "done", doneAt: ago(now, 600) });
  void thanks;

  const ev = (day, time, title, minutes = 60) => s.events.push({ id: nextId(s, "e"), day: addDays(now, day), time, title, minutes });
  ev(0, "09:30", "Daily", 30);
  ev(0, "14:00", "Design review: product page");
  ev(1, "09:30", "Daily", 30);
  ev(2, "10:00", "Presentation with Lena", 90);
  ev(2, "18:00", "Yoga");
  ev(4, "08:30", "Dentist", 45);
  ev(nextWeekday(now, 6), "18:00", "Barbecue at Jonas'", 180);

  const ticket = (key, title, status, who, type = "Story") => s.tickets.push({ key, title, status, who, type });
  ticket("SHOP-572", "Guest checkout fails with an empty company field", "To do", "Alex", "Bug");
  ticket("SHOP-570", "Wishlist: share by link", "To do", "Tom");
  ticket("SHOP-561", "Show delivery time in the cart", "In progress", "Alex");
  ticket("SHOP-551", "Remember the filters", "Review", "Tom");
  ticket("SHOP-540", "Cart hint for free shipping", "Done", "Alex");

  s.docs.push(
    { id: nextId(s, "f"), name: "Utilities statement 2025.pdf", summary: "Back payment of €64.10, due within 30 days.", at: ago(now, 5000) },
    { id: nextId(s, "f"), name: "Tenancy agreement.pdf", summary: "Notice period: three months.", at: ago(now, 90000) },
  );
  s.debts.push(
    { id: "d1", name: "Home contents insurance", party: "Hausrat Direkt", open: 84.2, due: addDays(now, 5), rate: null },
    { id: "d2", name: "Dental treatment, instalments", party: "Praxis Dr. Weber", open: 480, due: addDays(now, 12), rate: 60 },
  );
  s.bank.push({ date: addDays(now, -6), text: "Salary", amount: 2850 }, { date: addDays(now, -5), text: "Rent", amount: -890 }, { date: addDays(now, -2), text: "Supermarket", amount: -64.35 });

  s.suggestions.push(
    { id: "s1", text: "Delivery time in the cart", on: "SHOP-561", hours: 2.5 },
    { id: "s2", text: "Daily and design review", on: "Meetings", hours: 1.5 },
    { id: "s3", text: "Review of the filter merge request", on: "SHOP-551", hours: 0.75 },
  );
  const article = (source, title, summary, why, score) => s.news.push({ id: nextId(s, "n"), source, title, summary, why, score, vote: 0, hidden: false });
  article("Byte Weekly", "Browsers agree on a common accordion element", "Native accordions arrive in all major browsers.", "close to your ticket work", 9);
  article("City Courier", "Tram line 4 gets a new stop at the market", "The stop opens in spring.", "your city", 7);
  article("Daily Ledger", "Home insurance premiums rise next year", "Contents policies get more expensive.", "you have an insurance bill open", 6);
  article("City Courier", "Open-air cinema announces its winter programme", "Films on Friday evenings.", "you and Paula like cinema", 4);

  for (let i = 27; i >= 0; i--) {
    const meetings = i % 7 === 1 || i % 7 === 4 ? 4 : i % 3;
    const sport = i % 3 === 0;
    const energy = Math.max(1, Math.min(10, 7 + (sport ? 2 : 0) - Math.round(meetings * 0.8)));
    s.journal.push({ day: addDays(now, -i - 1), energy, meetings, sport, text: "" });
  }
  log(s, now, "Briefing done: 6 todos from 7 messages.", "ai");
  return s;
}

// ---- todos

export function completeTodo(s, id, now = new Date(), how = "You ticked it off.") {
  const t = todoById(s, id);
  if (!t || t.status === "done") return false;
  t.status = "done";
  t.doneAt = now.toISOString();
  log(s, now, `Done: ${t.text} — ${how}`, "done");
  return true;
}

export function reopenTodo(s, id) {
  const t = todoById(s, id);
  if (!t) return;
  t.status = "open";
  delete t.doneAt;
}

export function snoozeTodo(s, id, now = new Date(), days = 1) {
  const t = todoById(s, id);
  if (!t) return;
  t.due = addDays(now, days);
  log(s, now, `Set aside until ${t.due}: ${t.text}`);
}

export function dismissTodo(s, id, now = new Date()) {
  const t = todoById(s, id);
  if (!t) return;
  s.todos = s.todos.filter((x) => x.id !== id);
  log(s, now, `Dismissed: ${t.text}`);
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** What a typed sentence says about the todo: a due day, a person, an amount — plain rules standing in for the AI. */
export function readSentence(text, now = new Date()) {
  let rest = text.trim();
  let due = null;
  const take = (re, offset) => {
    if (due === null && re.test(rest)) {
      due = addDays(now, offset);
      rest = rest.replace(re, "").trim();
    }
  };
  take(/\b(by |on |until )?today\b/i, 0);
  take(/\b(by |on |until )?tomorrow\b/i, 1);
  take(/\b(by |until |in )?next week\b/i, 7);
  WEEKDAYS.forEach((name, wd) => take(new RegExp(`\\b(by |on |until )?${name}\\b`, "i"), nextWeekday(now, wd)));
  const amount = rest.match(/€\s?(\d+(?:[.,]\d{1,2})?)|(\d+(?:[.,]\d{1,2})?)\s?(?:€|euros?\b)/i);
  const who = rest.match(/\b(Lena|Jonas|Thomas|Tom|Paula|Mum)\b/)?.[1] ?? null;
  return { text: rest.replace(/\s{2,}/g, " ").replace(/[ ,.]+$/, ""), due, who, amount: amount ? Number((amount[1] ?? amount[2]).replace(",", ".")) : null };
}

export function addTodo(s, sentence, now = new Date()) {
  const read = readSentence(sentence, now);
  if (!read.text) return null;
  const actions = [];
  if (read.amount && /\bpay\b|transfer/i.test(read.text)) actions.push({ type: "pay", label: `Pay €${read.amount.toFixed(2)}`, payee: read.who ?? "Payee", iban: "DE02 1203 0000 0000 2020 51", amount: read.amount, ref: read.text });
  else if (read.who) actions.push({ type: "reply", label: `Message ${read.who}`, channel: "WhatsApp", to: read.who, subject: read.who, draft: `Hi ${read.who}, ` });
  if (/\b(fix|code|build|implement|refactor)\b/i.test(read.text)) actions.push({ type: "agent", label: "Hand to an agent", task: read.text });
  const context = read.who ? s.msgs.filter((m) => m.from.startsWith(read.who)).slice(-3).map((m) => m.id) : [];
  const t = addTodoRow(s, now, { text: read.text, from: "You", who: read.who, due: read.due, actions, context });
  log(s, now, `Added: ${t.text}${context.length ? ` — linked ${context.length} message(s) from ${read.who}` : ""}`);
  return t;
}

// ---- actions: nothing leaves the browser; each one changes the demo's data as the real thing would

export function runAction(s, todoId, index, input = {}, now = new Date()) {
  const t = todoById(s, todoId);
  const a = t?.actions[index];
  if (!a || a.done) return null;
  if (a.type === "reply") {
    const body = (input.text ?? a.draft).trim();
    if (!body) return null;
    const msg = addMsg(s, now, { channel: a.channel, from: "You", to: a.to, subject: a.subject, body, mine: true, unread: false });
    t.context.push(msg.id);
    s.outbox.push({ kind: "reply", to: a.to, channel: a.channel });
    a.done = true;
    completeTodo(s, t.id, now, `you answered ${a.to}.`);
    return { text: `“Sent” to ${a.to}. In this demo nothing leaves your browser.` };
  }
  if (a.type === "pay") {
    s.outbox.push({ kind: "pay", todo: t.id, payee: a.payee, amount: a.amount, ref: a.ref });
    a.done = true;
    log(s, now, `Transfer of €${a.amount.toFixed(2)} to ${a.payee} prepared and confirmed.`);
    return { text: "Transfer confirmed. Press Sync: the booking arrives from your bank and settles the todo." };
  }
  if (a.type === "event") {
    s.events.push({ id: nextId(s, "e"), day: a.day, time: a.time, title: a.title, minutes: 30 });
    a.done = true;
    log(s, now, `In the calendar: ${a.title}, ${a.day} ${a.time}`);
    return { text: "Added to your calendar." };
  }
  if (a.type === "agent") {
    const run = startRun(s, t.id, now);
    a.done = true;
    return { text: "An agent is on it — see Code.", run: run.id };
  }
  return null;
}

// ---- agent runs: a script of steps; one of them asks you

export function startRun(s, todoId, now = new Date()) {
  const t = todoById(s, todoId);
  const run = { id: nextId(s, "r"), todo: todoId, ticket: t?.ticket ?? null, task: t?.text ?? "Task", status: "running", step: 0, log: [], at: now.toISOString() };
  s.runs.unshift(run);
  log(s, now, `Agent started: ${run.task}`, "ai");
  return run;
}

const SCRIPT = [
  "Reading the ticket, the review comments and the chat …",
  "Opening src/cart/DeliveryTime.tsx",
  "Writing a failing test: an order after 2 pm ships one day later",
  { ask: "The reviewer asks for a date instead of “3 days”. Change the wording in all languages too?", options: ["Yes, all languages", "English only"] },
  "Changing the cart to show the delivery date",
  "Running the tests … 24 passed",
  "Replying to both review comments",
];

/** The run's next step. Stops at a question until `answer` is given. */
export function stepRun(s, runId, answer = null, now = new Date()) {
  const run = s.runs.find((r) => r.id === runId);
  if (!run || run.status === "done" || run.status === "delivered") return run;
  const step = SCRIPT[run.step];
  if (typeof step === "object") {
    if (answer === null) {
      if (run.status !== "asking") {
        run.status = "asking";
        run.question = step;
        log(s, now, `The agent asks: ${step.ask}`, "ai");
      }
      return run;
    }
    run.log.push(`You: ${answer}`);
    run.status = "running";
    delete run.question;
  } else run.log.push(step);
  run.step++;
  if (run.step >= SCRIPT.length) {
    run.status = "done";
    run.summary = "The cart shows the delivery date. 1 test added, all green. Ready as a merge request.";
    log(s, now, `Agent finished: ${run.task}`, "ai");
  }
  return run;
}

export function deliverRun(s, runId, now = new Date()) {
  const run = s.runs.find((r) => r.id === runId);
  if (!run || run.status !== "done") return;
  run.status = "delivered";
  log(s, now, `Merge request opened for ${run.ticket ?? run.task}.`);
  const ticket = s.tickets.find((x) => x.key === run.ticket);
  if (ticket && s.rules.review) moveTicket(s, ticket.key, "Review", now, "automation: a merge request was opened");
  completeTodo(s, run.todo, now, "the merge request is open.");
}

export function moveTicket(s, key, status, now = new Date(), why = "you moved it") {
  const ticket = s.tickets.find((x) => x.key === key);
  if (!ticket || ticket.status === status) return;
  ticket.status = status;
  log(s, now, `${key} → ${status} (${why})`);
  if (status === "Done" && s.rules.ticket) for (const t of s.todos.filter((x) => x.ticket === key)) completeTodo(s, t.id, now, `${key} is done.`);
}

// ---- sync: the next batch of what "came in", and what the rules and the "AI" make of it

const WAVES = [
  (s, now, add) => {
    const lena = add({ channel: "Gmail", from: "Lena Hoffmann", subject: "Slides for Thursday?", body: "One more thing: please put last month's numbers on the third slide." });
    if (lena) attach(s, now, "Send Lena", lena, "Lena added a wish");
    const bug = add({ channel: "Teams", from: "Jana Vogt", subject: "Webshop › Development", body: "@Alex SHOP-572 blocks guest orders. Can you fix it before Friday?" });
    if (bug) derive(s, now, bug, { text: "Fix guest checkout (SHOP-572) before Friday", who: "Jana Vogt", due: addDays(now, nextWeekday(now, 5)), ticket: "SHOP-572", why: "Jana says it blocks orders.", actions: [{ type: "agent", label: "Hand to an agent", task: "Fix guest checkout (SHOP-572)" }] });
  },
  (s, now, add) => {
    const voice = add({ channel: "WhatsApp", from: "Michel", subject: "Michel", body: "🎤 Voice message (0:34), transcribed: “Could you turn my unit converter spreadsheet into a little app? No rush, next week is fine.”" });
    if (voice) derive(s, now, voice, { text: "Build Michel's unit converter app", who: "Michel", due: addDays(now, 7), why: "Asked in a voice message.", actions: [{ type: "agent", label: "Hand to an agent", task: "Build a unit converter app" }, { type: "reply", label: "Answer Michel", channel: "WhatsApp", to: "Michel", subject: "Michel", draft: "Sure, I'll have something for you next week!" }] });
  },
  (s, now, add) => {
    const dentist = add({ channel: "Gmail", from: "Praxis Dr. Weber", subject: "Your appointment moves", body: "We have to move your check-up to 11:15 on the same day. Please confirm." });
    if (!dentist) return;
    const e = s.events.find((x) => x.title === "Dentist");
    if (e && on(s, "calendar")) {
      e.time = "11:15";
      log(s, now, "Calendar updated: the dentist is now at 11:15.", "ai");
    }
    derive(s, now, dentist, { text: "Confirm the new dentist time (11:15)", who: "Praxis Dr. Weber", due: addDays(now, 1), why: "The practice asks for a confirmation.", actions: [{ type: "reply", label: "Confirm by mail", channel: "Gmail", to: "Praxis Dr. Weber", subject: "Re: Your appointment moves", draft: "Hello,\n\n11:15 works for me.\n\nKind regards\nAlex" }] });
  },
];

function derive(s, now, msg, todo) {
  if (!s.rules.derive) return null;
  const t = addTodoRow(s, now, { from: msg.channel, context: [msg.id], ...todo });
  log(s, now, `New todo from ${msg.channel}: ${t.text}`, "ai");
  return t;
}

function attach(s, now, startsWith, msg, what) {
  const t = s.todos.find((x) => x.text.startsWith(startsWith));
  if (!t) return;
  t.context.push(msg.id);
  if (t.status === "done") {
    reopenTodo(s, t.id);
    log(s, now, `Reopened: ${t.text} — ${what}.`, "ai");
  } else log(s, now, `${what}: added to “${t.text}”.`, "ai");
}

export function sync(s, now = new Date()) {
  const before = s.activity.length;
  // what you sent or paid comes back: answers and bank bookings
  const out = s.outbox.splice(0);
  for (const o of out) {
    if (o.kind === "pay") {
      s.bank.unshift({ date: isoDay(now), text: `${o.payee} · ${o.ref}`, amount: -o.amount });
      const debt = s.debts.find((d) => d.party === o.payee);
      if (debt) {
        debt.open = Math.max(0, Math.round((debt.open - o.amount) * 100) / 100);
        if (debt.rate && debt.open) debt.due = addDays(now, 30);
      }
      if (s.rules.settle && o.todo) completeTodo(s, o.todo, now, "the payment is on your statement.");
    } else if (o.to === "Thomas Berger" && on(s, "gmail")) addMsg(s, now, { channel: "Gmail", from: "Thomas Berger", subject: "Re: Meter reading by Friday", body: "Got it, thank you!" });
    else if (o.to === "Jonas" && on(s, "whatsapp")) addMsg(s, now, { channel: "WhatsApp", from: "Jonas", subject: "Jonas", body: "Perfect, see you Saturday! 🔥" });
  }
  const wave = WAVES[s.wave];
  if (wave) {
    s.wave++;
    wave(s, now, (m) => (on(s, pluginOfChannel(m.channel)) ? addMsg(s, now, m) : null));
  }
  if (s.activity.length === before) log(s, now, "Synced: nothing new.");
  return s.activity.slice(0, s.activity.length - before);
}

// ---- documents, money, time, news, journal

export function addDocument(s, name, now = new Date()) {
  const kind = /invoice|rechnung|bill/i.test(name) ? "bill" : /contract|agreement|vertrag/i.test(name) ? "contract" : "other";
  const summary = { bill: "An invoice. Demo reading: €39.90, due in two weeks.", contract: "A contract. Demo reading: notice period one month.", other: "Demo reading: filed and searchable. The demo does not open your file — only its name is used." }[kind];
  const doc = { id: nextId(s, "f"), name, summary, at: now.toISOString() };
  s.docs.unshift(doc);
  log(s, now, `Read: ${name}`, "ai");
  if (kind === "bill") {
    s.debts.push({ id: nextId(s, "d"), name, party: name, open: 39.9, due: addDays(now, 14), rate: null });
    addTodoRow(s, now, { text: `Pay €39.90 (${name})`, from: "Documents", due: addDays(now, 14), why: "The document is an invoice.", actions: [{ type: "pay", label: "Pay €39.90", payee: name, iban: "DE02 1203 0000 0000 2020 51", amount: 39.9, ref: name }] });
    log(s, now, `New todo from ${name}`, "ai");
  }
  return doc;
}

export function payDebt(s, debtId, now = new Date()) {
  const d = s.debts.find((x) => x.id === debtId);
  if (!d || !d.open || s.outbox.some((o) => o.kind === "pay" && o.payee === d.party)) return null;
  const amount = Math.min(d.rate ?? d.open, d.open);
  const todo = s.todos.find((t) => t.debt === d.id && t.status === "open");
  s.outbox.push({ kind: "pay", todo: todo?.id, payee: d.party, amount, ref: d.name });
  const action = todo?.actions.find((a) => a.type === "pay");
  if (action) action.done = true;
  log(s, now, `Transfer of €${amount.toFixed(2)} to ${d.party} confirmed.`);
  return amount;
}

export function bookDay(s, ids, now = new Date()) {
  const rows = s.suggestions.filter((x) => ids.includes(x.id));
  s.suggestions = s.suggestions.filter((x) => !ids.includes(x.id));
  for (const r of rows) s.booked.push({ ...r, day: isoDay(now) });
  const hours = rows.reduce((n, r) => n + r.hours, 0);
  if (rows.length) log(s, now, `Booked ${hours} h.`);
  return hours;
}

export function vote(s, id, what) {
  const a = s.news.find((n) => n.id === id);
  if (!a) return;
  if (what === "hide") a.hidden = true;
  else {
    a.vote = what === "up" ? 1 : -1;
    for (const other of s.news.filter((n) => n.source === a.source)) other.score += a.vote * (other === a ? 3 : 1);
  }
}

/** Plain arithmetic, as in Zeff's Correlations: average energy on days with and without something. */
export function correlations(s) {
  const avg = (rows) => (rows.length ? Math.round((rows.reduce((n, r) => n + r.energy, 0) / rows.length) * 10) / 10 : 0);
  const compare = (label, test) => {
    const yes = s.journal.filter(test);
    const no = s.journal.filter((r) => !test(r));
    return { label, with: avg(yes), without: avg(no), days: yes.length, other: no.length };
  };
  return [compare("with sport", (r) => r.sport), compare("with 3 or more meetings", (r) => r.meetings >= 3)];
}

export function writeJournal(s, text, energy, now = new Date()) {
  const today = isoDay(now);
  const row = { day: today, energy, text, meetings: s.events.filter((e) => e.day === today).length, sport: /run|gym|yoga|sport|bike|swim/i.test(text) };
  s.journal = [...s.journal.filter((r) => r.day !== today), row];
  log(s, now, "Journal written.");
}

// ---- who waits for whom, and the briefing

export function people(s) {
  const names = [...new Set(messages(s).filter((m) => !m.mine).map((m) => m.from))];
  return names.map((name) => {
    const theirs = messages(s).filter((m) => m.from === name || m.to === name);
    return { name, last: theirs[0], count: theirs.length, owe: s.todos.filter((t) => t.status === "open" && t.who === name) };
  });
}

export function openTodos(s) {
  return s.todos.filter((t) => t.status === "open").sort((a, b) => Number(b.flagged) - Number(a.flagged) || (a.due ?? "9999").localeCompare(b.due ?? "9999"));
}

export function briefing(s) {
  const open = openTodos(s);
  if (!open.length) return "Nothing is waiting for you. Enjoy it.";
  const first = open.slice(0, 3).map((t) => t.text.charAt(0).toLowerCase() + t.text.slice(1));
  return `${open.length} ${open.length === 1 ? "thing is" : "things are"} waiting for you. Start here: ${first.join("; ")}.`;
}

export function search(s, query) {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  const hit = (...v) => v.some((x) => String(x ?? "").toLowerCase().includes(q));
  return [
    ...s.todos.filter((t) => hit(t.text, t.who, t.ticket)).map((t) => ({ kind: "Todo", text: t.text, href: `#todos/${t.id}` })),
    ...messages(s).filter((m) => hit(m.from, m.subject, m.body)).map((m) => ({ kind: m.channel, text: `${m.from}: ${m.body}`, href: `#inbox/${m.id}` })),
    ...(on(s, "jira") ? s.tickets.filter((t) => hit(t.key, t.title)).map((t) => ({ kind: "Ticket", text: `${t.key} ${t.title}`, href: "#tickets" })) : []),
    ...(on(s, "documents") ? s.docs.filter((d) => hit(d.name, d.summary)).map((d) => ({ kind: "Document", text: d.name, href: "#documents" })) : []),
    ...(on(s, "calendar") ? s.events.filter((e) => hit(e.title)).map((e) => ({ kind: "Calendar", text: `${e.title}, ${e.day} ${e.time}`, href: "#calendar" })) : []),
  ];
}

// ---- the assistant: a few things it understands, answered from the data

export const ASK_EXAMPLES = ["What is due?", "Who is waiting for me?", "Remind me to call Paula tomorrow", "Pay the insurance", "When did I last hear from Lena?", "Book my day", "Sync"];

export function ask(s, question, now = new Date()) {
  const q = question.trim();
  if (!q) return null;
  const answer = reply(s, q, now);
  s.chat.push({ who: "you", text: q }, { who: "zeff", text: answer });
  return answer;
}

function reply(s, q, now) {
  const add = q.match(/^(?:please )?(?:remind me to|add(?: a)? todo:?|todo:)\s+(.+)/i);
  if (add) {
    const t = addTodo(s, add[1], now);
    return t ? `Done. “${t.text}” is on your list${t.due ? `, due ${t.due}` : ""}.` : "What should I remind you of?";
  }
  if (/\bsync\b|what'?s new|anything new/i.test(q)) {
    const news = sync(s, now);
    return news.map((a) => a.text).join("\n");
  }
  if (/\bpay\b/i.test(q)) {
    const d = s.debts.find((x) => x.open && (q.toLowerCase().includes("dent") ? x.id === "d2" : true));
    const amount = d && payDebt(s, d.id, now);
    return amount ? `I confirmed €${amount.toFixed(2)} to ${d.party} for you (in the real Zeff you would click that yourself). Say “sync” and the booking settles it.` : "That transfer is already on its way — say “sync”.";
  }
  if (/book/i.test(q)) {
    const hours = bookDay(s, s.suggestions.map((x) => x.id), now);
    return hours ? `Booked ${hours} hours from what you did today.` : "Today is booked already.";
  }
  if (/due|today|this week|to ?do/i.test(q)) return openTodos(s).filter((t) => t.due).slice(0, 5).map((t) => `${t.due} — ${t.text}`).join("\n") || "Nothing has a due date.";
  if (/waiting|owe/i.test(q)) return people(s).filter((p) => p.owe.length).map((p) => `${p.name}: ${p.owe.map((t) => t.text).join("; ")}`).join("\n") || "Nobody is waiting for you.";
  const who = q.match(/\b(Lena|Jonas|Thomas|Tom|Paula|Mum|Jana|Michel)\b/i)?.[1];
  if (who) {
    const m = messages(s).find((x) => x.from.toLowerCase().startsWith(who.toLowerCase()));
    return m ? `${m.from}, ${m.at.slice(0, 10)} via ${m.channel}: “${m.body}”` : `Nothing from ${who} yet.`;
  }
  return `This demo's assistant knows a few things only. Try: ${ASK_EXAMPLES.join(" · ")}`;
}

/** Zeff building on itself: it offers a widget, you take it or undo it. */
export function setWidget(s, state, now = new Date()) {
  s.widget = state;
  if (state === "on") log(s, now, "Built a “Bills due” widget for Today from the kit.", "ai");
  if (state === "none") log(s, now, "Widget undone.");
}
