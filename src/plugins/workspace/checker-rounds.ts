import { execFileSync } from "node:child_process";
import { getSqlite } from "@/db";

/**
 * A checker's rounds on one job: which commit each checker (Code Review, QA …) was given to check. A later round is told the exact commit
 * it checks now and what changed since its last check — so it checks its findings and the changed parts again, not the whole ticket anew.
 */

function table() {
  const db = getSqlite();
  db.exec("create table if not exists ws_checked (row_id integer not null, gate text not null, sha text not null, run integer, primary key (row_id, gate))");
  return db;
}

const git = (cwd: string, args: string[]): string | null => {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", timeout: 15000, stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).trim();
  } catch {
    return null;
  }
};

/** The commit a folder is at (null: no git folder). */
export const headOf = (folder: string): string | null => git(folder, ["rev-parse", "HEAD"]);

/** The commit the gate's checker was last given on this job (null: none yet). */
export function lastChecked(rowId: number, gate: string): string | null {
  return (table().prepare("select sha from ws_checked where row_id = ? and gate = ?").get(rowId, gate) as { sha: string } | undefined)?.sha ?? null;
}

/** The commit a checker run was given and has not (yet) given a verdict on — a run that failed or was stopped (null: none). */
export function lastGiven(rowId: number, gate: string): string | null {
  return lastChecked(rowId, `${gate}:given`);
}

export function keepChecked(rowId: number, gate: string, sha: string, run: number | null): void {
  table().prepare("insert into ws_checked (row_id, gate, sha, run) values (?, ?, ?, ?) on conflict(row_id, gate) do update set sha = excluded.sha, run = excluded.run").run(rowId, gate, sha, run);
}

/**
 * The commit a checker run was given — kept apart until that run has given its verdict (checkedBy): a run that fails or is stopped first
 * checked nothing, and the next round must not be told that unchanged parts still hold.
 */
export function givenToCheck(rowId: number, gate: string, sha: string, run: number): void {
  keepChecked(rowId, `${gate}:given`, sha, run);
}

/** The run gave its verdict: the commit it was given counts as checked. */
export function checkedBy(rowId: number, gate: string, run: number): void {
  const given = table().prepare("select sha, run from ws_checked where row_id = ? and gate = ?").get(rowId, `${gate}:given`) as { sha: string; run: number | null } | undefined;
  if (given && given.run === run) keepChecked(rowId, gate, given.sha, run);
}

