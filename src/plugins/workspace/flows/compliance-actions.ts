import fs from "node:fs";
import path from "node:path";
import { extensionPoint } from "@/lib/plugin-kit/extension-point";
import type { FlowAction } from "./actions";
import type { FieldSpec } from "./types";

/**
 * The rules an organization asks of the people who work there and of the tools they use — and Zeff's own checks of them. The rules are
 * this account's — gathered (the Compliance plugin's flow reads them from Confluence, the AI writes them down, compliance.save keeps them) —,
 * else a file beside Zeff, `compliance.yaml` at its root (or where ZEFF_COMPLIANCE_FILE says; none: there are no rules). A rule with a `check`
 * is asked by Zeff — an action a view may do by itself and where its answer holds, as a plugin's probe (`{ do, with, is }`, a list: each
 * must hold) —, one without is ticked by you, and the tick stays. Reading the rules never does more than a view may do by itself
 * (os/rights.ts), so a rules file can't make Zeff do anything. And two reads such checks ask: which AI does Zeff's work (`ai.providers`),
 * whether a stored credential can reach it (`ai.guard`). A plugin shows them (the Compliance plugin: a shield in the header — manifest
 * headerItems). Server only.
 */

const f = (name: string, type: FieldSpec["type"], extra: Partial<FieldSpec> = {}): FieldSpec => ({ name, type, ...extra });
const str = (v: unknown, max = 4000): string => (typeof v === "string" ? v.trim().slice(0, max) : typeof v === "number" ? String(v) : "");

/** Where the rules are. */
export const complianceFile = (): string => process.env.ZEFF_COMPLIANCE_FILE?.trim() || path.join(/*turbopackIgnore: true*/ process.cwd(), "compliance.yaml");
const TICKS = "compliance.ticks";

type Check = { do: string; with?: Record<string, unknown>; is: string };
type Source = { title: string; url: string; updated: string };
export type ComplianceRule = { id: string; category: string; title: string; rule: string; quote: string; note: string; link: string; sources: Source[]; checks: Check[] };
type RulesFile = { version: number; company: string; updated: string; setup: { key: string; text: string }[]; categories: { id: string; label: string }[]; rules: ComplianceRule[] };

const asChecks = (v: unknown): Check[] =>
  (Array.isArray(v) ? v : v ? [v] : []).flatMap((c) => {
    const o = c && typeof c === "object" ? (c as Record<string, unknown>) : null;
    return o && str(o.do) && str(o.is) ? [{ do: str(o.do, 80), is: str(o.is, 200), ...(o.with && typeof o.with === "object" && !Array.isArray(o.with) ? { with: o.with as Record<string, unknown> } : {}) }] : [];
  });

/** Rules as written (the file's YAML, what the AI gathered) → the rules: each with an id and a title, an id once; categories as { id: label } or [{ id, label }]. */
export function normalizeRules(y: Record<string, unknown>): RulesFile {
  const cats: [string, unknown][] = Array.isArray(y.categories)
    ? (y.categories as unknown[]).flatMap((c) => (c && typeof c === "object" && str((c as { id?: unknown }).id) ? [[str((c as { id: unknown }).id, 60), (c as { label?: unknown }).label] as [string, unknown]] : []))
    : y.categories && typeof y.categories === "object"
      ? Object.entries(y.categories as Record<string, unknown>)
      : [];
  const setup = y.setup && typeof y.setup === "object" && !Array.isArray(y.setup) ? (y.setup as Record<string, unknown>) : {};
  const seen = new Set<string>();
  const rules = (Array.isArray(y.rules) ? y.rules : []).flatMap((r): ComplianceRule[] => {
    const o = r && typeof r === "object" ? (r as Record<string, unknown>) : null;
    const id = o ? str(o.id, 80) : "";
    if (!o || !id || seen.has(id) || !str(o.title)) return [];
    seen.add(id);
    const sources = (Array.isArray(o.sources) ? o.sources : []).flatMap((s) => {
      const x = s && typeof s === "object" ? (s as Record<string, unknown>) : null;
      return x && str(x.url) ? [{ title: str(x.title, 200) || str(x.url, 200), url: str(x.url, 600), updated: str(x.updated, 20) }] : [];
    });
    return [{ id, category: str(o.category, 60) || "other", title: str(o.title, 300), rule: str(o.rule), quote: str(o.quote), note: str(o.note), link: str(o.link, 600), sources, checks: asChecks(o.check) }];
  });
  const rf: RulesFile = {
    version: Number(y.version) || 1,
    company: str(y.company, 200),
    updated: str(y.updated, 20),
    setup: Object.entries(setup).map(([key, v]) => ({ key, text: str(v, 600) })),
    categories: cats.map(([id, v]) => ({ id, label: str(v, 100) || id })),
    rules,
  };
  return rf;
}

