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

/**
 * Checks matched to rules after they were written down (compliance.attach — when Zeff learned checks since): rule id → its checks, for a
 * rule without checks of its own; `key`: the checks Zeff had and the rules then (matchKey) — another key: matched again.
 */
const MATCHED = "compliance.matched";
type Matched = { key: string; at: string; checks: Record<string, Check[]> };

/** The rules in force: this account's when it gathered some, else the file's — a rule without checks of its own with those matched to it. */
async function currentRules(): Promise<{ rules: RulesFile; from: string; at: string; own: boolean; mine: Set<string> } | null> {
  const { getPref } = await import("@/lib/prefs");
  const kept = getPref<Kept | null>(KEPT, null);
  let cur: { rules: RulesFile; from: string; at: string; own: boolean } | null = null;
  if (kept?.rules) {
    const rules = normalizeRules(kept.rules);
    if (rules.rules.length) cur = { rules, from: kept.from, at: kept.at, own: true };
  }
  if (!cur) {
    const file = await rulesFile();
    cur = file ? { rules: file, from: path.basename(complianceFile()), at: file.updated, own: false } : null;
  }
  if (!cur) return null;
  // (mine: the rules with checks of their own — as written down)
  const mine = new Set(cur.rules.rules.filter((r) => r.checks.length).map((r) => r.id));
  const m = getPref<Matched | null>(MATCHED, null)?.checks ?? {};
  const rules = cur.rules.rules.map((r) => (r.checks.length || !m[r.id]?.length ? r : { ...r, checks: asChecks(m[r.id]) }));
  return { ...cur, rules: { ...cur.rules, rules }, mine };
}

/** The checks Zeff can make — compliance.checks' list. */
const CHECKS = [
  { do: "ai.providers", with: { only: "copilot" }, is: "ok", what: "Every AI task of Zeff runs on that one AI — the approved tool. only: copilot, claude, codex or local (the one the rules approve)." },
  { do: "ai.guard", with: {}, is: "ok", what: "No stored password, token or key reaches an AI: each is cut out of every prompt (the local AI's too)." },
  { do: "ai.reach", with: { systems: "gitlab, jira, confluence" }, is: "ok", what: "No AI agent reaches these systems through Zeff (agent routines, a board's agents, AI workers, an AI on Zeff's MCP) — for a rule that keeps AI agents away from internal systems; name only the systems the rule names." },
  { do: "ai.unattended", with: {}, is: "ok", what: "No code gets into a repository or a deployment without the person's click: AI agents work in worktrees of their own, pushing and merging are a click — no flow pushes or merges by itself, no AI worker may push by itself — for a rule that AI must not change code (or deploy) on its own." },
  { do: "ai.instructions", with: { says: "Never hardcode or commit secrets — refer to them through environment variables or a secrets store." }, is: "ok", what: "Every AI agent is told this — Zeff's house rules for its workers and the AGENTS.md of each repository: for a rule an AI has to keep while it works (secrets, code it may not write …); says: the rule in the words to tell the agents (a fix adds them where they're missing)." },
  { do: "secrets.written", with: {}, is: "ok", what: "No stored password, token or key is written out in Zeff's own code (flows, lambdas, blocks, views, plugins) — for a rule against hardcoded or committed secrets." },
];

/** The rules without checks of their own, and the checks Zeff has, as one key: when it changes, they are matched again. */
async function matchKey(rules: ComplianceRule[], mine: Set<string>): Promise<string> {
  const { createHash } = await import("node:crypto");
  const open = rules.filter((r) => !mine.has(r.id)).map((r) => [r.id, r.title, r.rule]);
  return createHash("sha256").update(JSON.stringify([CHECKS.map((c) => [c.do, c.with, c.is]), open])).digest("hex").slice(0, 16);
}

/** Whether the rules without checks of their own were matched against the checks Zeff has now (none such: they were). */
async function matchedNow(cur: { rules: RulesFile; mine: Set<string> }): Promise<boolean> {
  if (cur.rules.rules.every((r) => cur.mine.has(r.id))) return true;
  const { getPref } = await import("@/lib/prefs");
  return getPref<Matched | null>(MATCHED, null)?.key === (await matchKey(cur.rules.rules, cur.mine));
}

/**
 * What a rule's mark is: "ok" (its checks hold, or you ticked it), "fail" (a check doesn't hold — `why`; `fix`: what Zeff can do to put it
 * right, when the check's answer says), "open" (no check, not ticked). (Not `state`: in a view that is the view's own state.)
 */
export type RuleState = { mark: "ok" | "fail" | "open"; how: "checked" | "ticked" | "none"; why?: string; ticked?: string; fix?: string; /** What Zeff looked at, each with whether it holds — the checks' own lines. */ verified?: Verified[] };

/** One thing a check looked at, in words, and whether it holds ("All 55 AI tasks run on GitHub Copilot CLI"). A check's answer gives them as `verified`. */
export type Verified = { ok: boolean; text: string };
const verifiedOf = (answer: unknown): Verified[] | null => {
  const v = answer && typeof answer === "object" ? (answer as { verified?: unknown }).verified : null;
  return Array.isArray(v) ? v.flatMap((x) => (x && typeof x === "object" && str((x as { text?: unknown }).text) ? [{ ok: (x as { ok?: unknown }).ok === true, text: str((x as { text: unknown }).text, 400) }] : [])).slice(0, 20) : null;
};

/** How to put a check right, as its answer says (`fix: { do, with, label }`) — only an action a click may do. */
type Fix = { do: string; with: Record<string, unknown>; label: string };
async function fixOf(answer: unknown): Promise<Fix | null> {
  const o = answer && typeof answer === "object" ? (answer as { fix?: unknown }).fix : null;
  const x = o && typeof o === "object" ? (o as Record<string, unknown>) : null;
  if (!x || !str(x.do)) return null;
  const { viewMay } = await import("@/os/rights");
  if (!viewMay(str(x.do, 80), "click")) return null;
  return { do: str(x.do, 80), with: x.with && typeof x.with === "object" && !Array.isArray(x.with) ? (x.with as Record<string, unknown>) : {}, label: str(x.label, 80) || "Put it right" };
}

