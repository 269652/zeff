import { t } from "@/lib/i18n/server";

/**
 * Flows that ask for permissions nobody granted yet — what needs them fails until then — found by themselves (the notifications menu
 * asks on every page) and granted in one go: each flow gets exactly what it asked for (its `requested`), nothing more, as its
 * Permissions tab's "Grant" would; all of it one undo entry. Server only.
 */

export type FlowAsking = {
  pageId: number;
  name: string;
  title: string;
  /** What it asks and doesn't hold, in words ("The AI", "Databases it may write: 12, 14"). */
  asks: string[];
};

const shown = (v: unknown): string => (Array.isArray(v) ? v.map((x) => (typeof x === "object" ? JSON.stringify(x) : String(x))).join(", ") : typeof v === "boolean" ? "" : typeof v === "object" && v ? JSON.stringify(v) : String(v));

/** The flows (switched on) that wait for permissions they ask for, with what each asks. */
export async function flowsAwaitingPermissions(): Promise<FlowAsking[]> {
  const { listFlows } = await import("@/plugins/workspace/flows/store");
  const { stillAsked } = await import("@/plugins/workspace/flows/needs");
  const { PERMISSIONS } = await import("@/plugins/workspace/flows/permissions");
  const labels = PERMISSIONS as Record<string, { label?: string }>;
  return listFlows().flatMap((f): FlowAsking[] => {
    if (f.enabled === false) return [];
    const open = stillAsked(f.permissions, f.requested) as Record<string, unknown>;
    const keys = Object.keys(open);
    if (!keys.length) return [];
    return [{ pageId: f.pageId, name: f.name, title: f.title || f.name, asks: keys.map((k) => [labels[k]?.label ?? k, shown(open[k])].filter(Boolean).join(": ")) }];
  });
}

/**
 * What the flows ask for, granted (all of them, or those named by page): each flow's `requested` merged into its permissions, and the
 * request cleared — one undo entry, so one Undo takes it all back. The flows granted.
 */
export async function grantAllAsked(pageIds?: number[]): Promise<{ granted: FlowAsking[]; undoId: number | null }> {
  const waiting = (await flowsAwaitingPermissions()).filter((f) => !pageIds || pageIds.includes(f.pageId));
  if (!waiting.length) return { granted: [], undoId: null };
  const { getFlow, saveFlow } = await import("@/plugins/workspace/flows/store");
  const { grantRequested } = await import("@/plugins/workspace/flows/needs");
  const { rememberUndo, undoable } = await import("@/plugins/workspace/undo");
  const { undoId } = await undoable(
    t("Permissions granted to {n} flows", { n: waiting.length }),
    () => {
      for (const w of waiting) {
        const f = getFlow(w.pageId);
        if (!f) continue;
        // (Undo puts back what it held and asked for — a version's restore alone would keep the grant)
        rememberUndo(`flow-grants:${f.pageId}`, { kind: "flow-grants", pageId: f.pageId, permissions: f.permissions, requested: f.requested ?? null });
        saveFlow(f.pageId, { ...f, permissions: grantRequested(f.permissions, f.requested), requested: undefined });
      }
    },
    "you",
  );
  return { granted: waiting, undoId };
}
