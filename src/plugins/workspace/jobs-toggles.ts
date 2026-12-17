import { getSqlite } from "@/db";
import { t } from "@/lib/i18n/server";
import { dbFormsPoint, dbTogglesPoint, type ComposerItem } from "./db-toggles";
import { presetIdOf, presetOf, TEAM_PRESETS } from "./team-presets";
import type { AfterStage, StageStep, StepAi, TeamAgent } from "./model/schema";
import { claudeModels, copilotModelName } from "@/lib/ai/shared";
import { knownCopilotModels } from "@/plugins/copilot-cli/cli";
import { getDatabase, updateSchema } from "./store";
import { workerView } from "./qa-workers";
import { agentsBoard, quickSendOn, setQuickSend } from "./agents-board";
import { databaseSource } from "./collections";

/**
 * What the Workspace itself puts into a database's slot (db-toggles.ts): on a jobs database ("Aufträge für Agenten") the planning
 * step — the agent plans first, you check the plan (edit it, have it planned again, approve), then it works. Server only.
 */
dbTogglesPoint.contribute("workspace", [
  {
    id: "autopilot",
    label: () => t("Agents on auto"),
    tip: () => t("The agents work without asking for permissions (Copilot's autopilot, Claude's auto mode) — for the jobs started from now on; a running one is switched on its card"),
    applies: (dbId) => !!getDatabase(dbId)?.schema.jobs,
    get: (dbId) => !!getDatabase(dbId)?.schema.agents?.autopilot,
    set: (dbId, on) => {
      const d = getDatabase(dbId);
      if (!d) return;
      const { autopilot: _was, ...rest } = { parallel: 1, perDay: 20, ...(d.schema.agents ?? {}) };
      updateSchema(dbId, { ...d.schema, agents: on ? { ...rest, autopilot: true } : rest });
    },
  },
  {
    id: "planning",
    label: () => t("Plan first"),
    tip: () => t("Each job is planned first (column Planung); you check the plan — edit, plan again or approve — before the agent works"),
    applies: (dbId) => !!getDatabase(dbId)?.schema.jobs,
    get: (dbId) => !!getDatabase(dbId)?.schema.agents?.planning,
    set: async (dbId, on) => {
      const d = getDatabase(dbId);
      if (!d) return;
      const agents = { parallel: 1, perDay: 20, ...(d.schema.agents ?? {}) };
      const { planning: _was, ...rest } = agents;
      updateSchema(dbId, { ...d.schema, agents: on ? { ...rest, planning: true } : rest });
      // (its columns Planung and Plan prüfen, and the plan's field)
      if (on) (await import("./jobs")).ensureJobStates(dbId);
    },
  },
  {
    id: "team",
    label: () => t("Agent team"),
    tip: () => t("A team works on each job: one agent implements, then a code review agent and a QA agent check it in their own columns — sent back with their findings, or on to you with every report and how to test it"),
    applies: (dbId) => !!getDatabase(dbId)?.schema.jobs,
    get: (dbId) => !!getDatabase(dbId)?.schema.agents?.team?.length,
    set: async (dbId, on) => {
      const d = getDatabase(dbId);
      if (!d) return;
      const jobs = await import("./jobs");
      const { team: _was, ...rest } = { parallel: 1, perDay: 20, ...(d.schema.agents ?? {}) };
      updateSchema(dbId, { ...d.schema, agents: on ? { ...rest, team: (await import("./team-presets")).DEFAULT_TEAM } : rest });
      // (the checkers' columns and their report fields)
      if (on) jobs.ensureJobStates(dbId);
    },
  },
  {
    id: "after",
    label: () => t("Stages after review"),
    tip: () => t("After your review and the merge the job goes on through stages of its own — Testing (is it deployed and does it answer, the test guide for Jira as a draft, tested ✓), Abnahme (accepted ✓) — then Fertig"),
    applies: (dbId) => !!getDatabase(dbId)?.schema.jobs,
    get: (dbId) => !!getDatabase(dbId)?.schema.agents?.after?.length,
    set: async (dbId, on) => {
      const d = getDatabase(dbId);
      if (!d) return;
      const { after: _was, ...rest } = { parallel: 1, perDay: 20, ...(d.schema.agents ?? {}) };
      updateSchema(dbId, { ...d.schema, agents: on ? { ...rest, after: defaultAfter() } : rest });
      if (on) (await import("./jobs")).ensureJobStates(dbId);
    },
  },
  {
    // (one switch for every ticket: on the agents board's bar and on each Jira board's — where the button is seen)
    id: "send-to-agent",
    label: () => t("🤖 Send-to-agent button"),
    tip: () => t("Tickets get a “🤖 Send to agent” button — on the cards of the Jira boards and on a ticket's card: one click puts it on the agents board and its agent starts"),
    applies: (dbId) => {
      const board = agentsBoard();
      return !!board && (board.id === dbId || (databaseSource(dbId) ?? "").startsWith("jira"));
    },
    get: () => quickSendOn(),
    set: (_dbId, on) => setQuickSend(on),
  },
]);