type Asked = { ok: boolean; why?: string; fix?: Fix | null; verified: Verified[] };
async function askCheck(c: Check): Promise<Asked> {
  const { doViewAction, holds } = await import("./view-actions");
  try {
    const answer = await doViewAction(c.do, c.with ?? {}, { auto: true });
    const ok = holds(answer, c.is);
    // (what it looked at, in its own words — else the check itself)
    const verified = verifiedOf(answer) ?? [{ ok, text: `${c.do}: ${c.is}` }];
    if (ok) return { ok: true, verified };
    // (an answer that says why in words of its own: that, else which check)
    const said = answer && typeof answer === "object" && typeof (answer as { why?: unknown }).why === "string" ? (answer as { why: string }).why : "";
    return { ok: false, why: said || `${c.do}: “${c.is}” doesn't hold`, fix: await fixOf(answer), verified };
  } catch (e) {
    const why = `${c.do}: ${e instanceof Error ? e.message : String(e)}`;
    return { ok: false, why, verified: [{ ok: false, text: why }] };
  }
}

async function stateOf(r: ComplianceRule, ticks: Record<string, string>, asked: Map<string, Promise<Asked>>): Promise<RuleState> {
  if (!r.checks.length) return ticks[r.id] ? { mark: "ok", how: "ticked", ticked: ticks[r.id] } : { mark: "open", how: "none" };
  const results = await Promise.all(
    r.checks.map((c) => {
      // (the same check of several rules asked once)
      const key = JSON.stringify([c.do, c.with ?? {}, c.is]);
      let p = asked.get(key);
      if (!p) asked.set(key, (p = askCheck(c)));
      return p;
    }),
  );
  const verified = results.flatMap((x) => x.verified);
  const bad = results.filter((x) => !x.ok);
  if (!bad.length) return { mark: "ok", how: "checked", verified };
  // (put right only when every check that doesn't hold says how)
  const fixes = bad.map((x) => x.fix).filter((x): x is Fix => !!x);
  return { mark: "fail", how: "checked", why: bad.map((x) => x.why).filter(Boolean).join(" · "), verified, ...(fixes.length === bad.length ? { fix: fixes.map((x) => x.label).join(" · ") } : {}) };
}

/** Zeff's MCP tools that read or write GitLab's merge requests, and those that read the (Jira) tickets. */
const GITLAB_TOOLS = ["mr_comments", "mr_reply_draft", "mr_comment", "mr_reply", "mr_resolve"];
const JIRA_TOOLS = ["list_todos", "todo_context", "ticket_brief", "workspace_tickets_for_me", "workspace_board_filter"];

/** The systems a flow action reaches by its name (gitlab.*, jira.*, confluence.*). */
const SYSTEMS_OF = (action: string): string[] => {
  const m = /^(gitlab|jira|confluence)\./.exec(action);
  return m ? [m[1]] : [];
};

/** Which of these are connected here: Jira (its address), GitLab (an address of the account's or the .env's), Confluence (its address). */
async function connectedSystems(want: string[]): Promise<string[]> {
  const out: string[] = [];
  const { getSecret } = await import("@/kernel/secrets");
  const has = (k: string) => {
    try {
      return /^https?:\/\//i.test(getSecret(k));
    } catch {
      return false;
    }
  };
  for (const s of want) {
    if (s === "confluence" && has("CONFLUENCE_URL")) out.push(s);
    else if (s === "jira" && has("JIRA_URL")) out.push(s);
    else if (s === "gitlab") {
      try {
        const { gitlabAddress } = await import("@/lib/gitlab/store");
        if (gitlabAddress().from !== "default" || has("GITLAB_URL")) out.push(s);
      } catch {
        /* (no GitLab here) */
      }
    }
  }
  return out;
}

/** The house rules every AI worker gets (Work), as they are now. */
async function workerRules(): Promise<string> {
  try {
    return (await import("@/lib/work/store")).getWorkSettings().instructions ?? "";
  } catch {
    return "";
  }
}

/** The AGENTS.md of each repository Zeff knows whose folder is here (text null: it has none). */
async function agentsFiles(): Promise<{ repo: string; file: string; text: string | null }[]> {
  let repos: { name: string; path: string; ok: boolean }[];
  try {
    repos = (await import("@/lib/repos")).listRepos();
  } catch {
    return [];
  }
  return repos
    .filter((r) => r.ok)
    .slice(0, 50)
    .map((r) => {
      const file = path.join(r.path, "AGENTS.md");
      let text: string | null = null;
      try {
        text = fs.readFileSync(file, "utf8");
      } catch {
        /* (none) */
      }
      return { repo: r.name, file, text };
    });
}

