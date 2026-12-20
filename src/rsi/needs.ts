import { getSqlite } from "@/db";
import type { Attention } from "@/lib/attention";
import { t } from "@/lib/i18n/server";
import type { WorkNeed } from "@/lib/work/shared";

/**
 * What the agents lacked (a run's `needs`: a server to read a link, a tool they worked around, context to mirror, a plugin, an app, a
 * building block): kept once per thing and project, counted when it comes again, and offered in the 🔔 — each asked, never done by itself:
 * - a server the presets know (Figma for a Figma link): "Set up" adds it to the agent's program for the project's folder and signs in;
 * - anything else: "Build it" starts the builder (rsi-improve, intent build-tool with its kind) — what it writes is a plugin of the kit,
 *   saved switched off: the 🔔 asks again to switch it on (tools-to-switch-on.ts).
 * "Not now" puts one away. The layers below only signal the run that ended (server.ts); this reads its result. Server only.
 */

export type Need = WorkNeed & { key: string; repo: string | null; provider: string | null; ticket: string | null; run: number | null; n: number; firstAt: string; lastAt: string; status: "open" | "building" | "done" | "dismissed" };

function table() {
  const db = getSqlite();
  db.exec(
    "create table if not exists rsi_needs (key text primary key, kind text not null, what text not null, why text not null default '', link text, preset text, repo text, provider text, ticket text, run integer, n integer not null default 1, first_at text not null, last_at text not null, status text not null default 'open')",
  );
  return db;
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);

type Deps = {
  known: (need: WorkNeed) => Promise<{ name: string; label: string } | null>;
  setUp: (provider: string, repo: string, name: string) => Promise<string>;
  build: (o: { title: string; situation: string; intent: string; rule: string }) => Promise<{ job: string }>;
};
const defaults: Deps = {
  known: async (n) => (await import("@/plugins/workspace/job-tools")).knownServerFor(n),
  setUp: async (provider, repo, name) => (await import("@/plugins/workspace/job-tools")).setUpServer(provider, repo, name),
  build: async (o) => (await import("./engine")).startImprovement(o),
};
let deps = defaults;
/** Tests: what sets up and what builds (none: Zeff's own). */
export function useNeedDeps(d?: Partial<Deps>): void {
  deps = { ...defaults, ...d };
}

/** A run's needs written down: one per thing (a known server by its name) and project — counted when it comes again; one done or put away is asked again only if it was done (the thing is still lacking). */
export async function noteNeeds(run: { id: number; repo?: string | null; provider?: string | null; ticket?: string | null }, needs: WorkNeed[]): Promise<void> {
  const db = table();
  const at = new Date().toISOString();
  for (const n of needs.slice(0, 10)) {
    const known = n.kind === "mcp" || n.kind === "mirror" || n.preset || n.link ? await deps.known(n).catch(() => null) : null;
    const key = `${known ? `mcp:${known.name}` : `${n.kind}:${slug(n.what)}`}@${slug(run.repo ?? "")}`;
    const was = db.prepare("select status from rsi_needs where key = ?").get(key) as { status: Need["status"] } | undefined;
    if (!was) {
      db.prepare("insert into rsi_needs (key, kind, what, why, link, preset, repo, provider, ticket, run, first_at, last_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
        key,
        known ? "mcp" : n.kind,
        n.what,
        n.why ?? "",
        n.link ?? null,
        known?.name ?? null,
        run.repo ?? null,
        run.provider ?? null,
        run.ticket ?? null,
        run.id,
        at,
        at,
      );
      continue;
    }
    // (lacking again after it was set up or built: asked again — put away stays away)
    const status = was.status === "done" || was.status === "building" ? "open" : was.status;
    db.prepare("update rsi_needs set n = n + 1, why = ?, link = coalesce(?, link), run = ?, provider = coalesce(?, provider), ticket = coalesce(?, ticket), last_at = ?, status = ? where key = ?").run(n.why ?? "", n.link ?? null, run.id, run.provider ?? null, run.ticket ?? null, at, status, key);
  }
}

type Row = { key: string; kind: WorkNeed["kind"]; what: string; why: string; link: string | null; preset: string | null; repo: string | null; provider: string | null; ticket: string | null; run: number | null; n: number; first_at: string; last_at: string; status: Need["status"] };
const view = (r: Row): Need => ({ key: r.key, kind: r.kind, what: r.what, why: r.why, ...(r.link ? { link: r.link } : {}), ...(r.preset ? { preset: r.preset } : {}), repo: r.repo, provider: r.provider, ticket: r.ticket, run: r.run, n: r.n, firstAt: r.first_at, lastAt: r.last_at, status: r.status });