/** The kinds of step a stage after review is put together from, each a preset (in every stage). */
const STEP_PRESETS = (): { id: string; kind: StageStep["kind"]; label: string; icon: string; instruction?: string; when?: string }[] => [
  { id: "reachable", kind: "reachable", label: t("Reachable on the test system"), icon: "🌐" },
  { id: "content", kind: "agent", label: t("Agent: make the content on test (when asked for)"), icon: "📄", instruction: CONTENT, when: CONTENT_WHEN },
  { id: "verify", kind: "agent", label: t("Agent: check on the test system"), icon: "🔎", instruction: VERIFY },
  { id: "agent", kind: "agent", label: t("Agent step"), icon: "🤖" },
  { id: "jira", kind: "jira-draft", label: t("Test guide for Jira (draft)"), icon: "📝", instruction: DRAFT },
  { id: "handoff", kind: "handoff", label: t("Hand to a colleague (Jira)"), icon: "👥" },
  { id: "feedback", kind: "feedback", label: t("Wait for the feedback (Jira, Teams, mail)"), icon: "💬" },
  { id: "tested", kind: "manual", label: t("Tested"), icon: "☑" },
  { id: "accepted", kind: "manual", label: t("Accepted"), icon: "☑" },
  { id: "manual", kind: "manual", label: t("Tick by hand"), icon: "☑" },
];
const VERIFY =
  "Prüf auf dem Testsystem, ob die Änderung dort angekommen ist und funktioniert: je Akzeptanzkriterium die Seite öffnen, tun, was es verlangt, und sehen, ob es stimmt (Mobil-Ansicht, wo es darum geht). Was nicht stimmt, beschreibst du genau (Link, was du siehst, was du erwartest).";
const CONTENT_WHEN = "Damit das Ticket auf dem Testsystem vollständig eingerichtet und testbar ist, braucht es dort Seiten, Inhaltselemente, Plugins oder Datensätze, die es noch nicht gibt — z. B. ein neues Plugin oder Inhaltselement, eine Funktion (eine Suche, eine Liste, ein Formular …), die erst auf einer dafür eingerichteten Seite zu sehen ist —, oder das Ticket bzw. ein Kollege verlangt es („auf Test einrichten“, „Seiten anlegen“). Ein Ticket auf Test einzurichten heißt, es dort vollständig zu machen: samt dem Content, den es dafür braucht, auch wenn das niemand ausdrücklich sagt. Entfällt nur, wenn die Änderung offensichtlich keinen Content braucht (ein Fehler auf vorhandenen Seiten, nur Styling, nur Logik im Hintergrund). Entscheide das aus dem Ticket, dem Chat und den Berichten oben — nicht durch Testen im Frontend; im Zweifel gilt der Schritt.";
const CONTENT =
  "Jeder Lauf arbeitet auf dem Stand des vorigen weiter: Sieh zuerst nach, was schon da ist (der Bericht des letzten Laufs, falls oben einer steht; sonst die Seiten mit dem Ticket-Schlüssel im Titel) — verwende es weiter und korrigier, was falsch ist, statt es neu anzulegen; nichts doppelt. Liegt etwas an der falschen Stelle (eine Rückmeldung sagt es), verschieb es dorthin (bei TYPO3 mit typo3_write und dem cmd „move“: {\"cmd\": {\"pages\": {\"<uid>\": {\"move\": <neue pid>}}}}), statt es dort neu anzulegen. Neue Seiten tragen den Ticket-Schlüssel im Titel, damit der nächste Lauf sie findet. Leg auf dem Testsystem alles an, was das Ticket und die Anweisungen im Team-Chat verlangen — jede genannte Seite mit ihren Inhaltselementen, Unterseiten und Datensätzen, benannt und eingestellt wie verlangt (die Werte der Plugins/Elemente so, dass jede Variante sichtbar ist). Nennt niemand die Seiten: richte selbst ein, was es braucht, damit jedes Akzeptanzkriterium dort sichtbar und testbar ist (z. B. eine Seite je Plugin oder Variante), und benenne sie erkennbar nach dem Ticket. Nimm dafür die Werkzeuge des CMS, die du hast (z. B. die TYPO3-Werkzeuge typo3_*), sonst das Backend im QA-Browser. Du testest nicht, ob das Feature funktioniert — das macht der nächste Schritt. Im Frontend nur: jede angelegte Seite einmal öffnen und einen Screenshot machen. Prüf nach dem Anlegen, dass alles gespeichert ist (die Werkzeuge melden, was nicht übernommen wurde — das korrigierst du). Verbirg und lösch nichts davon: der nächste Schritt prüft es. Im Bericht: je Seite eine Zeile mit Titel, ID und vollständiger Frontend-Adresse, darunter, was darauf liegt; dann je Seite ein Screenshot. Urteil: FREIGEGEBEN, wenn alles angelegt ist; sonst ÄNDERUNGEN NÖTIG mit dem, was fehlt.";
