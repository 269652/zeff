import { extensionPoint } from "@/lib/plugin-kit/extension-point";
import type { FlowAction } from "./actions";
import type { FieldSpec } from "./types";

/**
 * Hints (lib/hints, docs/hints.md): a short note a flow leaves for you on a page of Zeff — it says something there and may offer
 * one link; it never does anything by itself. Needs the flow's permission `hints`. Server only.
 */
const f = (name: string, type: FieldSpec["type"], extra: Partial<FieldSpec> = {}): FieldSpec => ({ name, type, ...extra });

export const HINT_ACTIONS: FlowAction[] = [
  {
    name: "hint.put",
    group: "zeff",
    label: "A hint on a page",
    summary:
      'A short note shown to you on a page of Zeff until you close it: key (the flow\'s own name for it — put again it is the same hint; one you closed stays closed), page (its route: "/todos", "/workspace/[id]" with ref — the page\'s number), text (at most 300 characters), optionally one link to a page of Zeff (href, label) and days (how long it shows: 14).',
    input: [f("key", "text", { required: true }), f("page", "text", { required: true }), f("ref", "text"), f("text", "text", { required: true }), f("href", "text"), f("label", "text"), f("days", "number", { default: 14 })],
    output: "{ id, shown } — shown: false when you closed this hint before",
    writes: true,
    needs: ["hints"],
    run: async (i, ctx) => {
      if (!ctx.perms.hints) throw new Error("This flow may not leave hints on pages — grant it under the flow's permissions (hints).");
      const { putHint } = await import("@/lib/hints");
      return putHint({ key: String(i.key ?? ""), page: String(i.page ?? ""), ref: i.ref == null ? "" : String(i.ref), text: String(i.text ?? ""), href: typeof i.href === "string" ? i.href : undefined, label: typeof i.label === "string" ? i.label : undefined, days: Number(i.days) || undefined, source: ctx.flow });
    },
  },
  {
    name: "hint.clear",
    group: "zeff",
    label: "A hint taken back",
    summary: "The hint of this key removed (what it pointed at is over).",
    input: [f("key", "text", { required: true })],
    output: "{ cleared }",
    writes: true,
    needs: ["hints"],
    run: async (i, ctx) => {
      if (!ctx.perms.hints) throw new Error("This flow may not leave hints on pages — grant it under the flow's permissions (hints).");
      const { clearHint } = await import("@/lib/hints");
      return { cleared: clearHint(String(i.key ?? "")) };
    },
  },
];

extensionPoint<FlowAction[]>("workspace.flowActions").contribute("core:hints", HINT_ACTIONS);
