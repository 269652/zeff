import { t } from "@/lib/i18n/server";
import { decide, expireProposals, getProposal, inputHashOf, noteProposalSync, openProposals, propose, proposalsDb, proposalSources, snoozeProposal, type Proposal, type ProposalSource } from "@/lib/proposals";
import { flowByName } from "./flows/store";
import { getInstalled, listInstalled } from "./package-registry";

/**
 * Proposals for what is built from the kit: a flow proposes, you decide — in the review queue (and as a hint on the page it is about),
 * with what Zeff's own proposals have: the same proposal is never made twice, one you dismissed is never made again, "Later" puts it
 * off, every decision is written to the learning ledger. What accepting does is a flow of the proposer's own app.
 *
 * A proposal belongs to its proposer's SCOPE: the package whose page the flow is (a plugin's app, an app you installed) — or "mine",
 * your own flows. Its source is `kit.<scope>.<name>`. A flow reads and decides only the proposals of its own scope, and accepting or
 * dismissing runs only a flow of that scope — so no app can make a click in the review queue run another app's flow. Server only.
 */

export const KIT_PREFIX = "kit.";
const NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const KEY = /^[\w.:-]{1,160}$/;

/** What a proposal of the kit keeps beside the store's own fields. */
export type KitPayload = {
  key: string;
  title: string;
  detail?: string;
  href?: string;
  /** What the accepting flow is given (anything JSON, kept short). */
  data?: unknown;
  /** The flows a decision runs (of the same scope). */
  accept?: string;
  dismiss?: string;
  /** The row it is about: `row` in the accepting flow. */
  row?: number;
  /** Its group's heading in the review queue. */
  label?: string;
  /** Who proposed it. */
  flow: string;
  page?: string;
  ref?: string;
};

/**
 * The package a flow's page belongs to (its id), or "mine": a flow of your own. Only a flow proposes — a function (lambda:…) or anything
 * else that isn't a flow has no app to answer to, and is refused.
 */
export async function flowScope(flowName: string): Promise<string> {
  const f = flowByName(flowName);
  if (!f) throw new Error("Proposals are made, read and decided by flows — call this from a flow's step.");
  for (const p of listInstalled()) if (Object.values(p.map).includes(f.pageId)) return p.id.replace(/[^a-z0-9-]+/g, "-").slice(0, 60) || "mine";
  return "mine";
}

const sourceOf = (scope: string, name?: unknown): string => {
  const n = String(name ?? "").trim().toLowerCase() || "proposals";
  if (!NAME.test(n)) throw new Error(`“${n.slice(0, 40)}” is no name for proposals (letters, digits, - and _).`);
  return `${KIT_PREFIX}${scope}.${n}`;
};
const scopeOfSource = (source: string): string => source.slice(KIT_PREFIX.length, source.lastIndexOf("."));

const clip = (v: unknown, n: number): string => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const ownHref = (v: unknown): string | undefined => {
  const s = String(v ?? "").trim();
  return /^\/(?!\/)[^\s\\]{0,300}$/.test(s) ? s : undefined;
};

/** A flow named as what a decision runs: there, and of the proposer's scope. */
async function sameScopeFlow(name: unknown, scope: string): Promise<string | undefined> {
  const n = String(name ?? "").trim();
  if (!n) return undefined;
  if (!flowByName(n)) throw new Error(`There is no flow “${n.slice(0, 80)}” to run when it is decided.`);
  if ((await flowScope(n)) !== scope) throw new Error(`“${n.slice(0, 80)}” is not a flow of the same app — a decision runs only a flow of the app that proposed.`);
  return n;
}

export type PutInput = {
  key: unknown;
  title: unknown;
  why?: unknown;
  detail?: unknown;
  kind?: unknown;
  href?: unknown;
  page?: unknown;
  ref?: unknown;
  row?: unknown;
  data?: unknown;
  accept?: unknown;
  dismiss?: unknown;
  source?: unknown;
  label?: unknown;
  confidence?: unknown;
  reopen?: unknown;
  /** When what it is about was first noticed (an ISO time) — the earliest given is kept. */
  observedAt?: unknown;
};

