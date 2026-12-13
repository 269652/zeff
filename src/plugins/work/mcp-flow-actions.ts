import type { FlowAction } from "@/plugins/workspace/flows/actions";
import type { FieldSpec } from "@/plugins/workspace/flows/types";
import type { McpOverview } from "./mcp-shared";

/**
 * The agents' MCP servers as kit capabilities (what a setup step's block shows and its buttons do — the header's MCP menu does the same by
 * hand): how each server stands in every worker program (Claude, Copilot … — their plugins' hosts), a server the presets know added to
 * them, its sign-in started, all checked again. A view adds only a server the presets know (a remote one, by its name: figma, atlassian
 * …) — never a command of its own. Zeff's own servers (zeff, zeff-jira: Jira with the token made in Jira's setup) are reported too; Zeff
 * gives those to the runs itself. Contributed with the Work plugin's actions (flow-actions.ts). Server only.
 */

const f = (name: string, type: FieldSpec["type"], extra: Partial<FieldSpec> = {}): FieldSpec => ({ name, type, ...extra });
const names = (v: unknown): string[] => (Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : []).map((x) => String(x).trim()).filter((x) => /^[\w.-]{1,60}$/.test(x));
/** A server's name as a key a check can name ("zeff-jira" → zeff_jira). */
const keyOf = (name: string) => name.replace(/\W/g, "_");

type ServerState = {
  name: string;
  label: string;
  url: string | null;
  /** One the presets know (it can be added from a view). */
  known: boolean;
  /** Given by Zeff to the runs (not in a program's own settings). */
  zeff: boolean;
  /** In at least one worker program here (switched on). */
  there: boolean;
  connected: boolean;
  needsAuth: boolean;
  failed: boolean;
  /** What a program said when it isn't plainly well. */
  note: string | null;
  hosts: { host: string; name: string; status: string; note: string | null; canLogin: boolean }[];
};

async function servers(want: string[], check: boolean) {
  const { mcpOverview } = await import("./mcp-tools");
  const { MCP_PRESETS, presetFor } = await import("./mcp-shared");
  const o: McpOverview = await mcpOverview(null, check);
  const hosts = o.hosts.filter((h) => h.available);
  const all = want.length ? want : MCP_PRESETS.map((p) => p.spec.name);
  const list = all.map((name): ServerState => {
    const preset = presetFor(name);
    const server = preset?.spec.name ?? name;
    const per = hosts.flatMap((h) => {
      const s = h.servers.find((x) => x.name === server);
      return s ? [{ host: h.id, name: h.name, status: s.status, note: s.note ?? null, canLogin: !!s.can.login || s.status === "needs-auth" }] : [];
    });
    const on = per.filter((p) => p.status !== "disabled");
    const zeff = per.some((p) => hosts.find((h) => h.id === p.host)?.servers.find((x) => x.name === server)?.scope?.startsWith("Zeff"));
    return {
      name: server,
      label: preset?.label ?? server,
      url: preset?.spec.url ?? null,
      known: !!preset,
      zeff,
      there: on.length > 0,
      connected: on.some((p) => p.status === "connected"),
      needsAuth: on.some((p) => p.status === "needs-auth"),
      failed: on.length > 0 && on.every((p) => p.status === "failed"),
      note: on.find((p) => p.status !== "connected" && p.note)?.note ?? null,
      hosts: per,
    };
  });
  const { findUvx } = await import("@/lib/prerequisites-shared");
  return {
    hosts: o.hosts.map((h) => ({ id: h.id, name: h.name, available: h.available, signInNote: h.signInNote, error: h.error })),
    programs: hosts.length,
    servers: list,
    byName: Object.fromEntries(list.map((s) => [keyOf(s.name), s])),
    /** uv's uvx is here — what starts the agents' Jira server (mcp-atlassian). */
    uvx: !!findUvx(),
    checkedAt: o.checkedAt,
  };
}

const OUTPUT =
  "{ hosts: [{ id, name, available, signInNote, error }], programs (how many worker programs are here), servers: [{ name, label, url, known, zeff, there, connected, needsAuth, failed, note, hosts: [{ host, name, status, note, canLogin }] }], byName: { <name, - as _>: the same }, uvx, checkedAt }";

