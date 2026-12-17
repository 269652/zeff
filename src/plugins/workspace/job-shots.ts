import fs from "node:fs";
import path from "node:path";
import { jiraFileName as jiraName } from "@/lib/jira/outbox";
import { workerServerKey } from "@/lib/ext/work";

/** The QA browser's MCP server for the workers, when a plugin that is on gives one ("browser"). */
const browserServer = () => workerServerKey("browser");

/**
 * Screenshots of a job's test run: the QA checker saves them into a folder of its round (one per round, the newest counts), and from the
 * job's delivery they go to the Jira ticket — as attachments under a comment that says what was done and checked, and the ticket on to
 * "Testing" — once the merge request is merged. Server only.
 */

const root = () => path.join(path.dirname(path.resolve(/*turbopackIgnore: true*/ process.env.DATABASE_PATH ?? path.join(process.cwd(), "data", "zeff.db"))), "job-shots");
const IMAGE = /\.(png|jpe?g|webp)$/i;

/** A new folder for this round's screenshots (made now): its full path. */
export function newShotsDir(rowId: number): string {
  const dir = path.join(root(), String(rowId), new Date().toISOString().replace(/[:.]/g, "-"));
  fs.mkdirSync(/*turbopackIgnore: true*/ dir, { recursive: true });
  return dir;
}

/** The newest round's screenshots (full paths, by name) — none: no round saved any. */
export function latestShots(rowId: number): string[] {
  const base = path.join(root(), String(rowId));
  let rounds: string[] = [];
  try {
    rounds = fs.readdirSync(/*turbopackIgnore: true*/ base).sort().reverse();
  } catch {
    return [];
  }
  for (const r of rounds) {
    const dir = path.join(base, r);
    try {
      const files = fs.readdirSync(/*turbopackIgnore: true*/ dir).filter((f) => IMAGE.test(f)).sort();
      if (files.length) return files.slice(0, 12).map((f) => path.join(dir, f));
    } catch {
      // (not a folder)
    }
  }
  return [];
}

/** The screenshot file asked for, when it is one of the job's (a picture shown on its card) — else null. */
export function shotFile(rowId: number, name: string): string | null {
  return latestShots(rowId).find((p) => path.basename(p) === name) ?? null;
}


/** What the QA checker is told about the screenshots: where they go and how to make them. */
export function shotsInstruction(dir: string, browser: string | undefined = browserServer()): string {
  const zeff = process.cwd();
  // (a plugin's MCP server for the QA browser: its screenshot tool, not the script)
  if (browser)
    return [
      "### Screenshots vom Testlauf",
      `Mach beim Testen Screenshots von dem, was du geprüft hast — je geprüfter Seite oder Story einer (auch Zustände nach dem Klicken, Mobil-Ansicht, wenn du sie prüfst), höchstens 10 — und speichere sie als PNG in diesem Ordner:`,
      `\`${dir}\``,
      "Dateinamen kurz und sprechend, ohne Leerzeichen, nummeriert in der Reihenfolge des Tests: 01-frontend-tabs.png, 02-akkordeon-mobil.png … Sie gehen später als Anhang an das Jira-Ticket — keine Zugangsdaten, keine fremden Daten darauf.",
      `Ein Aufruf je Screenshot: \`browser_screenshot\` von ${browser} mit file (der ganze Pfad: Ordner oben + Name), optional url (vorher öffnen), clicks (vorher klicken: Tab, Akkordeon-Kopf …), width 390 (mobil), full_page, selector (nur dieses Element). Kein eigenes Skript dafür.`,
      "Führ im Bericht unter „## Screenshots“ jeden Dateinamen mit einer Zeile auf, was er zeigt.",
    ].join("\n");
  return [
    "### Screenshots vom Testlauf",
    `Mach beim Testen Screenshots von dem, was du geprüft hast — je geprüfter Seite oder Story einer (auch Zustände nach dem Klicken, Mobil-Ansicht, wenn du sie prüfst), höchstens 10 — und speichere sie als PNG in diesem Ordner:`,
    `\`${dir}\``,
    "Dateinamen kurz und sprechend, ohne Leerzeichen, nummeriert in der Reihenfolge des Tests: 01-frontend-tabs.png, 02-akkordeon-mobil.png … Sie gehen später als Anhang an das Jira-Ticket — keine Zugangsdaten, keine fremden Daten darauf.",
    `Ein Befehl je Screenshot: \`node "${path.join(zeff, "scripts", "job-shot.cjs")}" <URL> "<Ordner>\\01-name.png" [--width 390] [--wait 2000] [--full] [--el "<selector>"] [--click "<selector>"]… [--key ArrowRight]…\` — mit gesetztem ZEFF_BROWSER_CDP im QA-Browser (Basic Auth und Backend-Anmeldung schon da). --el: nur dieses Element; --click: vorher in dieser Reihenfolge klicken (Tab, Akkordeon-Kopf …); --key: danach Tasten drücken (Fokus zeigen).`,
    "Zustände nach Klicks also mit --click, nicht mit eigenem Skript; ein eigenes Playwright-Skript (playwright-core liegt in Zeffs node_modules) nur für Prüfungen, die mehr als Klicken und Ansehen brauchen.",
    "Führ im Bericht unter „## Screenshots“ jeden Dateinamen mit einer Zeile auf, was er zeigt.",
  ].join("\n");
}

