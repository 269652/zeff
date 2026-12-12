import { t } from "@/lib/i18n/server";

/**
 * The worker's drafted replies in the review threads (a todo of the ticket with a gitlab-reply action each): reaching GitLab, sending them one
 * after the other with each one's outcome reported as it happens, and telling the worker's session what became of them. Server only.
 */
/** What became of each drafted reply (per todo) — told to the worker's session once none is left. */
const fates = ((globalThis as { __zeffDraftFates?: Map<string, { note: string; body: string; fate: "posted" | "dismissed" }[]> }).__zeffDraftFates ??= new Map());

export function noteDraftFate(todoId: number, note: string, body: string, fate: "posted" | "dismissed") {
  const key = String(todoId);
  fates.set(key, [...(fates.get(key) ?? []).filter((x) => x.note !== note), { note, body, fate }]);
}

export async function tellDraftFates(rowId: number, todoId: number) {
  const list = fates.get(String(todoId)) ?? [];
  fates.delete(String(todoId));
  const line = (x: { note: string; body: string }) => `- ${x.note}: „${x.body.replace(/\s+/g, " ").slice(0, 200)}${x.body.length > 200 ? " …" : ""}“`;
  const posted = list.filter((x) => x.fate === "posted");
  const dismissed = list.filter((x) => x.fate === "dismissed");
  const text = [
    "Zu deinen Entwürfen für die Review-Threads im Merge Request:",
    posted.length ? `\nGepostet (in GitLab, unter dem Namen des Nutzers):\n${posted.map(line).join("\n")}` : "",
    dismissed.length ? `\nVerworfen (der Nutzer wollte sie nicht senden — nicht erneut entwerfen, außer er verlangt es):\n${dismissed.map(line).join("\n")}` : "",
    "\nMach weiter: ist noch etwas offen, setz es um; sonst schließ deine Runde ab (Ergebnis aktualisieren).",
  ]
    .filter(Boolean)
    .join("\n");
  const { sendJobChat, recordFeedback } = await import("./job-chat");
  // The chat keeps it as a feedback: what the agent drafted, and what became of each.
  const runId = Number(/^W-(\d+)$/.exec(String((await import("./store")).getPage(rowId)?.props[(await import("./jobs")).JOB.run] ?? ""))?.[1]) || null;
  const short = (x: { note: string; body: string }) => `${x.note}: ${x.body.replace(/\s+/g, " ").slice(0, 160)}`;
  recordFeedback(
    rowId,
    runId,
    `Der Agent hat ${list.length} ${list.length === 1 ? "Antwort" : "Antworten"} in den Review-Threads des Merge Requests entworfen:\n${list.map((x) => `- ${short(x)}`).join("\n")}`,
    [posted.length ? `✓ Gepostet (${posted.length}):\n${posted.map((x) => `- ${x.note}`).join("\n")}` : "", dismissed.length ? `✕ Verworfen (${dismissed.length}):\n${dismissed.map((x) => `- ${x.note}`).join("\n")}` : ""].filter(Boolean).join("\n"),
  );
  await sendJobChat(rowId, { text, mode: "work", silent: true }).catch(() => undefined);
}

/** Whether the host the drafted replies go to answers (null: not known). */
export async function draftsReach(todoId: number): Promise<{ ok: boolean; host: string; error?: string } | null> {
  const todo = (await import("@/lib/todos/store")).getTodo(todoId);
  const note = todo?.ops.find((o) => o.type === "gitlab-reply")?.note;
  const host = note ? await (await import("@/lib/gitlab/reach")).gitlabHostOfNote(note) : null;
  return host ? (await import("@/lib/gitlab/reach")).hostReachable(host) : null;
}


export type DraftEvent = { type: "posting" | "posted" | "failed"; note: string; n: number; of: number; error?: string; ms?: number } | { type: "done"; settled: boolean; posted: number } | { type: "error"; error: string };

/** The drafts picked (by place; all when none) sent one by one: `emit` says what happens to each. The worker is told once none is left. */
export async function sendDrafts(rowId: number, todoId: number, only: number[] | undefined, emit: (e: DraftEvent) => void, edits: Record<number, string> = {}): Promise<void> {
  const ts = await import("@/lib/todos/store");
  const mine = ts.getTodo(todoId);
  if (!mine || mine.status !== "open" || mine.source !== ts.REPLY_DRAFTS_SOURCE) return emit({ type: "error", error: t("These drafts are already sent or have changed — nothing was sent. Reload the page.") });
  const down = await draftsReach(todoId);
  if (down && !down.ok) return emit({ type: "error", error: t("{host} doesn't answer — is the VPN connected? Nothing was sent.", { host: down.host }) });
  // (the texts you changed on the card: kept as they are sent)
  const changed = Object.entries(edits).filter(([i, b]) => mine.ops[Number(i)]?.type === "gitlab-reply" && String(b).trim());
  if (changed.length) ts.setTodoOps(todoId, mine.ops.map((o, i) => (o.type === "gitlab-reply" && edits[i] !== undefined && String(edits[i]).trim() ? { ...o, body: String(edits[i]).trim().slice(0, 8000) } : o)), undefined, true);
  const { runTodoOpsNow } = await import("@/lib/ops");
  const todo = (ts.getTodo(todoId) ?? mine).ops.flatMap((o, i) => (o.type === "gitlab-reply" && (!only || only.includes(i)) ? [o] : []));
  let settled = false;
  let posted = 0;
  for (const [k, op] of todo.entries()) {
    const at = Date.now();
    emit({ type: "posting", note: op.note, n: k + 1, of: todo.length });
    try {
      // (its place now: the ones before it are gone from the todo)
      const idx = ts.getTodo(todoId)?.ops.findIndex((o) => o.type === "gitlab-reply" && o.note === op.note) ?? -1;
      if (idx < 0) continue;
      const r = await runTodoOpsNow(todoId, { only: [idx] });
      settled = r.settled;
      posted++;
      noteDraftFate(todoId, op.note, op.body, "posted");
      emit({ type: "posted", note: op.note, n: k + 1, of: todo.length, ms: Date.now() - at });
    } catch (e) {
      emit({ type: "failed", note: op.note, n: k + 1, of: todo.length, error: e instanceof Error ? e.message : String(e) });
      break;
    }
  }
  if (settled) void tellDraftFates(rowId, todoId).catch(() => undefined);
  emit({ type: "done", settled, posted });
}
