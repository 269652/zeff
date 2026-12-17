import { getSqlite } from "@/db";
import { offerMetrics } from "@/lib/proposals";
import { recordProblem, repairMetrics } from "@/lib/problems";
import { t } from "@/lib/i18n/server";

/**
 * What of what is built stands in the way — found in Zeff's own records, so that whoever looks (a plugin's flow, the assistant) can
 * propose a repair where it is needed: flows that failed lately, flows that wait for permissions they ask for, functions the AI wrote
 * that nothing may run yet, installed apps whose own checks fail, and the problems Zeff recorded that need someone (lib/problems: a job, a
 * probe, an answer in a new shape …, with whose it is). Each finding has a stable key (the same finding is the same
 * proposal), names and numbers in `why` — never what a run was given or answered — and the last error apart (`error`: for a repair,
 * not for a brief). In the person's language (they are proposed to them). Server only.
 */

export type HealthFinding = {
  key: string;
  kind: "flow-fails" | "flow-waits" | "function-held" | "app-checks" | "problem";
  title: string;
  why: string;
  /** Where to look at it (a page of Zeff). */
  href: string;
  /** The page it is about, for a hint there. */
  page?: string;
  ref?: string;
  /** What would help, in words. */
  fix: string;
  /** The last error, cut short (only for a repair: it may name what a run handled). */
  error?: string;
  /**
   * When it was first seen, as far as the records tell (a problem's first time, the first failed run in the window, when a function was
   * held, when an app's checks ran) — for measuring how fast an offer follows (proposal.put's observedAt). None: not known.
   */
  observedAt?: string;
};

const FAIL_MIN = 2;
const FAIL_RATE = 0.2;