export const MCP_FLOW_ACTIONS: FlowAction[] = [
  {
    name: "mcp.servers", view: "auto",
    group: "work",
    label: "The agents' MCP servers",
    summary:
      "How MCP servers stand in the worker programs here (Claude, Copilot …), as last checked — nothing is connected to: whether each is there (in at least one program, switched on), connected, waits for a sign-in, or failed, per program. names: these servers (a preset's name — figma, atlassian … — or any server's, zeff-jira for Zeff's Jira); none: the presets. byName reads one by its name (zeff-jira → byName.zeff_jira). uvx: uv is here (what starts Zeff's Jira server).",
    input: [f("names", "list", { help: "The servers (figma, atlassian, zeff-jira …) — none: the ones Zeff knows" })],
    output: OUTPUT,
    run: async (i) => servers(names(i.names), false),
  },
  {
    name: "mcp.check", view: "click",
    group: "work",
    label: "Check the agents' MCP servers again",
    summary: "Each worker program asked now how its MCP servers stand — it connects to each (takes up to a minute or two). The same answer as mcp.servers, fresh.",
    input: [f("names", "list", { help: "The servers to answer about — none: the ones Zeff knows" })],
    output: OUTPUT,
    writes: true,
    needs: ["api"],
    run: async (i) => servers(names(i.names), true),
  },
  {
    name: "mcp.add", view: "click",
    group: "work",
    label: "Give the agents an MCP server",
    summary:
      "A server the presets know (figma, figma-desktop, atlassian, linear, sentry — by its name) added to every worker program here that hasn't got it (for you: every project). A remote server: it may want a sign-in next (mcp.signin). Only the presets: a view never adds a command of its own.",
    input: [f("name", "text", { required: true, help: "figma, atlassian, linear, sentry …" })],
    output: "{ what, added: [program], had: [program] }",
    writes: true,
    needs: ["api"],
    run: async (i) => {
      const { presetFor } = await import("./mcp-shared");
      const preset = presetFor(String(i.name ?? "").trim());
      if (!preset) throw new Error(`“${String(i.name ?? "")}” isn't a server Zeff knows — add it in the MCP menu.`);
      const { mcpOverview, mcpAdd } = await import("./mcp-tools");
      const o = await mcpOverview(null, false);
      const added: string[] = [];
      const had: string[] = [];
      const failed: string[] = [];
      for (const h of o.hosts.filter((x) => x.available)) {
        if (h.servers.some((s) => s.name === preset.spec.name)) {
          had.push(h.name);
          continue;
        }
        try {
          await mcpAdd(h.id, { ...preset.spec, scope: "user" }, null);
          added.push(h.name);
        } catch (e) {
          failed.push(`${h.name}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      if (!added.length && !had.length) throw new Error(failed.length ? failed.join(" · ") : "No worker program here can take an MCP server (Claude, Copilot …).");
      const { t } = await import("@/lib/i18n/server");
      return {
        what: [added.length ? t("{server} added to {programs}.", { server: preset.label, programs: added.join(", ") }) : t("{server} is there already ({programs}).", { server: preset.label, programs: had.join(", ") }), ...failed].join(" "),
        added,
        had,
      };
    },
  },
  {
    name: "mcp.signin", view: "click",
    group: "work",
    label: "Sign the agents in to an MCP server",
    summary:
      "A server's sign-in started in each worker program that has it and can sign in (Claude opens the browser, Copilot a window that asks for it) — you confirm there, then check again (mcp.check). Nothing is typed for you.",
    input: [f("name", "text", { required: true, help: "The server (figma …)" })],
    output: "{ what, started: [program] }",
    writes: true,
    needs: ["api"],
    run: async (i) => {
      const name = String(i.name ?? "").trim();
      if (!/^[\w.-]{1,60}$/.test(name)) throw new Error(`“${name}” is no server's name.`);
      const { mcpOverview, mcpDo } = await import("./mcp-tools");
      const o = await mcpOverview(null, false);
      const said: string[] = [];
      const started: string[] = [];
      for (const h of o.hosts.filter((x) => x.available)) {
        const s = h.servers.find((x) => x.name === name);
        if (!s || s.status === "connected" || s.status === "disabled") continue;
        try {
          said.push(await mcpDo(h.id, "login", name, null));
          started.push(h.name);
        } catch (e) {
          said.push(`${h.name}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      const { t } = await import("@/lib/i18n/server");
      return { what: said.length ? said.join(" ") : t("No program waits for a sign-in to {name} — check again to be sure.", { name }), started };
    },
  },
];
