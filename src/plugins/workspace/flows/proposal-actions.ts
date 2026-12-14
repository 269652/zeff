import { extensionPoint } from "@/lib/plugin-kit/extension-point";
import type { PutInput } from "../kit-proposals";
import type { FlowAction } from "./actions";
import type { FieldSpec } from "./types";

/**
 * Proposals for flows (lib/proposals through workspace/kit-proposals): one way for anything built from the kit to suggest something
 * and hear your answer — the review queue shows it (and a hint on its page), the same key is never proposed twice, a dismissed one
 * never again, "Later" puts it off, every decision goes to the learning ledger. Accepting runs a flow of the proposer's own app with
 * the proposal as its input. Putting and deciding need the flow's permission `proposals`. Server only.
 */

const f = (name: string, type: FieldSpec["type"], extra: Partial<FieldSpec> = {}): FieldSpec => ({ name, type, ...extra });
const kit = () => import("../kit-proposals");

const PUT_FIELDS: FieldSpec[] = [
  f("key", "text", { required: true, help: "The flow's own stable name for it — the same key is the same proposal" }),
  f("title", "text", { required: true, help: "What would change (one line)" }),
  f("why", "text", { help: "Why — what shows it (one or two sentences)" }),
  f("detail", "text", { help: "More: what exactly would be done" }),
  f("kind", "text", { help: "Its kind, in the app's words" }),
  f("href", "text", { help: "A page of Zeff it is about (/…)" }),
  f("page", "text", { help: "A page route to show it on as a hint: /todos, /workspace/[id] with ref" }),
  f("ref", "text", { help: "Which page of that route (a Workspace page's number)" }),
  f("row", "row", { help: "The row it is about: row in the accepting flow" }),
  f("data", "json", { help: "What the accepting flow is given (input.proposal.data)" }),
  f("accept", "text", { help: "A flow of the same app run when you accept it" }),
  f("dismiss", "text", { help: "A flow of the same app run when you dismiss it" }),
  f("source", "text", { help: "Its group within the app (default: proposals)" }),
  f("label", "text", { help: "The group's heading in the review queue" }),
  f("confidence", "number", { help: "How sure, 0–1" }),
  f("reopen", "boolean", { help: "One that expired comes back when proposed again" }),
  f("observedAt", "text", { help: "When what it is about was first noticed (an ISO time) — the earliest given is kept; leave it out when not known" }),
];

export const PROPOSAL_ACTIONS: FlowAction[] = [
  {
    name: "proposal.put",
    group: "zeff",
    label: "Propose something to you",
    summary:
      "Something for you to accept or dismiss, in the review queue (with page/ref also as a hint on that page): key (the flow's stable name for it — put again it is the same proposal, renewed while it waits; one you decided is left alone, a dismissed one is never proposed again), title, why, detail, kind, href, row, data, and accept / dismiss — flows of the same app run with { proposal: { id, key, title, why, detail, kind, data } } as input (and row) when you decide. Grouped by source (default “proposals”) under label. observedAt: when what it is about was first noticed — kit.health's offers measure from it how fast an offer follows (the earliest time given is kept; none given is no sample).",
    input: PUT_FIELDS,
    output: "{ id, created, status, source } — status: open, or accepted / dismissed / expired when you decided it before",
    writes: true,
    needs: ["proposals"],
    run: async (i, ctx) => {
      if (ctx.dryRun) return { id: 0, created: false, status: "open", source: "", dry: true };
      return (await kit()).putKitProposal(ctx.flow, i as PutInput);
    },
  },
  {
    name: "proposal.sync",
    group: "zeff",
    label: "Proposals: the whole current set",
    summary:
      "A detector's findings as they are now: each of items ({ key, title, why, … } as proposal.put) put, and the open proposals of that source it no longer names expired — what went away goes away (a dismissed one stays dismissed). source, label for the group. Each sync is noted: an accepted one a later sync no longer names counts as resolved in kit.health's offers, one it names again as persisting.",
    input: [f("items", "list", { required: true, help: "The proposals as proposal.put takes them" }), f("source", "text"), f("label", "text")],
    output: "{ put, created, expired }",
    writes: true,
    needs: ["proposals"],
    run: async (i, ctx) => {
      const items = Array.isArray(i.items) ? (i.items as PutInput[]).filter((x) => x && typeof x === "object") : [];
      if (ctx.dryRun) return { put: items.length, created: 0, expired: 0, dry: true };
      return (await kit()).syncKitProposals(ctx.flow, i.source, items, i.label);
    },
  },
  {
    name: "proposal.list",
    group: "zeff",
    label: "This app's proposals",
    summary: "The proposals of this flow's own app (one source, or all): status open (default — what waits, put-off ones too), accepted, dismissed, expired or all; newest first. Reads only.",
    input: [f("source", "text"), f("status", "text", { default: "open", options: ["open", "accepted", "dismissed", "expired", "all"] }), f("limit", "number", { default: 100 })],
    output: "[{ id, key, title, why, detail, kind, status, href, row, data, source, snoozedUntil, createdAt, decidedAt }]",
    run: async (i, ctx) => (await kit()).listKitProposals(ctx.flow, i),
  },
  {
    name: "proposal.decide",
    group: "zeff",
    label: "Decide one of this app's proposals",
    summary:
      "One of this app's proposals decided — a button in its own view: verdict accepted (its accept flow runs), dismissed (never proposed again), or later (put off for days, 3 by default). What the deciding flow says (its output's message) is the message; a row it names (output.row — the one it made) comes back as row: a button's fill=\"selected=row\" opens it.",
    input: [f("id", "number", { required: true }), f("verdict", "text", { required: true, options: ["accepted", "dismissed", "later"] }), f("days", "number", { default: 3 })],
    output: "{ status, message, row }",
    writes: true,
    needs: ["proposals"],
    run: async (i, ctx) => {
      if (ctx.dryRun) return { status: "open", dry: true };
      return (await kit()).decideKitProposal(ctx.flow, i.id, i.verdict, i.days);
    },
  },
];

extensionPoint<FlowAction[]>("workspace.flowActions").contribute("core:proposals", PROPOSAL_ACTIONS);
