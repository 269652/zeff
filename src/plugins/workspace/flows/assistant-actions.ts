import { extensionPoint } from "@/lib/plugin-kit/extension-point";
import type { FlowAction } from "./actions";
import type { FieldSpec } from "./types";

/**
 * The Workspace assistant as a step of a flow: a request worked through with all its tools (agent-run.ts) — pages, databases, views
 * and flows made or changed. Needs the flow's permission `assistant`, which you grant: a view's button can't hand a row's text to the
 * assistant (view-template.ts), a flow you allowed to can. What the assistant makes that runs code stays switched off, a flow it makes
 * has no permissions, and the whole run is one entry of the undo history (its `undo` — the change card shows it). A change on trial: `hold`
 * keeps that entry until it is undone or kept (assistant.keep), and a later run `into` it joins it — one Undo takes the build and every
 * change steered into it back. Never in a dry run. Server only.
 */
const f = (name: string, type: FieldSpec["type"], extra: Partial<FieldSpec> = {}): FieldSpec => ({ name, type, ...extra });

export const ASSISTANT_ACTIONS: FlowAction[] = [
  {
    name: "assistant.run",
    group: "ai",
    label: "Hand a request to the assistant",
    summary:
      "The Workspace assistant works a request through with all its tools — it makes and changes pages, databases, views and flows — and says what it did. request (at most 4000 characters: say what to build, from what, and where), page (the page it is about, a number), label (what the undo history calls it), hold (true: a change on trial — its undo entry is kept until it is undone or kept with assistant.keep, beyond the history's last 40 entries and 30 days), into (an earlier run's undo number: what this run changes joins it, so one Undo takes both back — steering a change on trial). Takes minutes. What it makes that runs code stays switched off; all of it can be undone as one. Needs the flow's “assistant” and “ai” permissions. Never in a dry run.",
    input: [
      f("request", "text", { required: true }),
      f("page", "number", { help: "The page it is about (“this page” to the assistant)" }),
      f("label", "text", { help: "What the undo history calls it" }),
      f("hold", "boolean", { help: "A change on trial: its undo entry is kept until it is undone or kept (assistant.keep)" }),
      f("into", "number", { help: "An earlier run's undo number: this run's changes join it — one Undo takes both back" }),
    ],
    output: "{ reply, changed, undo (the number of what it changed — <changes undo=…/> shows it; with into: that number, now with this run's changes too; null: nothing), steps, failed, made: [{ title, kind, href }] }",
    writes: true,
    needs: ["assistant", "ai"],
    run: async (i, ctx) => {
      if (!ctx.perms.assistant) throw new Error("This flow may not hand requests to the assistant — grant it under the flow's permissions (assistant).");
      // (the assistant is the AI at work: it costs what the AI costs)
      ctx.may("ai");
      if (ctx.dryRun) return { dryRun: true, reply: "", changed: false, undo: null, steps: 0, failed: 0, made: [] };
      if (!(await import("@/plugins/state")).isInstalled("llm")) throw new Error("The LLM plugin is needed for this (Menu → Plugins).");
      const page = Number(i.page);
      const { runAssistantRequest } = await import("../agent-run");
      const into = Number(i.into);
      return runAssistantRequest(typeof i.request === "string" ? i.request : "", {
        ...(Number.isInteger(page) && page > 0 ? { page } : {}),
        ...(typeof i.label === "string" && i.label.trim() ? { label: i.label } : {}),
        ...(Number.isInteger(into) && into > 0 ? { into } : {}),
        ...(i.hold === true || i.hold === "true" ? { hold: true } : {}),
      });
    },
  },
  {
    name: "assistant.keep",
    group: "ai",
    label: "Keep a change on trial",
    summary:
      "What an assistant.run with hold changed is kept: its undo entry is let go — from then on it goes as every entry of the undo history does (the last 40, for 30 days). undo: the number assistant.run gave. Changes nothing in the Workspace. { kept: false }: it wasn't held (kept before, undone, or gone).",
    input: [f("undo", "number", { required: true, help: "The undo number assistant.run gave" })],
    output: "{ kept }",
    run: async (i, ctx) => {
      const id = Number(i.undo);
      if (!Number.isInteger(id) || id <= 0) throw new Error("undo: the number assistant.run gave.");
      if (ctx.dryRun) return { dryRun: true, kept: false };
      return { kept: (await import("../undo")).releaseUndo(id) };
    },
  },
];

extensionPoint<FlowAction[]>("workspace.flowActions").contribute("core:assistant", ASSISTANT_ACTIONS);
