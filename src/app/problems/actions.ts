"use server";

import { run } from "@/lib/action-result";
import type { ProblemDetail, ProblemKind, ProblemStatus } from "@/lib/problems";

/**
 * The Problems page's and the 🩹 button's server side (lib/problems, rsi/repair): the list, a problem the browser saw (a view's
 * template, a widget, a page that failed to show), a repair started and followed, a problem dismissed or opened again, the report for
 * the developer.
 */

/** What the browser may report itself — what the server sees (flows, functions, syncs, server calls) it keeps by itself. */
const FROM_BROWSER: ProblemKind[] = ["view", "widget", "page", "job", "other"];

const str = (v: unknown, n: number) => (typeof v === "string" ? v.slice(0, n) : "");

export async function problemsAction(all = false) {
  return run(async () => {
    const { listProblems } = await import("@/lib/problems");
    return { problems: listProblems({ all: !!all }) };
  });
}

export async function reportProblemAction(input: { kind: ProblemKind; ref?: string; title: string; href?: string; error: string; detail?: ProblemDetail }) {
  return run(async () => {
    if (!input || !FROM_BROWSER.includes(input.kind)) throw new Error("Not a problem the browser reports.");
    const { cleanSituation, problemByDigest, recordProblem } = await import("@/lib/problems");
    const d = input.detail ?? {};
    // (a page that failed on the server: kept there already with the real error — the browser only saw a generic message and its id)
    const known = d.digest ? problemByDigest(String(d.digest)) : null;
    if (known) return { id: known.id };
    const id = recordProblem({
      kind: input.kind,
      ref: str(input.ref, 200),
      title: str(input.title, 200) || input.kind,
      href: str(input.href, 500) || null,
      error: str(input.error, 2000) || "(no message)",
      // (the browser's situation — the page, what it was showing or sending — kept small)
      detail: { ...(d.situation && typeof d.situation === "object" ? { situation: cleanSituation(d.situation, 16_000) } : {}), ...(d.stack ? { stack: str(d.stack, 3000) } : {}), ...(d.digest ? { digest: str(d.digest, 60) } : {}), ...(d.note ? { note: str(d.note, 600) } : {}), ...(Array.isArray(d.logs) ? { logs: d.logs.slice(-30).map((l) => str(l, 400)) } : {}) },
    });
    if (id === null) throw new Error("The problem couldn't be kept.");
    return { id };
  });
}

/** The repair, started in the background: follow it with problemFixJobAction. */
export async function fixProblemAction(id: number) {
  return run(async () => {
    const { isInstalled } = await import("@/plugins/state");
    const { t } = await import("@/lib/i18n/server");
    if (!isInstalled("llm") || !isInstalled("workspace")) throw new Error(t("The LLM plugin and the Workspace are needed for this (Menu → Plugins)."));
    const { currentAccountId } = await import("@/db/accounts");
    return await (await import("@/rsi/repair")).startProblemFix(Number(id), currentAccountId());
  });
}

/** Fix all: the open problems handed to the AI in one session (rsi/repair.ts startProblemsFix) — follow it with problemFixJobAction. */
export async function fixAllProblemsAction(ids: number[]) {
  return run(async () => {
    const { isInstalled } = await import("@/plugins/state");
    const { t } = await import("@/lib/i18n/server");
    if (!isInstalled("llm") || !isInstalled("workspace")) throw new Error(t("The LLM plugin and the Workspace are needed for this (Menu → Plugins)."));
    const { currentAccountId } = await import("@/db/accounts");
    return await (await import("@/rsi/repair")).startProblemsFix((Array.isArray(ids) ? ids : []).map(Number).filter(Number.isInteger), currentAccountId());
  });
}

/** How far a repair is: its steps; when done, the problem as it is now (fixed with its undo entry, for the developer, or open again). */
export async function problemFixJobAction(job: string, id: number) {
  return run(async () => {
    const j = (await import("@/plugins/workspace/chat-jobs")).chatJob(String(job));
    if (!j) throw new Error("The repair isn't known (the server was restarted?) — press 🩹 again.");
    const problem = j.done ? (await import("@/lib/problems")).getProblem(Number(id)) : null;
    return { done: j.done, steps: j.steps, reply: j.result?.reply ?? null, undoId: j.result?.undoId ?? null, error: j.error ?? null, problem };
  });
}

export async function setProblemStatusAction(id: number, status: ProblemStatus) {
  return run(async () => {
    if (!["open", "dismissed", "fixed"].includes(status)) throw new Error("Only open, dismissed or fixed can be set by hand.");
    (await import("@/lib/problems")).setProblemStatus(Number(id), status);
    return {};
  });
}

export async function developerReportAction(id: number) {
  return run(async () => {
    const { developerReport, getProblem } = await import("@/lib/problems");
    const p = getProblem(Number(id));
    if (!p) throw new Error(`There is no problem ${id}.`);
    return { text: developerReport(p) };
  });
}