/** What gathered rules are kept as (this account's preference): the rules and where and when they came from. */
const KEPT = "compliance.rules";
type Kept = { rules: Record<string, unknown>; from: string; at: string };

/** The rules file read (its YAML: anchors and all), kept until it changes. A file that can't be read throws why. */
let read: { file: string; mtime: number; rules: RulesFile } | null = null;
async function rulesFile(): Promise<RulesFile | null> {
  const file = complianceFile();
  let mtime: number;
  try {
    mtime = fs.statSync(file).mtimeMs;
  } catch {
    return null;
  }
  if (read && read.file === file && read.mtime === mtime) return read.rules;
  const { parse } = await import("yaml");
  const rf = normalizeRules((parse(fs.readFileSync(file, "utf8")) ?? {}) as Record<string, unknown>);
  read = { file, mtime, rules: rf };
  return rf;
}

/** The rules in force: this account's when it gathered some, else the file's. */
async function currentRules(): Promise<{ rules: RulesFile; from: string; at: string; own: boolean } | null> {
  const { getPref } = await import("@/lib/prefs");
  const kept = getPref<Kept | null>(KEPT, null);
  if (kept?.rules) {
    const rules = normalizeRules(kept.rules);
    if (rules.rules.length) return { rules, from: kept.from, at: kept.at, own: true };
  }
  const file = await rulesFile();
  return file ? { rules: file, from: path.basename(complianceFile()), at: file.updated, own: false } : null;
}

/** What a rule's mark is: "ok" (its checks hold, or you ticked it), "fail" (a check doesn't hold — `why`), "open" (no check, not ticked). */
export type RuleState = { state: "ok" | "fail" | "open"; how: "checked" | "ticked" | "none"; why?: string; ticked?: string };

async function stateOf(r: ComplianceRule, ticks: Record<string, string>, asked: Map<string, Promise<{ ok: boolean; why?: string }>>): Promise<RuleState> {
  if (!r.checks.length) return ticks[r.id] ? { state: "ok", how: "ticked", ticked: ticks[r.id] } : { state: "open", how: "none" };
  const { doViewAction, holds } = await import("./view-actions");
  const results = await Promise.all(
    r.checks.map((c) => {
      // (the same check of several rules asked once)
      const key = JSON.stringify([c.do, c.with ?? {}, c.is]);
      let p = asked.get(key);
      if (!p) {
        p = (async () => {
          try {
            const answer = await doViewAction(c.do, c.with ?? {}, { auto: true });
            if (holds(answer, c.is)) return { ok: true };
            // (an answer that says why in words of its own: that, else which check)
            const said = answer && typeof answer === "object" && typeof (answer as { why?: unknown }).why === "string" ? (answer as { why: string }).why : "";
            return { ok: false, why: said || `${c.do}: “${c.is}” doesn't hold` };
          } catch (e) {
            return { ok: false, why: `${c.do}: ${e instanceof Error ? e.message : String(e)}` };
          }
        })();
        asked.set(key, p);
      }
      return p;
    }),
  );
  const bad = results.find((x) => !x.ok);
  return bad ? { state: "fail", how: "checked", why: bad.why } : { state: "ok", how: "checked" };
}

