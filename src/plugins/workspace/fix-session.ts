/**
 * "Fix it with a code session", for anything on a job that fails and can be fixed: a worker gets what is wrong, fixes it and reports;
 * the view that showed the problem checks again by itself and turns green once it is gone. Started by your click, never by itself.
 *
 * A new kind of problem: one entry in KINDS (what is wrong — read here, not taken from the browser — and how the worker knows it is
 * solved), and `<FixIt kind="…">` beside the place that shows it. Server only.
 */
import fs from "node:fs";
import { getSqlite } from "@/db";
import { chosenFor } from "./job-model";
import { getPage } from "./store";
import type { JobDeps } from "./jobs";

export type FixKind = "test-links" | "job-failed" | "tools";
export type Fix = { run: number; status: "working" | "done" | "failed"; said: string | null; queued?: boolean };

/** What is wrong, as the worker is told — null: nothing to fix. */
const KINDS: Record<FixKind, (rowId: number) => Promise<{ title: string; problem: string[] } | null>> = {
  "test-links": async (rowId) => {
    const { JOB } = await import("./jobs");
    const { testLinks } = await import("./test-links");
    const { checkLink } = await import("./link-check");
    const howto = String(getPage(rowId)?.props[JOB.howto] ?? "");
    const links = await Promise.all(testLinks(howto).map(async (l) => ({ ...l, state: await checkLink(l.href) })));
    const down = links.filter((l) => !l.state.ok);
    if (!down.length) return null;
    return {
      title: "Testlinks laden nicht",
      problem: [
        "Diese Seiten, die der Nutzer zum Testen öffnen soll, laden nicht:",
        ...down.map((l) => `- ${l.label}: ${l.href} (${l.state.status ? `HTTP ${l.state.status}` : "keine Verbindung"})`),
        "",
        "### Die Testanleitung",
        howto,
        "",
        "Fertig ist es, wenn jede dieser Adressen mit HTTP 200 antwortet — ruf sie zum Schluss selbst auf. Server (z. B. Storybook), die laufen müssen, startest du losgelöst, so dass sie nach deiner Sitzung weiterlaufen (Windows: Start-Process, Ausgabe in eine Logdatei).",
      ],
    };
  },
  tools: async (rowId) => {
    const t = await (await import("./job-tools")).jobToolLights(rowId);
    const bad = t?.lights.filter((l) => l.light !== "green") ?? [];
    if (!t || !bad.length) return null;
    const { presetFor } = await import("@/plugins/work/mcp-shared");
    const cli = t.provider === "copilot" ? "copilot" : "claude";
    return {
      title: `Werkzeuge nicht bereit: ${bad.map((l) => l.name).join(", ")}`,
      problem: [
        `Der Agent dieses Auftrags arbeitet mit ${cli === "copilot" ? "GitHub Copilot CLI" : "Claude Code"} im Projekt ${t.repo}. Diese Werkzeuge braucht er, sie sind nicht bereit:`,
        ...bad.map((l) => {
          const p = l.name === "Jira" ? null : presetFor(l.name);
          return `- **${l.name}**: ${l.note}${p?.spec.url ? ` (Adresse: ${p.spec.url}, ${p.spec.transport})` : ""}`;
        }),
        "",
        "### So bringst du sie zum Laufen",
        cli === "copilot"
          ? "- Copilot: `copilot mcp list --json` und `copilot mcp get <name>` zeigen, was eingerichtet ist; fehlt einer: `copilot mcp add --transport http <name> <url>`; ausgeschaltet: `copilot mcp enable <name>`. Ob er sich verbindet, steht in den neuesten Logs unter ~/.copilot/logs (Zeilen mit dem Servernamen — keine Tokens auslesen oder ausgeben)."
          : "- Claude Code: `claude mcp list` prüft jeden Server (verbunden, braucht Anmeldung, fehlgeschlagen); `claude mcp get <name>`; fehlt einer: `claude mcp add --transport http --scope user <name> <url>`.",
        "- Braucht ein Server eine Anmeldung im Browser: die kannst du nicht bestätigen. Starte sie (Claude: `claude mcp login <name>`; Copilot: nur in einem sichtbaren Fenster — öffne eins mit `cmd /c start \"Copilot\" copilot -i \"/mcp auth <name>\"`) und schreib genau, was der Nutzer im Browser bestätigen muss.",
        "- Ein lokaler Server (z. B. figma-desktop, http://127.0.0.1:3845/mcp) braucht das laufende Programm dazu (Figma Desktop mit eingeschaltetem MCP-Server in den Einstellungen) — prüf, ob die Adresse antwortet, und sag, was fehlt.",
        "- Jira ist Zeffs eigene Verbindung (Zeffs Jira-Abgleich): prüf, ob Zeff Jira erreicht (Zeff → Sync), und nenn die Ursache. Zugangsdaten liest und änderst du nicht — die trägt der Nutzer selbst ein.",
        "",
        "Fertig ist es, wenn die Liste des Programms jeden dieser Server als verbunden zeigt (selbst geprüft) — oder du genau sagst, welcher Schritt beim Nutzer liegt.",
      ],
    };
  },
  "job-failed": async (rowId) => {
    const { JOB, stateOf } = await import("./jobs");
    if (stateOf(rowId) !== "Fehlgeschlagen") return null;
    return {
      title: "Auftrag fehlgeschlagen",
      problem: [
        "Der Auftrag ist fehlgeschlagen. Das steht dazu auf der Karte:",
        String(getPage(rowId)?.props[JOB.result] ?? "(nichts)").slice(0, 4000),
        "",
        "Finde die Ursache und beheb sie (Umgebung, Zugang, Abhängigkeit, Werkzeug). Den Auftrag selbst führst du nicht aus — sag am Ende, ob er jetzt neu gestartet werden kann.",
      ],
    };
  },
};

