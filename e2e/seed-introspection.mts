/**
 * A test server's database ready to try Introspection: the plugin from the zeff-plugins checkout (ZEFF_PLUGINS_REPO, else
 * ../zeff-plugins) installed and switched on with its package, the German pack, a few pages — and a month of made-up use, so
 * there is something to see. Only for a throwaway server:
 *
 *   npm run test:server -- --seed e2e/seed-introspection.mts --real-ai --ttl 480
 *
 * --real-ai (or --fake-ai) switches the AI plugins on; without it the overview works and nothing that asks the AI does.
 */
import fs from "node:fs";
import path from "node:path";

if (!process.env.DATABASE_PATH || !process.env.ZEFF_TEST_SERVER) throw new Error("Only for a test server's database (DATABASE_PATH + ZEFF_TEST_SERVER).");

const repo = path.resolve(process.env.ZEFF_PLUGINS_REPO ?? "../zeff-plugins");
const plugins = path.join(path.dirname(process.env.DATABASE_PATH), "plugins");
const wanted = ["introspection-ext", "lang-de"];
for (const id of wanted) {
  const from = path.join(repo, "plugins", id);
  if (!fs.existsSync(from)) throw new Error(`No ${id} in ${repo} — set ZEFF_PLUGINS_REPO to the zeff-plugins checkout (its branch feat/introspection).`);
  fs.cpSync(from, path.join(plugins, id), { recursive: true });
}

const { setInstalled } = await import("@/plugins/state");
const ai = !!(process.env.ZEFF_FAKE_AI || process.env.ZEFF_REAL_AI);
for (const id of ["workspace", "todos", ...(ai ? ["llm", "claude-cli"] : [])]) setInstalled(id as never, true);
if (ai) (await import("@/lib/ai")).updateAppSettings({ aiProvider: "claude" });

await import("@/plugins/contributions");
const registry = await import("@/lib/ext/registry");
registry.scanPlugins(true);
for (const id of wanted) registry.setEnabled(id, true);

const pkg = JSON.parse(fs.readFileSync(path.join(plugins, "introspection-ext", "introspection.package.json"), "utf8"));
const installed = await (await import("@/plugins/workspace/package-life")).installTracked(pkg, null, { allow: true });
const failed = installed.tests.filter((t) => !t.ok);
if (failed.length) console.log(`the package's checks that failed: ${JSON.stringify(failed)}`);

const store = await import("@/plugins/workspace/store");
const finances = store.createPage({ title: "Finanzen" });
store.createPage({ title: "Altes Projekt" });
const people = store.createPage({ title: "Leute", kind: "database" });
const anna = store.addRow(people, { title: "Anna Beispiel" });

// A month of use, made up: two pages opened often, one way gone often, a page that waits for a slow flow, a flow that fails, a button
// clicked all day.
const usage = await import("@/lib/usage");
usage.setRecording(true);
const at = (daysAgo: number, hour: number, minute = 0) => {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  d.setHours(hour, minute, 0, 0);
  return d;
};
for (let day = 1; day <= 20; day++) {
  const todos = usage.recordUse({ kind: "page", name: "/todos" }, at(day, 9, 0));
  if (todos) usage.pageSeen(todos, 5 * 60_000);
  const fin = usage.recordUse({ kind: "page", name: "/workspace/[id]", ref: String(finances) }, at(day, 9, 1));
  if (fin) usage.pageSeen(fin, 12 * 60_000);
  usage.recordUse({ kind: "flow", name: "finance.balances", via: "view", ref: String(finances), ms: 4200, ok: day !== 2 }, at(day, 9, 1));
  usage.recordUse({ kind: "flow", name: "mail.sync", via: "schedule", ms: 900, ok: day % 2 === 0 }, at(day, 8, 0));
  for (let i = 0; i < 6; i++) usage.recordUse({ kind: "flow", name: "calendar.refresh", via: "click", ms: 300 }, at(day, 10, i));
}
usage.recordUse({ kind: "page", name: "/workspace/[id]", ref: String(anna) }, at(1, 15, 0));
usage.recordUse({ kind: "tool", name: "search_context", via: "agent", ms: 120 }, at(1, 11, 0));

console.log(`seeded: Introspection (package at /workspace/${installed.rootId}), the German pack, made-up use of 20 days${ai ? ", the AI on" : ", no AI"}`);