const DRAFT =
  "Schreib die Testanleitung für das Jira-Ticket, geprüft auf dem Testsystem: Beginne mit „*Bereit zum Testen auf dem Testsystem.*“, dann je Akzeptanzkriterium eine Zeile mit dem Link zur Seite auf dem Testsystem (vollständige URL als Markdown-Link), was man dort tut und was man sieht, wenn es stimmt. Öffne jeden Link selbst und prüf, dass es dort so ist — was nicht stimmt, schreib dazu. Mach dabei Screenshots vom Testsystem (siehe unten) und führ sie im Feld unter „## Screenshots“ mit je einer Zeile auf, was sie zeigen.";

/** Testing (deployed and answering, the test guide for Jira, tested by you) and Abnahme (accepted) — what the switch puts in. */
export function defaultAfter(): AfterStage[] {
  return [
    {
      id: "testing",
      name: "Testing",
      steps: [
        { id: "reachable", kind: "reachable", name: "Auf Test deployt" },
        { id: "verify", kind: "agent", name: "Auf Test prüfen", instruction: VERIFY },
        { id: "guide", kind: "jira-draft", name: "Testanleitung in Jira", instruction: DRAFT },
        { id: "handoff", kind: "handoff", name: "An Kollegen weitergeben" },
        { id: "feedback", kind: "feedback", name: "Auf Rückmeldung warten" },
      ],
    },
    { id: "abnahme", name: "Abnahme", steps: [{ id: "accepted", kind: "manual", name: "Abgenommen" }] },
  ];
}

const AI = () => [
  { value: "", label: t("— the project's / default —") },
  { value: "copilot", label: "Copilot" },
  { value: "claude", label: "Claude" },
  { value: "codex", label: "ChatGPT (Codex)" },
];
/**
 * The models a step may run on: Claude's (its CLI's aliases) and the ones Copilot's CLI has (as it last said them) — and those set
 * already. "": the one chosen on the card, else the settings'. A model the step's AI doesn't have is passed over when it starts.
 */
const MODELS = (keep: (string | undefined)[] = []) => {
  const list = [
    { value: "", label: t("— the card's / the settings' —") },
    ...claudeModels(t).filter((m) => m.value).map((m) => ({ value: m.value, label: `Claude · ${m.label.split(" — ")[0]}` })),
    ...knownCopilotModels().map((m) => ({ value: m, label: `Copilot · ${copilotModelName(m)}` })),
  ];
  for (const k of keep) if (k && !list.some((x) => x.value === k)) list.push({ value: k, label: k });
  return list;
};
const providerIn = (v: string | undefined) => (v === "copilot" || v === "claude" || v === "codex" ? v : undefined);
/** A step's AI and model as a form sent them — none when both are the defaults. */
const stepAiIn = (provider: string | undefined, model: string | undefined): StepAi | undefined => {
  const p = providerIn(provider);
  const m = (model ?? "").trim();
  return p || m ? { ...(p ? { provider: p } : {}), ...(m ? { model: m } : {}) } : undefined;
};
const RESERVED = ["Eingang", "Ready", "In Arbeit", "Rückfrage", "Zur Prüfung", "Fertig", "Fehlgeschlagen", "Planung", "Plan prüfen", "Offen"];

