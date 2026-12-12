/**
 * The README's todo list (docs/screenshots/todos.png): the in-app demo (lib/demo.ts), with a few more things around Lena's
 * slides so that its context reads as a list. For a test server's database only (e2e/docs-shots.mjs --todos runs it).
 */
import fs from "node:fs";
import path from "node:path";

const dbPath = process.env.DATABASE_PATH;
if (!dbPath || !process.env.ZEFF_TEST_SERVER) throw new Error("Only for a test server's database (DATABASE_PATH + ZEFF_TEST_SERVER).");

const { seedDemo } = await import("@/lib/demo");
await seedDemo("en");
await import("@/plugins/contributions");

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const { saveMails } = await import("@/lib/mail/store");
const { getSqlite } = await import("@/db");
const sql = getSqlite();

const more = [
  { id: "agenda", conv: "gmail:demo-agenda", folder: "Gmail", from: "Lena Hoffmann", email: "lena.hoffmann@example.com", subject: "Agenda for Thursday", body: "I've put you down for ten minutes after the intro: the numbers, then the plan.", mins: 2900 },
  { id: "wa", conv: "wa:Lena", folder: "WhatsApp", from: "Lena", email: null, subject: "Lena", body: "Can you use the new template? It's in the team folder.", mins: 300 },
];
saveMails(more.map((m) => ({ id: `demo-${m.id}`, full: true, convId: m.conv, folder: m.folder, from: m.from, fromEmail: m.email, subject: m.subject, preview: m.body, receivedAt: ago(m.mins), unread: false })) as never);
const keys = more.map((m) => `mail:${(sql.prepare("select key from emails where conv_id = ?").get(m.conv) as { key: string }).key}`);

const todo = sql.prepare("select id, refs from todos where text like 'Send Lena%'").get() as { id: number; refs: string };
sql.prepare("update todos set refs = ?, user_notes = ? where id = ?").run(
  JSON.stringify([...(JSON.parse(todo.refs) as string[]), ...keys]),
  JSON.stringify([{ at: ago(120), text: "Slides 1 and 2 are done. The third needs last month's numbers." }]),
  todo.id,
);

// The Todos screen is a plugin's (zeff-plugins, beside this checkout): switched over as your own Zeff does it.
fs.cpSync(path.resolve(process.cwd(), "..", "zeff-plugins", "plugins", "todos-ext"), path.join(process.env.ZEFF_PLUGINS_DIR!, "todos-ext"), { recursive: true });
(await import("@/lib/ext/registry")).scanPlugins(true);
await (await import("@/plugins/todos/to-plugin")).switchTodosToPlugin();

fs.writeFileSync(path.join(path.dirname(dbPath), "docs-demo.json"), "{}");
console.log("seeded: todos demo");
process.exit(0);
