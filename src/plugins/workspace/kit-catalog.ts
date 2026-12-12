/**
 * What this Zeff can be built from — read off the registries as they are now, never written beside them: every action a flow can
 * call (Zeff's own, the installed plugins', the external plugins'), the kinds of steps, the permissions, the view language's tags,
 * the field types, the functions, the apps in the menu and the installed packages, the AIs it can use, and this computer (Docker,
 * the programs on it, the languages the Notebook runs). Whoever builds — the assistant first of all, a pitch, a plugin's flow — knows
 * from it what is possible HERE, instead of a list someone wrote once. A part installed or switched on is in it at once.
 * Server only.
 */

export const KIT_PARTS = ["actions", "steps", "permissions", "tags", "fields", "functions", "apps", "packages", "ai", "machine"] as const;
export type KitPart = (typeof KIT_PARTS)[number];

export type KitCatalog = {
  actions?: { name: string; group: string; label: string; needs: string[]; writes: boolean }[];
  steps?: string[];
  permissions?: { key: string; label: string; note: string }[];
  tags?: string[];
  fields?: { id: string; label: string }[];
  functions?: { name: string; label: string; plugin: string | null; on: boolean }[];
  apps?: { href: string; label: string; plugin: string }[];
  packages?: { id: string; name: string; version: string }[];
  ai?: { id: string; label: string; found: boolean }[];
  machine?: { platform: string; arch: string; docker: { up: boolean; version: string }; programs: { name: string; found: boolean }[]; notebook: { id: string; label: string; where: string | null }[] };
  counts: Partial<Record<KitPart, number>>;
  /** All of it as a brief for a prompt (names grouped, one line each). */
  text: string;
};

/** Programs whose presence changes what can be built (the flows' cli.run, the Notebook): looked for on the PATH. */
const PROGRAMS = ["git", "python", "python3", "node", "ffmpeg", "pandoc", "magick", "tesseract", "yt-dlp", "gh", "curl", "soffice", "rg", "jq", "sqlite3", "docker", "claude", "codex", "copilot"];

const safe = async <T>(f: () => T | Promise<T>, fallback: T): Promise<T> => {
  try {
    return await f();
  } catch {
    return fallback;
  }
};

