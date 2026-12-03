/** The AI model chosen on a job: every worker the job starts from then on gets it, and the one at work is switched at once. Server only. */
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
