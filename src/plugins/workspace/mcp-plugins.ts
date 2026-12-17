/**
 * The assistant's tools for plugins in the plugins folder: one read whole (its manifest, its texts, its earlier states), one written — a
 * new plugin, or a change of one (its manifest, its translations, its files) — and an earlier state brought back. What the AI writes here
 * is kit only: a plugin asking for "exec" is not written by the AI — except for a tool of the agents' own, an MCP server the workers start
 * (contributes.workerMcpServers), so that the agents can write themselves a tool for a system they keep working on by hand; hooks stay out.
 * Such a plugin is asked to be switched on (the 🔔: src/os/notifications.ts) — nothing the AI wrote runs before. It is checked as any plugin folder is,
 * kept as a version first (Undo, workspace_restore_plugin), and left SWITCHED OFF — one that was on is switched off — until the user turns
 * it on under Menu → Plugins, where they see what it asks for. Server only.
 */
import fs from "node:fs";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { guarded, type Helpers } from "./mcp";

/** The texts of a plugin's folder shown at most (a big package is named, not shown whole). */
const SHOW_BYTES = 200_000;
const SKIP = new Set(["node_modules", ".git", ".cache"]);

const cleanId = (v: string) => v.trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");

/** A folder's files as text (a picture or another binary file: named only), within SHOW_BYTES. */
function textsOf(dir: string): { files: Record<string, string | null>; cut: string[] } {
  const files: Record<string, string | null> = {};
  const cut: string[] = [];
  let shown = 0;
  const walk = (rel: string) => {
    for (const e of fs.readdirSync(/*turbopackIgnore: true*/ path.join(dir, rel), { withFileTypes: true })) {
      if (SKIP.has(e.name)) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(r);
      else if (e.isFile()) {
        const buf = fs.readFileSync(/*turbopackIgnore: true*/ path.join(dir, r));
        if (buf.includes(0)) files[r] = null;
        else if (shown + buf.length > SHOW_BYTES) cut.push(r);
        else {
          files[r] = buf.toString("utf8");
          shown += buf.length;
        }
      }
    }
  };
  walk("");
  return { files, cut };
}

const show = (files: Record<string, string | null>) =>
  Object.entries(files)
    .sort(([a], [b]) => (a === "zeff-plugin.json" ? -1 : b === "zeff-plugin.json" ? 1 : a.localeCompare(b)))
    .map(([f, text]) => (text === null ? `--- ${f} --- (not text: kept as it is)` : `--- ${f} ---\n${text}`))
    .join("\n\n");