export function listNeeds(status?: Need["status"]): Need[] {
  const rows = (status ? table().prepare("select * from rsi_needs where status = ? order by last_at desc").all(status) : table().prepare("select * from rsi_needs order by last_at desc").all()) as Row[];
  return rows.map(view);
}

const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const where = (n: Need) => (n.repo ? n.repo.replace(/\\/g, "/").split("/").filter(Boolean).pop() : null);

/** What each kind is, for the builder. */
const BUILD: Record<WorkNeed["kind"], string> = {
  mcp: "an MCP server for the agents (a plugin with an MCP server)",
  tool: "a tool for the agents (a plugin with an MCP server) instead of the workaround",
  mirror: "a mirror app: a plugin whose lambda reads the service and whose flow keeps it in a Workspace database (db.mirror), so the context is there",
  plugin: "a Zeff plugin for it (manifest, package, blocks in the view language, flows, lambdas, texts)",
  app: "an app in Zeff for the person (its views and blocks in the view language, its flows)",
  helper: "a building block other plugins use (a plugin's exports; the others list it in uses)",
};

const kindWord = (k: WorkNeed["kind"]) =>
  k === "mcp" ? t("a server") : k === "tool" ? t("a tool") : k === "mirror" ? t("context from a service") : k === "plugin" ? t("a plugin") : k === "app" ? t("an app") : t("a building block");

/** The 🔔's items: each need still open — asked whether to set it up or build it. */
export async function needAttention(): Promise<Attention[]> {
  return listNeeds("open").map((n) => {
    const at = where(n);
    const title = n.preset
      ? t("The agents need {name}{where} — set it up?", { name: n.preset, where: at ? ` (${at})` : "" })
      : t("The agents lack {kind}: {what} — build it?", { kind: kindWord(n.kind), what: short(n.what, 90) });
    return {
      key: `need:${n.key}`,
      kind: "offer" as const,
      title,
      body: short([n.why, n.n > 1 ? t("({n} times so far)", { n: n.n }) : "", n.preset ? "" : t("Zeff builds it in the kit and saves it switched off — you switch it on.")].filter(Boolean).join(" "), 400),
      at: n.lastAt,
      offer: { icon: n.preset ? "🔌" : "🧰", label: n.preset ? t("Set up {name}", { name: n.preset }) : t("Build it") },
      notify: false,
    };
  });
}

const getNeed = (key: string): Need | null => {
  const r = table().prepare("select * from rsi_needs where key = ?").get(key) as Row | undefined;
  return r ? view(r) : null;
};
const setStatus = (key: string, status: Need["status"]) => table().prepare("update rsi_needs set status = ? where key = ?").run(status, key);

/** A need taken by your click (its 🔔 key "need:…"): the known server set up and signed in — or the builder started. What came of it. */
export async function takeNeed(attentionKey: string): Promise<string> {
  const n = getNeed(attentionKey.replace(/^need:/, ""));
  if (!n || n.status !== "open") throw new Error(t("That offer isn't there any more."));
  if (n.preset) {
    if (!n.provider || !n.repo) throw new Error(t("Zeff doesn't know which program and project it is for — set it up under Menu → MCP."));
    const said = await deps.setUp(n.provider, n.repo, n.preset);
    setStatus(n.key, "done");
    return said;
  }
  const situation = [
    `An agent lacked ${n.kind === "mcp" ? "an MCP server" : `a ${n.kind}`}: ${n.what}`,
    n.why ? `How it noticed: ${n.why}` : "",
    n.link ? `It is about: ${n.link}` : "",
    n.repo ? `The project: ${n.repo}` : "",
    n.n > 1 ? `It came ${n.n} times.` : "",
    `Build ${BUILD[n.kind]}.`,
  ]
    .filter(Boolean)
    .join("\n");
  const { job } = await deps.build({ title: short(n.what, 100), situation, intent: `build-tool (${n.kind})`, rule: "an agent named it in its result (needs)" });
  setStatus(n.key, "building");
  return t("Zeff is building it (job {job}) — saved switched off, the 🔔 asks you to switch it on.", { job: job.slice(0, 8) });
}

/** "Not now": it stays away. */
export function dismissNeed(attentionKey: string): void {
  const n = getNeed(attentionKey.replace(/^need:/, ""));
  if (n) setStatus(n.key, "dismissed");
}
