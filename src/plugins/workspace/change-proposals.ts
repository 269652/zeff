import { t } from "@/lib/i18n/server";
import type { Proposal, ProposalSource } from "@/lib/proposals/point";

/**
 * What the assistant may not change by itself — a prompt page (System → Prompts: the rules every AI step and agent works by) and a jobs
 * board's agents (its team, their instructions, the planning step, the stages after the merge) — it proposes: a person accepts it under
 * Review, and only then is it done, as that person's change (one undo entry). So a repair can reach how the agents work, and no page,
 * mail or ticket the AI reads can talk it into rewriting its own rules. Server only.
 */

export const CHANGE_SOURCE = "workspace-change";

/** The board settings a proposal may change (schema.agents — the rest of the database is the assistant's to change itself). */
export const BOARD_KEYS = ["auto", "parallel", "perDay", "defaultInstruction", "planning", "autopilot", "team", "workers", "after", "jira", "jiraAuto", "plan", "work"] as const;

type PromptPayload = { key: string; text: string };
type BoardPayload = { dbId: number; agents: Record<string, unknown> };

/** A prompt page's new text, proposed. */
export async function proposePromptChange(key: string, text: string, why: string, evidence: string[] = []): Promise<{ id: number; created: boolean }> {
  const { allPrompts } = await import("@/lib/prompts");
  if (!allPrompts().some((e) => e.key === key)) throw new Error(`There is no prompt “${key}” — workspace_prompts lists them.`);
  if (!text.trim()) throw new Error("A prompt's text can't be empty.");
  const { inputHashOf, propose } = await import("@/lib/proposals");
  const r = propose<PromptPayload>({ source: CHANGE_SOURCE, kind: "prompt", subjectRef: `prompt:${key}`, payload: { key, text: text.trim() }, why: why.trim(), inputHash: inputHashOf("prompt", key, text.trim()), evidenceRefs: evidence });
  return { id: r.id, created: r.created };
}

/** A jobs board's agent settings, proposed (only the keys given change; a list given — team, after — is the whole new list). */
export async function proposeBoardChange(dbId: number, agents: Record<string, unknown>, why: string, evidence: string[] = []): Promise<{ id: number; created: boolean }> {
  const { getDatabase } = await import("./store");
  const d = getDatabase(dbId);
  if (!d?.schema.jobs) throw new Error(`Database ${dbId} is no jobs board.`);
  const patch = Object.fromEntries(Object.entries(agents).filter(([k]) => (BOARD_KEYS as readonly string[]).includes(k)));
  if (!Object.keys(patch).length) throw new Error(`Nothing to change — a board's agent settings are ${BOARD_KEYS.join(", ")}.`);
  const { inputHashOf, propose } = await import("@/lib/proposals");
  const r = propose<BoardPayload>({ source: CHANGE_SOURCE, kind: "board", subjectRef: `page:${dbId}`, payload: { dbId, agents: patch }, why: why.trim(), inputHash: inputHashOf("board", dbId, patch), evidenceRefs: evidence });
  return { id: r.id, created: r.created };
}

/** What a board proposal changes, in a few lines (who is on the team and what each is told; the other settings as they'd be). */
function boardLines(patch: Record<string, unknown>): string[] {
  return Object.entries(patch).flatMap(([k, v]) => {
    if ((k === "team" || k === "workers") && Array.isArray(v)) return [`${k}:`, ...v.map((a) => { const x = a as { name?: string; instruction?: string }; return `- ${x.name ?? "?"}: ${String(x.instruction ?? "").slice(0, 200)}`; })];
    if (k === "after" && Array.isArray(v)) return ["after:", ...v.map((s) => { const x = s as { name?: string; steps?: { name?: string; kind?: string }[] }; return `- ${x.name ?? "?"}: ${(x.steps ?? []).map((st) => `${st.name} (${st.kind})`).join(", ")}`; })];
    return [`${k}: ${typeof v === "string" ? v.slice(0, 300) : JSON.stringify(v)}`];
  });
}