function db() {
  const d = getSqlite();
  d.exec("create table if not exists ws_fixes (row_id integer not null, kind text not null, run_id integer not null, todo_id integer not null, said text, primary key (row_id, kind))");
  return d;
}
type Row = { run_id: number; todo_id: number; said: string | null };
const kept = (rowId: number, kind: FixKind) => db().prepare("select run_id, todo_id, said from ws_fixes where row_id = ? and kind = ?").get(rowId, kind) as Row | undefined;

/** The latest fix of this kind on the row — its worker's last words once it has finished (or waits: its session is then closed). */
export async function fixState(rowId: number, kind: FixKind, deps?: JobDeps): Promise<Fix | null> {
  const f = kept(rowId, kind);
  if (!f) return null;
  const d = deps ?? (await (await import("./jobs")).jobDeps());
  const run = d.run(f.run_id);
  const live = run?.status === "running" || run?.status === "queued";
  let said = f.said;
  if (said === null) {
    if (live) {
      said = (await d.waiting?.(f.run_id))?.said ?? null;
      if (said) {
        try {
          await (await import("@/lib/work/live-actions")).liveDo(f.run_id, { do: "wrap-up" });
        } catch {
          /* (it ends by itself, or you stop it on the Code tab) */
        }
      }
    } else said = run?.summary || run?.error || null;
    if (said !== null) {
      db().prepare("update ws_fixes set said = ? where row_id = ? and kind = ?").run(said, rowId, kind);
      d.closeTodo(f.todo_id);
    }
  }
  return { run: f.run_id, status: said !== null ? (live || run?.status === "done" ? "done" : "failed") : live ? "working" : "failed", said, ...(said === null && run?.status === "queued" ? { queued: true } : {}) };
}

export async function startFix(rowId: number, kind: FixKind, deps?: JobDeps): Promise<Fix> {
  const make = KINDS[kind];
  if (!make) throw new Error("Unknown kind of problem.");
  const running = await fixState(rowId, kind, deps);
  if (running?.status === "working") return running;
  const what = await make(rowId);
  if (!what) throw new Error("There is nothing to fix any more.");
  const jobs = await import("./jobs");
  const d = deps ?? (await jobs.jobDeps());
  const row = getPage(rowId)!;
  const implId = Number(/^W-(\d+)$/.exec(String(row.props[jobs.JOB.implRun] ?? row.props[jobs.JOB.run] ?? ""))?.[1]) || null;
  const impl = implId ? d.run(implId) : undefined;
  const folder = impl?.repo && impl.cwd && fs.existsSync(/*turbopackIgnore: true*/ impl.cwd) ? impl.cwd : undefined;
  const ticket = await jobs.linkedTicket(rowId);
  const instruction = [
    `## Behebe: ${what.title} — „${row.title}“`,
    ...what.problem,
    "",
    "### Regeln",
    "- Beheb nur dieses Problem. Produktcode änderst du nur, wenn er die Ursache ist, und sagst es dann; nichts mergen, nichts pushen.",
    "- Wechselst du im Haupt-Checkout den Branch, nur wenn er sauber ist, und sag, in welchem Stand du ihn hinterlässt.",
    "- Geht es nicht ohne den Nutzer (Zugang, Entscheidung): sag genau, was er tun muss.",
    "- Antworte zum Schluss kurz auf Deutsch: Ursache, was du getan hast, ob es jetzt geht (selbst geprüft).",
  ].join("\n");
  const todo = d.addTodo({ ticket: ticket.key, text: `Beheben: ${what.title} — ${row.title}`.slice(0, 300) });
  const run = d.dispatch(todo.id, { instruction, autopilot: true, ...(folder ? { folder } : {}), ...chosenFor(rowId) });
  db().prepare("insert into ws_fixes (row_id, kind, run_id, todo_id, said) values (?, ?, ?, ?, null) on conflict(row_id, kind) do update set run_id = excluded.run_id, todo_id = excluded.todo_id, said = null").run(rowId, kind, run.id, todo.id);
  return { run: run.id, status: "working", said: null };
}