/** The comment Zeff proposes for the ticket: what was done, what QA checked, and the screenshots inline. */
export function jiraReportDraft(v: { mr?: { label: string; url: string } | null; branch?: string | null; qaReport?: string; shots: string[] }): string {
  const acs = /##\s*Akzeptanzkriterien[^\n]*\n([\s\S]*?)(?=\n##\s|$)/i.exec(v.qaReport ?? "")?.[1]?.trim();
  const captions = new Map<string, string>();
  for (const m of (/##\s*Screenshots[^\n]*\n([\s\S]*?)(?=\n##\s|$)/i.exec(v.qaReport ?? "")?.[1] ?? "").matchAll(/^\s*[-*\d.]*\s*`?([\w.-]+\.(?:png|jpe?g|webp))`?\s*[—:–-]+\s*(.+)$/gim)) captions.set(m[1].toLowerCase(), m[2].trim());
  return [
    `Umgesetzt${v.mr ? ` und mit [MR ${v.mr.label}](${v.mr.url}) nach main gemergt` : v.branch ? ` auf ${v.branch}` : ""}. Bereit zum Testen.`,
    ...(acs ? ["", "*Geprüft (QA):*", acs] : []),
    ...(v.shots.length
      ? ["", "*Screenshots vom Testlauf:*", ...v.shots.flatMap((s) => {
          const caption = captions.get(path.basename(s).toLowerCase());
          return [caption ? `${caption}:` : path.basename(s), `![](${jiraName(s)})`, ""];
        })]
      : []),
  ]
    .join("\n")
    .trim();
}

/** How the job's report to the ticket stands: on its way, sent (what was done), failed (why) — null: none yet. */
export async function jiraReportState(ticket: string): Promise<{ at: string; status: "waiting" | "sent" | "failed"; done: string; error: string | null; /** The comment on Jira (its link). */ commentId?: string } | null> {
  const outbox = await import("@/lib/jira/outbox");
  const e = outbox.latestOutbox(`ticket:${ticket.toUpperCase()}`);
  return e ? { at: e.sentAt ?? e.createdAt, status: e.status, done: outbox.doneLines(e).join(" · "), error: e.error, ...(e.commentId ? { commentId: e.commentId } : {}) } : null;
}

/**
 * The report for the ticket put on the job's delivery as a step of its own — the "auto action" after QA: the comment Zeff proposes with the
 * newest round's screenshots, the ticket to "Testing" after it. A QA run again: its step is made anew with that run's screenshots. Its
 * button waits for the merged merge request (the card says so); the comment is written anew when it runs (jobReportOp), with the MR then.
 */
export async function offerJiraReport(rowId: number, todoId: number, ticket: string): Promise<boolean> {
  const store = await import("@/lib/todos/store");
  const todo = store.getTodo(todoId);
  if (!todo || todo.status !== "open") return false;
  const op = await jobReportOp(rowId, ticket);
  if (!op) return false;
  const ops = [...todo.ops.filter((o) => o.type !== "jira-report"), op];
  store.setTodoOps(todoId, ops, undefined, true);
  return true;
}

/** The report step as it is now: the comment with the merge request (once there), what QA checked, the newest screenshots. */
export async function jobReportOp(rowId: number, ticket: string, removed: string[] = []): Promise<Extract<import("@/lib/todos/shared").TodoOp, { type: "jira-report" }> | null> {
  const jobs = await import("./jobs");
  const { getPage, getDatabase } = await import("./store");
  const row = getPage(rowId);
  if (!row?.dbId) return null;
  const panel = (await jobs.jobPanels([{ id: row.id, cells: row.props }]))[row.id];
  const qa = jobs.gatesOf(row.dbId).at(-1);
  // (the ones you took out stay out)
  const shots = latestShots(rowId).filter((p) => !removed.includes(path.basename(p)));
  // (a stage after review wrote the comment on the test system: it is the report — else the one made from QA's)
  const stages = await import("./after-stages");
  const draft = stages.currentDraft(rowId);
  const body = draft ? await stages.draftWithShots(draft.report, shots) : jiraReportDraft({ mr: panel?.links?.mr ? { label: panel.links.mr.label, url: panel.links.mr.url } : null, branch: panel?.links?.branch?.name ?? null, qaReport: qa ? String(row.props[jobs.reportProp(qa.id)] ?? "") : "", shots });
  // (a board that maps its columns to Jira's moves the ticket by that, offered on the card — not with the comment)
  const mapped = !!Object.keys(getDatabase(row.dbId)?.schema.agents?.jira ?? {}).length;
  return { type: "jira-report", ticket, body, files: shots, ...(mapped ? {} : { to: "Testing" }), ...(removed.length ? { removed } : {}) };
}

/** A comment you wrote without a screenshot you took out: its picture line (and its caption, the line above) gone. `ref`: how the comment names it (Jira's: its attachment's name). */
export function withoutShot(body: string, name: string, ref = `](${jiraName(name)})`): string {
  const lines = body.split("\n");
  const at = lines.findIndex((l) => l.trim().startsWith("![") && l.trim().endsWith(ref));
  if (at < 0) return body;
  // (its caption: the line just above, ending in a colon — "Tabs auf dem Handy:")
  const above = at > 0 ? lines[at - 1].trim() : "";
  const from = above && ((/:$/.test(above) && !above.startsWith("*")) || above === name) ? at - 1 : at;
  lines.splice(from, at - from + 1);
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