export const COMPLIANCE_ACTIONS: FlowAction[] = [
  {
    name: "compliance.rules",
    view: "auto",
    group: "compliance",
    label: "Compliance: the rules and their marks",
    summary:
      "The rules in force — this account's (gathered from Confluence: compliance.save), else compliance.yaml beside Zeff; none: there = false — by category, each with its mark: ok (its checks hold, or you ticked it), fail (a check doesn't hold, and why), open (Zeff can't check it and you haven't ticked it). A check is an action a view may do by itself and where its answer holds.",
    input: [f("marks", "boolean", { help: "false: only whether there are rules, how many and their ids — none checked (quick)" })],
    output: "{ there, from, at, own, company, updated, setup: [{ key, text }], categories: [{ id, label, count, failing, open, rules: [{ id, title, rule, quote, note, link, sources, checked, state, how, why, ticked }] }], count, ok, failing, open, all }",
    run: async (i) => {
      const cur = await currentRules();
      if (!cur) return { there: false, from: "", at: "", own: false, file: path.basename(complianceFile()), categories: [], ids: [], count: 0, ok: 0, failing: 0, open: 0, all: false };
      const rf = cur.rules;
      const head = { there: rf.rules.length > 0, from: cur.from, at: cur.at, own: cur.own, company: rf.company, updated: rf.updated, version: rf.version };
      if (i.marks === false || i.marks === "false") return { ...head, count: rf.rules.length, ids: rf.rules.map((r) => ({ id: r.id, title: r.title })) };
      const { getPref } = await import("@/lib/prefs");
      const ticks = getPref<Record<string, string>>(TICKS, {});
      const asked = new Map<string, Promise<{ ok: boolean; why?: string }>>();
      // (every rule with each field — a view asks them: why and ticked empty where there is none)
      const marked = await Promise.all(rf.rules.map(async (r) => ({ ...r, checks: undefined, checked: r.checks.length > 0, why: "", ticked: "", ...(await stateOf(r, ticks, asked)) })));
      const order = [...rf.categories.map((c) => c.id), ...new Set(marked.map((r) => r.category).filter((c) => !rf.categories.some((x) => x.id === c)))];
      const categories = order
        .map((id) => {
          const rules = marked.filter((r) => r.category === id);
          return { id, label: rf.categories.find((c) => c.id === id)?.label ?? id, rules, count: rules.length, failing: rules.filter((r) => r.state === "fail").length, open: rules.filter((r) => r.state === "open").length };
        })
        .filter((c) => c.rules.length);
      const count = (s: RuleState["state"]) => marked.filter((r) => r.state === s).length;
      return { ...head, setup: rf.setup, categories, count: marked.length, checked: marked.filter((r) => r.checked).length, ok: count("ok"), failing: count("fail"), open: count("open"), all: count("ok") === marked.length };
    },
  },
  {
    name: "compliance.tick",
    view: "click",
    group: "compliance",
    label: "Compliance: a rule ticked as followed",
    summary: "You follow a rule Zeff can't check (a course done, a contract read): ticked, and the tick stays — on: false takes it back. A rule Zeff checks can't be ticked.",
    input: [f("id", "text", { required: true, help: "The rule's id" }), f("on", "boolean", { help: "false: the tick taken back" })],
    output: "{ id, ticked }",
    writes: true,
    needs: ["api"],
    run: async (i) => {
      const id = str(i.id, 80);
      const r = (await currentRules())?.rules.rules.find((x) => x.id === id);
      if (!r) throw new Error(`There is no rule “${id}”.`);
      if (r.checks.length) throw new Error(`Zeff checks “${r.title}” itself — it can't be ticked.`);
      const { getPref, setPref } = await import("@/lib/prefs");
      const ticks = { ...getPref<Record<string, string>>(TICKS, {}) };
      if (i.on === false || i.on === "false") delete ticks[id];
      else ticks[id] = new Date().toISOString();
      setPref(TICKS, ticks);
      return { id, ticked: ticks[id] ?? null };
    },
  },
  {
    name: "compliance.checks",
    view: "auto",
    group: "compliance",
    label: "Compliance: the checks a rule may have",
    summary:
      "What Zeff can check of a rule itself — each a check to copy into a rule (do, with, is) and what it shows: which AI does Zeff's work, that no credential reaches an AI. For the AI that writes the rules down (the Compliance plugin's gathering flow).",
    input: [],
    output: "{ list: [{ do, with, is, what }], providers }",
    run: async () => ({
      list: [
        { do: "ai.providers", with: { only: "copilot" }, is: "ok", what: "Every AI task of Zeff runs on that one AI — the approved tool. only: copilot, claude, codex or local (the one the rules approve)." },
        { do: "ai.guard", with: {}, is: "ok", what: "No stored password, token or key reaches an AI: each is cut out of every prompt (the local AI's too)." },
      ],
      providers: ["copilot", "claude", "codex", "local"],
    }),
  },
  {
    name: "compliance.save",
    group: "compliance",
    label: "Compliance: the rules kept",
    summary:
      "Rules written down (by the AI from Confluence pages, or by hand) kept as this account's — they are in force from now on, over compliance.yaml; the ticks stay with the ids. Shape: { company, categories: [{ id, label }], rules: [{ id, category, title, rule, quote, note, link, check: [{ do, with, is }], sources: [{ title, url, updated }] }] }. A check Zeff can't ask by itself (not an action a view may do alone) is left out. rules: [] forgets them.",
    input: [f("rules", "json", { required: true, help: "{ company, categories, rules: [...] }" }), f("from", "text", { help: "Where they came from (Confluence)" })],
    output: "{ count, checked, dropped, categories }",
    writes: true,
    needs: ["api"],
    run: async (i) => {
      const raw = (typeof i.rules === "string" ? JSON.parse(i.rules) : i.rules) as Record<string, unknown> | unknown[] | null;
      const given = Array.isArray(raw) ? { rules: raw } : raw && typeof raw === "object" ? raw : null;
      if (!given) throw new Error("rules: { company, categories, rules: [...] }.");
      const { viewMay } = await import("@/os/rights");
      let dropped = 0;
      const rules = (Array.isArray(given.rules) ? given.rules : []).slice(0, 200).map((r) => {
        if (!r || typeof r !== "object") return r;
        const o = r as Record<string, unknown>;
        const checks = asChecks(o.check ?? o.checks);
        const fine = checks.filter((c) => viewMay(c.do, "view"));
        dropped += checks.length - fine.length;
        return { ...o, check: fine };
      });
      const cleaned = { ...given, rules, updated: str(given.updated, 20) || new Date().toISOString().slice(0, 10) };
      const rf = normalizeRules(cleaned);
      const { setPref } = await import("@/lib/prefs");
      if (!rf.rules.length) {
        setPref(KEPT, null);
        return { count: 0, checked: 0, dropped, categories: 0 };
      }
      setPref(KEPT, { rules: cleaned, from: str(i.from, 100) || "by hand", at: new Date().toISOString() } satisfies Kept);
      return { count: rf.rules.length, checked: rf.rules.filter((r) => r.checks.length).length, dropped, categories: rf.categories.length };
    },
  },
  {
    name: "ai.providers",
    view: "auto",
    group: "ai",
    label: "AI: which AI does the work",
    summary:
      "Which AI each of Zeff's AI tasks runs on (Settings → AI: each task's own, or the default), the plugins' AI tasks and the agents too; with the local AI kept for prompts with secret lines, that as well. only: the one AI they all must be — ok says whether they are.",
    input: [f("only", "text", { help: "copilot, claude, codex or local: ok only when every task runs on it" })],
    output: "{ tasks: [{ id, label, provider }], providers, ok, why }",
    run: async (i) => {
      const { isInstalled } = await import("@/plugins/state");
      const { aiChoice } = await import("@/lib/ai");
      const ids: { id: string; label: string }[] = [];
      if (isInstalled("llm")) {
        const { LLM_TASKS } = await import("@/plugins/llm/tasks");
        const { pluginAiTasks } = await import("@/plugins/llm/plugin-tasks");
        ids.push(...LLM_TASKS.map((x) => ({ id: x.id as string, label: x.label })), ...pluginAiTasks().map((x) => ({ id: x.id, label: x.label })));
      }
      const tasks = isInstalled("llm")
        ? await (async () => {
            const { llmChoice, keepsSecretsLocal } = await import("@/plugins/llm/run");
            const out = ids.map((x) => ({ ...x, provider: llmChoice(x.id as never).provider as string }));
            if (keepsSecretsLocal()) out.push({ id: "secret-prompts", label: "Prompts with secret lines", provider: "local" });
            return out;
          })()
        : [{ id: "default", label: "Default", provider: aiChoice().provider as string }];
      const providers = [...new Set(tasks.map((x) => x.provider))].sort();
      const only = str(i.only, 20).toLowerCase();
      const elsewhere = only ? tasks.filter((x) => x.provider !== only) : [];
      const why = elsewhere.length ? `Not on ${only}: ${elsewhere.slice(0, 5).map((x) => `${x.label} (${x.provider})`).join(", ")}${elsewhere.length > 5 ? ` and ${elsewhere.length - 5} more` : ""} — Settings → AI` : undefined;
      return { tasks, providers, ...(only ? { only } : {}), ok: !elsewhere.length, ...(why ? { why } : {}) };
    },
  },
  {
    name: "ai.guard",
    view: "auto",
    group: "ai",
    label: "AI: no credential reaches it",
    summary:
      "Whether the passwords, tokens and keys Zeff keeps (Settings → Secrets, .env, the flows' secrets, the plugins' secret settings) are cut out of every prompt before it goes to an AI (the local one too). Says how many — never one of them. ok: each is cut; tooShort: those under 6 characters, which can't be told from ordinary words.",
    input: [],
    output: "{ ok, credentials, cut, tooShort, where, why }",
    run: async () => {
      const { credentialTexts, cutCredentials, MIN_CREDENTIAL } = await import("@/plugins/credentials");
      const all = credentialTexts();
      const long = all.filter((c) => c.length >= MIN_CREDENTIAL);
      // (each tried in a prompt of its own: cut, or not)
      const cut = long.filter((c) => !cutCredentials(`Bitte prüfe: ${c} — danke.`).includes(c)).length;
      const tooShort = all.length - long.length;
      const why = cut < long.length ? `${long.length - cut} of ${long.length} credentials aren't cut out of a prompt` : tooShort ? `${tooShort} stored credential(s) shorter than ${MIN_CREDENTIAL} characters can't be told from ordinary words — make them longer (Settings → Secrets)` : undefined;
      return { ok: !why, credentials: all.length, cut, tooShort, where: ["every AI task (llm/run.ts)", "the Workspace's agents (routine-agent.ts)"], ...(why ? { why } : {}) };
    },
  },
];

extensionPoint<FlowAction[]>("workspace.flowActions").contribute("core:compliance", COMPLIANCE_ACTIONS);
