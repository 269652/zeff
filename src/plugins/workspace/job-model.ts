/** The AI model and permissions chosen on a job: every worker the job starts from then on gets them, and the one at work is switched at once. Server only. */
import { getSqlite } from "@/db";

function db() {
  const d = getSqlite();
  d.exec("create table if not exists ws_job_model (row_id integer primary key, model text not null)");
  return d;
}

export const jobModel = (rowId: number): string | null => (db().prepare("select model from ws_job_model where row_id = ?").get(rowId) as { model: string } | undefined)?.model ?? null;

/** "": back to the settings' model for the workers started from now on (the one at work keeps its own). */
export function keepJobModel(rowId: number, model: string): void {
  if (model) db().prepare("insert into ws_job_model (row_id, model) values (?, ?) on conflict(row_id) do update set model = excluded.model").run(rowId, model.slice(0, 100));
  else db().prepare("delete from ws_job_model where row_id = ?").run(rowId);
}

function modes() {
  const d = getSqlite();
  d.exec("create table if not exists ws_job_mode (row_id integer primary key, auto integer not null)");
  return d;
}

/** Chosen on the card: acts without asking, or asks first — null: as the board has it. */
export const jobAuto = (rowId: number): boolean | null => {
  const r = modes().prepare("select auto from ws_job_mode where row_id = ?").get(rowId) as { auto: number } | undefined;
  return r ? !!r.auto : null;
};

export function keepJobAuto(rowId: number, auto: boolean): void {
  modes().prepare("insert into ws_job_mode (row_id, auto) values (?, ?) on conflict(row_id) do update set auto = excluded.auto").run(rowId, auto ? 1 : 0);
}

/** What a worker of this job is started with, over what it would get otherwise. */
export function chosenFor(rowId: number): { model?: string; autopilot?: boolean } {
  const model = jobModel(rowId);
  const auto = jobAuto(rowId);
  return { ...(model ? { model } : {}), ...(auto === null ? {} : { autopilot: auto }) };
}

/**
 * What the worker of one step of this job is started with: the model chosen on the card, else the step's own (the board's setting for
 * that step — planning, an agent of the team, a step after review). The runner passes over a model its AI doesn't have.
 */
export function chosenForStep(rowId: number, stepModel?: string): { model?: string; autopilot?: boolean } {
  const own = chosenFor(rowId);
  return own.model || !stepModel?.trim() ? own : { ...own, model: stepModel.trim() };
}
