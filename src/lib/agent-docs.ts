import fs from "node:fs";
import path from "node:path";

/**
 * What a codebase tells the agents that work on it, found where the tools keep it — whatever the tool: instructions (AGENTS.md, CLAUDE.md,
 * GEMINI.md, .github/copilot-instructions.md, .github/instructions/**, .cursor/rules/**, .windsurfrules …), skills (.github/skills/<name>/SKILL.md,
 * .claude/skills/…, .agents/skills/…), agents (.github/agents/*.md, .claude/agents/*.md) and prompts (.github/prompts/*.prompt.md). Each with
 * its name and what it says it is for (its front matter's description, else its first line). Read only; worktrees and vendored code left
 * out. Server only.
 */

export type AgentDocKind = "instructions" | "skill" | "agent" | "prompt";
export type AgentDoc = { kind: AgentDocKind; path: string; name: string; description: string; size: number };

const SKIP = /(^|\/)(node_modules|vendor|\.git|\.claude\/worktrees|public|dist|build|\.next)(\/|$)/i;
const MAX_FILES = 200;

function walk(dir: string, rel: string, out: string[], depth = 0): void {
  if (depth > 6 || out.length > MAX_FILES) return;
  let list: fs.Dirent[];
  try {
    list = fs.readdirSync(/*turbopackIgnore: true*/ path.join(dir, rel), { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of list) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (SKIP.test(r)) continue;
    if (e.isDirectory()) walk(dir, r, out, depth + 1);
    else if (/\.(md|mdc|txt)$/i.test(e.name) || /^\.(cursorrules|windsurfrules|clinerules)$/.test(e.name)) out.push(r);
  }
}

/** Its front matter's name and description, else the first heading / line. */
function about(text: string): { name: string | null; description: string } {
  const fm = /^---\s*\n([\s\S]*?)\n---/.exec(text);
  const field = (k: string) => {
    if (!fm) return null;
    const m = new RegExp(`^${k}:[ \\t]*(.*)$`, "mi").exec(fm[1]);
    if (!m) return null;
    let v = m[1].trim();
    // (a YAML block — `>-`, `|` …: its indented lines)
    if (/^[>|][-+]?$/.test(v) || !v) {
      const rest = fm[1].slice(m.index + m[0].length).split("\n").slice(1);
      const lines: string[] = [];
      for (const l of rest) {
        if (!/^\s+\S/.test(l)) break;
        lines.push(l.trim());
      }
      v = lines.join(" ");
    }
    return v.replace(/^["']|["']$/g, "").trim() || null;
  };
  const body = fm ? text.slice(fm[0].length) : text;
  const first = body.split("\n").map((l) => l.replace(/^#+\s*/, "").trim()).find((l) => l) ?? "";
  return { name: field("name"), description: (field("description") ?? first).slice(0, 300) };
}

/** Which kind a file of the codebase is for its agents (null: none — an ordinary document). */
function kindOf(rel: string): AgentDocKind | null {
  const r = rel.replace(/\\/g, "/");
  if (/(^|\/)SKILL\.md$/i.test(r) && /(^|\/)(\.github|\.claude|\.agents|\.codex|\.cursor)\/skills\//i.test(r)) return "skill";
  if (/(^|\/)(\.github|\.claude|\.agents)\/agents\/[^/]+\.md$/i.test(r)) return "agent";
  if (/(^|\/)\.github\/prompts\/[^/]+\.prompt\.md$/i.test(r) || /(^|\/)\.claude\/commands\/[^/]+\.md$/i.test(r)) return "prompt";
  if (/^(AGENTS|CLAUDE|GEMINI|CONVENTIONS)\.md$/i.test(r) || /^\.github\/copilot-instructions\.md$/i.test(r)) return "instructions";
  if (/(^|\/)\.github\/instructions\//i.test(r) || /(^|\/)\.cursor\/rules\//i.test(r) || /^\.(cursorrules|windsurfrules|clinerules)$/.test(r)) return "instructions";
  if (/(^|\/)(AGENTS|CLAUDE)\.md$/i.test(r)) return "instructions"; // (a package's own, deeper in)
  return null;
}

/** The codebase's documents for its agents (none: no checkout there). */
export function agentDocs(dir: string | null | undefined): AgentDoc[] {
  if (!dir || !fs.existsSync(/*turbopackIgnore: true*/ dir)) return [];
  const files: string[] = [];
  walk(dir, "", files);
  const out: AgentDoc[] = [];
  for (const rel of files) {
    const kind = kindOf(rel);
    if (!kind) continue;
    let text = "";
    try {
      text = fs.readFileSync(/*turbopackIgnore: true*/ path.join(dir, rel), "utf8");
    } catch {
      continue;
    }
    const a = about(text);
    const name = a.name ?? (kind === "skill" ? path.basename(path.dirname(rel)) : path.basename(rel).replace(/\.(prompt\.)?(md|mdc|txt)$/i, ""));
    out.push({ kind, path: rel, name, description: a.description, size: text.length });
  }
  const order: AgentDocKind[] = ["instructions", "skill", "agent", "prompt"];
  return out.sort((x, y) => order.indexOf(x.kind) - order.indexOf(y.kind) || x.path.localeCompare(y.path));
}

/** One of them, read (only one agentDocs lists — no other file of the checkout). */
export function agentDocText(dir: string, rel: string, max = 60000): string {
  if (!agentDocs(dir).some((d) => d.path === rel)) throw new Error("Not a document for the agents of this project.");
  return fs.readFileSync(/*turbopackIgnore: true*/ path.join(dir, rel), "utf8").slice(0, max);
}
