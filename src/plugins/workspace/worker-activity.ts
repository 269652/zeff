/**
 * A worker's log read as steps — what a job's card shows while its agent plans or works, like Claude Code or Copilot show it: a command
 * with its code, a file read or edited, a tool of Zeff called, a thought, what it said. Pure (shared by the server and the card).
 */

export type ActivityStep =
  /** A shell command: its code (several lines kept). */
  | { kind: "shell"; code: string; failed?: boolean }
  /** A file looked at, searched, edited: the verb ("Read", "Edit", "Search") and what. */
  | { kind: "file"; verb: string; target: string; failed?: boolean }
  /** A tool called (Zeff's MCP, another): its name and what it was given, briefly. */
  | { kind: "tool"; name: string; detail?: string; failed?: boolean }
  | { kind: "thought"; text: string }
  | { kind: "said"; text: string }
  /** Zeff's own line (the mode switched, your message). */
  | { kind: "note"; text: string };

/** Calls that are no progress to show: the time clock's, the todo list's look-ups. */
const NOISE = /^zeff-(todo_clock_(ping|start|stop)|list_todos|todo_time|todo_context)\b/;

/** The verb of a file step, from how the CLI titles it ("Viewing …", "Finding files matching …", "Edit …", "apply_patch — a.ts"). */
function fileStep(title: string): { verb: string; target: string } | null {
  const m =
    /^(Viewing|Reading|Read|View)\s+(.+)$/i.exec(title) ??
    /^(Finding files matching|Searching for|Searching|Search|Grep|Glob|Listing|List directory)\s+(.+)$/i.exec(title) ??
    /^(Edit(?:ing)?|Writ(?:e|ing)|Creat(?:e|ing)|str_replace_editor|apply_patch)\b\s*(?:—\s*)?(.*)$/i.exec(title);
  if (!m) return null;
  const v = m[1].toLowerCase();
  const verb = /^(view|read)/.test(v) ? "Read" : /^(find|search|grep|glob|list)/.test(v) ? "Search" : /^(writ|creat)/.test(v) ? "Write" : "Edit";
  return { verb, target: m[2].trim() };
}

/** One "▸ …" line (and the lines of its command after it) as a step. */
function toolStep(lines: string[]): ActivityStep | null {
  const title = lines[0].trim();
  const f = fileStep(title);
  if (f) return { kind: "file", ...f };
  const mcp = /^([\w-]+?)-([a-z][\w]*)(?:\s+(.*))?$/.exec(title);
  if (lines.length === 1 && /^(zeff|github|playwright|context7|atlassian)$/i.test(mcp?.[1] ?? "")) {
    if (NOISE.test(title)) return null;
    return { kind: "tool", name: `${mcp![1]} · ${mcp![2]}`, ...(mcp![3] ? { detail: mcp![3] } : {}) };
  }
  // (a single word without arguments: a tool by its name — "web_fetch", "task")
  if (lines.length === 1 && /^[\w.-]+$/.test(title)) return { kind: "tool", name: title };
  return { kind: "shell", code: lines.join("\n").trim().slice(0, 2000) };
}

/** The steps in a log's text (its tail: the first line may be cut — it is dropped), newest last, at most `n`. */
export function parseActivity(text: string, n = 20): ActivityStep[] {
  const lines = text.split(/\r?\n/).slice(1);
  const out: ActivityStep[] = [];
  let tool: string[] | null = null;
  let said: string[] | null = null;
  const flush = () => {
    if (tool) {
      const s = toolStep(tool);
      if (s) out.push(s);
    }
    if (said) {
      const t = said.join(" ").trim();
      // (its JSON result and code fences are no sentence)
      if (t.length > 3 && !/^[{[`]/.test(t)) out.push({ kind: "said", text: t.slice(0, 1200) });
    }
    tool = null;
    said = null;
  };
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "");
    const l = line.trim();
    if (!l) {
      flush();
      continue;
    }
    if (l.startsWith("▸")) {
      flush();
      tool = [l.replace(/^▸\s*/, "")];
      continue;
    }
    if (/^✗/.test(l)) {
      flush();
      const last = out[out.length - 1];
      if (last && (last.kind === "shell" || last.kind === "file" || last.kind === "tool")) last.failed = true;
      continue;
    }
    if (l.startsWith("💭")) {
      flush();
      const t = l.replace(/^💭\s*/, "");
      if (t) out.push({ kind: "thought", text: t.slice(0, 1200) });
      continue;
    }
    if (/^\[Zeff\] thinking/.test(l)) continue;
    if (/^\[(Zeff|Du)\]/.test(l)) {
      flush();
      if (/^\[Zeff\] (Copilot asks|Mode)|^\[Du\]/.test(l)) out.push({ kind: "note", text: l.replace(/^\[Zeff\]\s*/, "").slice(0, 300) });
      continue;
    }
    if (/^(Using skill|\[Plan\])/.test(l)) {
      flush();
      out.push({ kind: "note", text: l });
      continue;
    }
    // (a command's further lines — until the blank line after it)
    if (tool) {
      tool.push(line);
      continue;
    }
    (said ??= []).push(l);
  }
  flush();
  return out.slice(-n);
}

/** A step in one line (the card's header: what it does now). */
export function stepLine(s: ActivityStep): string {
  switch (s.kind) {
    case "shell":
      return `$ ${s.code.split("\n")[0]}`;
    case "file":
      return `${s.verb} ${s.target}`;
    case "tool":
      return s.name;
    default:
      return s.text;
  }
}

/** The step to show in one line (a card's header): the newest that is work — not a note like "Mode: Autopilot". */
export function latestLine(steps: ActivityStep[]): string {
  const s = [...steps].reverse().find((x) => x.kind !== "note") ?? steps[steps.length - 1];
  return s ? stepLine(s) : "";
}
