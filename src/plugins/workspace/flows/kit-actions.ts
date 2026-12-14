import { extensionPoint } from "@/lib/plugin-kit/extension-point";
import type { FlowAction } from "./actions";
import type { FieldSpec } from "./types";

/**
 * The kit about itself, for flows and functions: what this Zeff can be built from (workspace/kit-catalog), and what of what is built
 * stands in the way (workspace/kit-health) — so a plugin's flow can pitch only what is possible here and point at what to repair.
 * Both read only. Server only.
 */

const f = (name: string, type: FieldSpec["type"], extra: Partial<FieldSpec> = {}): FieldSpec => ({ name, type, ...extra });

export const KIT_ACTIONS: FlowAction[] = [
  {
    name: "kit.catalog",
    group: "zeff",
    label: "What Zeff can be built from",
    summary:
      "Read off what is there now: the actions a flow step can call (with what each needs), the kinds of steps, the permissions, the view language's tags, the field types, the functions, the apps in the menu, the installed packages, the AIs, and this computer (Docker, the programs found, the Notebook's languages) — and all of it as text, a brief for an AI that pitches or builds. parts: a few of actions, steps, permissions, tags, fields, functions, apps, packages, ai, machine.",
    input: [f("parts", "list", { help: "Only these parts (none: all)" })],
    output: "{ actions, steps, permissions, tags, fields, functions, apps, packages, ai, machine: { platform, docker: { up, version }, programs, notebook }, counts, text }",
    run: async (i) => {
      const { kitCatalog } = await import("../kit-catalog");
      return kitCatalog(Array.isArray(i.parts) ? i.parts.map(String) : undefined);
    },
  },
  {
    name: "kit.health",
    group: "zeff",
    label: "What stands in the way",
    summary:
      "What of what is built needs you or a repair, found from Zeff's own records — names and numbers, never content: flows that failed lately (their last error, cut short), flows that wait for permissions they ask for, functions the AI wrote that are still switched off, installed apps whose own checks fail, and the problems Zeff recorded that need someone (kind problem: a failed job, a probe that stopped holding, an answer in a new shape — with whose it is). Each finding: { key (stable), kind, title, why, href, page, ref, fix } — fix: what would help, in words. Ready for proposal.sync.",
    input: [f("days", "number", { default: 14, help: "How far back failures count" })],
    output: "{ findings: [{ key, kind, title, why, href, page, ref, fix, observedAt }], counts, repairs: { problems, changes, verified, regressed, verifiedShare, regressionShare, medianToSuccessMs, openKitGaps } | null, offers: { offers, open, accepted, dismissed, expired, observed, medianObservedToOfferMs, acceptedShare, medianOfferToDecisionMs, afterAccept: { resolved, persisting, unknown }, sources: [{ source, offers, open, accepted, dismissed, expired }] } | null } — observedAt: when a finding was first seen (give it to proposal.put); offers: how the proposals of flows fared, from times and identifiers only",
    run: async (i) => (await import("../kit-health")).kitHealth({ days: Number(i.days) || 14 }),
  },
];

extensionPoint<FlowAction[]>("workspace.flowActions").contribute("core:kit", KIT_ACTIONS);
