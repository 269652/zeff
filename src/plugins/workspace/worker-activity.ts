/**
 * A worker's log read as steps — what a job's card shows while its agent plans or works, like Claude Code or Copilot show it: a command
 * with its code, a file read or edited, a tool of Zeff called, a thought, what it said. Pure (shared by the server and the card).
 */

export type ActivityStep =
  /** A shell command: its code (several lines kept). */
  | { kind: "shell"; code: string; failed?: boolean; /** What it printed (the tail of its output), once it has finished. */ output?: string }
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

/** Claude's own bookkeeping: no progress to show. */
const CLAUDE_NOISE = /^(ToolSearch|Task(Output|Stop|Create|Update|List|Get)|TodoWrite|mcp__zeff__(todo_clock_\w+|list_todos|todo_time|todo_context))$/;

/** How much of a command's output a step keeps (its end: where an install or a test run stands). */
const OUTPUT_KEPT = 3000;

/** A tool result's text (a string, or blocks of text). */
function resultText(c: unknown): string {
  if (typeof c === "string") return c;
  return Array.isArray(c) ? c.map((x) => (x && typeof x === "object" && typeof (x as { text?: unknown }).text === "string" ? (x as { text: string }).text : "")).join("\n") : "";
}

type Block = { content?: unknown; type?: string; id?: string; name?: string; text?: string; thinking?: string; is_error?: boolean; tool_use_id?: string; input?: Record<string, unknown> };

/** One event of Claude's stream-json log as steps; a failed result marks the step of its call. */
function claudeEvent(e: { type?: string; message?: { content?: unknown } }, out: ActivityStep[], calls: Map<string, ActivityStep>) {
  const blocks = Array.isArray(e.message?.content) ? (e.message.content as Block[]) : [];
  for (const b of blocks) {
    if (e.type === "user") {
      const step = b.type === "tool_result" ? calls.get(b.tool_use_id ?? "") : undefined;
      if (step && b.is_error && (step.kind === "shell" || step.kind === "file" || step.kind === "tool")) step.failed = true;
      if (step?.kind === "shell" && b.type === "tool_result") {
        const out = resultText(b.content).trim();
        if (out) step.output = out.length > OUTPUT_KEPT ? `… ${out.slice(-OUTPUT_KEPT)}` : out;
      }
      continue;
    }
    if (e.type !== "assistant") continue;
    if (b.type === "text" && b.text?.trim() && !/^[{[`]/.test(b.text.trim())) out.push({ kind: "said", text: b.text.trim().slice(0, 1200) });
    else if (b.type === "thinking" && b.thinking?.trim()) out.push({ kind: "thought", text: b.thinking.trim().slice(0, 1200) });
    else if (b.type === "tool_use" && b.name && !CLAUDE_NOISE.test(b.name)) {
      const i = b.input ?? {};
      const str = (...keys: string[]) => String(keys.map((k) => i[k]).find((x) => typeof x === "string" && x) ?? "");
      const verb = /^(Read|Edit|Write)$/.test(b.name) ? b.name : /^(Grep|Glob)$/.test(b.name) ? "Search" : b.name === "MultiEdit" || b.name === "NotebookEdit" ? "Edit" : null;
      const mcp = /^mcp__(.+?)__(.+)$/.exec(b.name);
      const step: ActivityStep = /^(Bash|PowerShell|Monitor)$/.test(b.name) && str("command")
        ? { kind: "shell", code: str("command").slice(0, 2000) }
        : verb
          ? { kind: "file", verb, target: str("file_path", "notebook_path", "pattern", "path") }
          : { kind: "tool", name: mcp ? `${mcp[1]} · ${mcp[2]}` : b.name };
      out.push(step);
      if (b.id) calls.set(b.id, step);
    }
  }
}

/** The steps in a log's text (its tail: the first line may be cut — it is dropped), newest last, at most `n`. */
export function parseActivity(text: string, n = 20): ActivityStep[] {
  const lines = text.split(/\r?\n/).slice(1);
  const out: ActivityStep[] = [];
  let tool: string[] | null = null;
  let said: string[] | null = null;
  const calls = new Map<string, ActivityStep>();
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
    if (l.startsWith('{"')) {
      try {
        const e = JSON.parse(l) as { type?: string; message?: { content?: unknown } };
        if (typeof e.type === "string") {
          flush();
          claudeEvent(e, out, calls);
          continue;
        }
      } catch {
        // (no JSON: a line of text like any)
      }
    }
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
  const last = out.slice(-n);
  // (the output of the newest commands only — older ones are no longer looked at, and the card's data stays small)
  let keep = 6;
  for (let i = last.length - 1; i >= 0; i--) {
    const s = last[i];
    if (s.kind === "shell" && s.output && keep-- <= 0) delete s.output;
  }
  return last;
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

/** Steps as plain lines (for another model reading along, and the next round's handover). */
export function stepLines(steps: ActivityStep[]): string {
  return steps
    .map((s) => {
      const failed = "failed" in s && s.failed ? " (failed)" : "";
      if (s.kind === "shell") return `$ ${s.code.slice(0, 600)}${failed}`;
      if (s.kind === "file") return `${s.verb} ${s.target}${failed}`;
      if (s.kind === "tool") return `${s.name}${s.detail ? ` ${s.detail.slice(0, 200)}` : ""}${failed}`;
      return `${s.kind === "said" ? "Said" : s.kind === "thought" ? "Thought" : "Note"}: ${s.text.slice(0, 500)}`;
    })
    .join("\n");
}

/** What a round leaves the next: the files it changed, the commands that ran and those that failed — so the next doesn't search again. */
export function handoverOf(steps: ActivityStep[]): string {
  const uniq = (a: string[]) => [...new Set(a)];
  const files = (verbs: string[]) => uniq(steps.flatMap((s) => (s.kind === "file" && verbs.includes(s.verb) && s.target ? [s.target.slice(0, 200)] : [])));
  const shell = (failed: boolean) => uniq(steps.flatMap((s) => (s.kind === "shell" && !!s.failed === failed ? [s.code.slice(0, 300)] : [])));
  const list = (title: string, a: string[], n: number) => (a.length ? `${title}\n${a.slice(-n).map((x) => `- ${x.replace(/\n/g, " ⏎ ")}`).join("\n")}` : "");
  const edited = files(["Edit", "Write"]);
  return [
    list("Geändert:", edited, 20),
    list("Angesehen (dort steht, worum es geht):", files(["Read"]).filter((f) => !edited.includes(f)), 15),
    list("Befehle, die liefen:", shell(false), 10),
    list("Fehlgeschlagen — nicht noch einmal so:", shell(true), 6),
  ]
    .filter(Boolean)
    .join("\n\n");
}
