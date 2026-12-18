import { gitA } from "@/lib/work/git";

/**
 * What the code says has to be set up for a change — outside the code, on a system: the README and documentation of the packages the change
 * touched (site settings with the ids of pages and folders, storage folders, plugins and their settings, scheduled tasks, an index to fill …).
 * A step that sets a ticket up on a test system reads it: without it, it only saw the ticket, and a change whose setup lives in a package's
 * README ("the press page needs these settings") was judged to need nothing.
 *
 * The change is found on the main line, as merged: the merge of its branch, else the commits naming the ticket. Its files lead to their
 * packages — the nearest folder above each that has a README (not the repository's own root). Read from git (the main line as it is now:
 * docs are written on after the merge), not from the working folder — it may have another branch checked out.
 */
export type SetupDoc = { dir: string; path: string; text: string; more: string[] };

const MAINS = ["origin/main", "origin/master", "main", "master"];
const MAX_DOC = 15000;
const MAX_ALL = 32000;

const tryGit = (cwd: string, args: string[]) => gitA(cwd, args, 20000).catch(() => "");

async function mainRef(repo: string): Promise<string | null> {
  for (const ref of MAINS) if (await tryGit(repo, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])) return ref;
  return null;
}

/** The files a change touched on the main line: the merge of its branch, else the commits naming the ticket. */
export async function changedOnMain(repo: string, v: { branch?: string | null; ticket?: string | null; /** the main line fetched first (a short wait; offline: as it is) */ fetch?: boolean }): Promise<{ ref: string; main: string; files: string[] } | null> {
  if (v.fetch) await gitA(repo, ["fetch", "--quiet", "origin"], 20000).catch(() => "");
  const main = await mainRef(repo);
  if (!main) return null;
  const files = new Set<string>();
  let ref = main;
  if (v.branch) {
    const merge = (await tryGit(repo, ["log", main, "--merges", "-n", "1", "--format=%H", "--fixed-strings", `--grep=Merge branch '${v.branch}'`])).split("\n")[0]?.trim();
    if (merge) {
      for (const f of (await tryGit(repo, ["diff", "--name-only", `${merge}^1`, merge])).split("\n")) if (f.trim()) files.add(f.trim());
      ref = merge;
    }
  }
  if (!files.size && v.ticket && /^[A-Z][A-Z0-9]+-\d+$/.test(v.ticket)) {
    const shas = (await tryGit(repo, ["log", main, "--no-merges", "-n", "40", "--format=%H", "--fixed-strings", `--grep=${v.ticket}`])).split("\n").filter(Boolean);
    for (const sha of shas) for (const f of (await tryGit(repo, ["show", "--name-only", "--format=", sha])).split("\n")) if (f.trim()) files.add(f.trim());
  }
  return files.size ? { ref, main, files: [...files] } : null;
}

/** The setup documentation of the packages `files` lie in, read at `ref`: each package's README, its other docs named (their text if room). */
export async function setupDocsAt(repo: string, ref: string, files: string[]): Promise<SetupDoc[]> {
  const tree = new Set((await tryGit(repo, ["ls-tree", "-r", "--name-only", ref])).split("\n").filter(Boolean));
  const readmeIn = (dir: string) => [...tree].find((p) => p.toLowerCase() === `${dir}/readme.md`) ?? null;
  const dirs = new Set<string>();
  for (const f of files) {
    const parts = f.split("/");
    // (the nearest folder above the file with a README — the repository's root is no package)
    for (let n = parts.length - 1; n >= 1; n--) {
      const dir = parts.slice(0, n).join("/");
      if (readmeIn(dir)) {
        dirs.add(dir);
        break;
      }
    }
  }
  const out: SetupDoc[] = [];
  let room = MAX_ALL;
  // (the packages most of the change is in first)
  const weight = (d: string) => files.filter((f) => f.startsWith(`${d}/`)).length;
  for (const dir of [...dirs].sort((a, b) => weight(b) - weight(a))) {
    if (room <= 500) break;
    const path = readmeIn(dir)!;
    const raw = await tryGit(repo, ["show", `${ref}:${path}`]);
    if (!raw.trim()) continue;
    const text = raw.length > Math.min(MAX_DOC, room) ? `${raw.slice(0, Math.min(MAX_DOC, room))} …` : raw;
    room -= text.length;
    const more = [...tree].filter((p) => p.startsWith(`${dir}/Documentation/`) && /\.(md|rst|txt)$/i.test(p)).slice(0, 20);
    out.push({ dir, path, text, more });
  }
  return out;
}

/**
 * The setup the code describes for a job's change, as a step's lines: its project — the one of its merge request's GitLab project, else
 * the test system's — read where it was merged. Nothing found, or no project folder: nothing (the step goes on without).
 */
export async function setupDocsForJob(v: { projects: { path: string; gitlabProject: string | null; id: number }[]; review?: { project: string; source?: string | null } | null; repoId?: number | null; ticket?: string | null }): Promise<string[]> {
  const norm = (p: string | null | undefined) => String(p ?? "").trim().toLowerCase().replace(/^\/+|\/+$|\.git$/g, "");
  const repo = (v.review ? v.projects.find((r) => r.gitlabProject && norm(r.gitlabProject) === norm(v.review!.project)) : undefined) ?? (v.repoId ? v.projects.find((r) => r.id === v.repoId) : undefined);
  if (!repo?.path) return [];
  try {
    const ch = await changedOnMain(repo.path, { branch: v.review?.source ?? null, ticket: v.ticket ?? null, fetch: true });
    // (the docs as they are now on the main line: written on after the merge too)
    return ch ? setupDocLines(await setupDocsAt(repo.path, ch.main, ch.files)) : [];
  } catch {
    return [];
  }
}

/** A step's lines: the setup the code describes for this change (none: nothing). */
export function setupDocLines(docs: SetupDoc[]): string[] {
  if (!docs.length) return [];
  return [
    "",
    "### Einrichtung laut Code (README und Dokumentation der Pakete, die diese Änderung berührt)",
    "Was hier an Einrichtung beschrieben ist — Ordner, Seiten, Plugins und ihre Einstellungen, Site Settings, Scheduler, Index —, gehört zu diesem Ticket auf dem Testsystem dazu. Die IDs darin können Platzhalter sein. Weitere Dokumente des Pakets liegen im Projekt und dürfen gelesen werden.",
    ...docs.flatMap((d) => ["", `#### ${d.path}`, d.text, ...(d.more.length ? ["", `Weitere Dokumentation: ${d.more.join(", ")}`] : [])]),
  ];
}
