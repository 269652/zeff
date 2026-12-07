import fs from "node:fs";
import path from "node:path";
import { getPref, setPref } from "@/lib/prefs";

/**
 * A code project's briefing: what an agent has to know before it looks at the project's work — what the project is built with (TYPO3 GSB 11,
 * a Next app …, read from its files), its environments and how to sign in to each (users, never passwords), how a change is checked there
 * (e.g. a test page made in the CMS backend, then looked at in the frontend), and what the knowledge holds about it. The AI writes it once
 * from everything the project has configured; you can change it, or have it written anew. Given to the agents of the stages after review.
 * Server only.
 */

export type RepoBriefing = { text: string; at: string; by: "ai" | "you"; /** The environments as they were when the AI wrote it (addresses and users) — changed since: written anew. */ envs?: string };

const KEY = "repos.briefings";
const all = () => getPref<Record<string, RepoBriefing>>(KEY, {});

export const getBriefing = (repoId: number): RepoBriefing | null => all()[String(repoId)] ?? null;

/** The project's environments as a briefing is written from them: addresses, users, what each login is for — no password. */
async function envSign(repoId: number): Promise<string> {
  const { listEnvironments } = await import("@/lib/repo-environments");
  return JSON.stringify(listEnvironments(repoId).map((e) => [e.kind, e.url, e.user ?? "", e.backend ?? "", e.backendUser ?? "", e.cms ?? "", e.notes ?? "", e.logins.map((l) => [l.kind, l.url ?? "", l.user])]));
}

export function setBriefing(repoId: number, text: string, by: "ai" | "you" = "you", envs?: string): RepoBriefing | null {
  const v = text.trim().slice(0, 12000);
  const next = { ...all() };
  if (!v) delete next[String(repoId)];
  else next[String(repoId)] = { text: v, at: new Date().toISOString(), by, ...(envs ? { envs } : {}) };
  setPref(KEY, next);
  return next[String(repoId)] ?? null;
}

/** A file of the checkout, its start (none: not there). */
function head(dir: string, file: string, max: number): string {
  try {
    const p = path.join(/*turbopackIgnore: true*/ dir, file);
    return fs.existsSync(/*turbopackIgnore: true*/ p) ? fs.readFileSync(/*turbopackIgnore: true*/ p, "utf8").slice(0, max) : "";
  } catch {
    return "";
  }
}

/** What the checkout says it is built with: composer's and npm's packages with their versions (the framework, its distribution …). */
function stackOf(dir: string): string[] {
  const out: string[] = [];
  for (const file of ["composer.json", "package.json"]) {
    const raw = head(dir, file, 60000);
    if (!raw) continue;
    try {
      const j = JSON.parse(raw) as { name?: string; description?: string; require?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string>; extra?: unknown };
      const deps = { ...(j.require ?? {}), ...(j.dependencies ?? {}) };
      out.push(`${file}: ${j.name ?? ""}${j.description ? ` — ${j.description}` : ""}`, ...Object.entries(deps).slice(0, 60).map(([k, v]) => `  ${k} ${v}`));
    } catch {
      // (not JSON: left out)
    }
  }
  return out;
}