/** A proposal put by a flow: new, renewed while open, left alone when you decided it. With a page, a hint shows it there. */
export async function putKitProposal(flow: string, i: PutInput): Promise<{ id: number; created: boolean; status: string; source: string }> {
  const scope = await flowScope(flow);
  const source = sourceOf(scope, i.source);
  const key = String(i.key ?? "").trim();
  if (!KEY.test(key)) throw new Error("A proposal needs a key — the flow's own stable name for it (letters, digits, . _ : -): the same key is the same proposal.");
  const title = clip(i.title, 200);
  if (!title) throw new Error("A proposal needs a title: what would change.");
  const data = i.data === undefined ? undefined : JSON.stringify(i.data).length <= 20_000 ? i.data : (() => {
    throw new Error("A proposal's data is too long (at most 20 000 characters as JSON).");
  })();
  const row = Number.isInteger(Number(i.row)) && Number(i.row) > 0 ? Number(i.row) : undefined;
  const page = clip(i.page, 200) || undefined;
  const ref = /^\d{1,12}$/.test(String(i.ref ?? "")) ? String(i.ref) : undefined;
  const payload: KitPayload = {
    key,
    title,
    ...(clip(i.detail, 2000) ? { detail: clip(i.detail, 2000) } : {}),
    ...(ownHref(i.href) ? { href: ownHref(i.href) } : {}),
    ...(data !== undefined ? { data } : {}),
    ...((await sameScopeFlow(i.accept, scope)) ? { accept: String(i.accept).trim() } : {}),
    ...((await sameScopeFlow(i.dismiss, scope)) ? { dismiss: String(i.dismiss).trim() } : {}),
    ...(row ? { row } : {}),
    ...(clip(i.label, 80) ? { label: clip(i.label, 80) } : {}),
    flow,
    ...(page ? { page } : {}),
    ...(ref ? { ref } : {}),
  };
  const conf = Number(i.confidence);
  const r = propose<KitPayload>({
    source,
    inputHash: inputHashOf(key),
    kind: clip(i.kind, 40),
    subjectRef: row ? `row:${row}` : "",
    payload,
    why: clip(i.why, 500),
    confidence: Number.isFinite(conf) && i.confidence !== undefined && i.confidence !== "" ? conf : null,
    reopen: i.reopen === true,
    observedAt: i.observedAt,
  });
  if (r.status === "open" && page) {
    try {
      const { putHint } = await import("@/lib/hints");
      putHint({ key: `proposal.${r.id}`, page, ref, text: title, href: "/heute#review", label: t("Review"), source: flow });
    } catch {
      /* (a page that is no route of Zeff: the proposal stands without its hint) */
    }
  }
  return { ...r, source };
}

/** A detector's whole current set: each put — and the open ones of that source it no longer names expired (their occasion went). */
export async function syncKitProposals(flow: string, source: unknown, items: PutInput[], label?: unknown): Promise<{ put: number; created: number; expired: number }> {
  const scope = await flowScope(flow);
  const src = sourceOf(scope, source);
  let created = 0;
  const keys = new Set<string>();
  for (const it of items.slice(0, 200)) {
    const r = await putKitProposal(flow, { ...it, source, label: it.label ?? label });
    keys.add(inputHashOf(String(it.key ?? "").trim()));
    if (r.created) created++;
  }
  const gone = openProposals(src, { snoozed: true }).filter((p) => !keys.has(p.inputHash)).map((p) => p.id);
  const expired = expireProposals(gone);
  // (what it said now is all there is now: an accepted one it didn't name went away — offerMetrics' "resolved")
  noteProposalSync(src);
  if (expired) {
    const { clearHint } = await import("@/lib/hints");
    for (const id of gone) clearHint(`proposal.${id}`);
  }
  return { put: Math.min(items.length, 200), created, expired };
}

export type KitProposalView = { id: number; key: string; title: string; why: string; detail: string; kind: string; status: string; href: string; row: number | null; data: unknown; source: string; snoozedUntil: string | null; createdAt: string; decidedAt: string | null };

const view = (p: Proposal & { snooze_until?: string | null }): KitProposalView => {
  const pl = p.payload as Partial<KitPayload>;
  return { id: p.id, key: String(pl.key ?? ""), title: String(pl.title ?? p.why), why: p.why, detail: String(pl.detail ?? ""), kind: p.kind, status: p.status, href: String(pl.href ?? ""), row: typeof pl.row === "number" ? pl.row : null, data: pl.data ?? null, source: p.source.slice(p.source.lastIndexOf(".") + 1), snoozedUntil: p.snooze_until ?? null, createdAt: p.createdAt, decidedAt: p.decidedAt };
};

/** The proposals of a flow's own scope (one source of it, or all), by status ("open" — what waits, put-off ones too —, a decided one, or "all"), newest first. */
export async function listKitProposals(flow: string, o: { source?: unknown; status?: unknown; limit?: unknown } = {}): Promise<KitProposalView[]> {
  const scope = await flowScope(flow);
  const like = o.source ? sourceOf(scope, o.source) : `${KIT_PREFIX}${scope}.%`;
  const status = String(o.status ?? "open");
  const where = ["source like ?"];
  const args: unknown[] = [like];
  if (status !== "all") {
    if (!["open", "accepted", "dismissed", "expired"].includes(status)) throw new Error(`“${status.slice(0, 20)}” is no status (open, accepted, dismissed, expired, all).`);
    where.push("status = ?");
    args.push(status);
  }
  const limit = Math.max(1, Math.min(500, Math.floor(Number(o.limit) || 100)));
  const rows = proposalsDb().prepare(`select * from proposals where ${where.join(" and ")} order by id desc limit ${limit}`).all(...args) as Record<string, unknown>[];
  return rows.map((r) => {
    const p = getProposal(Number(r.id))!;
    return view({ ...p, snooze_until: (r.snooze_until as string | null) ?? null });
  });
}