/** A proposal applied that repairs a problem (its evidence "problem:<id>"): the problem is repaired now. */
async function problemsRepaired(p: Proposal, message: string): Promise<void> {
  const ids = p.evidenceRefs.flatMap((r) => (/^problem:(\d+)$/.exec(r) ? [Number(/^problem:(\d+)$/.exec(r)![1])] : []));
  if (!ids.length) return;
  const { getProblem, setProblemStatus } = await import("@/lib/problems");
  for (const id of ids) {
    const x = getProblem(id);
    if (!x || (x.status !== "open" && x.status !== "fixing")) continue;
    setProblemStatus(id, "fixed", { ...(x.fix ?? {}), at: new Date().toISOString(), reply: [x.fix?.reply, message].filter(Boolean).join("\n\n"), proposals: (x.fix?.proposals ?? []).filter((n) => n !== p.id) });
  }
}

export const CHANGE_PROPOSALS: ProposalSource = {
  id: CHANGE_SOURCE,
  get label() {
    return t("Changes the AI proposes");
  },
  async entries(list: Proposal[]) {
    const { systemPrompts, allPrompts } = await import("@/lib/prompts");
    const { getDatabase } = await import("./store");
    const pages = await systemPrompts();
    return list.map((p) => {
      if (p.kind === "prompt") {
        const x = p.payload as PromptPayload;
        const page = pages.find((e) => e.key === x.key);
        const title = page?.title ?? allPrompts().find((e) => e.key === x.key)?.title ?? x.key;
        return { title: t("Change the prompt “{title}”", { title: t(title) }), detail: [p.why, "", x.text.slice(0, 1200)].join("\n").trim(), ...(page?.pageId ? { href: `/workspace/${page.pageId}` } : {}) };
      }
      const x = p.payload as BoardPayload;
      const db = getDatabase(x.dbId);
      return { title: t("Change the agents of “{title}”", { title: db?.page.title ?? `#${x.dbId}` }), detail: [p.why, "", ...boardLines(x.agents)].join("\n").trim(), href: `/workspace/${x.dbId}` };
    });
  },
  labels: () => ({ yes: t("Apply"), no: t("Dismiss") }),
  async apply(p: Proposal) {
    const { asUndoable } = await import("./actions/shared");
    if (p.kind === "prompt") {
      const x = p.payload as PromptPayload;
      const prompts = await import("@/lib/prompts");
      await prompts.ensureSystemPrompts();
      const page = (await prompts.systemPrompts()).find((e) => e.key === x.key);
      if (!page?.pageId) throw new Error(t("The prompt's page isn't there (is its plugin switched off?)."));
      const { updatePage } = await import("./store");
      const { markdownToDoc } = await import("./doc");
      await asUndoable(`Prompt “${page.title}” changed`, () => (updatePage(page.pageId!, { content: markdownToDoc(x.text) }), {}), "you");
      const message = t("The prompt “{title}” is changed.", { title: t(page.title) });
      await problemsRepaired(p, message);
      return { message, ref: `page:${page.pageId}` };
    }
    if (p.kind === "board") {
      const x = p.payload as BoardPayload;
      const { getDatabase, updateSchema } = await import("./store");
      const d = getDatabase(x.dbId);
      if (!d?.schema.jobs) throw new Error(t("That board is gone."));
      const { ensureJobStates } = await import("./jobs");
      await asUndoable(`Agents of “${d.page.title}” changed`, () => {
        updateSchema(x.dbId, { ...d.schema, agents: { parallel: 1, perDay: 20, ...(d.schema.agents ?? {}), ...x.agents } });
        ensureJobStates(x.dbId);
        return {};
      }, "you");
      const message = t("The agents of “{title}” are changed.", { title: d.page.title });
      await problemsRepaired(p, message);
      return { message, ref: `page:${x.dbId}` };
    }
    throw new Error(`Unknown kind of change “${p.kind}”.`);
  },
};
