import { createHash } from "node:crypto";
import type { Attention } from "@/lib/attention";
import { t } from "@/lib/i18n/server";

/**
 * What the OS adds to what needs you (the header's 🔔 and the desktop notifications, beside lib/attention's sign-ins and questions),
 * found by itself on every page:
 * - flows that wait for permissions they ask for — one item for all of them, granted at once from the menu;
 * - problems that need someone (the Problems page), as one line;
 * - repairs Zeff made on trial — each kept or rolled back from the menu;
 * - the plugins' offers (src/os/offers.ts) — each taken or put away from the menu;
 * - a plugin's tool that keeps failing for the agents — offered for repair (🩹 on the Problems page);
 * - tools the agents wrote for themselves, waiting to be switched on (src/os/tools-to-switch-on.ts).
 * Each part on its own: one that fails leaves the others. Server only.
 */

const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const hash = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 12);

export async function osAttention(): Promise<Attention[]> {
  const out: Attention[] = [];
  const { isInstalled } = await import("@/plugins/state");
  const workspace = isInstalled("workspace");

  if (workspace) {
    try {
      const { flowsAwaitingPermissions } = await import("./flow-permissions");
      const flows = await flowsAwaitingPermissions();
      if (flows.length)
        out.push({
          // (a new flow asking, or a flow asking more: a new key — notified again)
          key: `permissions:${hash(flows.map((f) => `${f.pageId}:${f.asks.join("|")}`).join(","))}`,
          kind: "permissions",
          title: flows.length === 1 ? t("A flow waits for permissions") : t("{n} flows wait for permissions", { n: flows.length }),
          body: short(flows.map((f) => f.title).join(", "), 300),
          at: new Date(0).toISOString(),
          href: flows.length === 1 ? `/studio?flow=${flows[0].pageId}` : "/studio",
          flows: flows.map((f) => ({ pageId: f.pageId, title: f.title, asks: f.asks })),
        });
    } catch (e) {
      console.error("[notifications] flows waiting for permissions:", e instanceof Error ? e.message : e);
    }

    try {
      const { repairsOnTrial } = await import("./auto-fix");
      for (const p of repairsOnTrial())
        out.push({
          key: `trial:${p.id}:${p.fix?.undo ?? ""}`,
          kind: "trial",
          title: t("Repaired on trial: {title}", { title: short(p.title, 120) }),
          body: short(p.fix?.reply?.trim() || t("Zeff changed what failed. It is kept after a quiet week, and rolled back if it fails again."), 400),
          at: p.fix?.at ?? p.lastAt,
          href: `/problems#problem-${p.id}`,
          problemId: p.id,
        });
    } catch (e) {
      console.error("[notifications] repairs on trial:", e instanceof Error ? e.message : e);
    }
  }

  try {
    const { listProblems } = await import("@/lib/problems");
    const open = listProblems({ limit: 200 }).filter((p) => p.status === "open" || p.status === "developer");
    if (open.length)
      out.push({
        key: `problems:${open.length}`,
        kind: "problem",
        title: open.length === 1 ? t("A problem needs someone") : t("{n} problems need someone", { n: open.length }),
        body: short(open.slice(0, 3).map((p) => p.title).join(" · "), 300),
        at: open[0].lastAt,
        href: "/problems",
        count: open.length,
        // (the Problems page has them; a desktop ping for each change of the number would be noise)
        notify: false,
      });
  } catch (e) {
    console.error("[notifications] problems:", e instanceof Error ? e.message : e);
  }

  try {
    const { listProblems } = await import("@/lib/problems");
    for (const p of listProblems({ kind: "tool", limit: 20 }).filter((x) => x.status === "open"))
      out.push({
        // (counted up by the next run that fails with it — one notice for the problem, not for each run)
        key: `tool-failing:${p.id}:${p.returned ? "again" : ""}`,
        kind: "problem",
        title: t("A tool keeps failing for the agents: {tool}", { tool: short(p.ref.split("/").pop() || p.ref, 80) }),
        body: t("Zeff can look into it and repair the tool — 🩹 on the Problems page."),
        at: p.lastAt,
        href: `/problems#problem-${p.id}`,
      });
  } catch (e) {
    console.error("[notifications] failing tools:", e instanceof Error ? e.message : e);
  }

  try {
    const { toolsToSwitchOn } = await import("./tools-to-switch-on");
    for (const w of await toolsToSwitchOn())
      out.push({
        key: `tool-switch-on:${w.id}:${w.at}`,
        kind: "offer",
        title: t("The agents wrote themselves a tool: {name} — switch it on?", { name: short(w.name, 80) }),
        body: short(w.description || t("A plugin with an MCP server for the agents. It runs only once you switch it on; there you see what it asks for."), 300),
        at: w.at,
        href: `/plugins#ext-${w.id}`,
      });
  } catch (e) {
    console.error("[notifications] tools to switch on:", e instanceof Error ? e.message : e);
  }

  try {
    out.push(...(await (await import("./offers")).shownOffers()));
  } catch (e) {
    console.error("[notifications] offers:", e instanceof Error ? e.message : e);
  }
  return out;
}