export function registerPluginTools(server: McpServer, h: Helpers): void {
  server.registerTool(
    "workspace_plugin_source",
    {
      title: "A plugin's manifest, translations and files",
      description:
        "A plugin of the plugins folder whole: its manifest (zeff-plugin.json), its translations (i18n/<lang>.json) and its other text files, and its earlier states (id, when, by whom). With version (an id from that list): that earlier state instead. Read it before you change it (workspace_save_plugin).",
      inputSchema: z.object({ id: z.string(), version: z.number().int().positive().optional() }),
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ id, version }) =>
      guarded(h, async () => {
        const pid = cleanId(id);
        const pv = await import("./plugin-versions");
        if (version) {
          const v = pv.pluginVersionFiles(version);
          if (!v || v.plugin !== pid) return h.fail(`“${pid}” has no kept state ${version} — workspace_plugin_source without version lists them.`);
          return h.ok(`${pid} in its kept state ${version}:\n\n${show(v.files)}`);
        }
        const { pluginsRoot, getPlugin } = await import("@/lib/ext/registry");
        const dir = path.join(pluginsRoot(), pid);
        if (!fs.existsSync(/*turbopackIgnore: true*/ path.join(dir, "zeff-plugin.json"))) return h.fail(`There is no plugin “${pid}” in the plugins folder — a new one is written with workspace_save_plugin.`);
        const { files, cut } = textsOf(dir);
        const p = getPlugin(pid);
        const versions = pv.pluginVersions(pid);
        return h.ok(
          [
            `${pid} — ${p?.enabled ? "switched on" : "switched off"}${p?.ungranted.length ? ` (asks for more than the user granted: ${p.ungranted.join(", ")})` : ""}`,
            "",
            show(files),
            ...(cut.length ? ["", `Not shown (too much at once): ${cut.join(", ")} — they stay as they are when you save with keep: true.`] : []),
            ...(versions.length ? ["", `Earlier states (newest first): ${versions.map((v) => `${v.id} (${v.at.slice(0, 16).replace("T", " ")}, ${v.by})`).join(", ")}`] : []),
          ].join("\n"),
        );
      }),
  );

  server.registerTool(
    "workspace_save_plugin",
    {
      title: "Write or change a plugin",
      description:
        "Writes a plugin into the plugins folder: its manifest (what zeff-plugin.json holds — read docs on the manifest first: its contributes slots, workspacePackages, lambdas, locales), and its files by their path in the folder (i18n/de.json for its German texts, a package's JSON, rules …). With keep: true (the default) the files it has and you don't send stay as they are — send only what changes; remove names files to take away. A plugin asking for \"exec\" is not written by you — except a tool for the agents: an MCP server (contributes.workerMcpServers, stdio: e.g. {\"command\":\"node\",\"args\":[\"./server.mjs\"]}, its code in files) and nothing else that runs programs (no hooks); read one first as an example (workspace_plugin_source browser-mcp). Once switched on, every agent has its tools (mcp__ext-<plugin>-<server>__<tool>); the person is asked to switch it on. It is checked like any plugin folder (nothing is written when it doesn't pass), what it was is kept as a version (Undo, workspace_restore_plugin), and it is SWITCHED OFF afterwards — one that was on too — until the user turns it on under Menu → Plugins, where they see what it asks for. Tell them that.",
      inputSchema: z.object({
        id: z.string(),
        manifest: z.record(z.string(), z.unknown()),
        files: z.record(z.string(), z.string().max(1_000_000)).optional(),
        keep: z.boolean().optional(),
        remove: z.array(z.string()).max(200).optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async ({ id, manifest, files, keep, remove }) =>
      guarded(h, async () => {
        const pid = cleanId(id);
        const asks = Array.isArray(manifest.permissions) ? manifest.permissions.map(String) : [];
        const contributes = (manifest.contributes ?? {}) as { hooks?: Record<string, unknown>; workerMcpServers?: Record<string, unknown> };
        const servers = Object.values(contributes.workerMcpServers ?? {}).filter((s) => !!s && typeof s === "object" && "command" in s);
        // (exec only for the agents' own tools: an MCP server the workers start, switched on by the person — never hooks)
        const tool = servers.length > 0 && !Object.keys(contributes.hooks ?? {}).length;
        if (asks.includes("exec") && !tool) return h.fail("Not written — a plugin asking for \"exec\" isn't the AI's to write, but for an MCP server of the agents (contributes.workerMcpServers) without hooks: build it from the kit (blocks, flows, lambdas), or ask the user to add that part by hand.");
        const { getPlugin, setEnabled } = await import("@/lib/ext/registry");
        const before = getPlugin(pid);
        const { savePlugin } = await import("./meta");
        const r = savePlugin({ id: pid, manifest, files: files ?? {} }, "ai", { keep: keep !== false, remove: remove ?? [] });
        // (what the AI changed runs only once the user has seen it: one that was on goes off)
        if (before?.enabled) setEnabled(pid, false);
        // (a tool for the agents waits for the person's click: the 🔔 asks for it)
        if (tool) (await import("@/rsi/tools-to-switch-on")).askToSwitchOn(pid);
        const now = getPlugin(pid);
        return h.ok(
          [
            `Saved the plugin “${r.id}” ${r.version} (${before ? "changed — what it was is kept as a version" : "new"}).`,
            `It is SWITCHED OFF${before?.enabled ? " (it was on)" : ""} until the user turns it on under Menu → Plugins.${tool ? " Zeff asks them to (🔔); from then on every agent has its tools. Go on without it in this run." : ""}`,
            `It asks for: ${now?.manifest.permissions.length ? now.manifest.permissions.join(", ") : "no permissions"}.`,
            ...(r.warnings.length ? [`Warnings: ${r.warnings.join("; ")}`] : []),
          ].join("\n"),
        );
      }),
  );

  server.registerTool(
    "workspace_restore_plugin",
    {
      title: "Bring a plugin's earlier state back",
      description: "Puts an earlier state of a plugin back (workspace_plugin_source lists them); what it is now is kept as a version in turn. It is switched off afterwards until the user turns it on.",
      inputSchema: z.object({ id: z.string(), version: z.number().int().positive() }),
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async ({ id, version }) =>
      guarded(h, async () => {
        const pid = cleanId(id);
        const { getPlugin, setEnabled } = await import("@/lib/ext/registry");
        const before = getPlugin(pid);
        const kept = (await import("./plugin-versions")).putPluginVersion(pid, version, "ai");
        (await import("./undo")).rememberUndo(`plugin:${pid}`, { kind: "plugin", id: pid, version: kept });
        if (before?.enabled) setEnabled(pid, false);
        return h.ok(`“${pid}” is as it was in state ${version}${kept ? ` (what it was is kept as state ${kept})` : ""}. It is switched off until the user turns it on under Menu → Plugins.`);
      }),
  );
}
