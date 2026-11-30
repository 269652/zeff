"use server";

import { errorMessage } from "@/lib/errors";
import { emitChange } from "@/lib/events";
import type { Workflow, WorkflowMail } from "@/lib/todos/workflow";

/** A todo's guided steps (lib/todos/workflow.ts) from its card: read, plan, gather, draft, check, send. */
type Answer = { ok: true; wf: Workflow | null } | { ok: false; error: string };

async function wrap(fn: (w: typeof import("@/lib/todos/workflow")) => Promise<Workflow | null> | Workflow | null): Promise<Answer> {
  try {
    const w = await import("@/lib/todos/workflow");
    const wf = await fn(w);
    emitChange("todos");
    return { ok: true, wf: wf ? await w.workflowWithBlockers(wf.todoId) : null };
  } catch (e) {
    return { ok: false, error: errorMessage(e).slice(0, 400) };
  }
}

export async function workflowAction(todoId: number): Promise<Answer> {
  try {
    const w = await import("@/lib/todos/workflow");
    return { ok: true, wf: await w.workflowWithBlockers(Number(todoId)) };
  } catch (e) {
    return { ok: false, error: errorMessage(e).slice(0, 400) };
  }
}
export async function planWorkflowAction(todoId: number) {
  return wrap((w) => w.planWorkflow(Number(todoId)));
}
export async function addWorkflowFilesAction(todoId: number, docIds: number[]) {
  return wrap((w) => w.addWorkflowFiles(Number(todoId), (docIds ?? []).map(Number)));
}
export async function setNeedDocAction(todoId: number, needId: string, docId: number | null) {
  return wrap((w) => w.setNeedDoc(Number(todoId), String(needId), docId === null ? null : Number(docId)));
}
export async function setWorkflowNoteAction(todoId: number, note: string) {
  return wrap((w) => w.setWorkflowNote(Number(todoId), String(note ?? "")));
}
export async function editNeedsAction(todoId: number, change: { add?: string; remove?: string }) {
  return wrap((w) => w.editNeeds(Number(todoId), change ?? {}));
}
export async function generateNeedAction(todoId: number, needId: string) {
  return wrap((w) => w.generateNeed(Number(todoId), String(needId)));
}
export async function draftWorkflowMailAction(todoId: number, note?: string) {
  return wrap((w) => w.draftWorkflowMail(Number(todoId), typeof note === "string" ? note.slice(0, 2000) : undefined));
}
export async function saveWorkflowMailAction(todoId: number, mail: Partial<WorkflowMail>) {
  return wrap((w) => w.saveWorkflowMail(Number(todoId), mail ?? {}));
}
export async function sendWorkflowMailAction(todoId: number) {
  return wrap((w) => w.sendWorkflowMail(Number(todoId)));
}