export async function kitHealth(o: { days?: number; now?: Date } = {}) {
  const days = Math.max(1, Math.min(90, Math.floor(o.days ?? 14)));
  const since = new Date((o.now ?? new Date()).getTime() - days * 864e5).toISOString();
  const findings: HealthFinding[] = [];

  // Flows that failed: at least twice, and in at least a fifth of their runs (a try-out — a dry run — doesn't count).
  const { listFlows } = await import("./flows/store");
  const { stillAsked } = await import("./flows/needs");
  // (listing them makes the flows' tables when there are none yet)
  const flows = listFlows();
  const runs = (() => {
    try {
      return getSqlite()
        .prepare("select name, page_id, count(*) n, sum(case when status = 'failed' then 1 else 0 end) fails, max(case when status = 'failed' then id end) last_failed, min(case when status = 'failed' then started_at end) first_failed from ws_flow_runs where dry = 0 and started_at >= ? group by name, page_id")
        .all(since) as { name: string; page_id: number; n: number; fails: number; last_failed: number | null; first_failed: string | null }[];
    } catch {
      return [];
    }
  })();
  for (const r of runs) {
    if (r.fails < FAIL_MIN || r.fails / r.n < FAIL_RATE) continue;
    const flow = flows.find((f) => f.pageId === r.page_id);
    const last = r.last_failed ? (getSqlite().prepare("select error from ws_flow_runs where id = ?").get(r.last_failed) as { error: string | null } | undefined)?.error : null;
    findings.push({
      key: `health.flow-fails.${r.name}`,
      kind: "flow-fails",
      title: t("The flow “{name}” fails", { name: flow?.title || r.name }),
      why: t("{fails} of {n} runs of {name} failed in the last {days} days.", { fails: r.fails, n: r.n, name: r.name, days }),
      href: `/studio?flow=${r.page_id}`,
      page: "/workspace/[id]",
      ref: String(r.page_id),
      fix: t("Open its last failed run, see the step that failed — or let the assistant repair it (Repair with the AI on the flow's page)."),
      ...(last ? { error: String(last).replace(/\s+/g, " ").slice(0, 200) } : {}),
      ...(r.first_failed ? { observedAt: r.first_failed } : {}),
    });
  }

  // Flows that ask for a permission nobody granted yet: what needs it fails until then.
  for (const f of flows) {
    if (f.enabled === false) continue;
    const open = stillAsked(f.permissions, f.requested);
    const keys = Object.keys(open);
    if (!keys.length) continue;
    findings.push({
      key: `health.flow-waits.${f.name}`,
      kind: "flow-waits",
      title: t("The flow “{name}” waits for permissions", { name: f.title || f.name }),
      why: t("It asks for {what} — the steps that need them fail until you grant them.", { what: keys.join(", ") }),
      href: `/studio?flow=${f.pageId}`,
      page: "/workspace/[id]",
      ref: String(f.pageId),
      fix: t("Look at what it asks for on its Permissions tab and grant it — or take the step that needs it out."),
    });
  }

  // Functions the AI wrote: kept, but nothing may run them until you switch them on.
  try {
    const { listLambdas } = await import("./lambdas/store");
    for (const l of listLambdas().filter((x) => x.held)) {
      findings.push({
        key: `health.function-held.${l.manifest.name}`,
        kind: "function-held",
        title: t("The function “{name}” is switched off", { name: l.manifest.label || l.manifest.name }),
        why: t("The assistant wrote {name}; nothing runs it until you switch it on — what calls it fails meanwhile.", { name: l.manifest.name }),
        href: `/studio?lambda=${encodeURIComponent(l.manifest.name)}`,
        fix: t("Read what it does and may reach in the Studio, then switch it on — or remove it."),
        ...(l.updatedAt ? { observedAt: l.updatedAt } : {}),
      });
    }
  } catch {
    /* (no functions) */
  }

  // Installed apps whose own checks failed when they were last installed or updated.
  try {
    const { listInstalled } = await import("./package-registry");
    for (const p of listInstalled()) {
      const tests = p.history.at(-1)?.tests ?? [];
      const failed = tests.filter((x) => !x.ok);
      if (!failed.length) continue;
      const checkedAt = p.history.at(-1)?.at;
      findings.push({
        key: `health.app-checks.${p.id}`,
        kind: "app-checks",
        title: t("The app “{name}” fails {n} of its own checks", { name: p.name, n: failed.length }),
        why: t("{n} of {all} checks of {name} {version} failed: {which}.", { n: failed.length, all: tests.length, name: p.name, version: p.version, which: failed.map((x) => x.name).slice(0, 4).join("; ") }),
        href: `/workspace/${p.rootId}`,
        page: "/workspace/[id]",
        ref: String(p.rootId),
        fix: t("Open the app's page: its History says what changed; the assistant can repair it (Repair with the AI)."),
        error: failed.map((x) => x.detail).join(" · ").slice(0, 200),
        ...(checkedAt ? { observedAt: checkedAt } : {}),
      });
    }
  } catch {
    /* (no packages) */
  }

  // The problems that need someone (lib/problems): open, or waiting for the developer — with whose they are (src/rsi/owners.ts). A
  // flow already found failing above is not told twice.
  try {
    const { listProblems } = await import("@/lib/problems");
    const { ownerOf, ownerLine } = await import("@/rsi/owners");
    for (const p of listProblems({ limit: 100 }).filter((x) => x.status === "open" || x.status === "developer")) {
      if (p.kind === "flow" && findings.some((f) => f.kind === "flow-fails" && f.ref === p.ref.split(":")[0])) continue;
      const owner = await ownerOf(p);
      findings.push({
        key: `health.problem.${p.id}`,
        kind: "problem",
        title: p.title,
        why: t("Seen {n}× since {first}, last {last} — {owner}.", { n: p.count, first: p.firstAt.slice(0, 10), last: p.lastAt.slice(0, 16).replace("T", " "), owner: ownerLine(owner) }),
        href: p.href ?? "/problems",
        ref: String(p.id),
        fix:
          p.status === "developer" || owner.layer !== "app"
            ? t("Only a change to Zeff's own code repairs it — the Problems page has the report for the developer.")
            : t("Let the assistant repair it (🩹 on the Problems page) — or Zeff tries by itself, on trial."),
        error: p.error.replace(/\s+/g, " ").slice(0, 200),
        observedAt: p.firstAt,
      });
    }
  } catch {
    /* (no problems kept yet) */
  }

  const counts = { "flow-fails": 0, "flow-waits": 0, "function-held": 0, "app-checks": 0, problem: 0 } as Record<HealthFinding["kind"], number>;
  for (const f of findings) counts[f.kind]++;
  // (how offers fared — times and identifiers of the proposals of flows, never what they say)
  let offers: ReturnType<typeof offerMetrics> | null = null;
  try {
    offers = offerMetrics();
  } catch (e) {
    recordProblem({ kind: "action", ref: "kit.health", title: "Offer metrics unavailable", error: String(e) });
  }
  try {
    return { findings, counts, repairs: repairMetrics(), offers };
  } catch (e) {
    recordProblem({ kind: "action", ref: "kit.health", title: "Repair metrics unavailable", error: String(e) });
    return { findings, counts, repairs: null, offers };
  }
}
