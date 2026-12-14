import { getLanguage } from "@/lib/i18n/server";
import { workspaceChat } from "./agent";
import { inAgentScope } from "./agent-scope";
import { undoable } from "./undo";

/**
 * A request handed to the Workspace assistant from code that isn't the chat — a flow's assistant.run: the assistant works it through
 * with its tools (agent.ts), and what it did is one entry of the undo history. What comes back says what it answered, the number of
 * that entry (the change card shows it and takes it back) and what it made, to link to. Server only.
 */
export type AssistantRun = {
  reply: string;
  changed: boolean;
  /** The number of what it changed in the undo history (null: it changed nothing, or it was too much to keep). */
  undo: number | null;
  steps: number;
  /** How many of its steps failed. */
  failed: number;
  /** What it made: pages, databases, flows, functions — where to look at each. */
  made: { title: string; kind: string; href: string }[];
};

/** The longest request the assistant reads whole (agent.ts cuts a message there). */
export const MAX_REQUEST = 4000;

/** The language you have Zeff in, by its English name ("German"). */
export function answerLanguage(): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(getLanguage()) ?? "English";
  } catch {
    return "English";
  }
}

/**
 * `into`: an earlier run's undo number — what this one changes joins it (one Undo takes both back: a change on trial, steered); `hold`: the
 * entry is kept until it is undone or let go (undo.ts releaseUndo), beyond the history's last 40 entries and 30 days.
 */
export async function runAssistantRequest(request: string, opts: { page?: number; label?: string; ask?: Parameters<typeof workspaceChat>[2]; into?: number; hold?: boolean } = {}): Promise<AssistantRun> {
  const text = String(request ?? "").trim();
  if (!text) throw new Error("request: what the assistant should do.");
  if (text.length > MAX_REQUEST) throw new Error(`The request is too long (${text.length} characters) — the assistant reads at most ${MAX_REQUEST}.`);
  // (an assistant's own tool call can't start another assistant: no loops, and what it does stays one answer)
  if (inAgentScope()) throw new Error("The assistant can't hand a request to itself — this runs when you start it, not when the assistant does.");
  const label = (opts.label?.trim() || `Assistant: ${text.replace(/\s+/g, " ")}`).slice(0, 120);
  // (a flow's order is no chat message of yours — often written in English: the answer comes in Zeff's language)
  const { value, undoId } = await undoable(label, () => workspaceChat([{ role: "user", text }], opts.page, opts.ask, undefined, answerLanguage(), "builder"), "ai", { ...(opts.into ? { into: opts.into } : {}), ...(opts.hold ? { hold: true } : {}) });
  let made: AssistantRun["made"] = [];
  if (undoId) {
    const set = await (await import("./undo-changes")).undoChanges(undoId);
    made = (set?.changes ?? []).filter((c) => c.how === "made" && c.href && c.kind !== "rows").map((c) => ({ title: c.title, kind: c.kind, href: c.href! }));
  }
  return { reply: value.reply, changed: value.changed, undo: undoId, steps: value.steps.length, failed: value.steps.filter((s) => !s.ok).length, made };
}
