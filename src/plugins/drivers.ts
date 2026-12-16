import path from "node:path";
import { automationEnv } from "@/kernel/connections/chrome";
import { integrationDriverPath } from "@/lib/integrations/server";

/**
 * The plugins' browser drivers (MCP servers over stdio, run by Zeff) — Outlook Web serves the mail and
 * the calendar plugin. Signal's attaches to Signal Desktop instead (its own debug port, see signal/endpoint.ts).
 */
export type DriverId = CoreDriverId | (string & {});
type CoreDriverId = "teams" | "gitlab" | "outlook" | "gmail" | "whatsapp" | "signal" | "keep" | "google-calendar";

/** Where a plugin's driver is — in its integration's mount, else in src/plugins/<id>/. */
export const driverPath = (id: DriverId) => integrationDriverPath(id) ?? path.join(/*turbopackIgnore: true*/ process.cwd(), "src", "plugins", id, "driver.mjs");

// (the automation Chrome's endpoint and whether it answers: a connection of the kernel's — src/kernel/connections/chrome.ts)
export { automationCdp, automationEnv, automationUp, cdpUp } from "@/kernel/connections/chrome";

type DriverCall = (name: string, args: Record<string, unknown>) => Promise<unknown>;

/**
 * A connector's driver run for one session of tool calls (body gets `call(tool, args)`, answered as an MCP result) — its plugin's driver
 * lambda (`<id>.driver`, kind driver — the scraper kept in the plugin, fixable in the Studio) when its port is on, else the built-in's
 * program. What calls it (a reply sent, a history pulled) needn't know which.
 */
export async function runDriver<T>(id: DriverId, label: string, body: (call: DriverCall) => Promise<T>, timeoutMs = 150000, extraEnv: Record<string, string> = {}): Promise<T> {
  const { getLambda } = await import("@/plugins/workspace/lambdas/store");
  const name = `${id}.driver`;
  if (getLambda(name)?.manifest.kind === "driver") {
    const { invokeLambda } = await import("@/plugins/workspace/lambdas/run");
    return body(async (tool, args) => {
      const r = await invokeLambda(name, { tool, args }, { asDriver: true });
      // (a failure thrown, as the built-in's stdio session does — handed back as text, a caller took it for its answer: "sent" when nothing went)
      if (!r.ok) {
        const why = String(r.error ?? "").replace(/^Error:\s*/, "");
        // (a driver that doesn't know the tool is an old one — a plugin installed before it had it, or your saved copy of it in the Studio over the
        // plugin's newer one: said with what to do, not left as the runner's bare words)
        if (/has no tool/i.test(why)) {
          const lam = getLambda(name);
          const { t } = await import("@/lib/i18n/server");
          throw new Error(
            lam?.changed
              ? t("The driver “{name}” has no tool “{tool}”: your saved copy of it in the Studio (Lambdas) is older than the plugin's — reset it there to the plugin's.", { name, tool })
              : t("The driver “{name}” has no tool “{tool}”: the plugin installed here is older — update it under Plugins.", { name, tool }),
          );
        }
        throw new Error(why || `${tool} returned an error`);
      }
      return { content: [{ type: "text", text: typeof r.result === "string" ? r.result : JSON.stringify(r.result) }] };
    });
  }
  const { runStdioSession } = await import("@/lib/mcp/stdio");
  // (what it says on stderr — its step log — into the server's log as it goes: where a run that hangs is)
  return runStdioSession({ command: process.execPath, args: [driverPath(id)], env: { ...automationEnv(), ...extraEnv }, label, onStderrLine: (line) => console.log(`[${id}] ${line.slice(0, 400)}`) }, body, timeoutMs);
}