/** Everything the project has configured, as the AI is given it (no password ever). */
export async function briefingSources(repoId: number): Promise<string> {
  const { listRepos } = await import("@/lib/repos");
  const repo = listRepos().find((r) => r.id === repoId);
  if (!repo) throw new Error("No such project.");
  const { listEnvironments } = await import("@/lib/repo-environments");
  const envs = listEnvironments(repoId);
  let systems: string[] = [];
  try {
    const { getRepoSystems } = await import("@/plugins/knowledge/repo-systems-store");
    systems = (getRepoSystems(repoId)?.systems ?? []).map((s) => JSON.stringify(s).slice(0, 400));
  } catch {
    // (no knowledge plugin)
  }
  let knowledge: string[] = [];
  try {
    const { knowledgeSearch } = await import("@/plugins/knowledge/client");
    const r = await knowledgeSearch(repo.name, 6);
    knowledge = [...r.entities.map((e) => `- ${JSON.stringify(e).slice(0, 500)}`), ...r.pages.map((p) => `- ${JSON.stringify(p).slice(0, 700)}`)];
  } catch {
    // (the knowledge server not there)
  }
  const dir = repo.path && fs.existsSync(/*turbopackIgnore: true*/ repo.path) ? repo.path : "";
  let top: string[] = [];
  try {
    top = dir ? fs.readdirSync(/*turbopackIgnore: true*/ dir).filter((f) => !f.startsWith(".")).slice(0, 60) : [];
  } catch {
    top = [];
  }
  // (what the codebase tells its agents: all of it — instructions, skills, agents, prompts — in full, as far as the budget goes)
  const { agentDocs, agentDocText } = await import("@/lib/agent-docs");
  const docs = dir ? agentDocs(dir) : [];
  let budget = 150000;
  const read = (rel: string, max: number) => {
    const text = agentDocText(dir, rel, Math.min(max, budget));
    budget -= text.length;
    return text;
  };
  const docLines = docs.flatMap((d) => {
    return [`### ${d.kind}: ${d.name} (${d.path})`, d.description, ...(budget > 0 ? [read(d.path, 12000)] : [])];
  });
  return [
    `# Projekt ${repo.name}`,
    repo.gitlabProject ? `GitLab: ${repo.gitlabProject}` : "",
    repo.instructions ? `## Hinweise im Projekt\n${repo.instructions}` : "",
    `## Umgebungen (eingetragen — gelten)`,
    ...envs.map((e) => [`- ${e.label} (${e.kind}): ${e.url}${e.backend ? " (Website/Frontend: Seiten ansehen, E2E-Tests)" : ""}`, e.user ? `  HTTP Basic Auth: Benutzer ${e.user}${e.hasPassword ? " (Passwort hinterlegt)" : " (kein Passwort)"}` : "", e.cms ? `  CMS: ${e.cms}` : "", e.backend ? `  Backend (CMS — dort anmelden und Inhalte anlegen): ${e.backend}${e.backendUser ? ` — eigene HTTP Basic Auth: Benutzer ${e.backendUser}${e.hasBackendPassword ? " (Passwort hinterlegt)" : " (kein Passwort)"}` : ""}` : "", ...e.logins.map((l) => `  Login ${l.label} (${l.kind}): Benutzer ${l.user}${l.url ? ` an ${l.url}` : ""}${l.hasPassword ? " (Passwort hinterlegt)" : " (kein Passwort)"}`), e.notes ? `  Notiz: ${e.notes}` : ""].filter(Boolean).join("\n")),
    systems.length ? `## Systeme aus dem Wissen (können älter sein als die eingetragenen Umgebungen)\n${systems.join("\n")}` : "",
    dir ? `## Der Code (${dir})\nOrdner: ${top.join(", ")}` : "",
    ...(dir ? [stackOf(dir).join("\n")] : []),
    ...(dir ? [head(dir, "README.md", 3000)].filter(Boolean).map((x) => `## README\n${x}`) : []),
    docLines.length ? `## Anweisungen, Skills und Agenten in der Codebase (Vorrang vor allem anderen)\n${docLines.join("\n")}` : "",
    knowledge.length ? `## Aus dem Wissen (Suche nach „${repo.name}“)\n${knowledge.join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

const PROMPT = `Schreib das Briefing für Agenten, die Tickets dieses Code-Projekts auf seinen Umgebungen prüfen (Testsystem, Abnahme …). Nur aus dem, was unten steht — nichts erfinden; was du nicht weißt, lass weg oder schreib „unbekannt“.

Gliederung (Markdown, knapp, Deutsch):
## Was das Projekt ist — Produkt/Kunde, womit es gebaut ist: Framework/CMS mit Version und Distribution (z. B. „TYPO3 11 mit dem GSB 11 (Government Site Builder)“, aus composer.json/package.json ablesen), Frontend (eigenes Paket?), wichtige Erweiterungen.
## Umgebungen — je Umgebung die Adressen GENAU wie unter „Umgebungen (eingetragen)“ — die gehen allem anderen vor (Wissen, README, Codebase nennen oft ältere Adressen: nur als „laut Wissen“ erwähnen, wenn sie dem nicht widersprechen); wofür welche Adresse ist (Website/Frontend: Seiten ansehen, E2E-Tests; Backend: im CMS anmelden, Inhalte anlegen), welche Logins es gibt (Basic Auth davor — je Adresse ihre eigene —, Backend-Login …) mit Benutzer (NIE ein Passwort). Ist keine Backend-Adresse eingetragen: bei TYPO3 <Adresse>/typo3.
## So prüfst du eine Änderung — konkret für diesen Stack und nach den Anweisungen der Codebase (die haben Vorrang). Bei einem CMS wie TYPO3 / GSB 11: die Umsetzung wird auf Test mit EIGENEN Testseiten und Datensätzen geprüft — im Backend anmelden, eine eigene Testseite und eigene Datensätze/Inhaltselemente mit dem Geänderten anlegen (bestehende redaktionelle Inhalte nie ändern), speichern, Cache leeren falls nötig, dann die Seite im Frontend öffnen und prüfen; die Testseiten danach verbergen. Bei reinen Frontend-Projekten: welche Seiten, welche Breakpoints.
## Skills und Anweisungen für die Prüfung — welche Skills/Agenten/Anweisungsdateien der Codebase dafür gelten (Name und Pfad), mit dem Kern dessen, was sie verlangen.
## Wo was liegt — welches Repo was enthält (Sitepackage, Frontend …), wenn erkennbar.
## Wichtig — Besonderheiten aus dem Wissen und den Hinweisen (Zugänge anfragen bei …, Deploy-Weg, Ansprechpartner).`;

/** The briefing written by the AI from everything the project has configured — kept (yours stays unless `force`). */
export async function buildBriefing(repoId: number, opts: { force?: boolean } = {}): Promise<RepoBriefing> {
  const had = getBriefing(repoId);
  if (had && !opts.force) return had;
  const envs = await envSign(repoId);
  const sources = await briefingSources(repoId);
  const { runAi } = await import("@/lib/ai");
  const r = await runAi<{ briefing?: string }>(`${PROMPT}\n\n---\n\n${sources}`, { type: "object", properties: { briefing: { type: "string" } }, required: ["briefing"] }, { task: "general", timeoutMs: 4 * 60_000, maxBudgetUsd: 0.5 });
  const text = String(r.output?.briefing ?? "").trim();
  if (!text) throw new Error("The AI wrote no briefing.");
  return setBriefing(repoId, text, "ai", envs)!;
}

const building = new Map<number, Promise<RepoBriefing | null>>();
function rebuild(repoId: number, force: boolean): Promise<RepoBriefing | null> {
  let p = building.get(repoId);
  if (!p) {
    p = buildBriefing(repoId, { force })
      .catch(() => null)
      .finally(() => building.delete(repoId));
    building.set(repoId, p);
  }
  return p;
}

/**
 * The briefing, written once when there is none yet (several asking at once share the one writing). Null: it couldn't be written. The AI's,
 * written before the environments changed (an address, a login): written anew in the background — the agent gets the one there is now (the
 * addresses it is given besides count over it). Yours stays as you wrote it.
 */
export async function ensureBriefing(repoId: number): Promise<RepoBriefing | null> {
  const had = getBriefing(repoId);
  if (!had) return rebuild(repoId, false);
  if (had.by === "ai" && had.envs !== (await envSign(repoId))) void rebuild(repoId, true);
  return had;
}