/** The team of a jobs board, put together in a lightbox: preset agents dragged in (one implements, the others check in order), each one's words changed as you like. */
/** How long ago, in words ("12 min"). */
const ago = (iso?: string) => {
  const m = iso ? Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000)) : 0;
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};

dbFormsPoint.contribute("workspace", [
  {
    // (the team's QA worker, always in sight while it is in the team: its places busy or free, who waits — opened: each place, and how many)
    id: "qa-worker",
    label: (dbId) => {
      const v = workerView(dbId);
      if (!v) return "";
      const busy = v.places.filter((p) => p.state !== "idle").length;
      return `🧭 ${v.title}: ${busy ? t("{busy}/{n} working", { busy: String(busy), n: String(v.count) }) : t("idle ({n} free)", { n: String(v.count) })}${v.queue.length ? ` · ${t("{n} waiting", { n: String(v.queue.length) })}` : ""}`;
    },
    tip: () => t("The team's QA worker: its places, what each works on, who waits — open it to see each place or change how many there are"),
    applies: (dbId) => !!getDatabase(dbId)?.schema.agents?.workers?.length,
    form: (dbId) => {
      const v = workerView(dbId)!;
      const browser = (b: string) => (b === "on" ? t("browser running, signed in") : b === "off" ? t("browser starts with its next task") : t("no browser of its own"));
      const lines = [
        ...v.places.map((p) =>
          p.state === "idle"
            ? `${t("Place {n}", { n: String(p.slot) })}: ${t("idle")} — ${browser(p.browser)}`
            : `${t("Place {n}", { n: String(p.slot) })}: ${p.state === "asked" ? t("waits for a login") : t("working")} — „${p.title}“${p.run ? ` (W-${p.run})` : ""}, ${t("for {t}", { t: ago(p.since) })} — ${browser(p.browser)}`,
        ),
        v.queue.length ? `${t("Waiting")}: ${v.queue.map((q, i) => `${i + 1}. „${q.title}“ (${t("for {t}", { t: ago(q.since) })})`).join(" · ")}` : t("Nobody waiting."),
      ];
      return {
        title: v.title,
        intro: lines.join("\n"),
        submit: t("Save"),
        fields: [{ name: "count", label: t("Places (tasks at once)"), type: "select", value: String(v.count), options: ["1", "2", "3", "4"].map((n) => ({ value: n, label: n })) }],
      };
    },
    send: (dbId, values) => {
      const d = getDatabase(dbId);
      const workers = d?.schema.agents?.workers;
      if (!d || !workers?.length) return;
      const count = Math.min(4, Math.max(1, Math.floor(Number(values.count) || 1)));
      updateSchema(dbId, { ...d.schema, agents: { parallel: 1, perDay: 20, ...(d.schema.agents ?? {}), workers: [{ ...workers[0], count }, ...workers.slice(1)] } });
      return t("{who} now has {n} places.", { who: workers[0].title ?? workers[0].name, n: String(count) });
    },
  },
  {
    id: "team",
    label: (dbId) => t("Team ({n})", { n: getDatabase(dbId)?.schema.agents?.team?.length ?? 0 }),
    tip: () => t("Who is in the team and what each is told"),
    applies: (dbId) => !!getDatabase(dbId)?.schema.agents?.team?.length,
    form: (dbId) => {
      const team = getDatabase(dbId)?.schema.agents?.team ?? [];
      const items: ComposerItem[] = team.map((a, i) => {
        const pid = presetIdOf(a, i === 0);
        const p = presetOf(pid);
        return {
          key: a.id,
          slot: i === 0 ? "implement" : "check",
          preset: pid,
          values: { title: a.title ?? p?.title ?? a.name, ...(i === 0 ? {} : { column: a.name }), provider: a.provider ?? "", model: a.model ?? "", instruction: a.instruction },
        };
      });
      // (its workers for the stages after review — the QA tester and its places)
      for (const w of getDatabase(dbId)?.schema.agents?.workers ?? [])
        items.push({ key: w.id, slot: "worker", preset: w.preset ?? "qa-tester", values: { title: w.title ?? w.name, provider: w.provider ?? "", model: w.model ?? "", instruction: w.instruction, count: String(w.count ?? 1), browser: w.browser ? "yes" : "no" } });
      return {
        title: t("The agent team"),
        intro: t("Drag agents into the team. The one in “Implements” does the work (column In Arbeit); each one in “Checks” gets its own column, in this order: it approves — on to the next — or asks for changes — back to the implementer with its report (at most 3 rounds). After the last one the job comes to you with every report and how to test it. Open an agent to change what it is told."),
        submit: t("Save"),
        fields: [
          {
            name: "team",
            label: t("Team"),
            type: "composer",
            value: JSON.stringify(items),
            composer: {
              presets: TEAM_PRESETS.map((p) => ({ id: p.id, label: p.title, icon: p.icon, slot: p.role, values: { title: p.title, ...(p.column ? { column: p.column } : {}), ...(p.role === "worker" ? { count: "1", browser: "yes" } : {}), instruction: p.instruction } })),
              slots: [
                { id: "implement", label: t("Implements"), hint: t("one — column In Arbeit"), min: 1, max: 1 },
                { id: "check", label: t("Checks, in this order"), hint: t("each in its own column") },
                { id: "worker", label: t("Works on the test system"), hint: t("takes the test steps after review — waits for a free place"), max: 1 },
              ],
              fields: [
                { name: "title", label: t("Name"), type: "text" },
                { name: "column", label: t("Column on the board"), type: "text", slots: ["check"] },
                { name: "count", label: t("Places (tasks at once)"), type: "select", slots: ["worker"], options: ["1", "2", "3", "4"].map((n) => ({ value: n, label: n })) },
                { name: "browser", label: t("Own browser, signed in to the test system"), type: "select", slots: ["worker"], options: [{ value: "yes", label: t("Yes — signed in, kept running") }, { value: "no", label: t("No — signs in itself") }] },
                { name: "provider", label: t("AI"), type: "select", options: AI() },
                { name: "model", label: t("Model"), type: "select", options: MODELS([...team, ...(getDatabase(dbId)?.schema.agents?.workers ?? [])].map((a) => a.model)) },
                { name: "instruction", label: t("What it is told"), type: "textarea" },
              ],
            },
          },
        ],
      };
    },
    send: async (dbId, values) => {
      const d = getDatabase(dbId);
      if (!d) return;
      let items: ComposerItem[] = [];
      try {
        items = JSON.parse(values.team ?? "[]") as ComposerItem[];
      } catch {
        throw new Error(t("The team couldn't be read — open the form again."));
      }
      const impl = items.filter((x) => x.slot === "implement");
      const checks = items.filter((x) => x.slot === "check");
      const workerItems = items.filter((x) => x.slot === "worker");
      if (impl.length !== 1) throw new Error(t("One agent implements — drag one into “Implements”."));
      if (!checks.length) throw new Error(t("A team needs at least one checker — or switch the team off."));
      const used = new Set<string>();
      const idFor = (it: ComposerItem, fallback: string) => {
        let id = (it.key || fallback.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 20) || "agent").slice(0, 24);
        for (let n = 2; used.has(id); n++) id = `${id.replace(/_\d+$/, "")}_${n}`;
        used.add(id);
        return id;
      };
      const agent = (it: ComposerItem, name: string, fallbackId: string): TeamAgent => {
        const ai = stepAiIn(it.values.provider, it.values.model);
        const title = (it.values.title ?? "").trim() || presetOf(it.preset)?.title || name;
        return { id: idFor(it, fallbackId), name, title, preset: it.preset, instruction: (it.values.instruction ?? "").trim(), ...ai };
      };
      const next: TeamAgent[] = [agent(impl[0], "In Arbeit", "implement")];
      const columns = new Set<string>();
      for (const it of checks) {
        const name = ((it.values.column ?? "").trim() || (it.values.title ?? "").trim() || presetOf(it.preset)?.column || "").slice(0, 40);
        if (!name) throw new Error(t("Every checker needs a column name."));
        if (RESERVED.includes(name)) throw new Error(t("“{name}” is a column of the board already — name the checker's column differently.", { name }));
        if (columns.has(name.toLowerCase())) throw new Error(t("Two checkers can't share the column “{name}”.", { name }));
        columns.add(name.toLowerCase());
        next.push(agent(it, name, name));
      }
      if ((d.schema.agents?.after ?? []).some((x) => columns.has(x.name.toLowerCase()))) throw new Error(t("A checker's column is named as a stage after review — name it differently."));
      const workers: TeamAgent[] = workerItems.map((it) => {
        const a = agent(it, (it.values.title ?? "").trim() || presetOf(it.preset)?.title || "QA", "qa_tester");
        const count = Math.min(4, Math.max(1, Math.floor(Number(it.values.count) || 1)));
        return { ...a, count, ...(it.values.browser === "no" ? {} : { browser: true as const }) };
      });
      const { workers: _had, ...agents } = { parallel: 1, perDay: 20, ...(d.schema.agents ?? {}) };
      updateSchema(dbId, { ...d.schema, agents: { ...agents, team: next, ...(workers.length ? { workers } : {}) } });
      (await import("./jobs")).ensureJobStates(dbId);
      return t("The team is set.");
    },
  },
  {
    // (the planning step's AI and model, and the work's on a board without a team — a team's agents have theirs in the team)
    id: "step-ai",
    label: () => t("AI per step"),
    tip: () => t("Which AI and model plans, and which does the work — e.g. one model plans, another implements; a model chosen on a card goes first"),
    applies: (dbId) => {
      const a = getDatabase(dbId)?.schema;
      return !!a?.jobs && (!!a.agents?.planning || !a.agents?.team?.length);
    },
    form: (dbId) => {
      const agents = getDatabase(dbId)?.schema.agents;
      const team = !!agents?.team?.length;
      const models = MODELS([agents?.plan?.model, agents?.work?.model]);
      return {
        title: t("AI per step"),
        intro: team ? t("The team's agents have their AI and model in the team.") : undefined,
        submit: t("Save"),
        fields: [
          ...(agents?.planning
            ? [
                { name: "planProvider", label: t("Planning — AI"), type: "select" as const, value: agents.plan?.provider ?? "", options: AI() },
                { name: "planModel", label: t("Planning — model"), type: "select" as const, value: agents.plan?.model ?? "", options: models },
              ]
            : []),
          ...(team
            ? []
            : [
                { name: "workProvider", label: t("Work — AI"), type: "select" as const, value: agents?.work?.provider ?? "", options: AI() },
                { name: "workModel", label: t("Work — model"), type: "select" as const, value: agents?.work?.model ?? "", options: models },
              ]),
        ],
      };
    },
    send: (dbId, values) => {
      const d = getDatabase(dbId);
      if (!d) return;
      const { plan: wasPlan, work: wasWork, ...rest } = { parallel: 1, perDay: 20, ...(d.schema.agents ?? {}) };
      const plan = "planProvider" in values || "planModel" in values ? stepAiIn(values.planProvider, values.planModel) : wasPlan;
      const work = "workProvider" in values || "workModel" in values ? stepAiIn(values.workProvider, values.workModel) : wasWork;
      updateSchema(dbId, { ...d.schema, agents: { ...rest, ...(plan ? { plan } : {}), ...(work ? { work } : {}) } });
      return t("Saved — for the workers started from now on.");
    },
  },
  {
    id: "after",
    label: (dbId) => t("Stages ({n})", { n: getDatabase(dbId)?.schema.agents?.after?.length ?? 0 }),
    tip: () => t("The stages after your review, and their steps"),
    applies: (dbId) => !!getDatabase(dbId)?.schema.agents?.after?.length,
    form: (dbId) => {
      const after = getDatabase(dbId)?.schema.agents?.after ?? [];
      const presets = STEP_PRESETS();
      const items: ComposerItem[] = after.flatMap((st) =>
        st.steps.map((x) => ({
          key: x.id,
          slot: st.id,
          // (its own preset by its id first — else the kind's: an agent step made from "Agent step" isn't the content one)
          preset: `${st.id}~${(presets.find((p) => p.kind === x.kind && p.id === x.id) ?? presets.find((p) => p.kind === x.kind && p.kind !== "manual" && p.id !== "content" && p.id !== "verify") ?? presets.find((p) => p.kind === x.kind))?.id ?? x.kind}`,
          values: { title: x.name, instruction: x.instruction ?? "", when: x.when ?? "", if: x.if ?? "", url: x.url ?? "", expect: x.expect ?? "", provider: x.provider ?? "", model: x.model ?? "", assignee: x.assignee ?? "", comment: x.comment ?? "" },
        })),
      );
      return {
        title: t("Stages after review"),
        intro: t("After your review the job waits in “Zur Prüfung” until its merge request is merged, then goes through these stages in order — each its own column. In a stage the steps run one after the other; all done: on to the next stage, after the last to Fertig. You can move a card back or on by hand at any time. A new stage: add its name, save, open again and drag steps into it."),
        submit: t("Save"),
        fields: [
          { name: "names", label: t("Stages, in order"), type: "text", value: after.map((x) => x.name).join(", "), placeholder: "Testing, Abnahme", help: t("Comma separated — each becomes a column between Zur Prüfung and Fertig.") },
          {
            name: "steps",
            label: t("Steps"),
            type: "composer",
            value: JSON.stringify(items),
            composer: {
              presets: after.flatMap((st) => presets.map((p) => ({ id: `${st.id}~${p.id}`, label: p.label, icon: p.icon, slot: st.id, values: { title: p.label, ...(p.instruction ? { instruction: p.instruction } : {}), ...(p.when ? { when: p.when } : {}) } }))),
              slots: after.map((st) => ({ id: st.id, label: st.name, hint: t("its steps, in order") })),
              fields: [
                { name: "title", label: t("Name"), type: "text" },
                { name: "instruction", label: t("What the agent is told (agent steps)"), type: "textarea" },
                { name: "when", label: t("Only when (agent steps, optional — the agent judges it from the ticket and the chats; else skipped)"), type: "textarea" },
                { name: "if", label: t("Only in this situation (optional): “<step id> failed” or “<step id> passed” — then it runs, else it waits without holding the stage up"), type: "text" },
                { name: "url", label: t("URL (reachability check; empty: the repo's test system)"), type: "text", placeholder: "https://test.example.org/{ticket}" },
                { name: "expect", label: t("The page must show (reachability check, optional)"), type: "text", placeholder: "{branch}" },
                { name: "provider", label: t("AI (agent steps)"), type: "select", options: AI() },
                { name: "model", label: t("Model (agent steps)"), type: "select", options: MODELS(after.flatMap((st) => st.steps.map((x) => x.model))) },
                { name: "assignee", label: t("Suggested colleague (hand over — a Jira name)"), type: "text" },
                { name: "comment", label: t("Comment with the hand-over (optional)"), type: "textarea" },
              ],
            },
          },
        ],
      };
    },
    send: async (dbId, values) => {
      const d = getDatabase(dbId);
      if (!d) return;
      const before = d.schema.agents?.after ?? [];
      const names = [...new Set((values.names ?? "").split(",").map((x) => x.trim().slice(0, 40)).filter(Boolean))];
      if (!names.length) throw new Error(t("Name at least one stage — or switch the stages off."));
      const taken = [...RESERVED, ...(d.schema.agents?.team ?? []).slice(1).map((x) => x.name)].map((x) => x.toLowerCase());
      for (const n of names) if (taken.includes(n.toLowerCase())) throw new Error(t("“{name}” is a column of the board already — name the stage differently.", { name: n }));
      let items: ComposerItem[] = [];
      try {
        items = JSON.parse(values.steps ?? "[]") as ComposerItem[];
      } catch {
        throw new Error(t("The steps couldn't be read — open the form again."));
      }
      const slug = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 20) || "x";
      // (a stage keeps its id by its name; a renamed one — a new name where an old one is gone — keeps the old one's, and its steps)
      const gone = before.filter((x) => !names.includes(x.name));
      const ids = new Set<string>();
      const presets = STEP_PRESETS();
      const next: AfterStage[] = names.map((name, i) => {
        const was = before.find((x) => x.name === name) ?? (before[i] && gone.includes(before[i]) ? before[i] : undefined);
        let id = was?.id ?? slug(name);
        for (let n = 2; ids.has(id); n++) id = `${slug(name)}_${n}`;
        ids.add(id);
        const used = new Set<string>();
        const steps: StageStep[] = items
          .filter((it) => was && it.slot === was.id)
          .map((it) => {
            const preset = presets.find((p) => p.id === it.preset.split("~").pop());
            const kind = preset?.kind ?? "manual";
            const sname = ((it.values.title ?? "").trim() || preset?.label || kind).slice(0, 60);
            let sid = (it.key || slug(sname)).slice(0, 24);
            for (let n = 2; used.has(sid); n++) sid = `${slug(sname)}_${n}`;
            used.add(sid);
            const v = (k: string) => (it.values[k] ?? "").trim();
            const provider = v("provider");
            const model = kind === "agent" || kind === "jira-draft" ? stepAiIn(undefined, v("model"))?.model : undefined;
            return { id: sid, kind, name: sname, ...(model ? { model } : {}), ...(v("instruction") && kind !== "manual" && kind !== "reachable" ? { instruction: v("instruction") } : {}), ...(v("when") && kind === "agent" ? { when: v("when").slice(0, 1000) } : {}), ...(v("if") ? { if: v("if").slice(0, 80) } : {}), ...(v("url") && kind === "reachable" ? { url: v("url") } : {}), ...(v("expect") && kind === "reachable" ? { expect: v("expect") } : {}), ...(provider === "copilot" || provider === "claude" || provider === "codex" ? { provider } : {}), ...(v("assignee") && kind === "handoff" ? { assignee: v("assignee") } : {}), ...(v("comment") && kind === "handoff" ? { comment: v("comment") } : {}) };
          });
        return { id, name, steps };
      });
      updateSchema(dbId, { ...d.schema, agents: { parallel: 1, perDay: 20, ...(d.schema.agents ?? {}), after: next } });
      (await import("./jobs")).ensureJobStates(dbId);
      return next.some((x) => !x.steps.length) ? t("Saved — open the form again to drag steps into the new stage.") : t("The stages are set.");
    },
  },
  {
    id: "jira",
    label: (dbId) => t("Jira columns ({n})", { n: Object.keys(getDatabase(dbId)?.schema.agents?.jira ?? {}).length }),
    tip: () => t("Which Jira column (status) belongs to each column of this board — when Jira is behind, the card offers the move"),
    applies: (dbId) => !!getDatabase(dbId)?.schema.jobs,
    form: (dbId) => {
      const d = getDatabase(dbId)!;
      const map = d.schema.agents?.jira ?? {};
      const columns = (d.schema.properties.find((p) => p.id === "job_status")?.options ?? []).map((o) => o.name).filter((n) => !["Eingang", "Offen", "Rückfrage", "Fehlgeschlagen"].includes(n));
      const statuses = jiraStatuses();
      return {
        title: t("Jira columns"),
        intro: t("Pick for each column of this board the Jira column (status) the ticket belongs in while the job is there. When the job is further than Jira, the card offers “Move in Jira to …” — or, switched on below, Zeff moves it by itself as the job changes column (only forward). A job with no ticket in Jira offers “Create in Jira” instead — only your click makes one. A column without one: nothing happens in Jira."),
        submit: t("Save"),
        fields: [
          {
            name: "auto",
            label: t("Jira follows the board"),
            type: "select" as const,
            value: d.schema.agents?.jiraAuto ? "on" : "",
            options: [
              { value: "", label: t("Offered on the card — you click") },
              { value: "on", label: t("By itself when the job changes column") },
            ],
          },
          ...columns.map((c) => ({
            name: `c:${c}`,
            label: c,
            type: "select" as const,
            value: map[c] ?? "",
            options: [{ value: "", label: t("— none —") }, ...[...new Set([...statuses, ...(map[c] ? [map[c]] : [])])].map((x) => ({ value: x, label: x }))],
          })),
        ],
      };
    },
    send: async (dbId, values) => {
      const d = getDatabase(dbId);
      if (!d) return;
      const jira = Object.fromEntries(Object.entries(values).flatMap(([k, v]) => (k.startsWith("c:") && v.trim() ? [[k.slice(2), v.trim()]] : [])));
      const { jira: _was, jiraAuto: _auto, ...rest } = { parallel: 1, perDay: 20, ...(d.schema.agents ?? {}) };
      updateSchema(dbId, { ...d.schema, agents: { ...rest, ...(Object.keys(jira).length ? { jira } : {}), ...(values.auto === "on" ? { jiraAuto: true as const } : {}) } });
      return t("The Jira columns are set.");
    },
  },
]);

/** The statuses Jira's tickets here have (the columns of its boards), most used first. */
function jiraStatuses(): string[] {
  try {
    return (getSqlite().prepare("select status, count(*) n from jira_tickets where status is not null and status != '' group by status order by n desc").all() as { status: string }[]).map((r) => r.status);
  } catch {
    return [];
  }
}
