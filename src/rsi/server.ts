import { onSignal } from "@/kernel/signals";
import type { Proposal } from "@/lib/proposals/point";
import { proposalSources } from "@/lib/proposals/point";
import { attentionSources } from "@/os/notifications";
import { flowActionsPoint } from "@/plugins/workspace/flows/actions";
import { rsiAttention } from "./attention";
import { RSI_FLOW_ACTIONS } from "./flow-actions";

/**
 * The RSI layer plugged in, once per process (imported by src/plugins/contributions.ts, before anything serves): its items in the 🔔,
 * its actions for flows and views, its proposals in the review queue, and what it listens to — the layers below only signal
 * (src/kernel/signals.ts), it makes something of it. Contributed as "core:rsi": always there.
 */

attentionSources.contribute("core:rsi", rsiAttention);
flowActionsPoint.contribute("core:rsi", RSI_FLOW_ACTIONS);

proposalSources.contribute("core:rsi", [
  {
    id: "rsi",
    get label() {
      return "Self-improvement";
    },
    async entries(list: Proposal[]) {
      const { t } = await import("@/lib/i18n/server");
      const what: Record<string, string> = { automate: t("Automate"), "build-tool": t("Build a tool"), learn: t("Learn"), propose: t("Improve"), improve: t("Improve"), adapt: t("Adapt") };
      return list.map((p) => {
        const x = p.payload as { situation?: { title?: string; href?: string }; rule?: string };
        return { title: `${what[p.kind] ?? p.kind}: ${p.why}`, detail: [p.subjectRef, x.rule ? `${t("Rule")}: ${x.rule}` : ""].filter(Boolean).join("\n"), ...(x.situation?.href ? { href: x.situation.href } : {}) };
      });
    },
    labels: () => ({ yes: "Apply", no: "Dismiss" }),
    async apply(p: Proposal) {
      const x = p.payload as { situation?: { title?: string; kind?: string }; intent?: { name?: string; arg?: string }; rule?: string };
      const { startImprovement } = await import("./engine");
      const { job } = await startImprovement({ title: p.why, situation: `${x.situation?.kind ?? ""}: ${x.situation?.title ?? p.why} (${p.subjectRef})`, intent: `${x.intent?.name ?? p.kind}${x.intent?.arg ? ` (${x.intent.arg})` : ""}`, rule: x.rule ?? "" });
      return { message: `Zeff is building it (job ${job.slice(0, 8)}) — what it changed is one Undo.` };
    },
  },
]);

async function noteRunNeeds(id: number): Promise<void> {
  const run = (await import("@/lib/work/store")).getRun(id);
  const res = run?.result ? (await import("@/lib/work/outcome")).normalizeResult(JSON.parse(run.result)) : null;
  if (run && res?.needs?.length) await (await import("./needs")).noteNeeds({ id: run.id, repo: run.repo, provider: run.provider, ticket: run.ticket }, res.needs);
}

// What the layers below signal, taken up: a run that ended — a plugin's tool that kept failing in it is a problem (tool-failures.ts).
const g = globalThis as { __zeffRsiListening?: boolean };
if (!g.__zeffRsiListening) {
  g.__zeffRsiListening = true;
  onSignal(
    (s) => {
      const id = Number(s.data?.runId);
      if (Number.isInteger(id)) void import("./tool-failures").then((m) => m.noteToolFailures(id)).catch(() => undefined);
      // (what it lacked, named in its result: offered in the 🔔 — set up or built on your click: needs.ts)
      if (Number.isInteger(id)) void noteRunNeeds(id).catch(() => undefined);
    },
    ["run.ended"],
  );
}
