import fs from "node:fs";
import path from "node:path";
import { extensionPoint } from "@/lib/plugin-kit/extension-point";
import type { FlowAction } from "./actions";
import type { FieldSpec } from "./types";

/**
 * The rules an organization asks of the people who work there and of the tools they use — and Zeff's own checks of them. The rules are a
 * file beside Zeff, `compliance.yaml` at its root (or where ZEFF_COMPLIANCE_FILE says; none: there are no rules). A rule with a `check`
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
  const y = (parse(fs.readFileSync(file, "utf8")) ?? {}) as Record<string, unknown>;
  const cats = y.categories && typeof y.categories === "object" && !Array.isArray(y.categories) ? (y.categories as Record<string, unknown>) : {};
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
    categories: Object.entries(cats).map(([id, v]) => ({ id, label: str(v, 100) || id })),
    rules,
  };
  read = { file, mtime, rules: rf };
  return rf;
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
      "The rules of compliance.yaml beside Zeff (none: there = false), by category, each with its mark: ok (its checks hold, or you ticked it), fail (a check doesn't hold, and why), open (Zeff can't check it and you haven't ticked it). A check is an action a view may do by itself and where its answer holds.",
    input: [f("marks", "boolean", { help: "false: only whether there are rules and how many — none checked (quick)" })],
    output: "{ there, company, updated, setup: [{ key, text }], categories: [{ id, label, count, failing, open, rules: [{ id, title, rule, quote, note, link, sources, checked, state, how, why, ticked }] }], count, ok, failing, open, all }",
    run: async (i) => {
      const rf = await rulesFile();
      if (!rf) return { there: false, file: path.basename(complianceFile()), categories: [], count: 0, ok: 0, failing: 0, open: 0, all: false };
      if (i.marks === false || i.marks === "false") return { there: rf.rules.length > 0, file: path.basename(complianceFile()), company: rf.company, updated: rf.updated, version: rf.version, count: rf.rules.length };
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
      return { there: true, file: path.basename(complianceFile()), company: rf.company, updated: rf.updated, version: rf.version, setup: rf.setup, categories, count: marked.length, ok: count("ok"), failing: count("fail"), open: count("open"), all: count("ok") === marked.length };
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
      const r = (await rulesFile())?.rules.find((x) => x.id === id);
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