/** Words compared as words: case, spaces, quotes, dashes and the end's punctuation aside. */
const plainWords = (s: string): string => s.toLowerCase().replace(/[“”„"'‘’]/g, "").replace(/[–—]/g, "-").replace(/\s+/g, " ").replace(/[\s.!;:]+$/, "").trim();

/** Which AI each of Zeff's AI tasks runs on now (the plugins' too; the local AI for prompts with secret lines, when it keeps them). */
async function aiTasksNow(): Promise<{ id: string; label: string; provider: string }[]> {
  const { isInstalled } = await import("@/plugins/state");
  if (!isInstalled("llm")) {
    const { aiChoice } = await import("@/lib/ai");
    return [{ id: "default", label: "Default", provider: aiChoice().provider as string }];
  }
  const { LLM_TASKS } = await import("@/plugins/llm/tasks");
  const { pluginAiTasks } = await import("@/plugins/llm/plugin-tasks");
  const { llmChoice, keepsSecretsLocal } = await import("@/plugins/llm/run");
  const ids = [...LLM_TASKS.map((x) => ({ id: x.id as string, label: x.label })), ...pluginAiTasks().map((x) => ({ id: x.id, label: x.label }))];
  const out = ids.map((x) => ({ ...x, provider: llmChoice(x.id as never).provider as string }));
  if (keepsSecretsLocal()) out.push({ id: "secret-prompts", label: "Prompts with secret lines", provider: "local" });
  return out;
}

export const COMPLIANCE_ACTIONS: FlowAction[] = [
  {
    name: "compliance.rules",
    view: "auto",
    group: "compliance",
    label: "Compliance: the rules and their marks",
    summary:
      "The rules in force — this account's (gathered from Confluence: compliance.save), else compliance.yaml beside Zeff; none: there = false — by category, each with its mark: ok (its checks hold, or you ticked it), fail (a check doesn't hold, and why; fix: what Zeff can do to put it right — compliance.fix), open (Zeff can't check it and you haven't ticked it). A check is an action a view may do by itself and where its answer holds.",
    input: [f("marks", "boolean", { help: "false: only whether there are rules, how many and their ids, and the rules to match — none checked (quick)" })],
    output:
      "{ there, from, at, own, company, updated, setup: [{ key, text }], categories: [{ id, label, count, failing, open, rules: [{ id, title, rule, quote, note, link, sources, checked, mark, how, why, ticked, fix, verified: [{ ok, text }] }] }], count, ok, failing, open, fixable, all, matched } — marks: false: { there, count, ids: [{ id, title }], toMatch: [{ id, category, title, rule }], matched }",
    run: async (i) => {
      const cur = await currentRules();
      if (!cur) return { there: false, from: "", at: "", own: false, file: path.basename(complianceFile()), categories: [], ids: [], toMatch: [], count: 0, ok: 0, failing: 0, open: 0, fixable: 0, all: false, matched: true };
      const rf = cur.rules;
      // (matched: the rules without checks of their own were matched against the checks Zeff has now — compliance.attach; else a flow
      // may match them: toMatch)
      const head = { there: rf.rules.length > 0, from: cur.from, at: cur.at, own: cur.own, company: rf.company, updated: rf.updated, version: rf.version, matched: await matchedNow(cur) };
      if (i.marks === false || i.marks === "false")
        return { ...head, count: rf.rules.length, ids: rf.rules.map((r) => ({ id: r.id, title: r.title })), toMatch: rf.rules.filter((r) => !cur.mine.has(r.id)).map((r) => ({ id: r.id, category: r.category, title: r.title, rule: r.rule })) };
      const { getPref } = await import("@/lib/prefs");
      const ticks = getPref<Record<string, string>>(TICKS, {});
      const asked = new Map<string, Promise<Asked>>();
      // (every rule with each field — a view asks them: why, ticked and fix empty where there is none)
      const marked = await Promise.all(rf.rules.map(async (r) => ({ ...r, checks: undefined, checked: r.checks.length > 0, why: "", ticked: "", fix: "", verified: [] as Verified[], ...(await stateOf(r, ticks, asked)) })));
      const order = [...rf.categories.map((c) => c.id), ...new Set(marked.map((r) => r.category).filter((c) => !rf.categories.some((x) => x.id === c)))];
      const categories = order
        .map((id) => {
          const rules = marked.filter((r) => r.category === id);
          return { id, label: rf.categories.find((c) => c.id === id)?.label ?? id, rules, count: rules.length, failing: rules.filter((r) => r.mark === "fail").length, open: rules.filter((r) => r.mark === "open").length };
        })
        .filter((c) => c.rules.length);
      const count = (s: RuleState["mark"]) => marked.filter((r) => r.mark === s).length;
      return { ...head, setup: rf.setup, categories, count: marked.length, checked: marked.filter((r) => r.checked).length, ok: count("ok"), failing: count("fail"), open: count("open"), fixable: marked.filter((r) => r.fix).length, all: count("ok") === marked.length };
    },
  },
  {
    name: "compliance.fix",
    view: "click",
    group: "compliance",
    label: "Compliance: a rule put right",
    summary:
      "A rule Zeff checks and that isn't kept, put right the way its checks' answers say (their fix — an action a click may do, such as every AI task onto the approved AI), then checked again. A rule Zeff can't put right says why.",
    input: [f("id", "text", { required: true, help: "The rule's id" })],
    output: "{ id, did: [what each fix did], mark, why, what }",
    writes: true,
    needs: ["api"],
    run: async (i) => {
      const id = str(i.id, 80);
      const r = (await currentRules())?.rules.rules.find((x) => x.id === id);
      if (!r) throw new Error(`There is no rule “${id}”.`);
      if (!r.checks.length) throw new Error(`Zeff can't check “${r.title}” — tick it once you follow it.`);
      const { doViewAction } = await import("./view-actions");
      const did: string[] = [];
      for (const c of r.checks) {
        const a = await askCheck(c);
        if (a.ok) continue;
        if (!a.fix) throw new Error(`Zeff can't put “${r.title}” right by itself: ${a.why ?? c.do}`);
        // (as a click of yours: os/rights.ts checks it once more)
        const out = await doViewAction(a.fix.do, a.fix.with);
        const what = out && typeof out === "object" && typeof (out as { what?: unknown }).what === "string" ? (out as { what: string }).what : a.fix.label;
        did.push(what);
      }
      const { getPref } = await import("@/lib/prefs");
      const now = await stateOf(r, getPref<Record<string, string>>(TICKS, {}), new Map());
      const { t } = await import("@/lib/i18n/server");
      return { id, did, mark: now.mark, why: now.why ?? "", what: did.length ? did.join(" · ") : t("“{title}” is kept already.", { title: r.title }) };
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
      "What Zeff can check of a rule itself — each a check to copy into a rule (do, with, is) and what it shows: which AI does Zeff's work, that no credential reaches an AI, that no AI agent reaches the company's systems or changes code by itself, that no secret is written into code. A rule may have several (each must hold). For the AI that writes the rules down (the Compliance plugin's gathering flow).",
    input: [],
    output: "{ list: [{ do, with, is, what }], providers }",
    run: async () => ({ list: CHECKS, providers: ["copilot", "claude", "codex", "local"] }),
  },
  {
    name: "compliance.attach",
    group: "compliance",
    label: "Compliance: checks matched to the rules",
    summary:
      "The checks Zeff can make (compliance.checks) matched to the rules that have none of their own — when Zeff learned checks since the rules were written down: they need not be gathered again. rules: [{ id, check: [{ do, with, is }] }] — a rule given no check, or left out, stays for you to tick; a check Zeff can't ask by itself is left out. Every such rule counts as matched against the checks Zeff has now (compliance.rules: matched) until they or the rules change.",
    input: [f("rules", "json", { required: true, help: "[{ id, check: [{ do, with, is }] }] — or { rules: [...] }" })],
    output: "{ attached, checks, dropped, what }",
    writes: true,
    needs: ["api"],
    run: async (i) => {
      const raw = (typeof i.rules === "string" ? JSON.parse(i.rules) : i.rules) as unknown;
      const list = Array.isArray(raw) ? raw : raw && typeof raw === "object" && Array.isArray((raw as { rules?: unknown }).rules) ? (raw as { rules: unknown[] }).rules : null;
      if (!list) throw new Error("rules: [{ id, check: [{ do, with, is }] }].");
      const cur = await currentRules();
      if (!cur) throw new Error("There are no rules to match.");
      const open = new Set(cur.rules.rules.filter((r) => !cur.mine.has(r.id)).map((r) => r.id));
      const { viewMay } = await import("@/os/rights");
      let dropped = 0;
      const checks: Record<string, Check[]> = {};
      for (const r of list.slice(0, 200)) {
        const o = r && typeof r === "object" ? (r as Record<string, unknown>) : null;
        const id = o ? str(o.id, 80) : "";
        if (!o || !open.has(id)) continue;
        const given = asChecks(o.check ?? o.checks);
        const fine = given.filter((c) => viewMay(c.do, "view"));
        dropped += given.length - fine.length;
        if (fine.length) checks[id] = fine;
      }
      const { setPref } = await import("@/lib/prefs");
      setPref(MATCHED, { key: await matchKey(cur.rules.rules, cur.mine), at: new Date().toISOString(), checks } satisfies Matched);
      const attached = Object.keys(checks).length;
      const { t } = await import("@/lib/i18n/server");
      return { attached, checks: Object.values(checks).reduce((n, x) => n + x.length, 0), dropped, what: attached ? t("Zeff checks {n} more rules itself.", { n: attached }) : t("Zeff can't check any more of the rules itself.") };
    },
  },
  {
    name: "compliance.save",
    group: "compliance",
    label: "Compliance: the rules kept",
    summary:
      "Rules written down (by the AI from Confluence pages, or by hand) kept as this account's — they are in force from now on, over compliance.yaml; the ticks stay with the ids. Shape: { company, categories: [{ id, label }], rules: [{ id, category, title, rule, quote, note, link, check: [{ do, with, is }], sources: [{ title, url, updated }] }] }. A check Zeff can't ask by itself (not an action a view may do alone) is left out. rules: [] forgets them.",
    input: [
      f("rules", "json", { required: true, help: "{ company, categories, rules: [...] }" }),
      f("from", "text", { help: "Where they came from (Confluence)" }),
      f("matched", "boolean", { help: "true: the checks were matched as the rules were written down (the AI had compliance.checks) — no matching after (compliance.attach)" }),
    ],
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
      // (checks matched to the rules before are the old rules': gone — matched now when the rules were written down with them)
      setPref(MATCHED, null);
      if (!rf.rules.length) {
        setPref(KEPT, null);
        return { count: 0, checked: 0, dropped, categories: 0 };
      }
      setPref(KEPT, { rules: cleaned, from: str(i.from, 100) || "by hand", at: new Date().toISOString() } satisfies Kept);
      if (i.matched === true || i.matched === "true") {
        const now = await currentRules();
        if (now) setPref(MATCHED, { key: await matchKey(now.rules.rules, now.mine), at: new Date().toISOString(), checks: {} } satisfies Matched);
      }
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
    output: "{ tasks: [{ id, label, provider }], providers, ok, why, fix: { do: ai.use, with: { provider }, label } when they don't }",
    run: async (i) => {
      const tasks = await aiTasksNow();
      const providers = [...new Set(tasks.map((x) => x.provider))].sort();
      const only = str(i.only, 20).toLowerCase();
      const elsewhere = only ? tasks.filter((x) => x.provider !== only) : [];
      const why = elsewhere.length ? `Not on ${only}: ${elsewhere.slice(0, 5).map((x) => `${x.label} (${x.provider})`).join(", ")}${elsewhere.length > 5 ? ` and ${elsewhere.length - 5} more` : ""} — Settings → AI` : undefined;
      const { AI_PROVIDERS, AI_PROVIDER_INFO } = await import("@/lib/ai/shared");
      const known = (AI_PROVIDERS as readonly string[]).includes(only);
      // (how to put it right: every task onto that one — ai.use, a click)
      const { t } = await import("@/lib/i18n/server");
      const fix = elsewhere.length && known ? { do: "ai.use", with: { provider: only }, label: t("Everything on {provider}", { provider: AI_PROVIDER_INFO[only as (typeof AI_PROVIDERS)[number]].label }) } : undefined;
      const name = (p: string) => ((AI_PROVIDERS as readonly string[]).includes(p) ? AI_PROVIDER_INFO[p as (typeof AI_PROVIDERS)[number]].label : p);
      const { aiChoice } = await import("@/lib/ai");
      const def = aiChoice().provider as string;
      const verified: Verified[] = only
        ? [
            elsewhere.length
              ? { ok: false, text: t("{n} of {m} AI tasks run on {provider} — {others}", { n: tasks.length - elsewhere.length, m: tasks.length, provider: name(only), others: `${elsewhere.slice(0, 4).map((x) => `${x.label} (${name(x.provider)})`).join(", ")}${elsewhere.length > 4 ? " …" : ""}` }) }
              : { ok: true, text: t("All {n} AI tasks run on {provider}", { n: tasks.length, provider: name(only) }) },
            { ok: def === only, text: t("The default AI (Settings → AI): {provider}", { provider: name(def) }) },
          ]
        : [{ ok: true, text: t("The AI tasks run on: {providers}", { providers: providers.map(name).join(", ") }) }];
      return { tasks, providers, ...(only ? { only } : {}), ok: !elsewhere.length, verified, ...(why ? { why } : {}), ...(fix ? { fix } : {}) };
    },
  },
  {
    name: "ai.use",
    view: "click",
    group: "ai",
    label: "AI: everything onto one AI",
    summary:
      "Every one of Zeff's AI tasks onto one AI (the approved one): it becomes the default (Settings → AI), each task that had another of its own follows it, and what is marked secret no longer goes to the local AI unless that is the one — then ai.providers says they all run there. The agents too (agents: false leaves them): every step of every agents board (planning, the work, the team, the testers, the agent steps after review), the projects naming another AI, and the models chosen on the cards — the cards then show it as the AI that takes them next; a worker at work finishes its round on its AI. model: that AI's model from now on (its default, and every agent step's). The AI must be set up here.",
    input: [f("provider", "text", { required: true, help: "copilot, claude, codex or local" }), f("model", "text", { help: "Its model, e.g. gpt-6-luna for Copilot — none: the AI's own" }), f("agents", "boolean", { help: "false: the agents' steps stay as they are" })],
    output: "{ provider, model, changed: [task labels], agents: { boards, steps, projects, cards }, what }",
    writes: true,
    needs: ["api"],
    run: async (i) => {
      const provider = str(i.provider, 20).toLowerCase();
      const { AI_PROVIDERS, AI_PROVIDER_INFO } = await import("@/lib/ai/shared");
      if (!(AI_PROVIDERS as readonly string[]).includes(provider)) throw new Error(`provider: one of ${AI_PROVIDERS.join(", ")} — not “${provider}”.`);
      const p = provider as (typeof AI_PROVIDERS)[number];
      const label = AI_PROVIDER_INFO[p].label;
      const { isInstalled, providerAvailable } = await import("@/plugins/state");
      if (!providerAvailable(p)) throw new Error(`${label} isn't set up here — install its plugin (Plugins) and sign in (Settings → AI) first.`);
      const model = str(i.model, 80).trim();
      const before = await aiTasksNow();
      const { updateAppSettings } = await import("@/lib/ai");
      // (its model, the default of that AI: Settings → AI)
      const modelKey = p === "copilot" ? "copilotModel" : p === "claude" ? "claudeModel" : p === "codex" ? "codexModel" : null;
      updateAppSettings({ aiProvider: p, ...(model && modelKey ? { [modelKey]: model } : {}) });
      if (isInstalled("llm")) {
        const { getLlmSettings, saveLlmSettings } = await import("@/plugins/llm/settings");
        const s = getLlmSettings();
        // (a task of another AI follows the default from now on — its model was that AI's)
        const tasks = Object.fromEntries(Object.entries(s.tasks).map(([id, x]) => [id, x?.provider && x.provider !== p ? { provider: "", model: "" } : x]));
        saveLlmSettings({ instructions: s.instructions, context: s.context, tasks: tasks as never });
      }
      if (p !== "local") {
        const { localAiConfig, saveLocalAiConfig } = await import("@/lib/ai/local/config");
        const c = localAiConfig();
        if (c.secretLocal) saveLocalAiConfig({ ...c, secretLocal: false });
      }
      const after = new Map((await aiTasksNow()).map((x) => [x.id, x.provider]));
      const changed = before.filter((x) => after.get(x.id) !== x.provider).map((x) => x.label);
      const still = [...after].filter(([, v]) => v !== p).length;
      const { t } = await import("@/lib/i18n/server");
      // (the agents: every board's steps, the projects, the cards' models — a local AI works in no repo: they stay)
      const agents = p !== "local" && i.agents !== false && i.agents !== "false" && isInstalled("workspace") ? (await import("../agents-ai")).agentsOnto(p, model || undefined) : null;
      const what = changed.length ? t("{n} AI tasks moved to {provider}.", { n: changed.length, provider: label }) : t("Every AI task ran on {provider} already.", { provider: label });
      const moved = agents && (agents.steps || agents.projects || agents.cards) ? ` ${t("Agents: {steps} steps on {boards} boards, {cards} cards and {projects} projects follow.", agents)}` : "";
      return { provider: p, ...(model ? { model } : {}), changed, ...(agents ? { agents } : {}), what: (still ? `${what} ${t("{n} still run elsewhere (Settings → AI).", { n: still })}` : what) + moved };
    },
  },
  {
    name: "ai.reach",
    view: "auto",
    group: "ai",
    label: "AI: which agents reach your company's systems",
    summary:
      "Through which ways an AI agent reaches GitLab, Jira or Confluence through Zeff (only those connected here): an agent routine (its tools — GitLab's merge requests, the Jira tickets — or a flow it may run that reads them), the agents of a board, the AI workers that ran (Zeff's MCP gives them every connected system), an AI connected to Zeff's MCP from outside that read them. ok: none; each way with whether it starts by itself. A flow that hands a page to the AI in one step is not an agent.",
    input: [f("systems", "text", { help: "Which: gitlab, jira, confluence (all three by default)" }), f("days", "number", { help: "What ran in the last … days counts (30)" })],
    output: "{ ok, connected: [system], paths: [{ via, name, systems, auto }], why }",
    run: async (i) => {
      const want = (str(i.systems, 200) || "gitlab, jira, confluence").toLowerCase().split(/[\s,;]+/).filter((x) => ["gitlab", "jira", "confluence"].includes(x));
      const connected = await connectedSystems(want);
      const days = Math.min(365, Math.max(1, Number(i.days) || 30));
      const since = new Date(Date.now() - days * 86400000).toISOString();
      const paths: { via: string; name: string; systems: string[]; auto: boolean }[] = [];
      const add = (via: string, name: string, systems: string[], auto: boolean) => {
        const s = systems.filter((x) => connected.includes(x));
        if (s.length) paths.push({ via, name, systems: s, auto });
      };
      if (connected.length) {
        const { listFlows } = await import("./store");
        const { namedActions } = await import("./needs");
        // (the systems the switched-on flows read or write — an agent may run any of them: workspace_run_flow)
        const viaFlows = new Set<string>();
        for (const fl of listFlows()) if (fl.enabled !== false) for (const a of namedActions(fl.nodes)) for (const s of SYSTEMS_OF(a)) viaFlows.add(s);
        const { listRoutines } = await import("../routines");
        const { toolsAllowed } = await import("../agent-tools");
        for (const r of listRoutines()) {
          if (r.kind !== "agent" || !r.enabled) continue;
          const gitlab = toolsAllowed(r.permissions, "mr_comments") || toolsAllowed(r.permissions, "mr_reply");
          // (the tickets: ticket_brief is in no tool group — every agent has it)
          add("agent", r.title, [...(gitlab ? ["gitlab"] : []), "jira", ...viaFlows], r.triggers.some((x) => x.kind === "schedule" || x.kind === "event"));
        }
        const { getSqlite } = await import("@/db");
        const db = getSqlite();
        for (const b of db.prepare("select title, schema from ws_pages where archived_at is null and schema is not null and instr(schema, '\"agents\"') > 0").all() as { title: string; schema: string }[]) {
          let agents: { auto?: boolean } | undefined;
          try {
            agents = (JSON.parse(b.schema) as { agents?: { auto?: boolean } }).agents;
          } catch {
            continue;
          }
          if (agents) add("board", b.title, connected, !!agents.auto);
        }
        try {
          const w = db.prepare("select count(*) as n from work_runs where queued_at >= ?").get(since) as { n: number };
          if (w.n) add("workers", `${w.n} AI worker run(s) in the last ${days} days`, connected, false);
        } catch {
          /* (no work runs here) */
        }
        try {
          const rows = db.prepare("select name, sum(n) as n from usage_days where kind = 'tool' and via = 'session' and day >= ? group by name").all(since.slice(0, 10)) as { name: string; n: number }[];
          const reached = new Set<string>();
          let calls = 0;
          for (const r of rows) {
            const s = GITLAB_TOOLS.includes(r.name) ? "gitlab" : JIRA_TOOLS.includes(r.name) ? "jira" : "";
            if (!s) continue;
            reached.add(s);
            calls += r.n;
          }
          if (reached.size) add("mcp", `An AI connected to Zeff's MCP: ${calls} call(s) in the last ${days} days`, [...reached], false);
        } catch {
          /* (nothing noted) */
        }
      }
      const { t } = await import("@/lib/i18n/server");
      const of = (via: string) => paths.filter((p) => p.via === via);
      const line = (via: string, none: string, some: string): Verified => (of(via).length ? { ok: false, text: `${some}: ${of(via).map((p) => `${p.name} (${p.systems.join(", ")}${p.auto ? `, ${t("by itself")}` : ""})`).join("; ")}` } : { ok: true, text: none });
      const verified: Verified[] = connected.length
        ? [
            { ok: true, text: t("Connected here: {systems}", { systems: connected.join(", ") }) },
            line("agent", t("No agent routine reaches them"), t("Agent routines that reach them")),
            line("board", t("No board has AI agents"), t("Boards with AI agents")),
            line("workers", t("No AI worker ran in the last {days} days", { days }), t("AI workers")),
            line("mcp", t("No AI on Zeff's MCP read GitLab or Jira in the last {days} days", { days }), t("An AI on Zeff's MCP")),
          ]
        : [{ ok: true, text: t("None of {systems} is connected here — nothing to reach", { systems: want.join(", ") }) }];
      const why = paths.length ? `AI agents reach ${[...new Set(paths.flatMap((p) => p.systems))].join(", ")}: ${paths.slice(0, 4).map((p) => `${p.via} “${p.name}”${p.auto ? " (by itself)" : ""}`).join(", ")}${paths.length > 4 ? ` and ${paths.length - 4} more` : ""}` : undefined;
      return { ok: !paths.length, connected, paths, verified, ...(why ? { why } : {}) };
    },
  },
  {
    name: "ai.unattended",
    view: "auto",
    group: "ai",
    label: "AI: code that gets in without your click",
    summary:
      "Whether code gets into a repository or a deployment without your click. In Zeff an AI agent works in a worktree of its own and what it did waits for you — the push, the merge request and the merge are your click — unless a flow pushes or merges by itself (work.session-git, gitlab.merge or a GitLab driver's merge, on a schedule or an event) or an AI worker may push by itself (Claude's bypass mode; Copilot's workers may never push). ok: none. starts: the agents that start work by themselves (a board taking Ready cards, an agent on a schedule, a flow starting AI work sessions) — what they do waits for your click all the same.",
    input: [],
    output: "{ ok, by: [{ via, name }], starts: [{ via, name }], why }",
    run: async () => {
      const by: { via: string; name: string }[] = [];
      const starts: { via: string; name: string }[] = [];
      const { getSqlite } = await import("@/db");
      for (const b of getSqlite().prepare("select title, schema from ws_pages where archived_at is null and schema is not null and instr(schema, '\"agents\"') > 0").all() as { title: string; schema: string }[]) {
        let agents: { auto?: boolean } | undefined;
        try {
          agents = (JSON.parse(b.schema) as { agents?: { auto?: boolean } }).agents;
        } catch {
          continue;
        }
        if (agents?.auto) starts.push({ via: "board", name: b.title });
      }
      const { listRoutines } = await import("../routines");
      for (const r of listRoutines()) if (r.kind === "agent" && r.enabled && r.triggers.some((x) => x.kind === "schedule" || x.kind === "event")) starts.push({ via: "agent", name: r.title });
      const { listFlows } = await import("./store");
      const { namedActions } = await import("./needs");
      for (const fl of listFlows()) {
        if (fl.enabled === false || !fl.triggers.some((x) => x.kind !== "manual")) continue;
        const names = namedActions(fl.nodes);
        const name = fl.title || fl.name;
        // (what delivers: a push or merge request of a session, a merge — the GitLab plugin's own, or its driver asked to merge)
        if (names.some((a) => a === "work.session-git" || a === "gitlab.merge") || (names.includes("driver.call") && /"(merge|push)"/i.test(JSON.stringify(fl.nodes)))) by.push({ via: "flow", name });
        else if (names.some((a) => /^work\.session-(start|send)$/.test(a) || a === "assistant.run")) starts.push({ via: "flow", name });
      }
      const { t } = await import("@/lib/i18n/server");
      const flowsBy = by.filter((x) => x.via === "flow").map((x) => x.name);
      const verified: Verified[] = [
        { ok: true, text: t("An AI agent works in a worktree of its own — pushing, the merge request and the merge are your click") },
        flowsBy.length ? { ok: false, text: t("Flows that push or merge by themselves: {names}", { names: flowsBy.join(", ") }) } : { ok: true, text: t("No flow pushes or merges by itself") },
      ];
      try {
        const { getWorkSettings, claudeSessionSettings } = await import("@/lib/work/store");
        const c = claudeSessionSettings();
        const bypass = getWorkSettings().permissionMode === "bypassPermissions" || c.autoMode === "bypassPermissions" || c.mode === "bypassPermissions";
        verified.push(bypass ? { ok: false, text: t("Claude's workers may push by themselves (bypass every permission — Work)") } : { ok: true, text: t("Claude's workers ask before they push (no bypass)") }, { ok: true, text: t("Copilot's workers may never push") });
        // (Copilot's workers are denied git push whatever their mode — lib/work/runner.ts; Claude's only by asking)
        if (getWorkSettings().permissionMode === "bypassPermissions") by.push({ via: "setting", name: "Work: Claude's runs bypass every permission — a worker may push by itself" });
        if (c.autoMode === "bypassPermissions" || c.mode === "bypassPermissions") by.push({ via: "setting", name: "Work → Live sessions: Claude bypasses every permission — a session may push by itself" });
      } catch {
        /* (no Work here) */
      }
      const why = by.length ? `Code may get in without your click: ${by.slice(0, 4).map((x) => (x.via === "setting" ? x.name : `${x.via} “${x.name}”`)).join(", ")}${by.length > 4 ? ` and ${by.length - 4} more` : ""}` : undefined;
      if (starts.length) verified.push({ ok: true, text: t("Start by themselves, their work waits for your click: {names}", { names: starts.map((x) => x.name).join(", ") }) });
      return { ok: !by.length, by, starts, verified, ...(why ? { why } : {}) };
    },
  },
  {
    name: "ai.instructions",
    view: "auto",
    group: "ai",
    label: "AI: what every AI agent is told",
    summary:
      "Whether every AI agent is told a rule it has to keep while it works (never hardcode or commit secrets …): Zeff's house rules for every AI worker (Work — in each worker's prompt) and the AGENTS.md of each repository Zeff knows (Code → Repos — what Copilot, Claude Code and the other agents read in it, in your editor too). ok: all of them say it (its words, case and spaces aside); not: fix adds it (ai.instruct, a click).",
    input: [f("says", "text", { required: true, help: "The instruction, in the words to add: “Never hardcode or commit secrets — use environment variables or a secrets store.”" })],
    output: "{ ok, says, verified: [{ ok, text }], why, fix }",
    run: async (i) => {
      const says = str(i.says, 600);
      if (!says) throw new Error("says: the instruction every AI agent must be told.");
      const { t } = await import("@/lib/i18n/server");
      const want = plainWords(says);
      const verified: Verified[] = [];
      const house = plainWords(await workerRules()).includes(want);
      verified.push({ ok: house, text: house ? t("House rules for every AI worker (Work): say it") : t("House rules for every AI worker (Work): don't say it") });
      for (const r of await agentsFiles()) verified.push(r.text === null ? { ok: false, text: t("AGENTS.md in {repo}: missing", { repo: r.repo }) } : plainWords(r.text).includes(want) ? { ok: true, text: t("AGENTS.md in {repo}: says it", { repo: r.repo }) } : { ok: false, text: t("AGENTS.md in {repo}: doesn't say it", { repo: r.repo }) });
      const ok = verified.every((v) => v.ok);
      return { ok, says, verified, ...(ok ? {} : { why: `Not every AI agent is told: “${says}”`, fix: { do: "ai.instruct", with: { text: says }, label: t("Tell every AI agent") } }) };
    },
  },
  {
    name: "ai.instruct",
    view: "click",
    group: "ai",
    label: "AI: a rule told to every AI agent",
    summary:
      "A rule added where every AI agent reads it — only where it isn't said yet: Zeff's house rules for every AI worker (Work), and the AGENTS.md of each repository Zeff knows (made when there is none; left for you to commit). Undo: edit the house rules, the AGENTS.md change is yours to keep or drop.",
    input: [f("text", "text", { required: true, help: "The rule, as the agents should read it" })],
    output: "{ added: [where], what }",
    writes: true,
    needs: ["api"],
    run: async (i) => {
      const text = str(i.text, 600);
      if (!text) throw new Error("text: the rule to add.");
      const { t } = await import("@/lib/i18n/server");
      const want = plainWords(text);
      const added: string[] = [];
      const cur = await workerRules();
      if (!plainWords(cur).includes(want)) {
        const next = `${cur.trimEnd()}${cur.trim() ? "\n" : ""}- ${text}`;
        if (next.length > 4000) throw new Error("The house rules are at most 4000 characters — make room in Work → House rules for every worker.");
        const { updateWorkSettings } = await import("@/lib/work/store");
        updateWorkSettings({ instructions: next });
        // (its page in System → Prompts follows, so every place shows the same)
        await (await import("@/lib/prompts")).writePromptPage("work-rules", next);
        added.push(t("the house rules for every AI worker"));
      }
      for (const r of await agentsFiles()) {
        if (r.text !== null && plainWords(r.text).includes(want)) continue;
        const body = r.text === null ? `# Instructions for AI agents\n\n- ${text}\n` : `${r.text.replace(/\s*$/, "")}\n\n- ${text}\n`;
        fs.writeFileSync(r.file, body);
        added.push(`AGENTS.md in ${r.repo}`);
      }
      return { added, what: added.length ? t("Told every AI agent — added to {places} (AGENTS.md: commit it with your next change).", { places: added.join(", ") }) : t("Every AI agent is told that already.") };
    },
  },
  {
    name: "secrets.written",
    view: "auto",
    group: "secrets",
    label: "Secrets: none written into code",
    summary:
      "Whether a password, token or key Zeff keeps (Settings → Secrets, .env, the flows' secrets, the plugins' secret settings) is written out in Zeff's own code — a flow, a lambda, a block, a database's views, a routine, an installed plugin's files — instead of being referred to by its name. Says where — never the credential. ok: nowhere.",
    input: [],
    output: "{ ok, credentials, places: [{ kind, name }], why }",
    run: async () => {
      const { credentialTexts, MIN_CREDENTIAL } = await import("@/plugins/credentials");
      const creds = credentialTexts().filter((c) => c.length >= MIN_CREDENTIAL);
      const places: { kind: string; name: string }[] = [];
      const seen = new Set<string>();
      const add = (kind: string, name: string) => {
        const k = `${kind}:${name}`;
        if (seen.has(k)) return;
        seen.add(k);
        places.push({ kind, name });
      };
      if (creds.length) {
        const { getSqlite } = await import("@/db");
        const db = getSqlite();
        // (searched by SQLite itself: the credential a bound parameter, never part of the statement)
        const where: [kind: string, sql: string][] = [
          ["flow", "select name as n from ws_flows where instr(def, ?) > 0"],
          ["block", "select name as n from ws_blocks where instr(def, ?) > 0"],
          ["lambda", "select name as n from ws_lambdas where instr(files, ?) > 0 or instr(manifest, ?) > 0"],
          ["routine", "select coalesce((select title from ws_pages where id = page_id), page_id) as n from ws_routines where instr(config, ?) > 0"],
          ["database views", "select title as n from ws_pages where schema is not null and instr(schema, ?) > 0"],
        ];
        for (const [kind, sql] of where) {
          let st: { all: (...a: unknown[]) => unknown[] };
          try {
            st = db.prepare(sql);
          } catch {
            continue; // (a table this database hasn't)
          }
          const n = (sql.match(/\?/g) ?? []).length;
          for (const c of creds) for (const r of st.all(...Array(n).fill(c)) as { n: unknown }[]) add(kind, String(r.n));
        }
        // An installed plugin's own files (its code, its packages, its settings' defaults).
        const { pluginsRoot } = await import("@/lib/ext/registry");
        const walk = (dir: string, plugin: string, depth: number) => {
          let names: fs.Dirent[];
          try {
            names = fs.readdirSync(dir, { withFileTypes: true });
          } catch {
            return;
          }
          for (const e of names) {
            if (e.name.startsWith(".") || e.name === "node_modules") continue;
            const p = path.join(dir, e.name);
            if (e.isDirectory()) {
              if (depth < 6) walk(p, plugin || e.name, depth + 1);
            } else if (plugin && /\.(m?js|cjs|ts|json|html|md|ya?ml|txt|sh|py)$/i.test(e.name)) {
              try {
                if (fs.statSync(p).size > 4_000_000) continue;
                const text = fs.readFileSync(p, "utf8");
                if (creds.some((c) => text.includes(c))) add("plugin", `${plugin}/${path.relative(path.join(pluginsRoot(), plugin), p).replace(/\\/g, "/")}`);
              } catch {
                /* (unreadable: not searched) */
              }
            }
          }
        };
        walk(pluginsRoot(), "", 0);
      }
      const why = places.length ? `A stored credential is written out in ${places.slice(0, 5).map((p) => `${p.kind} “${p.name}”`).join(", ")}${places.length > 5 ? ` and ${places.length - 5} more` : ""} — refer to it by its name (a secret of the flow, Settings → Secrets) instead` : undefined;
      const { t } = await import("@/lib/i18n/server");
      const verified: Verified[] = [places.length ? { ok: false, text: t("A stored credential is written out in: {places}", { places: places.map((p) => `${p.kind} “${p.name}”`).join(", ") }) } : { ok: true, text: t("{n} stored credentials searched for in flows, lambdas, blocks, views, routines and plugin files: none written out", { n: creds.length }) }];
      return { ok: !places.length, credentials: creds.length, places, verified, ...(why ? { why } : {}) };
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
      const { t } = await import("@/lib/i18n/server");
      const verified: Verified[] = [cut < long.length ? { ok: false, text: t("{k} of {n} stored credentials aren't cut out of a prompt", { k: long.length - cut, n: long.length }) } : { ok: true, text: t("{n} stored passwords, tokens and keys are cut out of every prompt (every AI task, the agents)", { n: long.length }) }];
      if (tooShort) verified.push({ ok: false, text: t("{n} stored credentials are too short to tell from ordinary words (under {min} characters)", { n: tooShort, min: MIN_CREDENTIAL }) });
      return { ok: !why, credentials: all.length, cut, tooShort, where: ["every AI task (llm/run.ts)", "the Workspace's agents (routine-agent.ts)"], verified, ...(why ? { why } : {}) };
    },
  },
];

extensionPoint<FlowAction[]>("workspace.flowActions").contribute("core:compliance", COMPLIANCE_ACTIONS);