/** A job started afresh: its checkers' rounds start over. */
export function forgetChecked(rowId: number): void {
  table().prepare("delete from ws_checked where row_id = ?").run(rowId);
}

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n… (gekürzt)` : s);

/**
 * What a checker is told about the state it checks: the exact commit (and uncommitted changes, if any) — and in a later round, what changed
 * since the commit it checked last, with the rule to check its findings and the changed parts only. Empty: no git folder.
 */
/** The lines of a report that it left open: an acceptance criterion not checked (⏳), "nicht geprüft", something blocked — what the next round is for. */
export function openPoints(report: string): string[] {
  return report
    .split(/\r?\n/)
    .map((l) => l.trim().replace(/^[-*]\s+/, ""))
    .filter((l) => /⏳|nicht (?:ge)?prüf|ungeprüft|nicht erreichbar|blockiert|fehlt (?:die|eine) Umgebung/i.test(l))
    .slice(0, 20)
    .map((l) => (l.length > 240 ? `${l.slice(0, 239)}…` : l));
}

/**
 * opts — last: the last checker (QA: it checks the acceptance criteria in a running environment); verdict and report: its own of the
 * round before (the same commit sent again: what that report left open is this round's work).
 */
export function roundNote(rowId: number, gate: string, gateName: string, folder: string | undefined, opts: { last?: boolean; verdict?: string | null; report?: string } = {}): { text: string; sha: string | null } {
  if (!folder) return { text: "", sha: null };
  const sha = headOf(folder);
  if (!sha) return { text: "", sha: null };
  const short = sha.slice(0, 8);
  const subject = git(folder, ["log", "-1", "--format=%s"]) ?? "";
  const dirty = git(folder, ["status", "--porcelain", "--untracked-files=no"]);
  const lines = [
    "### Welchen Stand du prüfst",
    `Du prüfst Commit ${short} („${subject}“) — das ist HEAD in deinem Ordner. Prüfe genau diesen Stand; such dir keinen anderen Commit und keinen anderen Branch.${dirty ? " Dazu kommen noch nicht committete Änderungen (git status zeigt sie) — sie gehören zum Stand." : ""}`,
  ];
  const before = lastChecked(rowId, gate);
  if (before && before !== sha) {
    const known = git(folder, ["cat-file", "-e", `${before}^{commit}`]) !== null;
    // (main pulled in since — a merge: its commits are others' work, checked there; what counts is the branch's own commits and what
    // the merge changed in them — so the merge's files aren't all listed as this round's work)
    const range = `${before}..${sha}`;
    const merges = known ? (git(folder, ["log", "--first-parent", "--merges", "--format=%s", range]) ?? "") : "";
    const brought = merges ? Number(git(folder, ["rev-list", "--count", range]) ?? 0) - Number(git(folder, ["rev-list", "--count", "--first-parent", range]) ?? 0) : 0;
    const own = merges ? [...new Set((git(folder, ["log", "--first-parent", "--no-merges", "--format=", "--name-only", range]) ?? "").split("\n").filter(Boolean))] : [];
    const log = known ? git(folder, ["log", "--oneline", "--first-parent", range]) : null;
    const stat = known ? (merges ? (own.length ? git(folder, ["diff", "--stat", range, "--", ...own.slice(0, 200)]) : null) : git(folder, ["diff", "--stat", range])) : null;
    lines.push(
      "",
      `### Seit deiner letzten Prüfung (${before.slice(0, 8)})`,
      `Du hast diesen Auftrag schon einmal als „${gateName}“ geprüft. Dein Bericht von damals steht oben unter „Dein eigener Bericht aus der letzten Runde“${known ? "" : " (der damalige Commit ist in diesem Ordner nicht mehr da — vergleiche anhand deines Berichts)"}. Steht dort keiner, prüf alles.`,
      ...(log ? ["Neue Commits seitdem:", "```", cut(log, 1500), "```"] : []),
      ...(merges
        ? [`Dazu wurde ein anderer Stand hereingeholt (${merges.split("\n")[0]}${brought > 0 ? ` — ${brought} Commits anderer` : ""}). Die prüfst du nicht: Sie sind dort geprüft. Prüf nur, ob dieser Auftrag danach noch läuft — die Akzeptanzkriterien kurz in der laufenden Umgebung, nachdem du sie auf den Stand gebracht hast (Abhängigkeiten, Datenbank-Updates, Cache) —, und was der Merge an den Dateien dieses Auftrags geändert hat.`]
        : []),
      ...(stat ? [merges ? "Geänderte Dateien seitdem (nur die Commits dieses Auftrags):" : "Geänderte Dateien seitdem:", "```", cut(stat, 2500), "```"] : []),
      "So gehst du in dieser Runde vor:",
      "- Prüf zuerst jeden Befund aus deinem letzten Bericht: behoben, teilweise oder nicht — mit Datei und Zeile.",
      "- Prüf dann nur, was sich seitdem geändert hat (die Dateien oben) und was davon abhängt. Was du letztes Mal geprüft hast und was sich nicht geändert hat, gilt weiter — prüf es nicht noch einmal und schreib es mit „unverändert, in Runde davor geprüft“ in den Bericht.",
      "- Die Umgebung (DDEV, Storybook, Tests) hast du letztes Mal schon zum Laufen gebracht: nimm dieselben Befehle, statt neu zu suchen.",
    );
  } else if (!before && lastGiven(rowId, gate)) {
    // (a run that failed or was stopped before its verdict: it checked nothing for sure — but what it wrote down on the way, and the environment it set up, are the start)
    const given = lastGiven(rowId, gate)!;
    const known = given !== sha && git(folder, ["cat-file", "-e", `${given}^{commit}`]) !== null;
    const stat = known ? git(folder, ["diff", "--stat", `${given}..${sha}`]) : null;
    lines.push(
      "",
      "### Dein letzter Lauf kam nicht bis zum Urteil",
      `Du hast diesen Auftrag schon begonnen (Commit ${given.slice(0, 8)}${given === sha ? ", derselbe wie jetzt" : known ? "" : ", in diesem Ordner nicht mehr da"}), aber der Lauf ist abgebrochen oder gescheitert. Was er in „Dein eigener Bericht aus der letzten Runde“ festhielt (Umgebung, Befehle, geprüfte Punkte), ist dein Ausgangspunkt:`,
      "- Die Umgebung nicht neu aufsetzen: Prüf, ob sie noch läuft (zum Beispiel `ddev describe`, ein Aufruf der Adresse), und nimm sie, wie sie ist; fehlt etwas, ergänze nur das.",
      "- Punkte, die dort als geprüft stehen und deren Code sich nicht geändert hat, übernimm; was fehlt oder offen blieb, ist die Aufgabe dieser Runde — erledige es jetzt nach den Anweisungen unten, statt es wieder offen zu lassen.",
      ...(opts.report ? openPoints(opts.report).map((l) => `  - ${l}`) : []),
      ...(opts.last ? ["- Du bist die letzte Prüfung: Prüf jedes Akzeptanzkriterium selbst in einer laufenden Umgebung — aufgebaut, wie es unter „So arbeitest du“ steht."] : []),
      ...(stat ? ["Geänderte Dateien seit dem damaligen Commit:", "```", cut(stat, 2500), "```"] : []),
    );
  } else if (before === sha) {
    // (sent again on the same code: something else changed — its instructions, your notes, the environment — or its result wasn't enough; repeating it is none)
    const open = opts.report ? openPoints(opts.report) : [];
    lines.push(
      "",
      "### Derselbe Commit noch einmal",
      `Du hast genau diesen Commit schon einmal geprüft${opts.verdict ? ` — dein Urteil damals: „${opts.verdict}“` : ""}. Der Code ist derselbe; geschickt wirst du trotzdem, weil sich etwas anderes geändert hat: deine Anweisungen und die Hinweise oben (sie können neu sein), die Umgebung, eine Antwort auf deine Rückfrage — oder dein letztes Ergebnis hat nicht gereicht. Deinen letzten Bericht nur zu bestätigen ist deshalb kein Ergebnis dieser Runde.`,
      "- Deine Befunde am Code gelten für denselben Code weiter: Übernimm sie in einem Satz, ohne sie neu zu suchen.",
      open.length
        ? "- Was dein letzter Bericht offen ließ, ist die Aufgabe dieser Runde — erledige es jetzt nach den Anweisungen unten, statt es wieder offen zu lassen:"
        : "- Was dein letzter Bericht offen ließ (nicht Geprüftes, Blockiertes) oder was in der Rückfrage geklärt wurde, ist die Aufgabe dieser Runde — erledige es jetzt nach den Anweisungen unten.",
      ...open.map((l) => `  - ${l}`),
      ...(opts.last ? ["- Du bist die letzte Prüfung: Prüf jedes Akzeptanzkriterium selbst in einer laufenden Umgebung — aufgebaut, wie es unter „So arbeitest du“ steht. Bleibt eins ungeprüft, nenn im Bericht, was du für den Aufbau versucht hast und woran genau es scheiterte."] : []),
      "Steht oben kein Bericht von dir, prüf alles.",
    );
  }
  // (fixes not committed: HEAD unchanged — they count as changed since the last check, else they would go unchecked)
  const open = before && dirty ? git(folder, ["diff", "--stat", "HEAD"]) : null;
  if (open) lines.push("Nicht committete Änderungen — sie zählen als seit deiner letzten Prüfung geändert, prüf sie wie neue Commits:", "```", cut(open, 2500), "```");
  return { text: lines.join("\n"), sha };
}