/** A decision on one of a flow's own scope: accepted or dismissed (through the store: its flow runs, the ledger is written) — or put off. */
export async function decideKitProposal(flow: string, id: unknown, verdict: unknown, days?: unknown): Promise<{ status: string; message?: string; row?: number }> {
  const p = getProposal(Number(id));
  const scope = await flowScope(flow);
  if (!p || !p.source.startsWith(`${KIT_PREFIX}${scope}.`)) throw new Error("There is no such proposal of this app.");
  const v = String(verdict ?? "");
  if (v === "later") return { status: "open", message: `${t("Put off until")} ${snoozeProposal(p.id, Number(days) || 3).until.slice(0, 10)}` };
  if (v !== "accepted" && v !== "dismissed") throw new Error("verdict: accepted, dismissed or later.");
  const r = await decide(p.id, v);
  const row = Number(r.ref);
  return { status: r.proposal.status, ...(r.message ? { message: r.message } : {}), ...(row > 0 ? { row } : {}) };
}

/** A decision's flow run (accepting, dismissing): given the proposal; what it says back is the decision's message, the row it names (`row`) its ref. */
async function runDecision(p: Proposal, which: "accept" | "dismiss"): Promise<{ message?: string; ref?: string } | void> {
  const pl = p.payload as Partial<KitPayload>;
  const name = which === "accept" ? pl.accept : pl.dismiss;
  if (!name) return;
  // (checked again: the flow may have moved since it was proposed)
  if (!flowByName(name)) throw new Error(t("The flow “{name}” that would carry this out isn't there any more.", { name }));
  if ((await flowScope(name)) !== scopeOfSource(p.source)) throw new Error(t("The flow of this proposal is no longer of its app."));
  const { runFlow } = await import("./flows/engine");
  const r = await runFlow(name, { proposal: { id: p.id, key: pl.key, title: pl.title, why: p.why, detail: pl.detail ?? "", kind: p.kind, data: pl.data ?? null } }, { trigger: { kind: "manual" }, via: "review", ...(pl.row ? { row: pl.row } : {}) });
  if (r.status === "failed") throw new Error(r.error ?? t("The flow failed."));
  const out = r.output as { message?: unknown; row?: unknown } | null;
  const row = Number(out?.row);
  return { ...(typeof out?.message === "string" && out.message ? { message: out.message.slice(0, 300) } : {}), ...(Number.isInteger(row) && row > 0 ? { ref: String(row) } : {}) };
}

/** The scope's name as a person reads it: the package's, or "Your flows". */
function scopeLabel(scope: string): string {
  if (scope === "mine") return t("Proposals of your flows");
  return getInstalled(scope)?.name || scope;
}

/** Every kit source with something open: one group of the review queue each, its heading the newest proposal's label. */
function kitSources(): ProposalSource[] {
  let rows: { source: string; label: string | null }[] = [];
  try {
    rows = proposalsDb()
      .prepare(`select source, (select json_extract(payload, '$.label') from proposals q where q.source = p.source order by id desc limit 1) as label from proposals p where source like '${KIT_PREFIX}%' and status = 'open' group by source`)
      .all() as { source: string; label: string | null }[];
  } catch {
    return [];
  }
  return rows.map(({ source, label }) => ({
    id: source,
    // (a flow's label is words of its app: in your language when a language bundle has them)
    get label() {
      return label ? t(label) : scopeLabel(scopeOfSource(source));
    },
    step: source,
    entries: (list: Proposal[]) =>
      list.map((p) => {
        const pl = p.payload as Partial<KitPayload>;
        return { title: String(pl.title ?? p.why), detail: [p.why, pl.detail].filter(Boolean).join(" — ").slice(0, 600), ...(pl.href ? { href: pl.href } : {}) };
      }),
    labels: () => ({ yes: t("Accept"), no: t("Dismiss") }),
    apply: (p: Proposal) => runDecision(p, "accept"),
    dismiss: (p: Proposal) => runDecision(p, "dismiss"),
  }));
}

proposalSources.provide("kit", () => [{ plugin: "core:kit", impl: kitSources() }]);