/** The catalog, or the parts of it asked for. */
export async function kitCatalog(parts: readonly string[] = KIT_PARTS): Promise<KitCatalog> {
  const want = new Set(parts.filter((p): p is KitPart => (KIT_PARTS as readonly string[]).includes(p)));
  if (!want.size) for (const p of KIT_PARTS) want.add(p);  const out: KitCatalog = { counts: {}, text: "" };

  if (want.has("actions")) {
    const { flowActions } = await import("./flows/actions");
    out.actions = flowActions()
      .map((a) => ({ name: a.name, group: a.group, label: a.label, needs: [...(a.needs ?? []), ...(a.mayNeed ?? [])].map(String), writes: !!a.writes }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }
  if (want.has("steps")) out.steps = [...(await import("./flows/types")).NODE_KINDS];
  if (want.has("permissions")) {
    const { PERMISSIONS, PERMISSION_KEYS } = await import("./flows/permissions");
    out.permissions = PERMISSION_KEYS.map((k) => ({ key: k, label: PERMISSIONS[k].label, note: PERMISSIONS[k].note }));
  }
  if (want.has("tags")) out.tags = Object.keys((await import("./view-template")).VIEW_TAGS).sort();
  if (want.has("fields")) out.fields = await safe(async () => (await import("./field-types")).fieldTypeInfos().map((f) => ({ id: f.id, label: f.label })), []);
  if (want.has("functions"))
    out.functions = await safe(async () => (await import("./lambdas/store")).listLambdas().map((l) => ({ name: l.manifest.name, label: String(l.manifest.label ?? l.manifest.name), plugin: l.plugin ?? null, on: !l.held })), []);
  if (want.has("apps")) out.apps = await safe(async () => (await import("@/plugins/tabs")).allApps().map((a) => ({ href: a.href, label: a.label, plugin: a.pluginName })), []);
  if (want.has("packages")) out.packages = await safe(async () => (await import("./package-registry")).listInstalled().map((p) => ({ id: p.id, name: p.name, version: p.version })), []);
  if (want.has("ai")) out.ai = await safe(async () => (await import("@/lib/ai")).aiProviders().map((p) => ({ id: p.id, label: p.label, found: !!p.found })), []);
  if (want.has("machine")) {
    const { dockerStatus, findProgram } = await import("@/lib/machine");
    const notebook = await safe(async () => (await (await import("@/plugins/notebook/runtimes")).languageStatuses()).map((l) => ({ id: l.id, label: l.label, where: l.where })), [] as { id: string; label: string; where: string | null }[]);
    out.machine = {
      platform: process.platform,
      arch: process.arch,
      docker: await dockerStatus(),
      programs: PROGRAMS.map((n) => ({ name: n, found: !!findProgram(n).path })),
      notebook,
    };
  }

  for (const p of KIT_PARTS) {
    const v = out[p];
    if (Array.isArray(v)) out.counts[p] = v.length;
  }
  out.text = kitBrief(out);
  return out;
}

/** The catalog as a brief: what a prompt can take in at once — names grouped, the AI's notes on permissions, what this computer has. */
export function kitBrief(c: Omit<KitCatalog, "text">): string {
  const lines: string[] = [];
  if (c.actions) {
    const groups = new Map<string, string[]>();
    for (const a of c.actions) groups.set(a.group, [...(groups.get(a.group) ?? []), a.name]);
    lines.push(`ACTIONS a flow step can call (${c.actions.length}, by group — workspace_flow_docs with their names gives inputs, output and needs):`);
    for (const [g, names] of [...groups].sort((a, b) => a[0].localeCompare(b[0]))) lines.push(`- ${g}: ${names.join(", ")}`);
  }
  if (c.steps) lines.push("", `FLOW STEPS: ${c.steps.join(", ")}. Triggers: a button or by hand, the clock, an event (a row or page added/changed), a watched function.`);
  if (c.permissions) lines.push("", "PERMISSIONS a flow asks for (granted by the user; what is built is inert until then):", ...c.permissions.map((p) => `- ${p.key}: ${p.note}`));
  if (c.tags) lines.push("", `VIEW LANGUAGE (${c.tags.length} tags — workspace_view_template_docs for how): ${c.tags.join(" ")}`);
  if (c.fields) lines.push("", `FIELD TYPES of a database: ${c.fields.map((f) => f.id).join(", ")}`);
  if (c.functions) lines.push("", `FUNCTIONS (${c.functions.length}; read and compute — Python or Node.js — called from flows, views, lookups): ${c.functions.slice(0, 120).map((f) => `${f.name}${f.on ? "" : " (off)"}`).join(", ")}`);
  if (c.apps) lines.push("", `APPS in the menu: ${c.apps.map((a) => `${a.label} (${a.href})`).join(", ")}`);
  if (c.packages) lines.push("", `INSTALLED APPS (packages): ${c.packages.map((p) => `${p.name} ${p.version}`).join(", ") || "none"}`);
  if (c.ai) lines.push("", `AI: ${c.ai.map((a) => `${a.label}${a.found ? "" : " (not installed)"}`).join(", ")}`);
  if (c.machine) {
    const m = c.machine;
    lines.push(
      "",
      `THIS COMPUTER (${m.platform}/${m.arch}): Docker ${m.docker.up ? `runs (${m.docker.version}) — docker.run can run any image granted` : "is not running — no docker.run"}; programs found: ${m.programs.filter((p) => p.found).map((p) => p.name).join(", ") || "none of the usual ones"} (cli.run starts one granted by name); not found: ${m.programs.filter((p) => !p.found).map((p) => p.name).join(", ") || "—"}.`,
      m.notebook.length ? `Notebook code: ${m.notebook.map((l) => `${l.label}${l.where ? ` (${l.where})` : " (nowhere)"}`).join(", ")}.` : "",
    );
  }
  return lines.filter((l, i, a) => !(l === "" && a[i - 1] === "")).join("\n").trim();
}
