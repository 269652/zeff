/**
 * Every agent onto one AI: each step of every agents board (planning, the work, each agent of the team, each tester, each agent step of the
 * stages after review), the projects that name an AI of their own, and the models chosen on the cards (another AI's: the step's from now on).
 * What ai.use does beside the AI tasks — the board's cards then show the new AI and model as the one that takes them next. A worker at
 * work stays on its AI until its round ends. Server only.
 */
import { getSqlite } from "@/db";
import type { AgentsConfig } from "./model";
import type { StepAi } from "./model/schema";
import { getDatabase, updateSchema } from "./store";

type Provider = "copilot" | "claude" | "codex";

export function agentsOnto(provider: Provider, model?: string): { boards: number; steps: number; projects: number; cards: number } {
  const sql = getSqlite();
  const m = model?.trim() || undefined;
  let boards = 0;
  let steps = 0;
  // (a step: its AI, and the model given — none: that AI's own)
  const step = <T extends StepAi>(s: T): T => {
    if (s.provider === provider && (s.model ?? undefined) === m) return s;
    steps++;
    const next = { ...s, provider } as T;
    if (m) next.model = m;
    else delete next.model;
    return next;
  };
  const ids = (sql.prepare("select id from ws_pages where kind = 'database' and archived_at is null").all() as { id: number }[]).map((r) => r.id);
  for (const id of ids) {
    const db = getDatabase(id);
    const a = db?.schema.jobs ? db.schema.agents : undefined;
    if (!db || !a) continue;
    const before = steps;
    const next: AgentsConfig = {
      ...a,
      plan: step(a.plan ?? {}),
      work: step(a.work ?? {}),
      ...(a.team ? { team: a.team.map(step) } : {}),
      ...(a.workers ? { workers: a.workers.map(step) } : {}),
      ...(a.after ? { after: a.after.map((st) => ({ ...st, steps: st.steps.map((x) => (x.kind === "agent" || x.kind === "jira-draft" ? step(x) : x)) })) } : {}),
    };
    if (steps > before) {
      updateSchema(id, { ...db.schema, agents: next });
      boards++;
    }
  }
  // (a project naming another AI: the settings' from now on)
  let projects = 0;
  try {
    projects = sql.prepare("update code_projects set backend = '' where backend <> '' and backend <> ?").run(provider).changes;
  } catch {
    // (no projects kept here)
  }
  // (a model chosen on a card: the step's from now on — it was another AI's)
  let cards = 0;
  try {
    cards = sql.prepare("delete from ws_job_model").run().changes;
  } catch {
    // (none chosen)
  }
  return { boards, steps, projects, cards };
}
