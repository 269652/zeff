import { createHash } from "node:crypto";
import type { Attention } from "@/lib/attention";
import { t } from "@/lib/i18n/server";
import { extensionPoint } from "@/lib/plugin-kit/extension-point";

/**
 * What the OS adds to what needs you (the header's 🔔 and the desktop notifications, beside lib/attention's sign-ins and questions),
 * found by itself on every page: flows that wait for permissions they ask for — one item for all of them, granted at once from the menu.
 * The layers above add their own through `attentionSources` — the RSI layer its problems, repairs on trial, offers and tools to switch
 * on (src/rsi/attention.ts); the OS doesn't know what they are. Each part on its own: one that fails leaves the others. Server only.
 */

/** What a layer above adds to the 🔔: its items, asked on every page. */
export const attentionSources = extensionPoint<() => Promise<Attention[]>>("os.attentionSources");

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
  }

  // (what the layers above add — the RSI layer's problems, repairs on trial, offers: src/rsi/attention.ts — each on its own)
  for (const { plugin, impl } of attentionSources.list()) {
    try {
      out.push(...(await impl()));
    } catch (e) {
      console.error(`[notifications] ${plugin}:`, e instanceof Error ? e.message : e);
    }
  }
  return out;
}
